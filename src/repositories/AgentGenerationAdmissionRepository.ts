import { z } from 'zod';
import { ConflictError, ValidationError } from '../domain/errors/index.js';
import { canonicalHash } from '../domain/agent/AgentPolicy.js';
import type { GenerationQuote } from '../domain/types/generationQuote.js';
import type { DatabaseClient, TransactionRunner } from '../lib/db.js';
import type { AgentCandidateAdmission } from '../services/agent/AgentGenerationService.js';
import { parseStoredCommand } from '../services/agent/AgentProposalService.js';
import { parseAgentGenerationInput, type AgentGenerationInput, type AgentGenerationInputRequest } from '../domain/agent/AgentGenerationInput.js';
import { assertImageDeliveryAllowed, readImageProvenance } from '../domain/generation/ImageAccessPolicy.js';

const candidateSchema = z.object({
  artifactId: z.string().uuid(), chatId: z.string().uuid(), runId: z.string().uuid(), stepId: z.string().uuid(),
  workId: z.string().uuid(), targetType: z.enum(['page', 'entity']), targetId: z.string().uuid(),
  targetRevision: z.string().min(1).max(256), sourceArtifactIds: z.array(z.string().uuid()).max(32),
  regenerationCount: z.number().int().min(0).max(5),
}).strict();

/** The model never receives this port. A paid admission binds the human-approved
 * step, live worker lease, quote, artifact and dedicated outbox in one TX. */
export class AgentGenerationAdmissionRepository {
  public constructor(private readonly database: DatabaseClient & TransactionRunner) {}

  public async readInputs(client: DatabaseClient, scope: { workId: string; organizationId: string | null }, request: AgentGenerationInputRequest): Promise<AgentGenerationInput> {
    const result = await client.query<{ id: string; purpose: string; s3_key: string; mime_type: string; size_bytes: number; provenance: unknown; target_type: string | null; target_id: string | null }>(`
      SELECT id,purpose,s3_key,mime_type,size_bytes,provenance,target_type,target_id FROM agent_image_artifacts
      WHERE id=ANY($1::uuid[]) AND work_id=$2::uuid AND organization_id IS NOT DISTINCT FROM $3::uuid
        AND status<>'discarded' AND upload_state='ready' AND s3_key IS NOT NULL FOR SHARE`,
    [request.sourceArtifactIds,scope.workId,scope.organizationId]);
    if (result.rows.length !== request.sourceArtifactIds.length) throw new ConflictError('A generation reference is unavailable');
    const references = request.sourceArtifactIds.map((id) => {
      const row = result.rows.find((value) => value.id === id)!;
      const provenance = readImageProvenance(row.provenance);
      assertImageDeliveryAllowed(provenance,'mobile');
      const raw = row.provenance !== null && typeof row.provenance === 'object' ? row.provenance as Record<string, unknown> : {};
      const text = (value: unknown): string | null => typeof value === 'string' ? value : null;
      return { artifact_id:row.id,purpose:row.purpose,s3_key:row.s3_key,mime_type:row.mime_type,size_bytes:row.size_bytes,
        subject_entity_id:row.target_type === 'entity' ? row.target_id : null,
        image_model:text(raw.image_model),provider_model_id:text(raw.provider_model_id),provider:text(raw.provider) };
    });
    return parseAgentGenerationInput({version:1,instructions:request.instructions,references});
  }

  public async approvedInputs(client: DatabaseClient, quote: GenerationQuote, candidate: AgentCandidateAdmission, leaseToken: string): Promise<AgentGenerationInput> {
    await this.assertPending(client,quote,candidate,leaseToken);
    const row = (await client.query<{ command: unknown; depends_on: string[] }>(`
      SELECT item.command,item.depends_on FROM agent_proposal_items item
      JOIN agent_run_steps step ON step.proposal_item_id=item.id WHERE step.id=$1 AND step.run_id=$2`,[candidate.stepId,candidate.runId])).rows[0];
    if (row === undefined) throw new ConflictError('Agent generation command is unavailable');
    const command = parseStoredCommand(row.command);
    if (command.operation !== 'generate_page' && command.operation !== 'generate_reference') throw new ConflictError('Agent generation command is invalid');
    let targetId = command.target_id;
    const dependencies = (await client.query<{ proposal_item_id: string; operation: string; status: string; result: Record<string, unknown> }>(`
      SELECT proposal_item_id,operation,status,result FROM agent_run_steps WHERE run_id=$1 AND proposal_item_id=ANY($2::uuid[]) FOR SHARE`,
    [candidate.runId,row.depends_on])).rows;
    if (command.operation === 'generate_reference' && command.payload.created_by_item !== undefined) {
      const creator = dependencies.find((step) => step.proposal_item_id === command.payload.created_by_item);
      if (creator?.status !== 'completed' || creator.operation !== 'create_entity' || typeof creator.result.entity_id !== 'string') throw new ConflictError('The approved entity creation has not completed');
      targetId = creator.result.entity_id;
    }
    if (candidate.targetId !== targetId || (command.operation === 'generate_page') !== (candidate.targetType === 'page')) throw new ConflictError('The candidate target differs from the approved command');
    const sources = [...command.payload.source_artifact_ids];
    if (command.operation === 'generate_page') {
      for (const id of command.payload.source_candidate_items) {
        const step = dependencies.find((entry) => entry.proposal_item_id === id);
        if (step?.status !== 'completed' || step.operation !== 'generate_reference' || typeof step.result.artifact_id !== 'string') throw new ConflictError('A reference generation dependency has not completed');
        sources.push(step.result.artifact_id);
      }
    }
    if (canonicalHash([...new Set(sources)].sort()) !== canonicalHash([...candidate.sourceArtifactIds].sort())) throw new ConflictError('The candidate contains unapproved image references');
    return this.readInputs(client,{workId:candidate.workId,organizationId:quote.organizationId},{instructions:command.payload.instructions,sourceArtifactIds:candidate.sourceArtifactIds});
  }

  public async assertPending(client: DatabaseClient, quote: GenerationQuote, candidate: AgentCandidateAdmission, leaseToken: string): Promise<void> {
    const expectedOperation = candidate.targetType === 'page' ? 'generate_page' : 'generate_reference';
    if (quote.plan.targetId !== candidate.targetId || quote.plan.workId !== candidate.workId
      || (candidate.targetType === 'page' ? !['page_generate', 'page_regenerate'].includes(quote.plan.operation) : quote.plan.operation !== 'entity_preview')) {
      throw new ConflictError('Generation quote does not match the approved target');
    }
    const result = await client.query<{ source_artifact_ids: unknown; regeneration_count: number }>(`
      SELECT artifact.source_artifact_ids,artifact.regeneration_count
      FROM agent_runs run JOIN agent_chats chat ON chat.id=run.chat_id
      JOIN agent_run_steps step ON step.run_id=run.id
      JOIN agent_proposal_items item ON item.id=step.proposal_item_id
      JOIN agent_proposals proposal ON proposal.id=item.proposal_id AND proposal.run_id=run.id
      JOIN agent_proposal_decisions decision ON decision.proposal_id=proposal.id
      JOIN agent_image_artifacts artifact ON artifact.step_id=step.id AND artifact.run_id=run.id
      JOIN agent_generation_quote_receipts receipt ON receipt.artifact_id=artifact.id
      WHERE run.id=$1::uuid AND run.processing_token=$2::uuid AND run.lease_expires_at>NOW()
        AND run.status='running' AND run.cancel_requested_at IS NULL AND run.actor_user_id=$3::uuid
        AND run.organization_id IS NOT DISTINCT FROM $4::uuid AND chat.id=$5::uuid AND chat.work_id=$6::uuid
        AND chat.retired_at IS NULL
        AND step.id=$7::uuid AND step.status IN ('pending','running') AND item.operation=$8
        AND item.amount_credits=$9 AND proposal.status IN ('approved','executed')
        AND decision.decision='approve' AND decision.proposal_version=proposal.version AND decision.proposal_digest=proposal.digest
        AND artifact.id=$10::uuid AND artifact.chat_id=chat.id AND artifact.work_id=chat.work_id
        AND artifact.owner_user_id=run.actor_user_id AND artifact.organization_id IS NOT DISTINCT FROM run.organization_id
        AND artifact.status='candidate' AND artifact.generation_job_id IS NULL
        AND artifact.target_type=$11 AND artifact.target_id=$12::uuid AND artifact.target_revision=$13
        AND artifact.generation_input_revision=$14 AND artifact.regeneration_count<=chat.max_self_regenerations
        AND receipt.quote_id=$15::uuid AND receipt.step_id=step.id AND receipt.run_id=run.id
        AND receipt.actor_user_id=run.actor_user_id AND receipt.work_id=chat.work_id AND receipt.chat_id=chat.id
        AND receipt.organization_id IS NOT DISTINCT FROM run.organization_id
        AND receipt.input_revision=$14 AND receipt.amount_credits=$9 AND receipt.accepted_job_id IS NULL
      FOR UPDATE OF run,step,artifact,receipt`,
    [candidate.runId,leaseToken,quote.userId,quote.organizationId,candidate.chatId,candidate.workId,candidate.stepId,
      expectedOperation,quote.plan.amountCredits,candidate.artifactId,candidate.targetType,candidate.targetId,candidate.targetRevision,
      quote.plan.inputRevision,quote.id]);
    const row = result.rows[0];
    if (row === undefined || row.regeneration_count !== candidate.regenerationCount
      || canonicalHash(row.source_artifact_ids) !== canonicalHash(candidate.sourceArtifactIds)) {
      throw new ConflictError('Agent generation approval or execution lease is no longer valid');
    }
    if (candidate.sourceArtifactIds.length > 0) {
      const sources = await client.query(`SELECT id FROM agent_image_artifacts WHERE id=ANY($1::uuid[])
        AND work_id=$2::uuid AND organization_id IS NOT DISTINCT FROM $3::uuid
        AND status<>'discarded' AND upload_state='ready' AND s3_key IS NOT NULL FOR SHARE`,
      [candidate.sourceArtifactIds,candidate.workId,quote.organizationId]);
      if (sources.rowCount !== new Set(candidate.sourceArtifactIds).size) throw new ConflictError('A generation reference is no longer available');
    }
  }

  public async assertReplay(client: DatabaseClient, quote: GenerationQuote, candidate: AgentCandidateAdmission): Promise<void> {
    const result = await client.query<{ params: Record<string, unknown> }>(`SELECT job.params FROM generation_jobs job
      JOIN agent_generation_quote_receipts receipt ON receipt.accepted_job_id=job.id
      WHERE job.id=$1::uuid AND receipt.quote_id=$2::uuid AND receipt.actor_user_id=$3::uuid
        AND receipt.organization_id IS NOT DISTINCT FROM $4::uuid`,
    [quote.acceptedJobId,quote.id,quote.userId,quote.organizationId]);
    const marker = result.rows[0]?.params.agent_candidate;
    if (marker === undefined || canonicalHash(marker) !== canonicalHash(toCandidateMarker(candidate))) {
      throw new ConflictError('Agent generation receipt belongs to another candidate');
    }
  }

  public async bindAccepted(client: DatabaseClient, quote: GenerationQuote, candidate: AgentCandidateAdmission, jobId: string, requestKey: string): Promise<void> {
    const updated = await client.query(`UPDATE agent_generation_quote_receipts SET accepted_job_id=$2::uuid,
      request_key=$3::uuid,accepted_at=NOW() WHERE quote_id=$1::uuid AND artifact_id=$4::uuid AND accepted_job_id IS NULL RETURNING quote_id`,
    [quote.id,jobId,requestKey,candidate.artifactId]);
    if (updated.rowCount !== 1) throw new ConflictError('Agent generation receipt could not be committed');
    await client.query('UPDATE agent_image_artifacts SET generation_job_id=$2::uuid,updated_at=NOW() WHERE id=$1::uuid', [candidate.artifactId,jobId]);
    await client.query(`INSERT INTO agent_step_generation_jobs(step_id,job_id,attempt_number,purpose)
      VALUES($1::uuid,$2::uuid,$3,$4)`, [candidate.stepId,jobId,candidate.regenerationCount,candidate.regenerationCount === 0 ? 'initial' : 'self_regeneration']);
    await client.query("UPDATE agent_run_steps SET status='waiting_job',updated_at=NOW() WHERE id=$1::uuid", [candidate.stepId]);
    await client.query('INSERT INTO agent_generation_dispatches(quote_id,job_id) VALUES($1::uuid,$2::uuid)', [quote.id,jobId]);
  }

  public async claimDispatch(quoteId: string | null): Promise<AgentDispatchLease | null> {
    const result = await this.database.query<AgentDispatchLease>(`WITH eligible AS (
      SELECT intent.quote_id FROM agent_generation_dispatches intent
      JOIN generation_jobs job ON job.id=intent.job_id
      JOIN agent_generation_quote_receipts receipt ON receipt.quote_id=intent.quote_id
      JOIN agent_runs run ON run.id=receipt.run_id
      WHERE (intent.status='pending' OR (intent.status='dispatching' AND intent.lease_expires_at<NOW()))
        AND intent.next_attempt_at<=NOW() AND ($1::uuid IS NULL OR intent.quote_id=$1::uuid)
        AND job.status='queued' AND job.cancel_requested_at IS NULL
        AND run.status IN ('running','waiting_job','queued','waiting_user') AND run.cancel_requested_at IS NULL
      ORDER BY intent.created_at,intent.quote_id LIMIT 1 FOR UPDATE OF intent SKIP LOCKED)
      UPDATE agent_generation_dispatches intent SET status='dispatching',lease_token=gen_random_uuid(),
        lease_expires_at=NOW()+INTERVAL '60 seconds',attempts=attempts+1,updated_at=NOW()
      FROM eligible WHERE intent.quote_id=eligible.quote_id RETURNING intent.quote_id,intent.job_id,intent.lease_token`, [quoteId]);
    return result.rows[0] ?? null;
  }

  public async dispatchWithFence<T>(lease: AgentDispatchLease, send: (jobType: 'page_generate' | 'entity_generate') => Promise<T>): Promise<T | null> {
    return this.database.transaction(async (client) => {
      const result = await client.query<{ job_type: string }>(`SELECT job.job_type FROM agent_generation_dispatches intent
        JOIN generation_jobs job ON job.id=intent.job_id
        JOIN agent_generation_quote_receipts receipt ON receipt.quote_id=intent.quote_id
        JOIN agent_runs run ON run.id=receipt.run_id
        WHERE intent.quote_id=$1::uuid AND intent.lease_token=$2::uuid AND intent.status='dispatching'
          AND intent.lease_expires_at>NOW() AND job.status='queued' AND job.cancel_requested_at IS NULL
          AND run.cancel_requested_at IS NULL AND run.status IN ('running','waiting_job','queued','waiting_user')
          AND job.params->'agent_candidate'->>'artifact_id'=receipt.artifact_id::text
        FOR SHARE OF run,job,intent`, [lease.quote_id,lease.lease_token]);
      const type = result.rows[0]?.job_type;
      if (type === undefined) return null;
      if (type !== 'page_generate' && type !== 'entity_generate') throw new ConflictError('Unexpected agent generation job');
      return send(type);
    });
  }

  public async finishDispatch(lease: AgentDispatchLease, outcome: 'sent' | 'retry' | 'cancelled', messageId?: string): Promise<void> {
    await this.database.transaction(async (client) => {
      const result = await client.query(`UPDATE agent_generation_dispatches SET status=$3,
        lease_token=NULL,lease_expires_at=NULL,updated_at=NOW(),
        next_attempt_at=NOW()+LEAST(300,power(2,LEAST(attempts,8)))*INTERVAL '1 second'
        WHERE quote_id=$1::uuid AND lease_token=$2::uuid RETURNING job_id`,
      [lease.quote_id,lease.lease_token,outcome === 'sent' ? 'dispatched' : outcome === 'retry' ? 'pending' : 'cancelled']);
      if (result.rowCount === 1 && outcome === 'sent' && messageId !== undefined) {
        await client.query('UPDATE generation_jobs SET sqs_message_id=$2 WHERE id=$1::uuid', [lease.job_id,messageId]);
      }
    });
  }
}

export interface AgentDispatchLease { quote_id: string; job_id: string; lease_token: string }
export function validateAgentCandidate(value: AgentCandidateAdmission): AgentCandidateAdmission {
  const parsed = candidateSchema.safeParse(value);
  if (!parsed.success || new Set(parsed.data.sourceArtifactIds).size !== parsed.data.sourceArtifactIds.length) throw new ValidationError('Invalid agent candidate admission');
  return parsed.data;
}
export function toCandidateMarker(candidate: AgentCandidateAdmission): Record<string, unknown> {
  return { artifact_id:candidate.artifactId,chat_id:candidate.chatId,run_id:candidate.runId,step_id:candidate.stepId,
    work_id:candidate.workId,target_type:candidate.targetType,target_id:candidate.targetId,target_revision:candidate.targetRevision,
    source_artifact_ids:candidate.sourceArtifactIds,regeneration_count:candidate.regenerationCount };
}
