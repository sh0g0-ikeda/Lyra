import { ORIHIME_BUDGET_LIMIT_MESSAGE, ORIHIME_OUTPUT_INCOMPLETE_MESSAGE } from '../domain/agent/OrihimeBudget.js';
import type { QueryResultRow } from 'pg';
import type { GenerationJob } from '../domain/types/job.js';
import { ConflictError, ForbiddenError } from '../domain/errors/index.js';
import type { DatabaseClient, TransactionRunner } from '../lib/db.js';
import type {
  OrihimeCreativeJobBudgetPauseReason,
  OrihimeCreativeJobContext,
  OrihimeCreativeJobRepositoryPort,
  OrihimeCreativeJobRunStatus,
} from '../services/agent/OrihimeCreativeJobExecution.js';

interface ContextRow extends QueryResultRow {
  job_id: string;
  job_user_id: string;
  job_organization_id: string | null;
  job_status: string;
  cancel_requested_at: Date | null;
  run_id: string;
  actor_user_id: string;
  run_organization_id: string | null;
  run_status: OrihimeCreativeJobRunStatus;
  wait_reason: string | null;
  budget_waiting: boolean;
  output_incomplete: boolean;
  pricing_waiting: boolean;
  budget_held: boolean;
  origin: string | null;
}

const CONTEXT_SQL = `SELECT job.id AS job_id,job.user_id AS job_user_id,
  job.organization_id AS job_organization_id,job.status AS job_status,
  job.cancel_requested_at,run.id AS run_id,
  run.actor_user_id,run.organization_id AS run_organization_id,
  run.status AS run_status,run.wait_reason,
  ((COALESCE(run.partial_info->'orihime_budget_wait'='true'::jsonb,false)
      AND COALESCE(run.partial_info->>'orihime_budget_error','insufficient')='insufficient')
    OR (COALESCE(run.partial_info->'orihime_budget_limit'='true'::jsonb,false)
      AND run.partial_info->>'orihime_budget_error'='budget_limit')) AS budget_waiting,
  COALESCE(run.partial_info->'orihime_output_incomplete'='true'::jsonb,false) AS output_incomplete,
  (COALESCE(run.partial_info->'orihime_pricing_wait'='true'::jsonb,false)
    OR run.partial_info->>'orihime_budget_error'='pricing_unavailable') AS pricing_waiting,
  (COALESCE(run.partial_info->'orihime_budget_held'='true'::jsonb,false)
    OR run.partial_info->>'orihime_budget_error'='held') AS budget_held,
  request.context->>'origin' AS origin
FROM generation_jobs job
INNER JOIN agent_step_generation_jobs link ON link.job_id=job.id
INNER JOIN agent_run_steps step ON step.id=link.step_id
INNER JOIN agent_runs run ON run.id=step.run_id
INNER JOIN agent_chat_messages request ON request.id=run.request_message_id
WHERE job.id=$1::uuid
  AND job.job_type IN ('episode_story_autofill','episode_page_skeleton')`;

export class PostgresOrihimeCreativeJobRepository implements OrihimeCreativeJobRepositoryPort {
  public constructor(private readonly database: DatabaseClient & TransactionRunner) {}

  public async findContext(job: GenerationJob): Promise<OrihimeCreativeJobContext | null> {
    const result = await this.database.query<ContextRow>(CONTEXT_SQL, [job.id]);
    const row = result.rows[0];
    if (row === undefined || row.origin !== 'orihime_v2') return null;
    requireScope(row, job);
    return toContext(row);
  }

  public async defer(job: GenerationJob, context: OrihimeCreativeJobContext): Promise<boolean> {
    return this.database.transaction(async (client) => {
      const locked = await lockAndRequireContext(client, job, context);
      const deferrable = locked.run_status === 'queued'
        || (locked.run_status === 'waiting_user'
          && ((locked.wait_reason === 'additional_credit' && locked.budget_waiting)
            || (locked.wait_reason === 'additional_credit' && locked.pricing_waiting)
            || (['clarification','additional_credit'].includes(locked.wait_reason ?? '') && locked.budget_held)
            || (locked.wait_reason === 'clarification' && locked.output_incomplete)));
      if (!deferrable || locked.job_status !== 'processing' || locked.cancel_requested_at !== null) return false;
      return requeueProcessingJob(client, job.id);
    });
  }

  public async pauseForBudget(
    job: GenerationJob,
    context: OrihimeCreativeJobContext,
    reason: OrihimeCreativeJobBudgetPauseReason,
  ): Promise<boolean> {
    return this.database.transaction(async (client) => {
      const locked = await lockAndRequireContext(client, job, context);
      const alreadyWaiting = locked.run_status === 'waiting_user'
        && ((locked.wait_reason === 'additional_credit' && locked.budget_waiting)
          || (locked.wait_reason === 'additional_credit' && locked.pricing_waiting)
          || (['clarification','additional_credit'].includes(locked.wait_reason ?? '') && locked.budget_held)
          || (locked.wait_reason === 'clarification' && locked.output_incomplete));
      if (locked.job_status !== 'processing' || locked.cancel_requested_at !== null
        || (!alreadyWaiting && locked.run_status !== 'running' && locked.run_status !== 'waiting_job')) {
        return false;
      }
      if (!alreadyWaiting) {
        const run = await client.query(`UPDATE agent_runs SET
          status='waiting_user',wait_reason=CASE WHEN $2::text IN ('output_incomplete','held') THEN 'clarification' ELSE 'additional_credit' END,
          state_version=state_version+1,
          partial_info=COALESCE(partial_info,'{}'::jsonb) || jsonb_build_object(
            'orihime_budget_wait',$2::text='insufficient',
            'orihime_pricing_wait',$2::text='pricing_unavailable','orihime_budget_held',$2::text='held',
            'orihime_budget_limit',$2::text='budget_limit','orihime_output_incomplete',$2::text='output_incomplete',
            'orihime_budget_error',$2::text,'orihime_budget_message',$3::text),
          processing_token=NULL,lease_expires_at=NULL,worker_id=NULL,error_code=NULL,updated_at=NOW()
          WHERE id=$1::uuid AND status IN ('running','waiting_job')
            AND cancel_requested_at IS NULL`, [context.runId, reason, reason === 'output_incomplete' ? ORIHIME_OUTPUT_INCOMPLETE_MESSAGE
              : reason === 'budget_limit' ? ORIHIME_BUDGET_LIMIT_MESSAGE : null]);
        if ((run.rowCount ?? 0) !== 1) return false;
        const sequence = await client.query<{latest_sequence:number}>(`UPDATE agent_chats
          SET latest_sequence=latest_sequence+1,updated_at=NOW()
          WHERE id=(SELECT chat_id FROM agent_runs WHERE id=$1::uuid) AND retired_at IS NULL RETURNING latest_sequence`,[context.runId]);
        if(sequence.rows[0] === undefined)throw new ConflictError('Orihime paused chat is unavailable');
        const text = reason === 'output_incomplete' ? ORIHIME_OUTPUT_INCOMPLETE_MESSAGE
          : reason === 'budget_limit' ? ORIHIME_BUDGET_LIMIT_MESSAGE
          : reason === 'insufficient' ? 'Orihimeの残量が足りないため一時停止しました。チャージすると再開できます。'
          : reason === 'held' ? 'AI利用費を確認するため一時停止しました。確認が完了するまでお待ちください。'
          : 'Orihimeの料金情報を確認できないため一時停止しました。料金情報が復旧すると続きから再開します。';
        await client.query(`INSERT INTO agent_chat_messages(chat_id,sequence,role,run_id,text,attachment_ids,context)
          SELECT chat_id,$2,'assistant',id,$3,'{}'::uuid[],jsonb_build_object(
            'origin','orihime_budget_pause','job_id',$4::text,'reason',$5::text)
          FROM agent_runs WHERE id=$1::uuid`,[context.runId,sequence.rows[0].latest_sequence,text,job.id,reason]);
      }
      return requeueProcessingJob(client, job.id);
    });
  }
}

async function lockAndRequireContext(
  client: DatabaseClient,
  job: GenerationJob,
  context: OrihimeCreativeJobContext,
): Promise<ContextRow> {
  await client.query('SELECT id FROM agent_runs WHERE id=$1::uuid FOR UPDATE', [context.runId]);
  await client.query('SELECT id FROM generation_jobs WHERE id=$1::uuid FOR UPDATE', [job.id]);
  const result = await client.query<ContextRow>(`${CONTEXT_SQL} AND run.id=$2::uuid`, [job.id, context.runId]);
  const row = result.rows[0];
  if (row === undefined || row.origin !== 'orihime_v2') {
    throw new ForbiddenError('Orihime creative job context is unavailable');
  }
  requireScope(row, job);
  if (row.actor_user_id !== context.actorUserId
    || row.run_organization_id !== context.organizationId) {
    throw new ForbiddenError('Orihime creative job context changed');
  }
  return row;
}

async function requeueProcessingJob(client: DatabaseClient, jobId: string): Promise<boolean> {
  const result = await client.query(`UPDATE generation_jobs SET status='queued',error_message=NULL,sqs_message_id=NULL
    WHERE id=$1::uuid AND status='processing' AND cancel_requested_at IS NULL`, [jobId]);
  return (result.rowCount ?? 0) === 1;
}

function requireScope(row: ContextRow, job: GenerationJob): void {
  const jobOrganizationId = job.organizationId ?? null;
  if (row.job_user_id !== job.userId || row.actor_user_id !== job.userId
    || row.job_organization_id !== jobOrganizationId
    || row.run_organization_id !== jobOrganizationId) {
    throw new ForbiddenError('Orihime creative job billing scope does not match its parent run');
  }
}

function toContext(row: ContextRow): OrihimeCreativeJobContext {
  return {
    jobId: row.job_id,
    actorUserId: row.actor_user_id,
    organizationId: row.run_organization_id,
    runId: row.run_id,
    runStatus: row.run_status,
    waitReason: row.wait_reason,
    budgetWaiting: row.budget_waiting,
    ...(row.output_incomplete ? { outputIncomplete: true } : {}),
    ...(row.pricing_waiting ? { pricingWaiting: true } : {}),
    ...(row.budget_held ? { budgetHeld: true } : {}),
  };
}
