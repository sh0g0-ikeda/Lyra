import { randomUUID } from 'node:crypto';
import type { QueryResultRow } from 'pg';
import { AGENT_MAX_ATTACHMENTS, AGENT_MAX_MESSAGE_LENGTH } from '../../packages/api-contract/src/workAgent.js';
import { canonicalHash, canonicalJson, validateCommandDependencies } from '../domain/agent/AgentPolicy.js';
import { ConflictError, NotFoundError, ValidationError } from '../domain/errors/index.js';
import type { DatabaseClient, TransactionRunner } from '../lib/db.js';
import type {
  AgentActorScope,
  AgentApprovedWorkDeletionCompletionInput,
  AgentChangeItemInput,
  AgentChangeItemRecord,
  AgentChatRecord,
  AgentMessageReceipt,
  AgentMessageRecord,
  AgentProposalItemRecord,
  AgentProposalRecord,
  AgentRepositoryPort,
  AgentRepositoryTransactionPort,
  AgentRunClaim,
  AgentWorkerFailureResult,
  AgentRunRecord,
  AgentStepRecord,
  AgentStepJobRecord,
  AgentTransitionInput,
  AgentUndoPreviewRecord,
} from '../services/agent/AgentRepository.js';
import { toAgentProposalDigestPayload } from '../services/agent/AgentRepository.js';
import { parseStoredAgentChoiceCard, type AgentChoiceDecisionInput } from '../services/agent/AgentChoiceService.js';

interface ChatRow extends QueryResultRow {
  id: string; work_id: string; chapter_id: string | null; episode_id: string | null;
  scope_type: 'work' | 'chapter' | 'episode'; max_self_regenerations: number; settings_version: number;
  created_at: Date; updated_at: Date;
  retired_at: Date | null;
}
interface MessageRow extends QueryResultRow {
  id: string; chat_id: string; sequence: number; role: 'user' | 'assistant' | 'system';
  actor_user_id: string | null; run_id: string | null; text: string; attachment_ids: string[]; created_at: Date;
  request_hash?: string | null;
  context: unknown;
}
interface RunRow extends QueryResultRow {
  id: string; chat_id: string; request_message_id: string; actor_user_id: string; organization_id: string | null;
  status: AgentRunRecord['status']; wait_reason: AgentRunRecord['waitReason']; state_version: number;
  processing_token: string | null; lease_expires_at: Date | null; cancel_requested_at: Date | null;
  cancel_requested_by: string | null; partial_info: unknown; error_code: string | null;
  created_at: Date; updated_at: Date; completed_at: Date | null;
}
interface ProposalRow extends QueryResultRow {
  id: string; run_id: string; version: number; digest: string; status: AgentProposalRecord['status'];
  summary: string; impact: string; outside_scope: boolean; amount_credits: number;
  created_at: Date; expires_at: Date;
}
interface ProposalItemRow extends QueryResultRow {
  id: string; proposal_id: string; ordinal: number; operation: AgentProposalItemRecord['operation'];
  target_type: AgentProposalItemRecord['targetType']; target_id: string; base_revision: string;
  label: string; before_summary: string; after_summary: string; amount_credits: number;
  depends_on: string[]; command: unknown;
}
interface StepRow extends QueryResultRow {
  id: string; run_id: string; proposal_item_id: string; ordinal: number; label: string;
  operation: AgentStepRecord['operation']; target_type: AgentStepRecord['targetType']; target_id: string;
  idempotency_key: string; status: AgentStepRecord['status']; before_revision: string | null;
  after_revision: string | null; result: unknown; error_code: string | null;
}
interface ChangeRow extends QueryResultRow {
  id: string; step_id: string; ordinal: number; label: string; resource_type: AgentChangeItemRecord['resourceType'];
  resource_id: string; before_revision: string | null; after_revision: string;
  before_fingerprint: string | null; after_fingerprint: string; before_snapshot: unknown;
  after_snapshot: unknown; inverse_command: unknown; depends_on: string[];
  undo_status: AgentChangeItemRecord['undoStatus']; undo_reason: string | null;
}
interface UndoRow extends QueryResultRow {
  id: string; run_id: string; actor_user_id: string; digest: string; status: AgentUndoPreviewRecord['status'];
  selected_change_ids: string[]; metadata: unknown; expires_at: Date; created_at: Date; confirmed_at: Date | null;
  confirm_idempotency_key?: string | null;
}

const TERMINAL_RUN_STATUSES = ['completed', 'partially_completed', 'failed', 'cancelled'] as const;
const DIGEST_PATTERN = /^[0-9a-f]{64}$/u;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const MAX_LEASE_MS = 15 * 60 * 1000;

export class PostgresAgentRepository implements AgentRepositoryPort {
  public constructor(private readonly database: DatabaseClient & TransactionRunner) {}

  public async transaction<T>(
    work: (repository: AgentRepositoryTransactionPort, client: DatabaseClient) => Promise<T>,
  ): Promise<T> {
    return this.database.transaction((client) => work(new TransactionBoundAgentRepository(client), client));
  }

  public async resolveChat(input: AgentActorScope & {
    scope: AgentChatRecord['scope'];
    createIfMissing?: boolean;
  }): Promise<AgentChatRecord> {
    assertUuid(input.actorUserId, 'actor user ID');
    assertUuid(input.scope.id, 'agent scope ID');
    return this.database.transaction(async (client) => {
      const target = await findAuthorizedTarget(client, input, true);
      if (target === null) throw new NotFoundError('Agent chat target not found');
      if (input.createIfMissing !== false) {
        await client.query(
          `INSERT INTO agent_chats(work_id,chapter_id,episode_id,scope_type,created_by_user_id)
           VALUES($1::uuid,$2::uuid,$3::uuid,$4,$5::uuid)
           ON CONFLICT (work_id,chapter_id,episode_id) WHERE retired_at IS NULL DO NOTHING`,
          [target.workId, target.chapterId, target.episodeId, input.scope.type, input.actorUserId],
        );
      }
      const result = await client.query<ChatRow>(
        `SELECT * FROM agent_chats
         WHERE work_id=$1::uuid AND chapter_id IS NOT DISTINCT FROM $2::uuid
            AND episode_id IS NOT DISTINCT FROM $3::uuid AND retired_at IS NULL`,
        [target.workId, target.chapterId, target.episodeId],
      );
      const row = result.rows[0];
      if (row === undefined) {
        if (input.createIfMissing === false) throw new NotFoundError('Agent chat not found');
        throw new ConflictError('Agent chat could not be resolved');
      }
      return mapChat(row);
    });
  }

  public async resetEpisodeChat(input: AgentActorScope & { chatId: string; idempotencyKey: string }): Promise<AgentChatRecord> {
    assertUuid(input.chatId, 'Agent chat ID');
    assertUuid(input.idempotencyKey, 'Agent chat reset idempotency key');
    return this.database.transaction(async (client) => {
      // Authorization deliberately precedes receipt lookup so a valid key never
      // reveals another actor's retired conversation or replacement chat.
      const chat = await findAuthorizedChatForReset(client, input);
      if (chat === null || chat.scope_type !== 'episode') throw new NotFoundError('Agent chat not found');
      if (chat.retired_at !== null) {
        const replay = await client.query<ChatRow>(`SELECT replacement.* FROM agent_chat_resets receipt
          JOIN agent_chats replacement ON replacement.id=receipt.new_chat_id AND replacement.retired_at IS NULL
          WHERE receipt.old_chat_id=$1::uuid AND receipt.actor_user_id=$2::uuid
            AND receipt.organization_id IS NOT DISTINCT FROM $3::uuid AND receipt.idempotency_key=$4::uuid`,
        [input.chatId, input.actorUserId, input.organizationId, input.idempotencyKey]);
        const row = replay.rows[0];
        if (row === undefined) throw new NotFoundError('Agent chat not found');
        return mapChat(row);
      }
      const reused = await client.query(`SELECT 1 FROM agent_chat_resets WHERE actor_user_id=$1::uuid
        AND organization_id IS NOT DISTINCT FROM $2::uuid AND idempotency_key=$3::uuid`,
      [input.actorUserId, input.organizationId, input.idempotencyKey]);
      if ((reused.rowCount ?? 0) > 0) throw new ConflictError('Agent chat reset idempotency key was reused');
      const busy = await client.query<{ busy: boolean }>(`SELECT (
        EXISTS(SELECT 1 FROM agent_runs run WHERE run.chat_id=$1::uuid
          AND run.status NOT IN ('completed','partially_completed','failed','cancelled'))
        OR EXISTS(SELECT 1 FROM orihime_budget_reservations reservation JOIN agent_runs run ON run.id=reservation.run_id
          WHERE run.chat_id=$1::uuid AND reservation.status IN ('reserved','held'))
        OR EXISTS(SELECT 1 FROM agent_image_artifacts artifact JOIN generation_jobs job ON job.id=artifact.generation_job_id
          WHERE artifact.chat_id=$1::uuid AND job.status IN ('queued','processing'))
        OR EXISTS(SELECT 1 FROM agent_run_steps step JOIN agent_runs run ON run.id=step.run_id
          JOIN agent_step_generation_jobs link ON link.step_id=step.id JOIN generation_jobs job ON job.id=link.job_id
          WHERE run.chat_id=$1::uuid AND job.status IN ('queued','processing'))
        OR EXISTS(SELECT 1 FROM agent_generation_quote_receipts receipt
          JOIN agent_generation_dispatches dispatch ON dispatch.quote_id=receipt.quote_id
          WHERE receipt.chat_id=$1::uuid AND dispatch.status IN ('pending','dispatching'))
        OR EXISTS(SELECT 1 FROM agent_run_steps step JOIN agent_runs run ON run.id=step.run_id
          JOIN episode_export_jobs job ON job.id::text=step.result->>'job_id'
          WHERE run.chat_id=$1::uuid AND job.status IN ('queued','processing'))
        OR EXISTS(SELECT 1 FROM agent_image_artifacts artifact
          WHERE artifact.chat_id=$1::uuid AND artifact.kind='reference' AND artifact.upload_state='pending')
        OR EXISTS(SELECT 1 FROM agent_image_artifacts artifact
          JOIN work_storage_operations operation ON operation.id=artifact.id AND operation.work_id=artifact.work_id
          WHERE artifact.chat_id=$1::uuid AND operation.status IN ('executing','unresolved'))
        OR EXISTS(SELECT 1 FROM agent_notification_outbox outbox
          JOIN agent_notification_deliveries delivery ON delivery.outbox_id=outbox.id
          WHERE outbox.chat_id=$1::uuid AND delivery.status='processing')
      ) AS busy`, [input.chatId]);
      if (busy.rows[0]?.busy !== false) {
        throw new ConflictError('処理を停止し、完了してから会話をリセットしてください。');
      }
      await client.query(`UPDATE agent_chats SET retired_at=NOW(),retired_by_user_id=$2::uuid,updated_at=NOW()
        WHERE id=$1::uuid AND retired_at IS NULL`, [chat.id, input.actorUserId]);
      const created = await client.query<ChatRow>(`INSERT INTO agent_chats(
          work_id,chapter_id,episode_id,scope_type,created_by_user_id,max_self_regenerations,settings_version)
        VALUES($1::uuid,$2::uuid,$3::uuid,'episode',$4::uuid,$5,$6) RETURNING *`,
      [chat.work_id, chat.chapter_id, chat.episode_id, input.actorUserId, chat.max_self_regenerations, chat.settings_version]);
      const replacement = created.rows[0];
      if (replacement === undefined) throw new ConflictError('Agent chat replacement could not be created');
      await client.query(`INSERT INTO agent_chat_resets(old_chat_id,new_chat_id,actor_user_id,organization_id,idempotency_key)
        VALUES($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid)`,
      [chat.id, replacement.id, input.actorUserId, input.organizationId, input.idempotencyKey]);
      await client.query(`UPDATE agent_notification_deliveries delivery SET status='cancelled',lease_token=NULL,locked_at=NULL,
          error_code='chat_retired',updated_at=NOW()
        FROM agent_notification_outbox outbox WHERE outbox.id=delivery.outbox_id AND outbox.chat_id=$1::uuid
          AND delivery.status IN ('pending','processing')`, [chat.id]);
      return mapChat(replacement);
    });
  }

  public async findChat(input: AgentActorScope & { chatId: string }): Promise<AgentChatRecord | null> {
    return mapNullableChat(await findAuthorizedChat(this.database, input, false));
  }

  public async findRun(input: AgentActorScope & { runId: string }): Promise<AgentRunRecord | null> {
    const result = await findAuthorizedRun(this.database, input, false);
    return result === null ? null : mapRun(result);
  }

  public async findRequestContext(input: AgentActorScope & { runId: string }): Promise<{
    chat: AgentChatRecord; run: AgentRunRecord; request: AgentMessageRecord; choiceFollowUps: AgentMessageRecord[];
  } | null> {
    return this.database.transaction(async (client) => {
      const run = await findAuthorizedRun(client, input, false);
      if (run === null) return null;
      const chat = await findAuthorizedChat(client, { ...input, chatId: run.chat_id }, false);
      const message = await client.query<MessageRow>(
        'SELECT * FROM agent_chat_messages WHERE id=$1::uuid AND chat_id=$2::uuid',
        [run.request_message_id, run.chat_id],
      );
      const choiceFollowUps = await client.query<MessageRow>(`SELECT * FROM agent_chat_messages
        WHERE chat_id=$1::uuid AND run_id=$2::uuid AND role='user'
          AND id<>$3::uuid AND context->>'origin'='orihime_choice'
          AND context ? 'choice_id' AND context ? 'value'
        ORDER BY sequence ASC`, [run.chat_id, run.id, run.request_message_id]);
      return chat === null || message.rows[0] === undefined
        ? null
        : { chat: mapChat(chat), run: mapRun(run), request: mapMessage(message.rows[0]),
          choiceFollowUps: choiceFollowUps.rows.map(mapMessage) };
    });
  }

  public async listMessages(input: AgentActorScope & {
    chatId: string; beforeSequence?: number; limit: number;
  }): Promise<AgentMessageRecord[]> {
    assertLimit(input.limit, 100);
    const result = await this.database.query<MessageRow>(
      `SELECT page.* FROM (
         SELECT messages.* FROM agent_chat_messages messages
         INNER JOIN agent_chats chats ON chats.id=messages.chat_id
         ${authorizedWorkJoins('chats')}
         WHERE chats.id=$1::uuid AND ${authorizedWorkPredicate(2, 3)}
           AND ($4::integer IS NULL OR messages.sequence<$4::integer)
         ORDER BY messages.sequence DESC LIMIT $5
       ) page ORDER BY page.sequence ASC`,
      [input.chatId, input.actorUserId, input.organizationId, input.beforeSequence ?? null, input.limit],
    );
    return result.rows.map(mapMessage);
  }

  public async listRuns(input: AgentActorScope & { chatId: string; limit: number }): Promise<AgentRunRecord[]> {
    assertLimit(input.limit, 100);
    const result = await this.database.query<RunRow>(
      `SELECT runs.* FROM agent_runs runs INNER JOIN agent_chats chats ON chats.id=runs.chat_id
       ${authorizedWorkJoins('chats')}
       WHERE chats.id=$1::uuid AND ${authorizedWorkPredicate(2, 3)}
       ORDER BY runs.created_at DESC,runs.id DESC LIMIT $4`,
      [input.chatId, input.actorUserId, input.organizationId, input.limit],
    );
    return result.rows.map(mapRun);
  }

  public async findLatestProposal(input: AgentActorScope & { runId: string }): Promise<AgentProposalRecord | null> {
    return this.database.transaction(async (client) => {
      if (await findAuthorizedRun(client, input, false) === null) return null;
      const result = await client.query<ProposalRow>(
        'SELECT * FROM agent_proposals WHERE run_id=$1::uuid ORDER BY version DESC LIMIT 1', [input.runId],
      );
      return result.rows[0] === undefined ? null : loadProposal(client, result.rows[0]);
    });
  }

  public async listSteps(input: AgentActorScope & { runId: string }): Promise<AgentStepRecord[]> {
    const result = await this.database.query<StepRow>(
      `SELECT steps.*, CASE
         WHEN COALESCE(item.command->'approved_command',item.command)->>'operation'='execute_work_action'
           AND COALESCE(item.command->'approved_command',item.command)->'payload'->>'action'='confirm_page'
         THEN 'ページを確定' ELSE steps.label END AS label
       FROM agent_run_steps steps INNER JOIN agent_proposal_items item ON item.id=steps.proposal_item_id
       INNER JOIN agent_runs runs ON runs.id=steps.run_id
       INNER JOIN agent_chats chats ON chats.id=runs.chat_id ${authorizedWorkJoins('chats')}
       WHERE runs.id=$1::uuid AND ${authorizedWorkPredicate(2, 3)} ORDER BY steps.ordinal`,
      [input.runId, input.actorUserId, input.organizationId],
    );
    return result.rows.map(mapStep);
  }

  public async findProposal(input: AgentActorScope & { proposalId: string }): Promise<AgentProposalRecord | null> {
    const result = await this.database.query<ProposalRow>('SELECT * FROM agent_proposals WHERE id=$1::uuid', [input.proposalId]);
    const row = result.rows[0];
    if (row === undefined || await this.findRun({ ...input, runId: row.run_id }) === null) return null;
    return loadProposal(this.database, row);
  }

  public async listStepJobs(input: AgentActorScope & { runId: string }): Promise<AgentStepJobRecord[]> {
    if (await this.findRun(input) === null) throw new NotFoundError('Agent run not found');
    const result = await this.database.query<{ step_id: string; job_id: string; job_kind: 'generation' | 'episode_export'; status: AgentStepJobRecord['status']; attempt_number: number; purpose: AgentStepJobRecord['purpose'] }>(
      `SELECT links.step_id,links.job_id,jobs.status,links.attempt_number,links.purpose,'generation' AS job_kind,steps.ordinal
       FROM agent_step_generation_jobs links
       JOIN agent_run_steps steps ON steps.id=links.step_id JOIN generation_jobs jobs ON jobs.id=links.job_id
       WHERE steps.run_id=$1::uuid
       UNION ALL
       SELECT steps.id,jobs.id,CASE WHEN jobs.status='canceled' THEN 'cancelled' ELSE jobs.status END,
         0,'initial','episode_export',steps.ordinal
       FROM agent_run_steps steps JOIN agent_runs runs ON runs.id=steps.run_id
       JOIN episode_export_jobs jobs ON jobs.id::text=steps.result->>'job_id'
         AND jobs.idempotency_key=steps.id::text AND jobs.user_id=runs.actor_user_id
         AND jobs.organization_id IS NOT DISTINCT FROM runs.organization_id AND jobs.episode_id=steps.target_id
       WHERE steps.run_id=$1::uuid AND steps.result->>'workflow'='export_episode'
       ORDER BY ordinal,attempt_number`, [input.runId]);
    return result.rows.map((row) => ({ stepId: row.step_id, jobId: row.job_id, status: row.status,
      attemptNumber: row.attempt_number, purpose: row.purpose,
      ...(row.job_kind === 'episode_export' ? { jobKind: 'episode_export' as const } : {}) }));
  }

  public async listProposals(input: AgentActorScope & { runId: string }): Promise<AgentProposalRecord[]> {
    if (await this.findRun(input) === null) throw new NotFoundError('Agent run not found');
    const result = await this.database.query<ProposalRow>('SELECT * FROM agent_proposals WHERE run_id=$1::uuid ORDER BY version ASC', [input.runId]);
    return Promise.all(result.rows.map((row) => loadProposal(this.database, row)));
  }

  public async findProposalForItem(input: AgentActorScope & { proposalItemId: string }): Promise<AgentProposalRecord | null> {
    const result = await this.database.query<{ proposal_id: string }>('SELECT proposal_id FROM agent_proposal_items WHERE id=$1::uuid', [input.proposalItemId]);
    const id = result.rows[0]?.proposal_id;
    return id === undefined ? null : this.findProposal({ ...input, proposalId: id });
  }

  public async listChanges(input: AgentActorScope & { runId: string }): Promise<AgentChangeItemRecord[]> {
    const result = await this.database.query<ChangeRow>(
      `SELECT changes.* FROM agent_change_items changes
       INNER JOIN agent_run_steps steps ON steps.id=changes.step_id
       INNER JOIN agent_runs runs ON runs.id=steps.run_id
       INNER JOIN agent_chats chats ON chats.id=runs.chat_id ${authorizedWorkJoins('chats')}
       WHERE runs.id=$1::uuid AND ${authorizedWorkPredicate(2, 3)}
       ORDER BY steps.ordinal,changes.ordinal`,
      [input.runId, input.actorUserId, input.organizationId],
    );
    return result.rows.map(mapChange);
  }

  public async readUndoPreview(input: AgentActorScope & { undoId: string }): Promise<AgentUndoPreviewRecord | null> {
    const result = await this.database.query<UndoRow & RunRow>(
      `SELECT previews.* FROM agent_undo_previews previews
       INNER JOIN agent_runs runs ON runs.id=previews.run_id
       INNER JOIN agent_chats chats ON chats.id=runs.chat_id
       ${authorizedWorkJoins('chats')}
       WHERE previews.id=$1::uuid AND ${authorizedWorkPredicate(2, 3)}`,
      [input.undoId, input.actorUserId, input.organizationId],
    );
    return result.rows[0] === undefined ? null : mapUndo(result.rows[0]);
  }

  public async enqueueUserMessage(
    input: AgentActorScope & {
      chatId: string; clientRequestId: string; text: string; attachmentIds: string[]; context?: Record<string, string>; rejectWhileBusy?: boolean; budgetPolicyVersion?: 1 | 2;
    },
    authorizeAttachments?: (client: DatabaseClient, attachmentIds: readonly string[]) => Promise<void>,
  ): Promise<AgentMessageReceipt> {
    validateMessageInput(input);
    if (input.budgetPolicyVersion === 2 && input.context?.origin !== 'orihime_v2') {
      throw new ValidationError('OrihimeAI pricing requires an authenticated agent request');
    }
    const newBudgetPolicy = input.budgetPolicyVersion === 2;
    const requestHash = canonicalHash({ text: input.text, attachment_ids: input.attachmentIds, context: input.context ?? {},
      ...(newBudgetPolicy ? { budget_policy_version: 2 } : {}) });
    return this.database.transaction(async (client) => {
      const chat = await findAuthorizedChat(client, input, true);
      if (chat === null) throw new NotFoundError('Agent chat not found');
      const existing = await client.query<MessageRow>(
        `SELECT * FROM agent_chat_messages
         WHERE chat_id=$1::uuid AND actor_user_id=$2::uuid AND client_request_id=$3::uuid`,
        [input.chatId, input.actorUserId, input.clientRequestId],
      );
      if (existing.rows[0] !== undefined) {
        if (existing.rows[0].request_hash !== requestHash) throw new ConflictError('Agent message idempotency key was reused');
        const run = await client.query<RunRow>('SELECT * FROM agent_runs WHERE request_message_id=$1::uuid', [existing.rows[0].id]);
        if (run.rows[0] === undefined) throw new ConflictError('Agent message receipt is incomplete');
        return { message: mapMessage(existing.rows[0]), run: mapRun(run.rows[0]), replayed: true };
      }
      if (input.rejectWhileBusy === true && input.context?.origin === 'orihime_v2') {
        await settleInterruptibleOrihimeImageWait(client, input.chatId);
      }
      const busy = await client.query(`SELECT 1 FROM agent_runs runs
        INNER JOIN agent_chat_messages requests ON requests.id=runs.request_message_id
        WHERE runs.chat_id=$1::uuid
          AND runs.status IN ('queued','running','waiting_user','waiting_job','cancel_requested')
          AND ($2::boolean OR requests.context->>'origin'='orihime_v2')
        LIMIT 1`, [input.chatId, input.rejectWhileBusy === true]);
      if (busy.rows.length > 0) throw new ConflictError('Orihime is already working in this conversation; stop the active request first');
      await authorizeAttachments?.(client, input.attachmentIds);
      const sequence = await client.query<{ latest_sequence: number }>(
        'UPDATE agent_chats SET latest_sequence=latest_sequence+1,updated_at=NOW() WHERE id=$1::uuid RETURNING latest_sequence',
        [input.chatId],
      );
      const nextSequence = sequence.rows[0]?.latest_sequence;
      if (nextSequence === undefined) throw new NotFoundError('Agent chat not found');
      const messageId = randomUUID();
      const message = await client.query<MessageRow>(
        `INSERT INTO agent_chat_messages(
           id,chat_id,sequence,role,actor_user_id,text,attachment_ids,context,client_request_id,request_hash)
         VALUES($1::uuid,$2::uuid,$3,'user',$4::uuid,$5,$6::uuid[],$7::jsonb,$8::uuid,$9)
         RETURNING *`,
        [messageId, input.chatId, nextSequence, input.actorUserId, input.text, input.attachmentIds,
          canonicalJson(input.context ?? {}), input.clientRequestId, requestHash],
      );
      const run = await client.query<RunRow>(
        `INSERT INTO agent_runs(chat_id,request_message_id,actor_user_id,organization_id${newBudgetPolicy ? ',orihime_budget_policy_version' : ''})
         VALUES($1::uuid,$2::uuid,$3::uuid,$4::uuid${newBudgetPolicy ? ',2' : ''}) RETURNING *`,
        [input.chatId, messageId, input.actorUserId, input.organizationId],
      );
      await client.query('UPDATE agent_chat_messages SET run_id=$2::uuid WHERE id=$1::uuid', [messageId, run.rows[0]!.id]);
      return {
        message: mapMessage({ ...message.rows[0]!, run_id: run.rows[0]!.id }),
        run: mapRun(run.rows[0]!), replayed: false,
      };
    });
  }

  public async createChoiceCard(input: {
    claim: AgentRunClaim; prompt: string; serializedCard: string;
  }): Promise<AgentMessageRecord> {
    const card = parseStoredAgentChoiceCard(input.serializedCard);
    if (card.run_id !== input.claim.run.id || card.version !== input.claim.run.stateVersion) {
      throw new ConflictError('Agent choice card run is stale');
    }
    return this.database.transaction(async (client) => {
      const bound = new TransactionBoundAgentRepository(client);
      const message = await bound.appendAssistantMessage({ runId: input.claim.run.id,
        leaseToken: input.claim.leaseToken, text: input.prompt, attachmentIds: [],
        context: { choice_card: input.serializedCard } });
      const locked = await bound.lockRunForStep({ runId: input.claim.run.id, leaseToken: input.claim.leaseToken });
      if (locked === null) throw new ConflictError('Agent choice run lease is stale');
      if (await bound.transitionRun({ runId: locked.id, leaseToken: input.claim.leaseToken,
        expectedStateVersion: locked.stateVersion, status: 'waiting_user', waitReason: 'clarification',
        partialInfo: { choice_id: card.id } }) === null) throw new ConflictError('Agent choice run is stale');
      return message;
    });
  }

  public async decideChoice(input: AgentActorScope & AgentChoiceDecisionInput): Promise<{ run: AgentRunRecord; replayed: boolean }> {
    assertUuid(input.choiceId, 'Choice ID');
    assertUuid(input.idempotencyKey, 'Choice idempotency key');
    assertDigest(input.digest);
    if (input.replyText !== undefined && (input.replyText.trim().length === 0 || input.replyText.length > 2000)) {
      throw new ValidationError('相談への回答は1文字以上2000文字以内で入力してください');
    }
    return this.database.transaction(async (client) => {
      const located = await client.query<{ message_id: string; run_id: string; chat_id: string }>(`SELECT messages.id AS message_id,runs.id AS run_id,runs.chat_id
        FROM agent_chat_messages messages
        INNER JOIN agent_runs runs ON runs.id=messages.run_id
        INNER JOIN agent_chats chats ON chats.id=runs.chat_id
        ${authorizedWorkJoins('chats')}
        WHERE messages.role='assistant' AND messages.context ? 'choice_card'
          AND ((messages.context->>'choice_card')::jsonb->>'id')=$1
          AND runs.actor_user_id=$2::uuid AND runs.organization_id IS NOT DISTINCT FROM $3::uuid
          AND ${authorizedWorkPredicate(2, 3)}`, [input.choiceId, input.actorUserId, input.organizationId]);
      const locator = located.rows[0];
      if (locator === undefined
        || await findAuthorizedChat(client, { ...input, chatId: locator.chat_id }, true) === null) throw new NotFoundError('Agent choice not found');
      const runResult = await client.query<RunRow>(
        'SELECT * FROM agent_runs WHERE id=$1::uuid AND chat_id=$2::uuid FOR UPDATE', [locator.run_id, locator.chat_id]);
      const runRow = runResult.rows[0];
      if (runRow === undefined) throw new NotFoundError('Agent choice not found');
      if (runRow.actor_user_id !== input.actorUserId
        || (runRow.organization_id ?? null) !== input.organizationId) throw new NotFoundError('Agent choice not found');
      const messageResult = await client.query<MessageRow>(`SELECT * FROM agent_chat_messages
        WHERE id=$1::uuid AND run_id=$2::uuid AND role='assistant' AND context ? 'choice_card'
          AND ((context->>'choice_card')::jsonb->>'id')=$3
        FOR UPDATE`, [locator.message_id, runRow.id, input.choiceId]);
      const message = messageResult.rows[0];
      if (message === undefined) throw new NotFoundError('Agent choice not found');
      const messageContext = toRecord(message.context);
      const serialized = messageContext.choice_card;
      if (typeof serialized !== 'string') throw new ConflictError('Agent choice card is invalid');
      const card = parseStoredAgentChoiceCard(serialized);
      const priorRaw = messageContext.choice_decision;
      if (typeof priorRaw === 'string') {
        const prior = parseChoiceDecision(priorRaw);
        if (prior.idempotency_key !== input.idempotencyKey || prior.option_id !== input.optionId || prior.reply_text !== input.replyText
          || prior.digest !== input.digest || prior.version !== input.expectedVersion) {
          throw new ConflictError('Agent choice idempotency key was reused');
        }
        return { run: mapRun(runRow), replayed: true };
      }
      if (card.version !== input.expectedVersion || card.digest !== input.digest) throw new ConflictError('Agent choice is stale');
      if (new Date(card.expires_at).getTime() <= Date.now()) throw new ConflictError('Agent choice expired');
      const option = card.options.find((candidate) => candidate.id === input.optionId);
      if (input.replyText === undefined && option === undefined) throw new ValidationError('Agent choice option is invalid');
      if (runRow.status !== 'waiting_user' || runRow.wait_reason !== 'clarification'
        || runRow.cancel_requested_at !== null) throw new ConflictError('Agent choice is no longer available');
      const selection = input.replyText === undefined
        ? { option_id: option!.id, value: option!.value }
        : { reply_text: input.replyText, value: input.replyText };
      const label = input.replyText ?? option!.label;
      const decision = canonicalJson({ ...selection, version: card.version,
        digest: card.digest, idempotency_key: input.idempotencyKey });
      await client.query(`UPDATE agent_chat_messages SET context=context||jsonb_build_object('choice_decision',$2::text)
        WHERE id=$1::uuid`, [message.id, decision]);
      const sequence = await client.query<{ latest_sequence: number }>(
        'UPDATE agent_chats SET latest_sequence=latest_sequence+1,updated_at=NOW() WHERE id=$1::uuid RETURNING latest_sequence',
        [runRow.chat_id]);
      const controlContext = { origin: 'orihime_choice', choice_id: card.id, ...selection };
      await client.query(`INSERT INTO agent_chat_messages(chat_id,sequence,role,actor_user_id,run_id,text,attachment_ids,context,client_request_id,request_hash)
        VALUES($1::uuid,$2,'user',$3::uuid,$4::uuid,$5,'{}'::uuid[],$6::jsonb,$7::uuid,$8)`,
      [runRow.chat_id, sequence.rows[0]!.latest_sequence, input.actorUserId, runRow.id, label,
        canonicalJson(controlContext), input.idempotencyKey,
        canonicalHash({ text: label, attachment_ids: [], context: controlContext })]);
      const updated = await client.query<RunRow>(`UPDATE agent_runs SET status='queued',wait_reason=NULL,
        state_version=state_version+1,partial_info=jsonb_build_object('choice_decision',$2::jsonb),
        processing_token=NULL,lease_expires_at=NULL,worker_id=NULL,updated_at=NOW()
        WHERE id=$1::uuid RETURNING *`, [runRow.id, canonicalJson({ choice_id: card.id, ...selection })]);
      return { run: mapRun(updated.rows[0]!), replayed: false };
    });
  }

  public async claimNextRun(input: { workerId: string; leaseDurationMs: number }): Promise<AgentRunClaim | null> {
    validateLease(input.workerId, input.leaseDurationMs);
    return this.database.transaction(async (client) => {
      const candidate = await client.query<Pick<RunRow, 'id' | 'chat_id'>>(
        `SELECT runs.* FROM agent_runs runs JOIN agent_chats claim_chats ON claim_chats.id=runs.chat_id AND claim_chats.retired_at IS NULL
          WHERE NOT EXISTS (SELECT 1 FROM agent_run_worker_failures failure
            WHERE failure.run_id=runs.id AND (failure.terminal OR failure.next_attempt_at>NOW())) AND (
           (runs.status='queued'
             AND NOT EXISTS (
               SELECT 1 FROM agent_runs earlier
               WHERE earlier.chat_id=runs.chat_id
                 AND earlier.status NOT IN ('completed','partially_completed','failed','cancelled')
                 AND (earlier.created_at,earlier.id)<(runs.created_at,runs.id)
             )
             AND NOT EXISTS (
               SELECT 1 FROM agent_runs active
               WHERE active.chat_id=runs.chat_id AND active.id<>runs.id
                 AND active.status IN ('running','waiting_user','waiting_job','cancel_requested')
             ))
           OR (runs.status IN ('running','cancel_requested') AND (runs.lease_expires_at IS NULL OR runs.lease_expires_at<NOW()))
         )
         ORDER BY runs.created_at,runs.id FOR UPDATE OF claim_chats SKIP LOCKED LIMIT 1`,
      );
      const located = candidate.rows[0];
      if (located === undefined) return null;
      const locked = await client.query<RunRow>(
         `SELECT runs.* FROM agent_runs runs WHERE runs.id=$1::uuid
          AND EXISTS(SELECT 1 FROM agent_chats current_chat WHERE current_chat.id=runs.chat_id AND current_chat.retired_at IS NULL) AND
          NOT EXISTS (SELECT 1 FROM agent_run_worker_failures failure
            WHERE failure.run_id=runs.id AND (failure.terminal OR failure.next_attempt_at>NOW())) AND (
           (runs.status='queued'
             AND NOT EXISTS (SELECT 1 FROM agent_runs earlier WHERE earlier.chat_id=runs.chat_id
               AND earlier.status NOT IN ('completed','partially_completed','failed','cancelled')
               AND (earlier.created_at,earlier.id)<(runs.created_at,runs.id))
             AND NOT EXISTS (SELECT 1 FROM agent_runs active WHERE active.chat_id=runs.chat_id AND active.id<>runs.id
               AND active.status IN ('running','waiting_user','waiting_job','cancel_requested')))
           OR (runs.status IN ('running','cancel_requested') AND (runs.lease_expires_at IS NULL OR runs.lease_expires_at<NOW())))
         FOR UPDATE OF runs`, [located.id],
      );
      const row = locked.rows[0];
      if (row === undefined) return null;
      const token = randomUUID();
      const updated = await client.query<RunRow>(
        `UPDATE agent_runs SET status=CASE WHEN status='queued' THEN 'running' ELSE status END,
           processing_token=$2::uuid,lease_expires_at=NOW()+make_interval(secs=>$3::double precision),
           worker_id=$4,state_version=state_version+1,updated_at=NOW()
         WHERE id=$1::uuid RETURNING *`,
        [row.id, token, input.leaseDurationMs / 1000, input.workerId],
      );
      return { run: mapRun(updated.rows[0]!), leaseToken: token, reclaimed: row.status !== 'queued' };
    });
  }

  /** Privileged cleanup only: no content mutation or paid admission is allowed. */
  public async settleUnauthorizedWaitingRuns(limit: number): Promise<number> {
    assertLimit(limit, 100);
    const result = await this.database.query(`WITH candidates AS (
      SELECT runs.id,(SELECT COUNT(*)::int FROM agent_run_steps steps
        WHERE steps.run_id=runs.id AND steps.status='completed') AS completed_steps
      FROM agent_runs runs JOIN agent_chats chats ON chats.id=runs.chat_id
      JOIN works work ON work.id=chats.work_id JOIN users actor ON actor.id=runs.actor_user_id
      LEFT JOIN organizations organization ON organization.id=work.organization_id
      LEFT JOIN organization_members member ON member.organization_id=work.organization_id AND member.user_id=runs.actor_user_id
      WHERE runs.status='waiting_user' AND (
        actor.account_deletion_started_at IS NULL AND actor.account_deleted_at IS NULL
        AND work.deletion_started_at IS NULL
        AND NOT EXISTS(SELECT 1 FROM work_deletion_requests deletion WHERE deletion.work_id=work.id AND deletion.status<>'completed')
        AND ((runs.organization_id IS NULL AND work.organization_id IS NULL AND work.user_id=runs.actor_user_id)
          OR (runs.organization_id IS NOT NULL AND work.organization_id=runs.organization_id
            AND organization.status IN ('active','trialing') AND member.status='active'
            AND member.role IN ('owner','admin','editor')))) IS NOT TRUE
      ORDER BY runs.created_at,runs.id LIMIT $1 FOR UPDATE OF runs SKIP LOCKED
    ), cancelled_steps AS (
      UPDATE agent_run_steps steps SET status='cancelled',error_code='AUTHORIZATION_REVOKED',updated_at=NOW()
      FROM candidates WHERE steps.run_id=candidates.id AND steps.status IN ('pending','running','waiting_job') RETURNING steps.id
    )
    UPDATE agent_runs runs SET status=CASE WHEN candidates.completed_steps>0 THEN 'partially_completed' ELSE 'failed' END,
      wait_reason=NULL,processing_token=NULL,lease_expires_at=NULL,worker_id=NULL,error_code='AUTHORIZATION_REVOKED',
      partial_info=COALESCE(runs.partial_info,'{}'::jsonb)||jsonb_build_object('completed_steps',candidates.completed_steps,'failure','AUTHORIZATION_REVOKED'),
      completed_at=NOW(),state_version=runs.state_version+1,updated_at=NOW()
    FROM candidates WHERE runs.id=candidates.id RETURNING runs.id`, [limit]);
    return result.rowCount ?? 0;
  }

  public async resumeOrihimePricingWaits(input: { limit: number; pricingVersion: string }): Promise<number> {
    assertLimit(input.limit,100);
    if(input.pricingVersion.trim().length<1 || input.pricingVersion.length>100)throw new ValidationError('Invalid Orihime pricing recovery version');
    const result=await this.database.query(`WITH candidates AS (
      SELECT runs.id FROM agent_runs runs
      JOIN agent_chats chats ON chats.id=runs.chat_id AND chats.retired_at IS NULL JOIN works work ON work.id=chats.work_id
      JOIN users actor ON actor.id=runs.actor_user_id
      JOIN agent_chat_messages request ON request.id=runs.request_message_id
        AND request.chat_id=runs.chat_id AND request.actor_user_id=runs.actor_user_id AND request.role='user'
      LEFT JOIN organizations organization ON organization.id=work.organization_id
      LEFT JOIN organization_members member ON member.organization_id=work.organization_id AND member.user_id=runs.actor_user_id
      WHERE runs.status='waiting_user' AND runs.wait_reason='additional_credit' AND runs.cancel_requested_at IS NULL
        AND request.context->>'origin'='orihime_v2'
        AND runs.partial_info->>'orihime_budget_error'='pricing_unavailable'
        AND (runs.partial_info->'orihime_pricing_wait'='true'::jsonb OR runs.partial_info->'orihime_budget_wait'='true'::jsonb)
        AND runs.partial_info->>'orihime_pricing_recovery_version' IS DISTINCT FROM $2::text
        AND COALESCE(runs.partial_info->'orihime_budget_held'='true'::jsonb,false)=false
        AND COALESCE(runs.partial_info->'orihime_budget_limit'='true'::jsonb,false)=false
        AND COALESCE(runs.partial_info->'orihime_output_incomplete'='true'::jsonb,false)=false
        AND NOT EXISTS(SELECT 1 FROM orihime_budget_reservations reservation
          WHERE reservation.run_id=runs.id AND reservation.status IN ('reserved','held'))
        AND actor.account_deletion_started_at IS NULL AND actor.account_deleted_at IS NULL
        AND work.deletion_started_at IS NULL
        AND NOT EXISTS(SELECT 1 FROM work_deletion_requests deletion WHERE deletion.work_id=work.id AND deletion.status<>'completed')
        AND ((runs.organization_id IS NULL AND work.organization_id IS NULL AND work.user_id=runs.actor_user_id)
          OR (runs.organization_id IS NOT NULL AND work.organization_id=runs.organization_id
            AND organization.status IN ('active','trialing') AND member.status='active' AND member.role IN ('owner','admin','editor')))
      ORDER BY runs.created_at,runs.id LIMIT $1 FOR UPDATE OF runs SKIP LOCKED
    ) UPDATE agent_runs runs SET status='queued',wait_reason=NULL,state_version=runs.state_version+1,
      partial_info=(runs.partial_info-'orihime_pricing_wait'-'orihime_budget_wait'-'orihime_budget_error'-'orihime_budget_message')
        ||jsonb_build_object('orihime_pricing_recovery_version',$2::text),
      processing_token=NULL,lease_expires_at=NULL,worker_id=NULL,error_code=NULL,updated_at=NOW()
      FROM candidates WHERE runs.id=candidates.id RETURNING runs.id`,[input.limit,input.pricingVersion]);
    return result.rowCount ?? 0;
  }

  public async renewRunLease(input: { runId: string; leaseToken: string; leaseDurationMs: number }): Promise<boolean> {
    validateLease('renew', input.leaseDurationMs);
    const result = await this.database.query(
      `UPDATE agent_runs SET lease_expires_at=NOW()+make_interval(secs=>$3::double precision),updated_at=NOW()
       WHERE id=$1::uuid AND processing_token=$2::uuid AND lease_expires_at>NOW()
         AND status IN ('running','cancel_requested')`,
      [input.runId, input.leaseToken, input.leaseDurationMs / 1000],
    );
    return (result.rowCount ?? 0) === 1;
  }

  public async settleWorkerFailure(input: {
    runId: string; leaseToken: string; errorCode: string; retryable: boolean;
    maxAttempts: number; nextAttemptAt: Date;
  }): Promise<AgentWorkerFailureResult> {
    if (!Number.isInteger(input.maxAttempts) || input.maxAttempts < 1 || input.maxAttempts > 20
      || input.errorCode.length < 1 || input.errorCode.length > 100 || !Number.isFinite(input.nextAttemptAt.getTime())) {
      throw new ValidationError('Invalid agent worker failure settlement');
    }
    return this.database.transaction(async (client) => {
      const locked = await client.query<RunRow>(`SELECT * FROM agent_runs WHERE id=$1::uuid
        AND processing_token=$2::uuid AND lease_expires_at>NOW() FOR UPDATE`, [input.runId, input.leaseToken]);
      const run = locked.rows[0];
      if (run === undefined) return { outcome: 'stale', attemptCount: 0, run: null };
      if (run.status === 'cancel_requested') {
        throw new ConflictError('Cancellation recovery must be deferred through its dedicated fence');
      }
      const failure = await client.query<{ attempt_count: number }>(
        `INSERT INTO agent_run_worker_failures(run_id,attempt_count,next_attempt_at,last_error_code,terminal)
         VALUES($1::uuid,1,$2,$3,false)
         ON CONFLICT(run_id) DO UPDATE SET attempt_count=agent_run_worker_failures.attempt_count+1,
           next_attempt_at=EXCLUDED.next_attempt_at,last_error_code=EXCLUDED.last_error_code,updated_at=NOW()
         RETURNING attempt_count`, [input.runId, input.nextAttemptAt, input.errorCode]);
      const attemptCount = failure.rows[0]!.attempt_count;
      const retry = input.retryable && attemptCount < input.maxAttempts;
      if (!retry) {
        await client.query(
          `WITH unfinished AS (
             SELECT id,row_number() OVER (ORDER BY ordinal,id) AS position
             FROM agent_run_steps
             WHERE run_id=$1::uuid AND status IN ('pending','running','waiting_job')
           )
           UPDATE agent_run_steps steps SET
             status=CASE WHEN unfinished.position=1 THEN 'failed' ELSE 'skipped' END,
             error_code=CASE WHEN unfinished.position=1 THEN $2 ELSE 'PRIOR_STEP_FAILED' END,
             result=CASE WHEN unfinished.position=1 THEN steps.result
               ELSE COALESCE(steps.result,'{}'::jsonb)||jsonb_build_object('reason','prior_step_failed') END,
             updated_at=NOW()
           FROM unfinished WHERE steps.id=unfinished.id`,
          [input.runId,input.errorCode],
        );
      }
      const completed = retry ? 0 : Number((await client.query<{ count: string }>(
        "SELECT COUNT(*)::text AS count FROM agent_run_steps WHERE run_id=$1::uuid AND status='completed'", [input.runId],
      )).rows[0]?.count ?? '0');
      const terminalSql = `UPDATE agent_runs SET status=CASE WHEN $4::integer>0 THEN 'partially_completed' ELSE 'failed' END,
             wait_reason=NULL,processing_token=NULL,lease_expires_at=NULL,worker_id=NULL,error_code=$3,
             partial_info=COALESCE(partial_info,'{}'::jsonb)||jsonb_build_object('completed_steps',$4::integer,'failure',$3::text),
             completed_at=NOW(),state_version=state_version+1,updated_at=NOW()
           WHERE id=$1::uuid AND processing_token=$2::uuid RETURNING *`;
      const updated = await client.query<RunRow>(retry
        ? `UPDATE agent_runs SET status='queued',wait_reason=NULL,processing_token=NULL,lease_expires_at=NULL,
             worker_id=NULL,error_code=$3,state_version=state_version+1,updated_at=NOW()
           WHERE id=$1::uuid AND processing_token=$2::uuid RETURNING *`
        : terminalSql,
      retry ? [input.runId, input.leaseToken, input.errorCode] : [input.runId, input.leaseToken, input.errorCode, completed]);
      if (updated.rows[0] === undefined) return { outcome: 'stale', attemptCount, run: null };
      if (!retry) await client.query('UPDATE agent_run_worker_failures SET terminal=true,updated_at=NOW() WHERE run_id=$1::uuid', [input.runId]);
      return { outcome: retry ? 'retry_scheduled' : 'terminal_failed', attemptCount, run: mapRun(updated.rows[0]) };
    });
  }

  public async deferCancellationRecovery(input: {
    runId: string; leaseToken: string; errorCode: string; nextAttemptAt: Date;
  }): Promise<boolean> {
    if (input.errorCode.length < 1 || input.errorCode.length > 100 || !Number.isFinite(input.nextAttemptAt.getTime())) {
      throw new ValidationError('Invalid agent cancellation deferral');
    }
    return this.database.transaction(async (client) => {
      const run = await client.query(`SELECT id FROM agent_runs WHERE id=$1::uuid AND processing_token=$2::uuid
        AND lease_expires_at>NOW() AND status='cancel_requested' FOR UPDATE`, [input.runId, input.leaseToken]);
      if (run.rows[0] === undefined) return false;
      await client.query(`INSERT INTO agent_run_worker_failures(run_id,attempt_count,next_attempt_at,last_error_code,terminal)
        VALUES($1::uuid,0,$2,$3,false) ON CONFLICT(run_id) DO UPDATE SET next_attempt_at=EXCLUDED.next_attempt_at,
          last_error_code=EXCLUDED.last_error_code,terminal=false,updated_at=NOW()`, [input.runId, input.nextAttemptAt, input.errorCode]);
      const updated = await client.query(`UPDATE agent_runs SET processing_token=NULL,lease_expires_at=NULL,worker_id=NULL,
        updated_at=NOW() WHERE id=$1::uuid AND processing_token=$2::uuid AND status='cancel_requested'`, [input.runId, input.leaseToken]);
      return (updated.rowCount ?? 0) === 1;
    });
  }

  public async wakeCompletedJobRuns(limit: number): Promise<number> {
    assertLimit(limit, 100);
    const result = await this.database.query(`WITH waiting_jobs AS (
      SELECT s.run_id,j.status FROM agent_run_steps s JOIN agent_step_generation_jobs l ON l.step_id=s.id
        JOIN generation_jobs j ON j.id=l.job_id WHERE s.status='waiting_job'
      UNION ALL
      SELECT s.run_id,CASE WHEN j.status='canceled' THEN 'cancelled' ELSE j.status END
        FROM agent_run_steps s JOIN agent_runs r ON r.id=s.run_id
        JOIN episode_export_jobs j ON j.id::text=s.result->>'job_id' AND j.idempotency_key=s.id::text
          AND j.user_id=r.actor_user_id AND j.organization_id IS NOT DISTINCT FROM r.organization_id
          AND j.episode_id=s.target_id
        WHERE s.status='waiting_job' AND s.result->>'workflow'='export_episode'
    ), ready AS (
      SELECT runs.id FROM agent_runs runs WHERE runs.status='waiting_job'
      AND EXISTS(SELECT 1 FROM waiting_jobs j WHERE j.run_id=runs.id AND j.status IN ('completed','failed','cancelled'))
      AND NOT EXISTS(SELECT 1 FROM waiting_jobs j WHERE j.run_id=runs.id AND j.status IN ('queued','processing'))
      ORDER BY runs.created_at,runs.id LIMIT $1 FOR UPDATE SKIP LOCKED)
      UPDATE agent_runs SET status='queued',wait_reason=NULL,state_version=state_version+1,updated_at=NOW()
      WHERE id IN (SELECT id FROM ready) AND status='waiting_job'`, [limit]);
    return result.rowCount ?? 0;
  }

  public async listMissingCreativeDispatches(limit: number): Promise<import('../services/agent/AgentRepository.js').AgentCreativeDispatchRecord[]> {
    assertLimit(limit, 100);
    const result = await this.database.query<{
      job_id: string; job_type: 'episode_page_skeleton' | 'episode_story_autofill'; actor_user_id: string;
      organization_id: string | null; episode_id: string; language: string; origin: string | null;
    }>(`SELECT jobs.id AS job_id,jobs.job_type,runs.actor_user_id,runs.organization_id,
        jobs.params->>'episode_id' AS episode_id,COALESCE(jobs.params->>'language','ja') AS language,
        requests.context->>'origin' AS origin
      FROM agent_step_generation_jobs links
      INNER JOIN agent_run_steps steps ON steps.id=links.step_id
      INNER JOIN agent_runs runs ON runs.id=steps.run_id
      INNER JOIN agent_chat_messages requests ON requests.id=runs.request_message_id
      INNER JOIN agent_chats chats ON chats.id=runs.chat_id AND chats.retired_at IS NULL
      INNER JOIN generation_jobs jobs ON jobs.id=links.job_id
      INNER JOIN works work ON work.id=chats.work_id
      INNER JOIN users actor ON actor.id=runs.actor_user_id
      LEFT JOIN organizations organization ON organization.id=work.organization_id
      LEFT JOIN organization_members member ON member.organization_id=work.organization_id AND member.user_id=runs.actor_user_id
      WHERE jobs.status='queued' AND jobs.sqs_message_id IS NULL
        AND jobs.job_type IN ('episode_page_skeleton','episode_story_autofill')
        AND jobs.cancel_requested_at IS NULL AND runs.cancel_requested_at IS NULL
        AND runs.status='waiting_job' AND steps.status='waiting_job'
        AND actor.account_deletion_started_at IS NULL AND actor.account_deleted_at IS NULL
        AND work.deletion_started_at IS NULL
        AND NOT EXISTS(SELECT 1 FROM work_deletion_requests deletion WHERE deletion.work_id=work.id AND deletion.status<>'completed')
        AND ((runs.organization_id IS NULL AND work.organization_id IS NULL AND work.user_id=runs.actor_user_id)
          OR (runs.organization_id IS NOT NULL AND work.organization_id=runs.organization_id
            AND organization.status IN ('active','trialing') AND member.status='active'
            AND member.role IN ('owner','admin','editor')))
      ORDER BY jobs.created_at,jobs.id LIMIT $1`, [limit]);
    return result.rows.map((row) => {
      if ((row.language !== 'ja' && row.language !== 'en') || !UUID_PATTERN.test(row.episode_id)) {
        throw new ConflictError('Agent creative dispatch payload is invalid');
      }
      return { jobId: row.job_id, jobType: row.job_type, actorUserId: row.actor_user_id,
        organizationId: row.organization_id, episodeId: row.episode_id, language: row.language,
        protocolVersion: row.origin === 'orihime_v2' ? 2 : 1 };
    });
  }

  public async wakeAdoptionRun(input: AgentActorScope & { runId: string }): Promise<boolean> {
    return this.database.transaction(async (client) => {
      const run = await findAuthorizedRun(client, input, true);
      if (run === null) throw new NotFoundError('Agent run not found');
      const result = await client.query(`UPDATE agent_runs SET status='queued',wait_reason=NULL,state_version=state_version+1,updated_at=NOW()
        WHERE id=$1::uuid AND status='waiting_user' AND wait_reason='image_adoption'`, [input.runId]);
      return result.rowCount === 1;
    });
  }

  public async listOrihimeBudgetWaits(input: AgentActorScope & { limit: number; includeBudgetLimit?: boolean }): Promise<string[]> {
    assertLimit(input.limit, 100);
    const result = await this.database.query<{ id: string }>(`SELECT runs.id FROM agent_runs runs
      INNER JOIN agent_chats chats ON chats.id=runs.chat_id AND chats.retired_at IS NULL
      INNER JOIN works authorized_works ON authorized_works.id=chats.work_id
      INNER JOIN users authorized_actor ON authorized_actor.id=$1::uuid
      LEFT JOIN organizations authorized_org ON authorized_org.id=authorized_works.organization_id
      LEFT JOIN organization_members authorized_member
        ON authorized_member.organization_id=authorized_works.organization_id AND authorized_member.user_id=$1::uuid
      WHERE runs.actor_user_id=$1::uuid AND runs.organization_id IS NOT DISTINCT FROM $2::uuid
        AND ${authorizedWorkPredicate(1, 2)}
        AND runs.status='waiting_user' AND runs.wait_reason='additional_credit'
        AND runs.cancel_requested_at IS NULL
        AND EXISTS (SELECT 1 FROM agent_chat_messages request_message WHERE request_message.id=runs.request_message_id
          AND request_message.context->>'origin'='orihime_v2')
        AND COALESCE(runs.partial_info->'orihime_budget_held'='true'::jsonb,false)=false
        AND COALESCE(runs.partial_info->'orihime_pricing_wait'='true'::jsonb,false)=false
        AND COALESCE(runs.partial_info->'orihime_output_incomplete'='true'::jsonb,false)=false
        AND ((runs.partial_info->'orihime_budget_wait'='true'::jsonb
            AND (runs.partial_info->>'orihime_budget_error' IS NULL OR runs.partial_info->>'orihime_budget_error'='insufficient'))
          OR ($4::boolean AND runs.partial_info->'orihime_budget_limit'='true'::jsonb
            AND runs.partial_info->>'orihime_budget_error'='budget_limit'))
      ORDER BY runs.created_at,runs.id LIMIT $3`, [input.actorUserId, input.organizationId, input.limit, input.includeBudgetLimit === true]);
    return result.rows.map((row) => row.id);
  }

  public async resumeOrihimeBudgetWaits(input: AgentActorScope & { runIds: string[]; includeBudgetLimit?: boolean }): Promise<string[]> {
    if (input.runIds.length < 1 || input.runIds.length > 100 || new Set(input.runIds).size !== input.runIds.length) {
      throw new ValidationError('Invalid Orihime budget wait run IDs');
    }
    input.runIds.forEach((runId) => assertUuid(runId, 'agent run ID'));
    return this.database.transaction(async (client) => {
      for (const runId of input.runIds) {
        const run = await findAuthorizedRun(client, { ...input, runId }, true);
        if (run === null || run.actor_user_id !== input.actorUserId) throw new NotFoundError('Agent run not found');
      }
      const resumed = await client.query<{ id: string }>(`UPDATE agent_runs SET
        status='queued',wait_reason=NULL,state_version=state_version+1,
        partial_info=(partial_info-'orihime_budget_wait'-'orihime_budget_limit'-'orihime_budget_error'),
        processing_token=NULL,lease_expires_at=NULL,worker_id=NULL,error_code=NULL,updated_at=NOW()
        WHERE id=ANY($1::uuid[]) AND actor_user_id=$2::uuid
          AND organization_id IS NOT DISTINCT FROM $3::uuid
          AND status='waiting_user' AND wait_reason='additional_credit'
          AND cancel_requested_at IS NULL
          AND EXISTS (SELECT 1 FROM agent_chat_messages request_message WHERE request_message.id=agent_runs.request_message_id
            AND request_message.context->>'origin'='orihime_v2')
          AND COALESCE(partial_info->'orihime_budget_held'='true'::jsonb,false)=false
          AND COALESCE(partial_info->'orihime_pricing_wait'='true'::jsonb,false)=false
          AND COALESCE(partial_info->'orihime_output_incomplete'='true'::jsonb,false)=false
          AND ((partial_info->'orihime_budget_wait'='true'::jsonb
              AND (partial_info->>'orihime_budget_error' IS NULL OR partial_info->>'orihime_budget_error'='insufficient'))
            OR ($4::boolean AND partial_info->'orihime_budget_limit'='true'::jsonb
              AND partial_info->>'orihime_budget_error'='budget_limit'))
        RETURNING id`, [input.runIds, input.actorUserId, input.organizationId, input.includeBudgetLimit === true]);
      const resumedIds = new Set(resumed.rows.map((row) => row.id));
      return input.runIds.filter((runId) => resumedIds.has(runId));
    });
  }

  public async transitionRun(input: {
    runId: string; leaseToken: string; expectedStateVersion: number; status: AgentRunRecord['status'];
    waitReason: AgentRunRecord['waitReason']; partialInfo?: Record<string, unknown>; errorCode?: string | null;
  }): Promise<AgentRunRecord | null> {
    validateRunTransitionShape(input.status, input.waitReason);
    const terminal = TERMINAL_RUN_STATUSES.includes(input.status as typeof TERMINAL_RUN_STATUSES[number]);
    const keepsLease = input.status === 'running' || input.status === 'cancel_requested';
    const result = await this.database.query<RunRow>(
      `UPDATE agent_runs SET status=$4,wait_reason=$5,
         partial_info=COALESCE($6::jsonb,partial_info),error_code=$7,
         processing_token=CASE WHEN $8 THEN processing_token END,
         lease_expires_at=CASE WHEN $8 THEN lease_expires_at END,
         worker_id=CASE WHEN $8 THEN worker_id END,
         completed_at=CASE WHEN $9 THEN NOW() END,
         state_version=state_version+1,updated_at=NOW()
       WHERE id=$1::uuid AND processing_token=$2::uuid AND state_version=$3
         AND lease_expires_at>NOW()
         AND ((status='running' AND $4 IN ('running','waiting_user','waiting_job','completed','partially_completed','failed'))
           OR (status='cancel_requested' AND $4 IN ('cancelled','partially_completed','failed')))
       RETURNING *`,
      [input.runId, input.leaseToken, input.expectedStateVersion, input.status, input.waitReason,
        input.partialInfo === undefined ? null : canonicalJson(input.partialInfo), input.errorCode ?? null, keepsLease, terminal],
    );
    return result.rows[0] === undefined ? null : mapRun(result.rows[0]);
  }

  public async requestCancellation(input: AgentActorScope & {
    runId: string; idempotencyKey: string;
  }): Promise<{ run: AgentRunRecord; replayed: boolean } | null> {
    return this.database.transaction(async (client) => {
      const row = await findAuthorizedRun(client, input, true);
      if (row === null) return null;
      if (row.cancel_idempotency_key === input.idempotencyKey) return { run: mapRun(row), replayed: true };
      if (row.cancel_requested_at !== null) throw new ConflictError('Agent run already has a different cancellation request');
      if (TERMINAL_RUN_STATUSES.includes(row.status as typeof TERMINAL_RUN_STATUSES[number])) {
        throw new ConflictError('Agent run has already finished');
      }
      const queued = row.status === 'queued';
      const result = await client.query<RunRow>(
        `UPDATE agent_runs SET status=$4,wait_reason=NULL,cancel_requested_at=NOW(),cancel_requested_by=$2::uuid,
           cancel_idempotency_key=$3::uuid,processing_token=CASE WHEN $4='cancel_requested' THEN processing_token END,
           lease_expires_at=CASE WHEN $4='cancel_requested' THEN lease_expires_at END,
           worker_id=CASE WHEN $4='cancel_requested' THEN worker_id END,
           completed_at=CASE WHEN $4='cancelled' THEN NOW() END,state_version=state_version+1,updated_at=NOW()
         WHERE id=$1::uuid RETURNING *`,
        [input.runId, input.actorUserId, input.idempotencyKey, queued ? 'cancelled' : 'cancel_requested'],
      );
      return { run: mapRun(result.rows[0]!), replayed: false };
    });
  }

  public async createProposal(input: {
    runId: string; leaseToken: string; version: number; digest: string; summary: string; impact: string;
    outsideScope: boolean; amountCredits: number; expiresAt: Date;
    items: Array<Omit<AgentProposalItemRecord, 'proposalId'>>; message?: string; automaticallyApproved?: boolean;
  }): Promise<AgentProposalRecord> {
    assertDigest(input.digest);
    validateCommandDependencies(input.items);
    if (input.items.reduce((total, item) => total + item.amountCredits, 0) !== input.amountCredits) {
      throw new ValidationError('Agent proposal credit total does not match its operations');
    }
    const expectedDigest = canonicalHash(toAgentProposalDigestPayload(input));
    if (input.digest !== expectedDigest) throw new ValidationError('Agent proposal digest does not match its content');
    if (input.items.length === 0) throw new ValidationError('Agent proposal must contain at least one operation');
    if (input.automaticallyApproved === true && (input.outsideScope || input.amountCredits !== 0)) {
      throw new ValidationError('Only zero-cost in-scope operations can be automatically approved');
    }
    return this.database.transaction(async (client) => {
      const existing = await client.query<ProposalRow>(
        'SELECT * FROM agent_proposals WHERE run_id=$1::uuid AND version=$2', [input.runId, input.version],
      );
      if (existing.rows[0] !== undefined) {
        if (existing.rows[0].digest !== input.digest) throw new ConflictError('Agent proposal version was reused');
        return loadProposal(client, existing.rows[0]);
      }
      const run = await lockRunForStepWithClient(client, input.runId, input.leaseToken);
      if (run === null) throw new ConflictError('Agent run lease is stale');
      const previous = await client.query<{ version: number }>(
        'SELECT version FROM agent_proposals WHERE run_id=$1::uuid ORDER BY version DESC LIMIT 1 FOR UPDATE', [input.runId],
      );
      if (input.version !== (previous.rows[0]?.version ?? 0) + 1) throw new ConflictError('Agent proposal version is stale');
      const proposalId = randomUUID();
      const proposal = await client.query<ProposalRow>(
        `INSERT INTO agent_proposals(id,run_id,version,digest,summary,impact,outside_scope,amount_credits,expires_at,status)
         VALUES($1::uuid,$2::uuid,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
        [proposalId, input.runId, input.version, input.digest, input.summary, input.impact,
           input.outsideScope, input.amountCredits, input.expiresAt, input.automaticallyApproved === true ? 'approved' : 'pending'],
      );
      for (const item of input.items) {
        await client.query(
          `INSERT INTO agent_proposal_items(
             id,proposal_id,ordinal,operation,target_type,target_id,base_revision,label,
             before_summary,after_summary,amount_credits,depends_on,command)
           VALUES($1::uuid,$2::uuid,$3,$4,$5,$6::uuid,$7,$8,$9,$10,$11,$12::uuid[],$13::jsonb)`,
          [item.id, proposalId, item.ordinal, item.operation, item.targetType, item.targetId, item.baseRevision,
            item.label, item.beforeSummary, item.afterSummary, item.amountCredits, item.dependsOn, canonicalJson(item.command)],
        );
      }
      if (input.message !== undefined && input.message.trim().length > 0) {
        await new TransactionBoundAgentRepository(client).appendAssistantMessage({ runId: input.runId,
          leaseToken: input.leaseToken, text: input.message, attachmentIds: [] });
      }
      if (input.automaticallyApproved !== true) {
        await client.query(
          `UPDATE agent_runs SET status='waiting_user',wait_reason='approval',processing_token=NULL,
             lease_expires_at=NULL,worker_id=NULL,state_version=state_version+1,updated_at=NOW()
           WHERE id=$1::uuid`, [input.runId],
        );
      }
      return loadProposal(client, proposal.rows[0]!);
    });
  }

  public async supersedeForReplan(input: { runId: string; leaseToken: string; proposalId: string }): Promise<void> {
    await this.database.transaction(async (client) => {
      if (await lockRunForStepWithClient(client, input.runId, input.leaseToken) === null) throw new ConflictError('Agent replan lease is stale');
      const active = await client.query(
        `SELECT jobs.id FROM agent_run_steps steps
         INNER JOIN agent_step_generation_jobs links ON links.step_id=steps.id
         INNER JOIN generation_jobs jobs ON jobs.id=links.job_id
         WHERE steps.run_id=$1::uuid AND jobs.status IN ('queued','processing') LIMIT 1`, [input.runId],
      );
      if (active.rows.length > 0) throw new ConflictError('Agent generation must settle before replanning');
      const proposal = await client.query(
        `UPDATE agent_proposals SET status='superseded' WHERE id=$1::uuid AND run_id=$2::uuid
           AND status IN ('approved','stale','superseded') RETURNING id`, [input.proposalId, input.runId],
      );
      if (proposal.rows.length === 0) throw new ConflictError('Agent proposal cannot be replanned');
      await client.query(
        `UPDATE agent_run_steps SET status='skipped',result=COALESCE(result,'{}'::jsonb)||'{"reason":"proposal_superseded"}'::jsonb,updated_at=NOW()
         WHERE run_id=$1::uuid AND status IN ('pending','running','waiting_job')`, [input.runId],
      );
    });
  }

  public async decideProposal(
    input: AgentActorScope & {
      proposalId: string; decision: 'approve' | 'reject'; expectedVersion: number;
      proposalDigest: string; idempotencyKey: string;
    },
    preflight: (client: DatabaseClient, proposal: AgentProposalRecord) => Promise<'valid' | 'stale'>,
  ): Promise<{ proposal: AgentProposalRecord; replayed: boolean }> {
    assertDigest(input.proposalDigest);
    return this.database.transaction(async (client) => {
      const locator = await client.query<{ chat_id: string }>(
        `SELECT runs.chat_id FROM agent_proposals proposals
         INNER JOIN agent_runs runs ON runs.id=proposals.run_id
         WHERE proposals.id=$1::uuid`, [input.proposalId],
      );
      const chatId = locator.rows[0]?.chat_id;
      if (chatId === undefined
        || await findAuthorizedChat(client, { ...input, chatId }, true) === null) {
        throw new NotFoundError('Agent proposal not found');
      }
      const proposalResult = await client.query<ProposalRow>(
        `SELECT proposals.* FROM agent_proposals proposals
         INNER JOIN agent_runs runs ON runs.id=proposals.run_id
         WHERE proposals.id=$1::uuid FOR UPDATE OF proposals,runs`, [input.proposalId],
      );
      const proposalRow = proposalResult.rows[0];
      if (proposalRow === undefined) throw new NotFoundError('Agent proposal not found');
      const replay = await client.query<{ proposal_id: string; decision: string; proposal_version: number; proposal_digest: string }>(
        'SELECT proposal_id,decision,proposal_version,proposal_digest FROM agent_proposal_decisions WHERE actor_user_id=$1::uuid AND idempotency_key=$2::uuid',
        [input.actorUserId, input.idempotencyKey],
      );
      if (replay.rows[0] !== undefined) {
        const prior = replay.rows[0];
        if (prior.proposal_id !== input.proposalId || prior.decision !== input.decision
          || prior.proposal_version !== input.expectedVersion || prior.proposal_digest !== input.proposalDigest) {
          throw new ConflictError('Agent proposal decision idempotency key was reused');
        }
        return { proposal: await loadProposal(client, proposalRow), replayed: true };
      }
      if (proposalRow.status !== 'pending' || proposalRow.version !== input.expectedVersion
        || proposalRow.digest !== input.proposalDigest || proposalRow.expires_at <= new Date()) {
        throw new ConflictError('Agent proposal is no longer current');
      }
      const proposal = await loadProposal(client, proposalRow);
      if (input.decision === 'approve' && await preflight(client, proposal) === 'stale') {
        const stale = await client.query<ProposalRow>("UPDATE agent_proposals SET status='stale' WHERE id=$1::uuid RETURNING *", [input.proposalId]);
        await client.query("UPDATE agent_runs SET status='queued',wait_reason=NULL,state_version=state_version+1,updated_at=NOW() WHERE id=$1::uuid", [proposal.runId]);
        return { proposal: await loadProposal(client, stale.rows[0]!), replayed: false };
      }
      const status = input.decision === 'approve' ? 'approved' : 'rejected';
      const updated = await client.query<ProposalRow>('UPDATE agent_proposals SET status=$2 WHERE id=$1::uuid RETURNING *', [input.proposalId, status]);
      await client.query(
        `INSERT INTO agent_proposal_decisions(proposal_id,actor_user_id,decision,proposal_version,proposal_digest,idempotency_key)
         VALUES($1::uuid,$2::uuid,$3,$4,$5,$6::uuid)`,
        [input.proposalId, input.actorUserId, input.decision, input.expectedVersion, input.proposalDigest, input.idempotencyKey],
      );
      await client.query(
        "UPDATE agent_runs SET status='queued',wait_reason=NULL,state_version=state_version+1,updated_at=NOW() WHERE id=$1::uuid",
        [proposal.runId],
      );
      return { proposal: await loadProposal(client, updated.rows[0]!), replayed: false };
    });
  }

  public async createUndoPreviewMetadata(input: AgentActorScope & {
    id: string; runId: string; digest: string; expiresAt: Date; metadata: unknown;
  }): Promise<AgentUndoPreviewRecord> {
    assertDigest(input.digest);
    return this.database.transaction(async (client) => {
      if (await findAuthorizedRun(client, input, true) === null) throw new NotFoundError('Agent run not found');
      const existing = await client.query<UndoRow>('SELECT * FROM agent_undo_previews WHERE id=$1::uuid', [input.id]);
      if (existing.rows[0] !== undefined) {
        const row = existing.rows[0];
        if (row.run_id !== input.runId || row.actor_user_id !== input.actorUserId || row.digest !== input.digest
          || canonicalHash(row.metadata) !== canonicalHash(input.metadata)) {
          throw new ConflictError('Agent undo preview ID was reused');
        }
        return mapUndo(row);
      }
      const result = await client.query<UndoRow>(
        `INSERT INTO agent_undo_previews(id,run_id,actor_user_id,digest,expires_at,metadata)
         VALUES($1::uuid,$2::uuid,$3::uuid,$4,$5,$6::jsonb) RETURNING *`,
        [input.id, input.runId, input.actorUserId, input.digest, input.expiresAt, canonicalJson(input.metadata)],
      );
      return mapUndo(result.rows[0]!);
    });
  }
}

export function createTransactionBoundAgentRepository(client: DatabaseClient): AgentRepositoryTransactionPort {
  return new TransactionBoundAgentRepository(client);
}

class TransactionBoundAgentRepository implements AgentRepositoryTransactionPort {
  public constructor(private readonly client: DatabaseClient) {}

  public async transitionRun(input: AgentTransitionInput): Promise<AgentRunRecord | null> {
    return new PostgresAgentRepository({ query: this.client.query.bind(this.client), transaction: (work) => work(this.client) }).transitionRun(input);
  }

  public async lockRunForStep(input: { runId: string; leaseToken: string }): Promise<AgentRunRecord | null> {
    const row = await lockRunForStepWithClient(this.client, input.runId, input.leaseToken);
    return row === null ? null : mapRun(row);
  }

  public async lockRunForCancellation(input: { runId: string; leaseToken: string }): Promise<AgentRunRecord | null> {
    // This server-only checkpoint can finish cancellation after membership is
    // revoked. It grants no content mutation authority or new paid admission.
    const result = await this.client.query<RunRow>(`SELECT * FROM agent_runs WHERE id=$1::uuid
      AND processing_token=$2::uuid AND lease_expires_at>NOW() AND status='cancel_requested' FOR UPDATE`,
    [input.runId,input.leaseToken]);
    return result.rows[0] === undefined ? null : mapRun(result.rows[0]);
  }

  public async cancelStep(input: { stepId: string; leaseToken: string; result?: unknown }): Promise<AgentStepRecord | null> {
    const located = await this.client.query<{ run_id: string }>('SELECT run_id FROM agent_run_steps WHERE id=$1::uuid', [input.stepId]);
    const runId = located.rows[0]?.run_id;
    if (runId === undefined || await this.lockRunForCancellation({ runId, leaseToken: input.leaseToken }) === null) return null;
    const result = await this.client.query<StepRow>(`UPDATE agent_run_steps SET status='cancelled',
      result=COALESCE($2::jsonb,result),completed_at=NULL,updated_at=NOW()
      WHERE id=$1::uuid AND status IN ('pending','running','waiting_job','cancelled') RETURNING *`,
    [input.stepId, input.result === undefined ? null : canonicalJson(input.result)]);
    return result.rows[0] === undefined ? null : mapStep(result.rows[0]);
  }

  public async appendAssistantMessage(input: {
    runId: string; leaseToken: string; text: string; attachmentIds: string[]; context?: Record<string, string>;
  }): Promise<AgentMessageRecord> {
    if (input.text.length > 16000) throw new ValidationError('Agent assistant message is too long');
    if (await lockRunForStepWithClient(this.client, input.runId, input.leaseToken) === null) throw new ConflictError('Agent run lease is stale');
    const run = await this.client.query<RunRow>('SELECT * FROM agent_runs WHERE id=$1::uuid', [input.runId]);
    const sequence = await this.client.query<{ latest_sequence: number }>(
      'UPDATE agent_chats SET latest_sequence=latest_sequence+1,updated_at=NOW() WHERE id=$1::uuid RETURNING latest_sequence',
      [run.rows[0]!.chat_id],
    );
    const result = await this.client.query<MessageRow>(
      `INSERT INTO agent_chat_messages(chat_id,sequence,role,run_id,text,attachment_ids,context)
       VALUES($1::uuid,$2,'assistant',$3::uuid,$4,$5::uuid[],$6::jsonb) RETURNING *`,
      [run.rows[0]!.chat_id, sequence.rows[0]!.latest_sequence, input.runId, input.text, input.attachmentIds,
        canonicalJson(input.context ?? {})],
    );
    return mapMessage(result.rows[0]!);
  }

  public async appendSteps(runId: string, leaseToken: string, steps: Array<{
    id: string; proposalItemId: string; ordinal: number; label: string; operation: AgentStepRecord['operation'];
    targetType: AgentStepRecord['targetType']; targetId: string; idempotencyKey: string;
  }>): Promise<AgentStepRecord[]> {
    if (await lockRunForStepWithClient(this.client, runId, leaseToken) === null) throw new ConflictError('Agent run lease is stale');
    const records: AgentStepRecord[] = [];
    for (const step of steps) {
      const result = await this.client.query<StepRow>(
        `INSERT INTO agent_run_steps(id,run_id,proposal_item_id,ordinal,label,operation,target_type,target_id,idempotency_key)
         SELECT $1::uuid,$2::uuid,items.id,$4,$5,$6,$7,$8::uuid,$9::uuid
         FROM agent_proposal_items items INNER JOIN agent_proposals proposals ON proposals.id=items.proposal_id
         WHERE items.id=$3::uuid AND proposals.run_id=$2::uuid AND proposals.status IN ('approved','executed')
         ON CONFLICT(id) DO NOTHING RETURNING agent_run_steps.*`,
        [step.id, runId, step.proposalItemId, step.ordinal, step.label, step.operation,
          step.targetType, step.targetId, step.idempotencyKey],
      );
      if (result.rows[0] !== undefined) {
        records.push(mapStep(result.rows[0]));
        continue;
      }
      const existing = await this.client.query<StepRow>('SELECT * FROM agent_run_steps WHERE id=$1::uuid', [step.id]);
      const row = existing.rows[0];
      if (row === undefined || row.run_id !== runId || row.proposal_item_id !== step.proposalItemId
        || row.ordinal !== step.ordinal || row.operation !== step.operation || row.target_type !== step.targetType
        || row.target_id !== step.targetId || row.idempotency_key !== step.idempotencyKey || row.label !== step.label) {
        throw new ConflictError('Agent step identity was reused');
      }
      records.push(mapStep(row));
    }
    return records;
  }

  public async findStepForUpdate(stepId: string): Promise<AgentStepRecord | null> {
    const result = await this.client.query<StepRow>('SELECT * FROM agent_run_steps WHERE id=$1::uuid FOR UPDATE', [stepId]);
    return result.rows[0] === undefined ? null : mapStep(result.rows[0]);
  }

  public async completeStepWithReceipt(input: {
    stepId: string; leaseToken: string; idempotencyKey: string; beforeRevision: string | null;
    afterRevision: string; result: unknown; changes: AgentChangeItemInput[];
  }): Promise<{ step: AgentStepRecord; changes: AgentChangeItemRecord[]; replayed: boolean }> {
    const located = await this.client.query<Pick<StepRow, 'run_id'>>('SELECT run_id FROM agent_run_steps WHERE id=$1::uuid', [input.stepId]);
    const runId = located.rows[0]?.run_id;
    if (runId === undefined) throw new NotFoundError('Agent step not found');
    if (await lockRunForStepWithClient(this.client, runId, input.leaseToken) === null) throw new ConflictError('Agent run lease is stale');
    const stepResult = await this.client.query<StepRow>('SELECT * FROM agent_run_steps WHERE id=$1::uuid FOR UPDATE', [input.stepId]);
    const step = stepResult.rows[0];
    if (step === undefined) throw new NotFoundError('Agent step not found');
    if (step.idempotency_key !== input.idempotencyKey) throw new ConflictError('Agent step idempotency key does not match');
    if (step.status === 'completed') {
      return { step: mapStep(step), changes: await listStepChanges(this.client, step.id), replayed: true };
    }
    const updated = await this.client.query<StepRow>(
      `UPDATE agent_run_steps SET status='completed',before_revision=$2,after_revision=$3,
         result=$4::jsonb,error_code=NULL,completed_at=NOW(),updated_at=NOW()
       WHERE id=$1::uuid AND status IN ('pending','running','waiting_job') RETURNING *`,
      [input.stepId, input.beforeRevision, input.afterRevision, canonicalJson(input.result)],
    );
    if (updated.rows[0] === undefined) throw new ConflictError('Agent step cannot be completed from its current state');
    for (const change of input.changes) await insertChange(this.client, input.stepId, change);
    return { step: mapStep(updated.rows[0]), changes: await listStepChanges(this.client, input.stepId), replayed: false };
  }

  public async completeApprovedWorkDeletion(input: AgentApprovedWorkDeletionCompletionInput): Promise<{
    step: AgentStepRecord;
    run: AgentRunRecord;
  }> {
    if (input.assistantMessage.length < 1 || input.assistantMessage.length > 16_000) {
      throw new ValidationError('Agent assistant message is invalid');
    }
    const binding = await this.client.query<{
      step_status: StepRow['status']; proposal_status: ProposalRow['status']; state_version: number;
    }>(
      `SELECT steps.status AS step_status,proposals.status AS proposal_status,runs.state_version
       FROM agent_run_steps steps
       INNER JOIN agent_runs runs ON runs.id=steps.run_id
       INNER JOIN agent_chats chats ON chats.id=runs.chat_id
       INNER JOIN agent_proposal_items items ON items.id=steps.proposal_item_id
       INNER JOIN agent_proposals proposals ON proposals.id=items.proposal_id AND proposals.run_id=runs.id
       INNER JOIN agent_proposal_decisions decisions ON decisions.proposal_id=proposals.id
         AND decisions.actor_user_id=runs.actor_user_id AND decisions.decision='approve'
         AND decisions.proposal_version=proposals.version AND decisions.proposal_digest=proposals.digest
       INNER JOIN works ON works.id=chats.work_id
       INNER JOIN work_deletion_requests deletion ON deletion.id=$7::uuid AND deletion.work_id=works.id
       WHERE steps.id=$2::uuid AND steps.run_id=$1::uuid AND proposals.id=$3::uuid
         AND steps.idempotency_key=$8::uuid AND steps.status IN ('pending','running','waiting_job')
         AND steps.target_type='work' AND steps.target_id=$6::uuid
         AND items.target_type='work' AND items.target_id=$6::uuid
         AND items.command->'approved_command'->>'operation'='execute_work_action'
         AND items.command->'approved_command'->>'target_id'=$6::text
         AND items.command#>>'{approved_command,payload,action}'='delete_work'
         AND proposals.status='approved'
         AND runs.actor_user_id=$4::uuid AND runs.organization_id IS NOT DISTINCT FROM $5::uuid
         AND runs.processing_token=$9::uuid AND runs.lease_expires_at>NOW() AND runs.status='running'
         AND works.deletion_started_at IS NOT NULL
         AND works.organization_id IS NOT DISTINCT FROM runs.organization_id
         AND (($5::uuid IS NULL AND works.user_id=$4::uuid) OR $5::uuid IS NOT NULL)
         AND deletion.requested_by=$4::uuid AND deletion.owner_user_id=works.user_id
         AND deletion.status='pending'
         AND deletion.organization_id IS NOT DISTINCT FROM runs.organization_id
       FOR UPDATE OF steps,runs,proposals`,
      [input.runId, input.stepId, input.proposalId, input.actorUserId, input.organizationId,
        input.workId, input.deletionId, input.idempotencyKey, input.leaseToken],
    );
    if (binding.rows[0] === undefined) {
      throw new ConflictError('Approved work deletion terminal binding is invalid');
    }

    const completed = await this.client.query<StepRow>(
      `UPDATE agent_run_steps SET status='completed',before_revision=$2,after_revision=$3,
         result=$4::jsonb,error_code=NULL,completed_at=NOW(),updated_at=NOW()
       WHERE id=$1::uuid AND status IN ('pending','running','waiting_job') RETURNING *`,
      [input.stepId, input.beforeRevision, input.afterRevision, canonicalJson(input.result)],
    );
    if (completed.rows[0] === undefined) throw new ConflictError('Agent deletion step cannot be completed');

    await this.client.query(
      `UPDATE agent_run_steps SET status='cancelled',error_code='WORK_DELETION_REQUESTED',
         result=COALESCE(result,'{}'::jsonb)||'{"reason":"work_deletion_requested"}'::jsonb,
         completed_at=NULL,updated_at=NOW()
       WHERE run_id=$1::uuid AND id<>$2::uuid AND status IN ('pending','running','waiting_job')`,
      [input.runId, input.stepId],
    );
    const executed = await this.client.query(
      "UPDATE agent_proposals SET status='executed' WHERE id=$1::uuid AND run_id=$2::uuid AND status='approved'",
      [input.proposalId, input.runId],
    );
    if (executed.rowCount !== 1) throw new ConflictError('Agent deletion proposal execution state is stale');
    await this.client.query(
      "UPDATE agent_proposals SET status='superseded' WHERE run_id=$1::uuid AND id<>$2::uuid AND status IN ('pending','approved')",
      [input.runId, input.proposalId],
    );

    const sequence = await this.client.query<{ latest_sequence: number }>(
      `UPDATE agent_chats SET latest_sequence=latest_sequence+1,updated_at=NOW()
       WHERE id=(SELECT chat_id FROM agent_runs WHERE id=$1::uuid) RETURNING latest_sequence`,
      [input.runId],
    );
    if (sequence.rows[0] === undefined) throw new ConflictError('Agent deletion chat is stale');
    await this.client.query(
      `INSERT INTO agent_chat_messages(chat_id,sequence,role,run_id,text,attachment_ids,context)
       SELECT chat_id,$2,'assistant',id,$3,'{}'::uuid[],jsonb_build_object(
         'work_deletion_terminal','true','deletion_id',$4::text)
       FROM agent_runs WHERE id=$1::uuid`,
      [input.runId, sequence.rows[0].latest_sequence, input.assistantMessage, input.deletionId],
    );
    const terminal = await this.client.query<RunRow>(
      `UPDATE agent_runs SET status='completed',wait_reason=NULL,
         partial_info=jsonb_build_object('completed_steps',(
           SELECT COUNT(*)::int FROM agent_run_steps WHERE run_id=$1::uuid AND status='completed'
         ),'work_deletion_id',$4::text),error_code=NULL,
         processing_token=NULL,lease_expires_at=NULL,worker_id=NULL,completed_at=NOW(),
         state_version=state_version+1,updated_at=NOW()
       WHERE id=$1::uuid AND processing_token=$2::uuid AND state_version=$3
         AND lease_expires_at>NOW() AND status='running' RETURNING *`,
      [input.runId, input.leaseToken, binding.rows[0].state_version, input.deletionId],
    );
    if (terminal.rows[0] === undefined) throw new ConflictError('Agent deletion run completion is stale');
    return { step: mapStep(completed.rows[0]), run: mapRun(terminal.rows[0]) };
  }

  public async linkGenerationJob(input: {
    stepId: string; jobId: string; attemptNumber: number; purpose: 'initial' | 'self_regeneration' | 'technical_retry';
  }): Promise<void> {
    await this.client.query(
      `INSERT INTO agent_step_generation_jobs(step_id,job_id,attempt_number,purpose)
       VALUES($1::uuid,$2::uuid,$3,$4) ON CONFLICT(step_id,attempt_number,purpose) DO NOTHING`,
      [input.stepId, input.jobId, input.attemptNumber, input.purpose],
    );
    const linked = await this.client.query<{ job_id: string }>(
      'SELECT job_id FROM agent_step_generation_jobs WHERE step_id=$1::uuid AND attempt_number=$2 AND purpose=$3',
      [input.stepId, input.attemptNumber, input.purpose],
    );
    if (linked.rows[0]?.job_id !== input.jobId) throw new ConflictError('Agent generation attempt was already linked');
  }

  public async setStepState(input: {
    stepId: string; leaseToken: string; status: 'running' | 'waiting_job' | 'failed' | 'skipped' | 'cancelled' | 'undo_conflict';
    errorCode?: string | null; result?: unknown;
  }): Promise<AgentStepRecord | null> {
    const located = await this.client.query<Pick<StepRow, 'run_id'>>('SELECT run_id FROM agent_run_steps WHERE id=$1::uuid', [input.stepId]);
    if (located.rows[0] === undefined
      || await lockRunForStepWithClient(this.client, located.rows[0].run_id, input.leaseToken) === null) return null;
    await this.client.query('SELECT id FROM agent_run_steps WHERE id=$1::uuid FOR UPDATE', [input.stepId]);
    const result = await this.client.query<StepRow>(
      `UPDATE agent_run_steps SET status=$2,error_code=$3,result=COALESCE($4::jsonb,result),
         completed_at=NULL,updated_at=NOW() WHERE id=$1::uuid RETURNING *`,
      [input.stepId, input.status, input.errorCode ?? null,
        input.result === undefined ? null : canonicalJson(input.result)],
    );
    return result.rows[0] === undefined ? null : mapStep(result.rows[0]);
  }

  public async setProposalExecuted(proposalId: string): Promise<boolean> {
    const result = await this.client.query("UPDATE agent_proposals SET status='executed' WHERE id=$1::uuid AND status='approved'", [proposalId]);
    return (result.rowCount ?? 0) === 1;
  }

  public async applyChatSettings(input: {
    runId: string; leaseToken: string; chatId: string; expectedVersion: number; maxSelfRegenerations: number;
  }): Promise<AgentChatRecord | null> {
    if (!Number.isInteger(input.maxSelfRegenerations) || input.maxSelfRegenerations < 0 || input.maxSelfRegenerations > 5) {
      throw new ValidationError('Invalid agent self-regeneration limit');
    }
    const run = await lockRunForStepWithClient(this.client, input.runId, input.leaseToken);
    if (run === null || run.chat_id !== input.chatId) return null;
    const result = await this.client.query<ChatRow>(
      `UPDATE agent_chats SET max_self_regenerations=$3,settings_version=settings_version+1,
         updated_at=GREATEST(clock_timestamp(),updated_at+INTERVAL '1 millisecond')
       WHERE id=$1::uuid AND settings_version=$2
       RETURNING *`, [input.chatId, input.expectedVersion, input.maxSelfRegenerations],
    );
    return mapNullableChat(result.rows[0] ?? null);
  }

  public async markChangesUndone(input: {
    undoId: string; changeIds: string[]; status: 'undone' | 'conflict'; reason?: string | null;
  }): Promise<number> {
    const result = await this.client.query(
      `UPDATE agent_change_items changes SET undo_status=$3,undo_reason=$4,
         undone_at=CASE WHEN $3='undone' THEN NOW() END
       FROM agent_undo_previews previews
       WHERE previews.id=$1::uuid AND changes.id=ANY($2::uuid[])
         AND changes.step_id IN (SELECT id FROM agent_run_steps WHERE run_id=previews.run_id)
         AND changes.undo_status='available'`,
      [input.undoId, input.changeIds, input.status, input.reason ?? null],
    );
    return result.rowCount ?? 0;
  }

  public async confirmUndoMetadata(input: {
    actorUserId: string; organizationId: string | null; undoId: string; digest: string;
    selectedChangeIds: string[]; idempotencyKey: string;
  }): Promise<{ preview: AgentUndoPreviewRecord; replayed: boolean }> {
    const locator = await this.client.query<{ chat_id: string }>(
      `SELECT runs.chat_id FROM agent_undo_previews previews
       INNER JOIN agent_runs runs ON runs.id=previews.run_id WHERE previews.id=$1::uuid`, [input.undoId],
    );
    const chatId = locator.rows[0]?.chat_id;
    if (chatId === undefined || await findAuthorizedChat(this.client, { ...input, chatId }, true) === null) {
      throw new NotFoundError('Agent undo preview not found');
    }
    const previewResult = await this.client.query<UndoRow & { chat_id: string }>(
      `SELECT previews.*,runs.chat_id FROM agent_undo_previews previews
       INNER JOIN agent_runs runs ON runs.id=previews.run_id
       WHERE previews.id=$1::uuid AND runs.chat_id=$2::uuid FOR UPDATE OF previews`, [input.undoId, chatId],
    );
    const preview = previewResult.rows[0];
    if (preview === undefined) throw new NotFoundError('Agent undo preview not found');
    if (preview.confirm_idempotency_key === input.idempotencyKey) {
      if (preview.digest !== input.digest || !sameIds(preview.selected_change_ids, input.selectedChangeIds)) {
        throw new ConflictError('Agent undo confirmation idempotency key was reused');
      }
      return { preview: mapUndo(preview), replayed: true };
    }
    if (preview.status !== 'pending' || preview.expires_at <= new Date() || preview.digest !== input.digest) {
      throw new ConflictError('Agent undo preview is no longer current');
    }
    const result = await this.client.query<UndoRow>(
      `UPDATE agent_undo_previews SET status='confirmed',selected_change_ids=$2::uuid[],
         confirm_idempotency_key=$3::uuid,confirmed_at=NOW() WHERE id=$1::uuid RETURNING *`,
      [input.undoId, input.selectedChangeIds, input.idempotencyKey],
    );
    return { preview: mapUndo(result.rows[0]!), replayed: false };
  }
}

async function findAuthorizedTarget(
  client: DatabaseClient,
  input: AgentActorScope & { scope: AgentChatRecord['scope'] },
  lock: boolean,
): Promise<{ workId: string; chapterId: string | null; episodeId: string | null } | null> {
  const scopeJoin = input.scope.type === 'work'
    ? ''
    : input.scope.type === 'chapter'
      ? 'INNER JOIN chapters scope_chapter ON scope_chapter.work_id=authorized_works.id AND scope_chapter.id=$1::uuid'
      : `INNER JOIN chapters scope_chapter ON scope_chapter.work_id=authorized_works.id
         INNER JOIN episodes scope_episode ON scope_episode.chapter_id=scope_chapter.id AND scope_episode.id=$1::uuid`;
  const targetPredicate = input.scope.type === 'work' ? 'authorized_works.id=$1::uuid' : 'TRUE';
  const result = await client.query<{ work_id: string; chapter_id: string | null; episode_id: string | null }>(
    `SELECT authorized_works.id AS work_id,
       ${input.scope.type === 'work' ? 'NULL::uuid' : 'scope_chapter.id'} AS chapter_id,
       ${input.scope.type === 'episode' ? 'scope_episode.id' : 'NULL::uuid'} AS episode_id
     FROM works authorized_works ${scopeJoin}
     INNER JOIN users authorized_actor ON authorized_actor.id=$2::uuid
     LEFT JOIN organizations authorized_org ON authorized_org.id=authorized_works.organization_id
     LEFT JOIN organization_members authorized_member
       ON authorized_member.organization_id=authorized_works.organization_id AND authorized_member.user_id=$2::uuid
     WHERE ${targetPredicate} AND ${authorizedWorkPredicate(2, 3)}
     ${lock ? 'FOR SHARE OF authorized_works' : ''}`,
    [input.scope.id, input.actorUserId, input.organizationId],
  );
  const row = result.rows[0];
  if (row === undefined) return null;
  if (lock && !await lockActorAccessForWork(client, input.actorUserId, input.organizationId, row.work_id)) return null;
  return { workId: row.work_id, chapterId: row.chapter_id, episodeId: row.episode_id };
}

function authorizedWorkJoins(workReference: string): string {
  return `INNER JOIN works authorized_works ON authorized_works.id=${workReference}.work_id AND ${workReference}.retired_at IS NULL
    INNER JOIN users authorized_actor ON authorized_actor.id=$2::uuid
    LEFT JOIN organizations authorized_org ON authorized_org.id=authorized_works.organization_id
    LEFT JOIN organization_members authorized_member
      ON authorized_member.organization_id=authorized_works.organization_id AND authorized_member.user_id=$2::uuid`;
}

async function findAuthorizedChatForReset(
  client: DatabaseClient,
  input: AgentActorScope & { chatId: string },
): Promise<(ChatRow & { retired_at: Date | null }) | null> {
  const authorized = await client.query<{ work_id: string }>(
    `SELECT chats.* FROM agent_chats chats
     INNER JOIN works authorized_works ON authorized_works.id=chats.work_id
     INNER JOIN users authorized_actor ON authorized_actor.id=$2::uuid
     LEFT JOIN organizations authorized_org ON authorized_org.id=authorized_works.organization_id
     LEFT JOIN organization_members authorized_member
       ON authorized_member.organization_id=authorized_works.organization_id AND authorized_member.user_id=$2::uuid
     WHERE chats.id=$1::uuid AND ${authorizedWorkPredicate(2, 3)}`,
    [input.chatId, input.actorUserId, input.organizationId],
  );
  const located = authorized.rows[0];
  if (located === undefined
    || !await lockActorAccessForWork(client, input.actorUserId, input.organizationId, located.work_id)) return null;
  const locked = await client.query<ChatRow & { retired_at: Date | null }>(
    `SELECT * FROM agent_chats WHERE id=$1::uuid AND work_id=$2::uuid FOR UPDATE`,
    [input.chatId, located.work_id],
  );
  return locked.rows[0] ?? null;
}

function authorizedWorkPredicate(actorParameter: number, organizationParameter: number): string {
  return `authorized_actor.id=$${actorParameter}::uuid
    AND authorized_actor.account_deletion_started_at IS NULL AND authorized_actor.account_deleted_at IS NULL
    AND authorized_works.deletion_started_at IS NULL
    AND NOT EXISTS(SELECT 1 FROM work_deletion_requests deletion WHERE deletion.work_id=authorized_works.id)
    AND (
      ($${organizationParameter}::uuid IS NULL AND authorized_works.organization_id IS NULL AND authorized_works.user_id=$${actorParameter}::uuid)
      OR ($${organizationParameter}::uuid IS NOT NULL AND authorized_works.organization_id=$${organizationParameter}::uuid
        AND authorized_org.status IN ('active','trialing') AND authorized_member.status='active'
        AND authorized_member.role IN ('owner','admin','editor'))
    )`;
}

async function findAuthorizedChat(
  client: DatabaseClient,
  input: AgentActorScope & { chatId: string },
  lock: boolean,
): Promise<ChatRow | null> {
  const result = await client.query<ChatRow>(
    `SELECT chats.* FROM agent_chats chats
     ${authorizedWorkJoins('chats')}
     WHERE chats.id=$1::uuid AND ${authorizedWorkPredicate(2, 3)}
     ${lock ? 'FOR UPDATE OF chats,authorized_works' : ''}`,
    [input.chatId, input.actorUserId, input.organizationId],
  );
  const row = result.rows[0];
  if (row === undefined) return null;
  if (lock && !await lockActorAccessForWork(client, input.actorUserId, input.organizationId, row.work_id)) return null;
  return row;
}

async function findAuthorizedRun(
  client: DatabaseClient,
  input: AgentActorScope & { runId: string },
  lock: boolean,
): Promise<(RunRow & { cancel_idempotency_key?: string | null }) | null> {
  if (lock) {
    const locator = await client.query<{ chat_id: string; organization_id: string | null }>(
      'SELECT chat_id,organization_id FROM agent_runs WHERE id=$1::uuid', [input.runId],
    );
    const located = locator.rows[0];
    if (located === undefined || located.organization_id !== input.organizationId
      || await findAuthorizedChat(client, { ...input, chatId: located.chat_id }, true) === null) return null;
    const locked = await client.query<RunRow & { cancel_idempotency_key?: string | null }>(
      'SELECT * FROM agent_runs WHERE id=$1::uuid AND chat_id=$2::uuid FOR UPDATE',
      [input.runId, located.chat_id],
    );
    return locked.rows[0] ?? null;
  }
  const result = await client.query<RunRow & { cancel_idempotency_key?: string | null }>(
    `SELECT runs.* FROM agent_runs runs
     INNER JOIN agent_chats chats ON chats.id=runs.chat_id
     ${authorizedWorkJoins('chats')}
     WHERE runs.id=$1::uuid AND runs.organization_id IS NOT DISTINCT FROM $3::uuid
       AND ${authorizedWorkPredicate(2, 3)}`,
    [input.runId, input.actorUserId, input.organizationId],
  );
  return result.rows[0] ?? null;
}

async function lockRunForStepWithClient(client: DatabaseClient, runId: string, leaseToken: string, expectedStatus: 'running' | 'cancel_requested' = 'running'): Promise<RunRow | null> {
  const locator = await client.query<Pick<RunRow, 'chat_id' | 'actor_user_id' | 'organization_id'>>(
    'SELECT chat_id,actor_user_id,organization_id FROM agent_runs WHERE id=$1::uuid', [runId],
  );
  const located = locator.rows[0];
  if (located === undefined || await findAuthorizedChat(client, {
    actorUserId: located.actor_user_id, organizationId: located.organization_id, chatId: located.chat_id,
  }, true) === null) return null;
  const result = await client.query<RunRow>(
    `SELECT * FROM agent_runs WHERE id=$1::uuid AND chat_id=$4::uuid AND actor_user_id=$5::uuid
       AND organization_id IS NOT DISTINCT FROM $6::uuid AND processing_token=$2::uuid
       AND lease_expires_at>NOW() AND status=$3 FOR UPDATE`,
    [runId, leaseToken, expectedStatus, located.chat_id, located.actor_user_id, located.organization_id],
  );
  return result.rows[0] ?? null;
}

async function lockActorAccessForWork(
  client: DatabaseClient,
  actorUserId: string,
  organizationId: string | null,
  workId: string,
): Promise<boolean> {
  if (organizationId === null) {
    const result = await client.query(
      `SELECT 1 FROM works INNER JOIN users ON users.id=$2::uuid
       WHERE works.id=$1::uuid AND works.user_id=$2::uuid AND works.organization_id IS NULL
         AND works.deletion_started_at IS NULL
         AND users.account_deletion_started_at IS NULL AND users.account_deleted_at IS NULL
         AND NOT EXISTS(SELECT 1 FROM work_deletion_requests deletion WHERE deletion.work_id=works.id)
       FOR SHARE OF works,users`,
      [workId, actorUserId],
    );
    return (result.rowCount ?? 0) === 1;
  }
  const result = await client.query(
    `SELECT 1 FROM works
     INNER JOIN users ON users.id=$2::uuid
     INNER JOIN organizations ON organizations.id=works.organization_id
     INNER JOIN organization_members members
       ON members.organization_id=organizations.id AND members.user_id=$2::uuid
     WHERE works.id=$1::uuid AND works.organization_id=$3::uuid
       AND works.deletion_started_at IS NULL
       AND users.account_deletion_started_at IS NULL AND users.account_deleted_at IS NULL
       AND organizations.status IN ('active','trialing')
       AND members.status='active' AND members.role IN ('owner','admin','editor')
       AND NOT EXISTS(SELECT 1 FROM work_deletion_requests deletion WHERE deletion.work_id=works.id)
     FOR SHARE OF works,users,organizations,members`,
    [workId, actorUserId, organizationId],
  );
  return (result.rowCount ?? 0) === 1;
}

async function loadProposal(client: DatabaseClient, row: ProposalRow): Promise<AgentProposalRecord> {
  const items = await client.query<ProposalItemRow>(
    'SELECT * FROM agent_proposal_items WHERE proposal_id=$1::uuid ORDER BY ordinal', [row.id],
  );
  return { ...mapProposal(row), items: items.rows.map(mapProposalItem) };
}

async function insertChange(client: DatabaseClient, stepId: string, change: AgentChangeItemInput): Promise<void> {
  await client.query(
    `INSERT INTO agent_change_items(
       id,step_id,ordinal,label,resource_type,resource_id,before_revision,after_revision,
       before_fingerprint,after_fingerprint,before_snapshot,after_snapshot,inverse_command,depends_on)
     VALUES($1::uuid,$2::uuid,$3,$4,$5,$6::uuid,$7,$8,$9,$10,$11::jsonb,$12::jsonb,$13::jsonb,$14::uuid[])`,
    [change.id, stepId, change.ordinal, change.label, change.resourceType, change.resourceId,
      change.beforeRevision, change.afterRevision, change.beforeFingerprint, change.afterFingerprint,
      change.beforeSnapshot === null ? null : canonicalJson(change.beforeSnapshot), canonicalJson(change.afterSnapshot),
      canonicalJson(change.inverseCommand), change.dependsOn],
  );
}

async function listStepChanges(client: DatabaseClient, stepId: string): Promise<AgentChangeItemRecord[]> {
  const result = await client.query<ChangeRow>('SELECT * FROM agent_change_items WHERE step_id=$1::uuid ORDER BY ordinal', [stepId]);
  return result.rows.map(mapChange);
}

function mapChat(row: ChatRow): AgentChatRecord {
  const scope = row.scope_type === 'work'
    ? { type: 'work' as const, id: row.work_id }
    : row.scope_type === 'chapter'
      ? { type: 'chapter' as const, id: row.chapter_id! }
      : { type: 'episode' as const, id: row.episode_id! };
  return { id: row.id, workId: row.work_id, scope, maxSelfRegenerations: row.max_self_regenerations,
    settingsVersion: row.settings_version, createdAt: row.created_at, updatedAt: row.updated_at };
}
function mapNullableChat(row: ChatRow | null): AgentChatRecord | null { return row === null ? null : mapChat(row); }
function mapMessage(row: MessageRow): AgentMessageRecord {
  return { id: row.id, chatId: row.chat_id, sequence: row.sequence, role: row.role, actorUserId: row.actor_user_id,
    runId: row.run_id, text: row.text, attachmentIds: row.attachment_ids,
    context: Object.fromEntries(Object.entries(toRecord(row.context)).filter((entry): entry is [string, string] => typeof entry[1] === 'string')), createdAt: row.created_at };
}
function mapRun(row: RunRow): AgentRunRecord {
  return { id: row.id, chatId: row.chat_id, requestMessageId: row.request_message_id, actorUserId: row.actor_user_id,
    organizationId: row.organization_id, status: row.status, waitReason: row.wait_reason, stateVersion: row.state_version,
    processingToken: row.processing_token, leaseExpiresAt: row.lease_expires_at, cancelRequestedAt: row.cancel_requested_at,
    cancelRequestedBy: row.cancel_requested_by, partialInfo: toRecord(row.partial_info), errorCode: row.error_code,
    createdAt: row.created_at, updatedAt: row.updated_at, completedAt: row.completed_at };
}

function parseChoiceDecision(value: string): {
  option_id?: string; reply_text?: string; version: number; digest: string; idempotency_key: string;
} {
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { throw new ConflictError('Agent choice decision is invalid'); }
  const record = toRecord(parsed);
  if ((typeof record.option_id !== 'string' && typeof record.reply_text !== 'string') || !Number.isSafeInteger(record.version)
    || typeof record.digest !== 'string' || typeof record.idempotency_key !== 'string') {
    throw new ConflictError('Agent choice decision is invalid');
  }
  return { ...(typeof record.option_id === 'string' ? { option_id: record.option_id } : {}),
    ...(typeof record.reply_text === 'string' ? { reply_text: record.reply_text } : {}), version: record.version as number,
    digest: record.digest, idempotency_key: record.idempotency_key };
}
function mapProposal(row: ProposalRow): Omit<AgentProposalRecord, 'items'> {
  return { id: row.id, runId: row.run_id, version: row.version, digest: row.digest, status: row.status,
    summary: row.summary, impact: row.impact, outsideScope: row.outside_scope, amountCredits: row.amount_credits,
    createdAt: row.created_at, expiresAt: row.expires_at };
}
function mapProposalItem(row: ProposalItemRow): AgentProposalItemRecord {
  return { id: row.id, proposalId: row.proposal_id, ordinal: row.ordinal, operation: row.operation,
    targetType: row.target_type, targetId: row.target_id, baseRevision: row.base_revision, label: row.label,
    beforeSummary: row.before_summary, afterSummary: row.after_summary, amountCredits: row.amount_credits,
    dependsOn: row.depends_on, command: row.command };
}
function mapStep(row: StepRow): AgentStepRecord {
  return { id: row.id, runId: row.run_id, proposalItemId: row.proposal_item_id, ordinal: row.ordinal,
    label: row.label, operation: row.operation, targetType: row.target_type, targetId: row.target_id,
    idempotencyKey: row.idempotency_key, status: row.status, beforeRevision: row.before_revision,
    afterRevision: row.after_revision, result: row.result, errorCode: row.error_code };
}
function mapChange(row: ChangeRow): AgentChangeItemRecord {
  return { id: row.id, stepId: row.step_id, ordinal: row.ordinal, label: row.label,
    resourceType: row.resource_type, resourceId: row.resource_id, beforeRevision: row.before_revision,
    afterRevision: row.after_revision, beforeFingerprint: row.before_fingerprint, afterFingerprint: row.after_fingerprint,
    beforeSnapshot: row.before_snapshot, afterSnapshot: row.after_snapshot, inverseCommand: row.inverse_command,
    dependsOn: row.depends_on, undoStatus: row.undo_status, undoReason: row.undo_reason };
}
function mapUndo(row: UndoRow): AgentUndoPreviewRecord {
  return { id: row.id, runId: row.run_id, actorUserId: row.actor_user_id, digest: row.digest, status: row.status,
    selectedChangeIds: row.selected_change_ids, metadata: row.metadata, expiresAt: row.expires_at,
    createdAt: row.created_at, confirmedAt: row.confirmed_at };
}

function validateMessageInput(input: { text: string; attachmentIds: string[] }): void {
  if (input.text.length > AGENT_MAX_MESSAGE_LENGTH || (input.text.trim().length === 0 && input.attachmentIds.length === 0)) {
    throw new ValidationError('Agent message is invalid');
  }
  if (input.attachmentIds.length > AGENT_MAX_ATTACHMENTS || new Set(input.attachmentIds).size !== input.attachmentIds.length) {
    throw new ValidationError('Agent message attachments are invalid');
  }
  for (const id of input.attachmentIds) assertUuid(id, 'attachment ID');
}

interface InterruptibleImageWaitRow extends QueryResultRow {
  run_id: string;
  wait_reason: AgentRunRecord['waitReason'];
  artifact_id: string;
  step_id: string;
  source_proposal_id: string;
  latest_proposal_id: string;
  latest_proposal_status: AgentProposalRecord['status'];
  target_revision: string;
}

/**
 * A new Orihime instruction is an explicit choice to leave a displayed image
 * undecided. Only a server-authored, reviewed candidate wait may be detached;
 * the candidate and its paid receipt remain available for later adoption.
 */
async function settleInterruptibleOrihimeImageWait(client: DatabaseClient, chatId: string): Promise<void> {
  const active = await client.query<RunRow & { request_origin: string | null }>(
    `SELECT runs.*,requests.context->>'origin' AS request_origin
       FROM agent_runs runs
       JOIN agent_chat_messages requests ON requests.id=runs.request_message_id
      WHERE runs.chat_id=$1::uuid
        AND runs.status IN ('queued','running','waiting_user','waiting_job','cancel_requested')
      ORDER BY runs.created_at,runs.id
      LIMIT 2 FOR UPDATE OF runs`, [chatId],
  );
  if (active.rows.length !== 1) return;
  const run = active.rows[0]!;
  if (run.request_origin !== 'orihime_v2' || run.status !== 'waiting_user'
    || (run.wait_reason !== 'image_adoption' && run.wait_reason !== 'approval')) return;

  const candidate = run.wait_reason === 'image_adoption'
    ? await findDirectImageWait(client, run.id)
    : await findRegenerationApprovalWait(client, run.id);
  if (candidate === null) return;

  if (candidate.latest_proposal_status === 'pending') {
    const superseded = await client.query(
      "UPDATE agent_proposals SET status='superseded' WHERE id=$1::uuid AND run_id=$2::uuid AND status='pending'",
      [candidate.latest_proposal_id, run.id],
    );
    if ((superseded.rowCount ?? 0) !== 1) throw new ConflictError('Agent regeneration approval changed while sending a new instruction');
    const completed = await client.query(
      `UPDATE agent_run_steps SET status='completed',after_revision=COALESCE(after_revision,$2),
         result=COALESCE(result,'{}'::jsonb)||jsonb_build_object('artifact_id',$3::text,'decision_deferred',true),
         error_code=NULL,completed_at=NOW(),updated_at=NOW()
       WHERE id=$1::uuid AND run_id=$4::uuid AND status IN ('running','waiting_job')`,
      [candidate.step_id, candidate.target_revision, candidate.artifact_id, run.id],
    );
    if ((completed.rowCount ?? 0) !== 1) throw new ConflictError('Agent generation step changed while sending a new instruction');
  }
  await client.query(
    "UPDATE agent_proposals SET status='executed' WHERE id=$1::uuid AND run_id=$2::uuid AND status='approved'",
    [candidate.source_proposal_id, run.id],
  );
  const terminal = await client.query(
    `UPDATE agent_runs SET status='completed',wait_reason=NULL,completed_at=NOW(),
       partial_info=partial_info||jsonb_build_object('image_decision_deferred',true,'artifact_id',$2::text),
       state_version=state_version+1,updated_at=NOW()
     WHERE id=$1::uuid AND status='waiting_user' AND wait_reason=$3`,
    [run.id, candidate.artifact_id, run.wait_reason],
  );
  if ((terminal.rowCount ?? 0) !== 1) throw new ConflictError('Agent image wait changed while sending a new instruction');
}

async function findDirectImageWait(client: DatabaseClient, runId: string): Promise<InterruptibleImageWaitRow | null> {
  const result = await client.query<InterruptibleImageWaitRow>(
    `SELECT runs.id AS run_id,runs.wait_reason,artifacts.id AS artifact_id,steps.id AS step_id,
       items.proposal_id AS source_proposal_id,items.proposal_id AS latest_proposal_id,
       proposals.status AS latest_proposal_status,artifacts.target_revision
     FROM agent_runs runs
     JOIN agent_image_artifacts artifacts ON artifacts.id::text=runs.partial_info->>'artifact_id'
       AND artifacts.run_id=runs.id AND artifacts.status='candidate' AND artifacts.review IS NOT NULL
       AND artifacts.target_revision IS NOT NULL
     JOIN agent_run_steps steps ON steps.id=artifacts.step_id AND steps.run_id=runs.id AND steps.status='completed'
     JOIN agent_proposal_items items ON items.id=steps.proposal_item_id
     JOIN agent_proposals proposals ON proposals.id=items.proposal_id AND proposals.run_id=runs.id
     JOIN generation_jobs jobs ON jobs.id=artifacts.generation_job_id AND jobs.status='completed'
     WHERE runs.id=$1::uuid AND runs.status='waiting_user' AND runs.wait_reason='image_adoption'
       AND (SELECT COUNT(*) FROM agent_proposal_items source_items WHERE source_items.proposal_id=items.proposal_id)=1
     FOR UPDATE OF proposals`, [runId],
  );
  return result.rows.length === 1 ? result.rows[0]! : null;
}

async function findRegenerationApprovalWait(client: DatabaseClient, runId: string): Promise<InterruptibleImageWaitRow | null> {
  const latest = await client.query<ProposalRow>(
    'SELECT * FROM agent_proposals WHERE run_id=$1::uuid ORDER BY version DESC LIMIT 1 FOR UPDATE', [runId],
  );
  const proposal = latest.rows[0];
  if (proposal === undefined || proposal.status !== 'pending') return null;
  const result = await client.query<InterruptibleImageWaitRow>(
    `SELECT runs.id AS run_id,runs.wait_reason,artifacts.id AS artifact_id,steps.id AS step_id,
       source_items.proposal_id AS source_proposal_id,regen_items.proposal_id AS latest_proposal_id,
       regen_proposals.status AS latest_proposal_status,artifacts.target_revision
     FROM agent_runs runs
     JOIN agent_proposals regen_proposals ON regen_proposals.id=$2::uuid AND regen_proposals.run_id=runs.id
       AND regen_proposals.status='pending'
     JOIN agent_proposal_items regen_items ON regen_items.proposal_id=regen_proposals.id
       AND regen_items.operation IN ('generate_page','generate_reference')
     JOIN agent_run_steps steps ON steps.id::text=regen_items.command->>'continues_step_id'
       AND steps.run_id=runs.id AND steps.operation=regen_items.operation AND steps.status IN ('running','waiting_job')
     JOIN agent_proposal_items source_items ON source_items.id=steps.proposal_item_id
     JOIN agent_image_artifacts artifacts ON artifacts.step_id=steps.id AND artifacts.run_id=runs.id
       AND artifacts.id::text=steps.result->>'artifact_id' AND artifacts.status='candidate'
       AND artifacts.review IS NOT NULL AND artifacts.target_revision IS NOT NULL
     JOIN generation_jobs jobs ON jobs.id=artifacts.generation_job_id AND jobs.status='completed'
     WHERE runs.id=$1::uuid AND runs.status='waiting_user' AND runs.wait_reason='approval'
       AND regen_items.target_id=artifacts.target_id
       AND regen_items.command->'approved_command'->>'target_id'=artifacts.target_id::text
       AND regen_items.command->'approved_command'->'payload'->'source_artifact_ids' @> jsonb_build_array(artifacts.id::text)
       AND (SELECT COUNT(*) FROM agent_proposal_items current_items WHERE current_items.proposal_id=regen_proposals.id)=1
       AND (SELECT COUNT(*) FROM agent_proposal_items original_items WHERE original_items.proposal_id=source_items.proposal_id)=1
       AND EXISTS(SELECT 1 FROM agent_proposals source_proposal WHERE source_proposal.id=source_items.proposal_id
         AND source_proposal.run_id=runs.id AND source_proposal.status='approved')`,
    [runId, proposal.id],
  );
  return result.rows.length === 1 ? result.rows[0]! : null;
}
function validateLease(workerId: string, leaseDurationMs: number): void {
  if (workerId.trim().length === 0 || workerId.length > 200 || !Number.isInteger(leaseDurationMs)
    || leaseDurationMs <= 0 || leaseDurationMs > MAX_LEASE_MS) throw new ValidationError('Invalid agent run lease');
}
function validateRunTransitionShape(status: AgentRunRecord['status'], waitReason: AgentRunRecord['waitReason']): void {
  if ((status === 'waiting_user') !== (waitReason !== null)) throw new ValidationError('Invalid agent run waiting state');
}
function assertDigest(value: string): void { if (!DIGEST_PATTERN.test(value)) throw new ValidationError('Invalid agent digest'); }
function assertUuid(value: string, label: string): void { if (!UUID_PATTERN.test(value)) throw new ValidationError(`Invalid ${label}`); }
function assertLimit(value: number, maximum: number): void {
  if (!Number.isInteger(value) || value < 1 || value > maximum) throw new ValidationError('Invalid agent list limit');
}
function sameIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}
function toRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
