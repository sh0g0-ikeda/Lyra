import type { QueryResultRow } from 'pg';
import { canonicalJson } from '../domain/agent/AgentPolicy.js';
import { ConflictError, NotFoundError, ValidationError } from '../domain/errors/index.js';
import type { DatabaseClient, TransactionRunner } from '../lib/db.js';
import type { OpenAIMeteredResponse } from '../infrastructure/openai/OpenAIMetering.js';
import type { OrihimeProviderSettlement } from '../infrastructure/openai/OrihimeOpenAIMeter.js';

export interface OrihimeJobProviderScope {
  actorUserId: string;
  organizationId: string | null;
  runId: string;
  jobId: string;
}
export interface SavedOrihimeJobProviderResult {
  response: OpenAIMeteredResponse;
  reservationId: string;
  settlement: OrihimeProviderSettlement;
}
export interface OrihimeJobProviderResultKey { requestHash: string; occurrence: number; callId: string }
export interface OrihimeJobProviderResultStore {
  find(scope: OrihimeJobProviderScope, key: OrihimeJobProviderResultKey): Promise<{
    result: SavedOrihimeJobProviderResult | null; maximumAttempt: number; uncertain: boolean;
  }>;
  save(scope: OrihimeJobProviderScope, input: OrihimeJobProviderResultKey & SavedOrihimeJobProviderResult): Promise<void>;
}
interface ResultRow extends QueryResultRow {
  response_json: unknown;
  reservation_id: string | null;
  provider_request_id: string | null;
  actual_cost_micro_jpy: string;
  usage_metadata: Record<string, unknown>;
}

/** Job responses stay private, scoped and tied to a billed reservation. Removing
 * a job removes its replay content through the additive table's cascade. */
export class PostgresOrihimeJobProviderResultRepository implements OrihimeJobProviderResultStore {
  public constructor(private readonly database: DatabaseClient & TransactionRunner) {}

  public async find(scope: OrihimeJobProviderScope, key: OrihimeJobProviderResultKey): ReturnType<OrihimeJobProviderResultStore['find']> {
    validateKey(key);
    return this.database.transaction(async (client) => {
      await requireJobScope(client, scope);
      const cached = await client.query<ResultRow>(`SELECT response_json,reservation_id,provider_request_id,
        actual_cost_micro_jpy::text,usage_metadata FROM orihime_job_provider_results
        WHERE job_id=$1::uuid AND request_hash=$2 AND occurrence=$3`, [scope.jobId, key.requestHash, key.occurrence]);
      const row = cached.rows[0];
      if (row !== undefined) {
        if (row.reservation_id === null) throw new ConflictError('Orihime replay reservation is unavailable');
        return { result: { response: { body: row.response_json, requestId: row.provider_request_id },
          reservationId: row.reservation_id, settlement: { actualCostMicroJpy: BigInt(row.actual_cost_micro_jpy),
            usage: row.usage_metadata, requestId: row.provider_request_id } }, maximumAttempt: 0, uncertain: false };
      }
      const attempts = await client.query<{ maximum_attempt: number; uncertain: boolean }>(`SELECT
        COALESCE(MAX(r.attempt),0)::int AS maximum_attempt,
        COALESCE(BOOL_OR(r.status <> 'released'),false) AS uncertain
        FROM orihime_budget_reservations r JOIN orihime_budget_accounts a ON a.id=r.account_id
        WHERE r.run_id=$1::uuid AND r.call_id=$2
          AND (($3::uuid IS NULL AND a.user_id=$4::uuid AND a.organization_id IS NULL)
            OR ($3::uuid IS NOT NULL AND a.organization_id=$3::uuid AND a.user_id IS NULL))`,
      [scope.runId, key.callId, scope.organizationId, scope.actorUserId]);
      return { result: null, maximumAttempt: attempts.rows[0]?.maximum_attempt ?? 0, uncertain: attempts.rows[0]?.uncertain ?? false };
    });
  }

  public async save(scope: OrihimeJobProviderScope, input: OrihimeJobProviderResultKey & SavedOrihimeJobProviderResult): Promise<void> {
    validateKey(input);
    const body = input.response.body;
    if (typeof body !== 'object' || body === null || Array.isArray(body)
      || Buffer.byteLength(JSON.stringify(body), 'utf8') > 2 * 1024 * 1024) {
      throw new ValidationError('Orihime replay response is invalid');
    }
    await this.database.transaction(async (client) => {
      await requireJobScope(client, scope);
      const reservation = await client.query<{ id: string }>(`SELECT r.id FROM orihime_budget_reservations r
        JOIN orihime_budget_accounts a ON a.id=r.account_id WHERE r.id=$1::uuid AND r.run_id=$2::uuid AND r.call_id=$3
          AND (($4::uuid IS NULL AND a.user_id=$5::uuid AND a.organization_id IS NULL)
            OR ($4::uuid IS NOT NULL AND a.organization_id=$4::uuid AND a.user_id IS NULL))`,
      [input.reservationId, scope.runId, input.callId, scope.organizationId, scope.actorUserId]);
      if (reservation.rows.length !== 1) throw new NotFoundError('Orihime replay reservation is unavailable');
      await client.query(`INSERT INTO orihime_job_provider_results
        (job_id,request_hash,occurrence,response_json,reservation_id,provider_request_id,actual_cost_micro_jpy,usage_metadata)
        VALUES($1::uuid,$2,$3,$4::jsonb,$5::uuid,$6,$7::bigint,$8::jsonb)
        ON CONFLICT(job_id,request_hash,occurrence) DO NOTHING`,
      [scope.jobId, input.requestHash, input.occurrence, JSON.stringify(body), input.reservationId,
        input.response.requestId, input.settlement.actualCostMicroJpy.toString(), JSON.stringify(input.settlement.usage)]);
      const saved = await client.query<ResultRow>(`SELECT response_json,reservation_id,provider_request_id,
        actual_cost_micro_jpy::text,usage_metadata FROM orihime_job_provider_results
        WHERE job_id=$1::uuid AND request_hash=$2 AND occurrence=$3`, [scope.jobId, input.requestHash, input.occurrence]);
      const row = saved.rows[0];
      if (row === undefined || row.reservation_id !== input.reservationId || row.provider_request_id !== input.response.requestId
        || BigInt(row.actual_cost_micro_jpy) !== input.settlement.actualCostMicroJpy
        || canonicalJson(row.response_json) !== canonicalJson(body) || canonicalJson(row.usage_metadata) !== canonicalJson(input.settlement.usage)) {
        throw new ConflictError('Orihime provider replay already contains a different result');
      }
    });
  }
}

function validateKey(key: OrihimeJobProviderResultKey): void {
  if (!/^[a-f0-9]{64}$/u.test(key.requestHash) || !Number.isSafeInteger(key.occurrence) || key.occurrence < 1
    || key.callId.length < 1 || key.callId.length > 200) throw new ValidationError('Orihime provider replay key is invalid');
}

async function requireJobScope(client: DatabaseClient, scope: OrihimeJobProviderScope): Promise<void> {
  const found = await client.query<{ id: string }>(`SELECT job.id FROM generation_jobs job
    JOIN agent_step_generation_jobs link ON link.job_id=job.id
    JOIN agent_run_steps step ON step.id=link.step_id
    JOIN agent_runs run ON run.id=step.run_id
    JOIN agent_chat_messages message ON message.id=run.request_message_id
    WHERE job.id=$1::uuid AND run.id=$2::uuid AND run.actor_user_id=$3::uuid
      AND run.organization_id IS NOT DISTINCT FROM $4::uuid AND job.user_id=$3::uuid
      AND job.organization_id IS NOT DISTINCT FROM $4::uuid AND message.context->>'origin'='orihime_v2'
      AND job.job_type IN ('episode_page_skeleton','episode_story_autofill')`,
  [scope.jobId, scope.runId, scope.actorUserId, scope.organizationId]);
  if (found.rows.length !== 1) throw new NotFoundError('Orihime replay job is unavailable');
}
