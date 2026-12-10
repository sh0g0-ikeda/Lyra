import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DatabaseClient } from '../../src/lib/db.js';
import { runPendingMigrations } from '../../src/lib/migrations.js';
import { bindTransaction } from '../../src/repositories/TransactionBoundDatabase.js';
import { PostgresAgentRepository } from '../../src/repositories/AgentRepository.js';
import { PostgresWorkDeletionRepository } from '../../src/repositories/WorkDeletionRepository.js';
import { WorkDeletionService } from '../../src/services/work/WorkDeletionService.js';
import { parseAgentCommand, type AgentWorkActionCommand } from '../../src/domain/agent/AgentCommand.js';
import {
  AgentOperationService,
  type AgentActionExecutionContext,
  type AgentGenerationExecutionPort,
} from '../../src/services/agent/AgentOperationService.js';
import type { AgentMutationService } from '../../src/services/agent/AgentMutationService.js';
import type {
  AgentChatRecord,
  AgentProposalRecord,
  AgentRunClaim,
} from '../../src/services/agent/AgentRepository.js';
import {
  AgentWorkManagementToolService,
  type AgentGenerationBatchManagementPort,
} from '../../src/services/agent/AgentWorkManagementToolService.js';
import { createSyntheticPostgresDatabase, type SyntheticPostgresDatabase } from './postgresTestDatabase.js';
import { withPostgresTestMigrationLock } from './postgresTestMigrationLock.js';

const databaseUrl = process.env.DATABASE_URL;
const enabled = process.env.APP_ENV === 'test' && databaseUrl !== undefined
  && ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(new URL(databaseUrl).hostname)
  && new URL(databaseUrl).pathname === '/lyra_test';
const suite = enabled ? describe : describe.skip;

suite('Agent work management transaction boundary', () => {
  let db: SyntheticPostgresDatabase;
  const actorUserId = randomUUID();
  const workId = randomUUID();
  const episodeId = randomUUID();
  const batchId = randomUUID();

  beforeAll(async () => {
    db = await createSyntheticPostgresDatabase({ databaseUrl: databaseUrl!, prefix: 'delupload', max: 4 });
    await withPostgresTestMigrationLock(db.pool, () => runPendingMigrations(db.database));
    await db.database.query(`CREATE TABLE agent_management_test_batches(
      id uuid PRIMARY KEY, request_key uuid, accepted boolean NOT NULL DEFAULT false
    )`);
    await db.database.query(`CREATE TABLE agent_management_test_receipts(
      id uuid PRIMARY KEY, result jsonb NOT NULL
    )`);
    await db.database.query('INSERT INTO users(id,supabase_id,email) VALUES($1,$2,$3)',
      [actorUserId, actorUserId, `${actorUserId}@example.invalid`]);
    await db.database.query("INSERT INTO works(id,user_id,title) VALUES($1,$2,'management fixture')",
      [workId, actorUserId]);
  }, 180_000);

  afterAll(async () => db?.close(), 120_000);

  it('見積作成とstep receiptが同じtransactionでrollbackされ再試行で一件だけ残る', async () => {
    const service = createService();
    const command = parseAgentCommand({ operation: 'execute_work_action', target_id: workId, payload: {
      action: 'quote_generation_batch', input: { kind: 'pages', episode_id: episodeId,
        selection: 'missing_only', render_style: 'color' },
    } }) as AgentWorkActionCommand;
    const prepared = await service.execute(context(command, 0));
    if (prepared.kind !== 'prepared') throw new Error('expected prepared action');

    await expect(db.database.transaction(async (client) => {
      const completed = await prepared.apply(client);
      await client.query('INSERT INTO agent_management_test_receipts(id,result) VALUES($1,$2)',
        [randomUUID(), JSON.stringify(completed.result)]);
      throw new Error('simulated receipt failure');
    })).rejects.toThrow('simulated receipt failure');
    expect(await count('agent_management_test_batches')).toBe(0);
    expect(await count('agent_management_test_receipts')).toBe(0);

    await db.database.transaction(async (client) => {
      const completed = await prepared.apply(client);
      await client.query('INSERT INTO agent_management_test_receipts(id,result) VALUES($1,$2)',
        [randomUUID(), JSON.stringify(completed.result)]);
    });
    expect(await count('agent_management_test_batches')).toBe(1);
    expect(await count('agent_management_test_receipts')).toBe(1);
  });

  it('作品削除journalと受付receiptが同時にcommitされる', async () => {
    const service = createService();
    const command = parseAgentCommand({ operation: 'execute_work_action', target_id: workId,
      payload: { action: 'delete_work' } }) as AgentWorkActionCommand;
    const prepared = await service.execute(context(command, 0));
    if (prepared.kind !== 'prepared') throw new Error('expected prepared action');
    const receiptId = randomUUID();
    await db.database.transaction(async (client) => {
      const completed = await prepared.apply(client);
      await client.query('INSERT INTO agent_management_test_receipts(id,result) VALUES($1,$2)',
        [receiptId, JSON.stringify(completed.result)]);
    });

    const deletion = await db.database.query<{ id: string; status: string }>(
      'SELECT id,status FROM work_deletion_requests WHERE work_id=$1', [workId]);
    expect(deletion.rows).toHaveLength(1);
    expect(deletion.rows[0]?.status).toBe('pending');
    expect((await db.database.query('SELECT 1 FROM agent_management_test_receipts WHERE id=$1', [receiptId])).rows)
      .toHaveLength(1);
    expect((await db.database.query<{ deletion_started_at: Date | null }>(
      'SELECT deletion_started_at FROM works WHERE id=$1', [workId])).rows[0]?.deletion_started_at).not.toBeNull();
  });

  it('承認済みdelete_workは削除journal・receipt・終了message・runを同一transactionで確定する', async () => {
    const fixture = await createApprovedDeletionFixture(true);
    const other = await addOtherActiveProposal(fixture.runId, fixture.workId);
    await db.database.query(`ALTER TABLE agent_run_steps ADD CONSTRAINT agent_management_terminal_receipt_failure
      CHECK (status <> 'completed') NOT VALID`);
    try {
      await expect(fixture.operation.executeApproved(fixture.input)).rejects.toThrow();
      expect(await deletionCount(fixture.workId)).toBe(0);
      expect((await db.database.query<{ deletion_started_at: Date | null }>(
        'SELECT deletion_started_at FROM works WHERE id=$1', [fixture.workId])).rows[0]?.deletion_started_at).toBeNull();
      expect((await db.database.query<{ status: string }>('SELECT status FROM agent_runs WHERE id=$1', [fixture.runId])).rows[0]?.status)
        .toBe('running');
    } finally {
      await db.database.query('ALTER TABLE agent_run_steps DROP CONSTRAINT agent_management_terminal_receipt_failure');
    }

    const outcome = await fixture.operation.executeApproved(fixture.input);
    expect(outcome.kind).toBe('terminal');
    expect(await deletionCount(fixture.workId)).toBe(1);
    expect((await db.database.query<{ status: string }>(
      'SELECT status FROM agent_run_steps WHERE run_id=$1 ORDER BY status', [fixture.runId])).rows)
      .toEqual([{ status: 'cancelled' }, { status: 'completed' }]);
    expect((await db.database.query<{ status: string }>('SELECT status FROM agent_proposals WHERE id=$1', [fixture.proposal.id])).rows[0]?.status)
      .toBe('executed');
    expect((await db.database.query<{ status: string }>('SELECT status FROM agent_run_steps WHERE id=$1', [other.stepId])).rows[0]?.status)
      .toBe('cancelled');
    expect((await db.database.query<{ status: string }>('SELECT status FROM agent_proposals WHERE id=$1', [other.proposalId])).rows[0]?.status)
      .toBe('superseded');
    expect((await db.database.query<{ status: string }>('SELECT status FROM agent_runs WHERE id=$1', [fixture.runId])).rows[0]?.status)
      .toBe('completed');
    expect((await db.database.query<{ text: string }>(
      "SELECT text FROM agent_chat_messages WHERE run_id=$1 AND role='assistant'", [fixture.runId])).rows)
      .toEqual([{ text: '作品の削除要求を受け付けました。' }]);

    await expect(fixture.operation.executeApproved(fixture.input)).rejects.toThrow();
    expect(await deletionCount(fixture.workId)).toBe(1);
  });

  it('delete_workは明示的なapprove decisionがなければ削除開始をrollbackする', async () => {
    const fixture = await createApprovedDeletionFixture(false);
    await expect(fixture.operation.executeApproved(fixture.input)).rejects.toThrow();
    expect(await deletionCount(fixture.workId)).toBe(0);
    expect((await db.database.query<{ deletion_started_at: Date | null }>(
      'SELECT deletion_started_at FROM works WHERE id=$1', [fixture.workId])).rows[0]?.deletion_started_at).toBeNull();
  });

  it('delete_workはDB上の承認commandが別作品を指す場合に削除開始をrollbackする', async () => {
    const fixture = await createApprovedDeletionFixture(true, randomUUID());

    await expect(fixture.operation.executeApproved(fixture.input)).rejects.toThrow();
    expect(await deletionCount(fixture.workId)).toBe(0);
    expect((await db.database.query<{ deletion_started_at: Date | null }>(
      'SELECT deletion_started_at FROM works WHERE id=$1', [fixture.workId])).rows[0]?.deletion_started_at).toBeNull();
  });

  function createService(): AgentWorkManagementToolService {
    return new AgentWorkManagementToolService({
      bind: (client) => {
        const boundDatabase = bindTransaction(client);
        const batches = testBatches(client);
        return {
          authorizeWrite: async () => undefined,
          authorizeGenerate: async () => undefined,
          batches,
          batchRequestKeys: { read: async () => batchId },
          deletions: new WorkDeletionService(
            new PostgresWorkDeletionRepository(boundDatabase, 'canonical', { agentImageStorageSchemaAvailable: true }),
            { scanPrefix: async () => ({ keys: [], next: null }), erase: async () => undefined },
          ),
          jobs: { cancelJob: async () => ({ status: 'cancelled' }) },
        };
      },
      pricingBatches: testBatches(db.database),
      revisions: { read: async () => 'before' },
    });
  }

  function testBatches(client: DatabaseClient): AgentGenerationBatchManagementPort {
    return {
      issue: async () => {
        await client.query('INSERT INTO agent_management_test_batches(id) VALUES($1)', [batchId]);
        return batch('quoted');
      },
      get: async () => batch('quoted'),
      accept: async (_userId, _id, body) => {
        await client.query(`INSERT INTO agent_management_test_batches(id,request_key,accepted) VALUES($1,$2,true)
          ON CONFLICT(id) DO UPDATE SET request_key=EXCLUDED.request_key,accepted=true`, [batchId, body.request_key]);
        return batch('running');
      },
      resume: async () => batch('running'),
      cancel: async () => ({ batch: batch('cancelled'), active_job_ids: [] }),
    };
  }

  function batch(status: 'quoted' | 'running' | 'cancelled') {
    const now = new Date();
    return {
      batch_id: batchId, work_id: workId, kind: 'pages' as const, episode_id: episodeId, status,
      selection: 'missing_only' as const, render_style: 'color' as const, image_model: 'gpt-image-2.5-sunburst',
      pricing_version: 'test-v1', maximum_credits: 1, auto_confirm: status !== 'quoted',
      expires_at: new Date(now.getTime() + 60_000).toISOString(),
      accepted_at: status === 'quoted' ? null : now.toISOString(), created_at: now.toISOString(), updated_at: now.toISOString(),
      progress: { total: 1, completed: 0, skipped: 0, failed: 0, active: 0, pending: 1 },
      items: [], blockers: [], active_job_ids: [],
    };
  }

  function context(command: AgentWorkActionCommand, amountCredits: number) {
    return { command, expectedRevision: 'before', scope: { actorUserId, organizationId: null, workId },
      item: { amountCredits }, step: { idempotencyKey: randomUUID() } } as unknown as
      AgentActionExecutionContext & { command: AgentWorkActionCommand };
  }

  async function count(table: 'agent_management_test_batches' | 'agent_management_test_receipts'): Promise<number> {
    const result = await db.database.query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM ${table}`);
    return Number(result.rows[0]?.count ?? 0);
  }

  async function deletionCount(targetWorkId: string): Promise<number> {
    const result = await db.database.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM work_deletion_requests WHERE work_id=$1', [targetWorkId]);
    return Number(result.rows[0]?.count ?? 0);
  }

  async function createApprovedDeletionFixture(withDecision: boolean, storedCommandTargetId?: string): Promise<{
    operation: AgentOperationService;
    input: Parameters<AgentOperationService['executeApproved']>[0];
    proposal: AgentProposalRecord;
    runId: string;
    workId: string;
  }> {
    const fixtureWorkId = randomUUID();
    const chatId = randomUUID();
    const requestId = randomUUID();
    const runId = randomUUID();
    const proposalId = randomUUID();
    const itemId = randomUUID();
    const leaseToken = randomUUID();
    const decisionKey = randomUUID();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 60_000);
    const digest = 'a'.repeat(64);
    const baseRevision = 'work:before';
    const command = parseAgentCommand({ operation: 'execute_work_action', target_id: fixtureWorkId,
      payload: { action: 'delete_work' } }) as AgentWorkActionCommand;
    const envelope = { approved_command: command, before_values: {} };
    const storedCommand = storedCommandTargetId === undefined ? command : parseAgentCommand({
      operation: 'execute_work_action', target_id: storedCommandTargetId, payload: { action: 'delete_work' },
    });
    const storedEnvelope = { approved_command: storedCommand, before_values: {} };

    await db.database.query("INSERT INTO works(id,user_id,title) VALUES($1,$2,'terminal deletion fixture')",
      [fixtureWorkId, actorUserId]);
    await db.database.query(`INSERT INTO agent_chats(id,work_id,scope_type,created_by_user_id,latest_sequence)
      VALUES($1,$2,'work',$3,1)`, [chatId, fixtureWorkId, actorUserId]);
    await db.database.query(`INSERT INTO agent_chat_messages(
      id,chat_id,sequence,role,actor_user_id,text,client_request_id,request_hash,context)
      VALUES($1,$2,1,'user',$3,'delete this work',$4,$5,'{}'::jsonb)`,
    [requestId, chatId, actorUserId, randomUUID(), 'b'.repeat(64)]);
    await db.database.query(`INSERT INTO agent_runs(
      id,chat_id,request_message_id,actor_user_id,status,state_version,processing_token,lease_expires_at,worker_id)
      VALUES($1,$2,$3,$4,'running',1,$5,NOW()+INTERVAL '5 minutes','management-test')`,
    [runId, chatId, requestId, actorUserId, leaseToken]);
    await db.database.query('UPDATE agent_chat_messages SET run_id=$2 WHERE id=$1', [requestId, runId]);
    await db.database.query(`INSERT INTO agent_proposals(
      id,run_id,version,digest,status,summary,impact,outside_scope,amount_credits,expires_at)
      VALUES($1,$2,1,$3,'approved','delete','permanent deletion',false,0,$4)`,
    [proposalId, runId, digest, expiresAt]);
    await db.database.query(`INSERT INTO agent_proposal_items(
      id,proposal_id,ordinal,operation,target_type,target_id,base_revision,label,before_summary,after_summary,
      amount_credits,command)
      VALUES($1,$2,0,'update_page','work',$3,$4,'delete work','present','pending',0,$5::jsonb)`,
    [itemId, proposalId, fixtureWorkId, baseRevision, JSON.stringify(storedEnvelope)]);
    if (withDecision) {
      await db.database.query(`INSERT INTO agent_proposal_decisions(
        proposal_id,actor_user_id,decision,proposal_version,proposal_digest,idempotency_key)
        VALUES($1,$2,'approve',1,$3,$4)`, [proposalId, actorUserId, digest, decisionKey]);
    }

    const chat: AgentChatRecord = { id: chatId, workId: fixtureWorkId,
      scope: { type: 'work', id: fixtureWorkId }, maxSelfRegenerations: 2, settingsVersion: 1,
      createdAt: now, updatedAt: now };
    const run: AgentRunClaim['run'] = { id: runId, chatId, requestMessageId: requestId, actorUserId,
      organizationId: null, status: 'running', waitReason: null, stateVersion: 1, processingToken: leaseToken,
      leaseExpiresAt: new Date(now.getTime() + 300_000), cancelRequestedAt: null, cancelRequestedBy: null,
      partialInfo: {}, errorCode: null, createdAt: now, updatedAt: now, completedAt: null };
    const proposal: AgentProposalRecord = { id: proposalId, runId, version: 1, digest, status: 'approved',
      summary: 'delete', impact: 'permanent deletion', outsideScope: false, amountCredits: 0,
      createdAt: now, expiresAt, items: [{ id: itemId, proposalId, ordinal: 0, operation: 'update_page',
        targetType: 'work', targetId: fixtureWorkId, baseRevision, label: 'delete work', beforeSummary: 'present',
        afterSummary: 'pending', amountCredits: 0, dependsOn: [], command: envelope }] };
    const repository = new PostgresAgentRepository(db.database);
    const actions = new AgentWorkManagementToolService({
      bind: (client) => ({
        authorizeWrite: async (scope) => {
          const result = await client.query('SELECT 1 FROM works WHERE id=$1 AND user_id=$2 AND deletion_started_at IS NULL',
            [scope.workId, scope.actorUserId]);
          if (result.rowCount !== 1) throw new Error('work access unavailable');
        },
        authorizeGenerate: async () => undefined,
        batches: testBatches(client),
        batchRequestKeys: { read: async () => batchId },
        deletions: new WorkDeletionService(
          new PostgresWorkDeletionRepository(bindTransaction(client), 'canonical', { agentImageStorageSchemaAvailable: true }),
          { scanPrefix: async () => ({ keys: [], next: null }), erase: async () => undefined },
        ),
        jobs: { cancelJob: async () => ({ status: 'cancelled' }) },
      }),
      pricingBatches: testBatches(db.database),
      revisions: { read: async () => baseRevision },
    });
    const generation: AgentGenerationExecutionPort = { execute: async () => { throw new Error('not used'); } };
    const operation = new AgentOperationService(repository, null as unknown as AgentMutationService, generation, actions);
    return { operation, input: { scope: { actorUserId, organizationId: null, workId: fixtureWorkId },
      chat, claim: { run, leaseToken, reclaimed: false }, proposal }, proposal, runId, workId: fixtureWorkId };
  }

  async function addOtherActiveProposal(runId: string, targetWorkId: string): Promise<{
    proposalId: string;
    stepId: string;
  }> {
    const proposalId = randomUUID();
    const itemId = randomUUID();
    const stepId = randomUUID();
    const command = parseAgentCommand({ operation: 'execute_work_action', target_id: targetWorkId,
      payload: { action: 'delete_work' } });
    await db.database.query(`INSERT INTO agent_proposals(
      id,run_id,version,digest,status,summary,impact,outside_scope,amount_credits,expires_at)
      VALUES($1,$2,2,$3,'pending','other work','will be stopped',false,0,NOW()+INTERVAL '5 minutes')`,
    [proposalId, runId, 'c'.repeat(64)]);
    await db.database.query(`INSERT INTO agent_proposal_items(
      id,proposal_id,ordinal,operation,target_type,target_id,base_revision,label,before_summary,after_summary,
      amount_credits,command)
      VALUES($1,$2,0,'update_page','work',$3,'work:before','other step','present','pending',0,$4::jsonb)`,
    [itemId, proposalId, targetWorkId, JSON.stringify({ approved_command: command, before_values: {} })]);
    await db.database.query(`INSERT INTO agent_run_steps(
      id,run_id,proposal_item_id,ordinal,label,operation,target_type,target_id,idempotency_key)
      VALUES($1,$2,$3,10,'other step','update_page','work',$4,$5)`,
    [stepId, runId, itemId, targetWorkId, randomUUID()]);
    return { proposalId, stepId };
  }
});
