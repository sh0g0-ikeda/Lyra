import type { QueryResultRow } from 'pg';
import { canonicalJson } from '../domain/agent/AgentPolicy.js';
import { ConflictError, NotFoundError, ValidationError } from '../domain/errors/index.js';
import type { DatabaseClient, TransactionRunner } from '../lib/db.js';
import type { OpenAIMeteredResponse } from '../infrastructure/openai/OpenAIMetering.js';
import type { OrihimeProviderSettlement } from '../infrastructure/openai/OrihimeOpenAIMeter.js';

export interface OrihimeStepProviderScope {
  actorUserId: string;
  organizationId: string | null;
  runId: string;
  stepId: string;
  leaseToken: string;
}
export interface SavedOrihimeStepProviderResult {
  response: OpenAIMeteredResponse;
  reservationId: string;
  settlement: OrihimeProviderSettlement;
}
export interface OrihimeStepProviderResultKey { requestHash: string; occurrence: number; callId: string }
export interface OrihimeStepProviderResultStore {
  canResume(scope: OrihimeStepProviderScope): Promise<boolean>;
  find(scope: OrihimeStepProviderScope, key: OrihimeStepProviderResultKey): Promise<{
    result: SavedOrihimeStepProviderResult | null; maximumAttempt: number; uncertain: boolean;
  }>;
  save(scope: OrihimeStepProviderScope, input: OrihimeStepProviderResultKey & SavedOrihimeStepProviderResult): Promise<void>;
}
interface ResultRow extends QueryResultRow {
  response_json: unknown;
  reservation_id: string | null;
  provider_request_id: string | null;
  actual_cost_micro_jpy: string;
  usage_metadata: Record<string, unknown>;
}

/** Synchronous tool responses belong to a real agent step, never a fabricated
 * generation job. Capture is allowed after lease loss to retain incurred cost. */
export class PostgresOrihimeStepProviderResultRepository implements OrihimeStepProviderResultStore {
  public constructor(private readonly database: DatabaseClient & TransactionRunner) {}

  public async canResume(scope: OrihimeStepProviderScope): Promise<boolean> {
    return this.database.transaction(async (client) => {
      await requireStepScope(client, scope);
      return !await hasUnknownAttempt(client, scope);
    });
  }

  public async find(scope: OrihimeStepProviderScope, key: OrihimeStepProviderResultKey): ReturnType<OrihimeStepProviderResultStore['find']> {
    validateKey(scope, key);
    return this.database.transaction(async (client) => {
      await requireStepScope(client, scope);
      const cached = await client.query<ResultRow>(`SELECT response_json,reservation_id,provider_request_id,
        actual_cost_micro_jpy::text,usage_metadata FROM orihime_step_provider_results
        WHERE step_id=$1::uuid AND request_hash=$2 AND occurrence=$3`, [scope.stepId, key.requestHash, key.occurrence]);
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
      return { result: null, maximumAttempt: attempts.rows[0]?.maximum_attempt ?? 0, uncertain: await hasUnknownAttempt(client, scope) };
    });
  }

  public async save(scope: OrihimeStepProviderScope, input: OrihimeStepProviderResultKey & SavedOrihimeStepProviderResult): Promise<void> {
    validateKey(scope, input);
    const body = input.response.body;
    if (typeof body !== 'object' || body === null || Array.isArray(body)
      || Buffer.byteLength(JSON.stringify(body), 'utf8') > 2 * 1024 * 1024) {
      throw new ValidationError('Orihime replay response is invalid');
    }
    await this.database.transaction(async (client) => {
      await requireStepScope(client, scope);
      const reservation = await client.query<{ id: string }>(`SELECT r.id FROM orihime_budget_reservations r
        JOIN orihime_budget_accounts a ON a.id=r.account_id WHERE r.id=$1::uuid AND r.run_id=$2::uuid AND r.call_id=$3
          AND (($4::uuid IS NULL AND a.user_id=$5::uuid AND a.organization_id IS NULL)
            OR ($4::uuid IS NOT NULL AND a.organization_id=$4::uuid AND a.user_id IS NULL))`,
      [input.reservationId, scope.runId, input.callId, scope.organizationId, scope.actorUserId]);
      if (reservation.rows.length !== 1) throw new NotFoundError('Orihime replay reservation is unavailable');
      await client.query(`INSERT INTO orihime_step_provider_results
        (step_id,request_hash,occurrence,response_json,reservation_id,provider_request_id,actual_cost_micro_jpy,usage_metadata)
        VALUES($1::uuid,$2,$3,$4::jsonb,$5::uuid,$6,$7::bigint,$8::jsonb)
        ON CONFLICT(step_id,request_hash,occurrence) DO NOTHING`,
      [scope.stepId, input.requestHash, input.occurrence, JSON.stringify(body), input.reservationId,
        input.response.requestId, input.settlement.actualCostMicroJpy.toString(), JSON.stringify(input.settlement.usage)]);
      const saved = await client.query<ResultRow>(`SELECT response_json,reservation_id,provider_request_id,
        actual_cost_micro_jpy::text,usage_metadata FROM orihime_step_provider_results
        WHERE step_id=$1::uuid AND request_hash=$2 AND occurrence=$3`, [scope.stepId, input.requestHash, input.occurrence]);
      const row = saved.rows[0];
      if (row === undefined || row.reservation_id !== input.reservationId || row.provider_request_id !== input.response.requestId
        || BigInt(row.actual_cost_micro_jpy) !== input.settlement.actualCostMicroJpy
        || canonicalJson(row.response_json) !== canonicalJson(body) || canonicalJson(row.usage_metadata) !== canonicalJson(input.settlement.usage)) {
        throw new ConflictError('Orihime provider replay already contains a different result');
      }
    });
  }
}

function validateKey(scope: OrihimeStepProviderScope, key: OrihimeStepProviderResultKey): void {
  if (!/^[a-f0-9]{64}$/u.test(key.requestHash) || !Number.isSafeInteger(key.occurrence) || key.occurrence < 1 || key.occurrence > 100
    || key.callId !== 'step:' + scope.stepId + ':' + key.requestHash + ':' + key.occurrence || key.callId.length > 200) throw new ValidationError('Orihime provider replay key is invalid');
}

async function requireStepScope(client: DatabaseClient, scope: OrihimeStepProviderScope): Promise<void> {
  const found = await client.query<{ id: string }>(`SELECT step.id FROM agent_run_steps step
    JOIN agent_runs run ON run.id=step.run_id
    JOIN agent_chat_messages message ON message.id=run.request_message_id
    JOIN agent_proposal_items item ON item.id=step.proposal_item_id
    WHERE step.id=$1::uuid AND run.id=$2::uuid AND run.actor_user_id=$3::uuid
      AND run.organization_id IS NOT DISTINCT FROM $4::uuid AND message.context->>'origin'='orihime_v2'
      AND (
        COALESCE(item.command->'approved_command'->>'operation', item.command->>'operation')
          IN ('autofill_episode_characters','autofill_page_from_scenes')
        OR (
          COALESCE(item.command->'approved_command'->>'operation', item.command->>'operation')='execute_work_action'
          AND COALESCE(item.command->'approved_command'->'payload'->>'action', item.command->'payload'->>'action')
            IN ('suggest_episode_characters','estimate_episode_pages','improve_episode_draft','consult_story')
        )
      )`,
  [scope.stepId, scope.runId, scope.actorUserId, scope.organizationId]);
  if (found.rows.length !== 1) throw new NotFoundError('Orihime replay step is unavailable');
}

async function hasUnknownAttempt(client: DatabaseClient, scope: OrihimeStepProviderScope): Promise<boolean> {
  const result = await client.query<{ uncertain: boolean }>(`SELECT EXISTS (
    SELECT 1 FROM orihime_budget_reservations reservation
    JOIN orihime_budget_accounts account ON account.id=reservation.account_id
    LEFT JOIN orihime_step_provider_results saved ON saved.reservation_id=reservation.id AND saved.step_id=$1::uuid
    WHERE reservation.run_id=$2::uuid AND reservation.call_id LIKE $3
      AND reservation.status <> 'released' AND saved.reservation_id IS NULL
      AND (($4::uuid IS NULL AND account.user_id=$5::uuid AND account.organization_id IS NULL)
        OR ($4::uuid IS NOT NULL AND account.organization_id=$4::uuid AND account.user_id IS NULL))
  ) AS uncertain`, [scope.stepId, scope.runId, 'step:' + scope.stepId + ':%', scope.organizationId, scope.actorUserId]);
  return result.rows[0]?.uncertain !== false;
}
