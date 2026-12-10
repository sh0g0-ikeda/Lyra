import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agentMessagesResponseSchema } from '../../packages/api-contract/src/workAgent.js';
import { canonicalHash, canonicalJson } from '../../src/domain/agent/AgentPolicy.js';
import { runPendingMigrations } from '../../src/lib/migrations.js';
import { PostgresAgentArtifactRepository } from '../../src/repositories/AgentArtifactRepository.js';
import { PostgresAgentRepository } from '../../src/repositories/AgentRepository.js';
import { AgentApplicationService } from '../../src/services/agent/AgentApplicationService.js';
import { AgentArtifactService } from '../../src/services/agent/AgentArtifactService.js';
import { createSyntheticPostgresDatabase, type SyntheticPostgresDatabase } from './postgresTestDatabase.js';

const pgDescribe = process.env.APP_ENV === 'test' && process.env.DATABASE_URL ? describe : describe.skip;

pgDescribe('配布済みagent v1のチャット契約', () => {
  let synthetic: SyntheticPostgresDatabase;

  beforeAll(async () => {
    synthetic = await createSyntheticPostgresDatabase({
      databaseUrl: process.env.DATABASE_URL!,
      prefix: 'releasecompat',
    });
    await runPendingMigrations(synthetic.database);
  }, 120_000);

  afterAll(async () => {
    await synthetic?.close();
  });

  it('v2のassistant画像をv1 strict契約でも表示し新項目だけを除外する', async () => {
    const actorUserId = randomUUID();
    const workId = randomUUID();
    const chapterId = randomUUID();
    const episodeId = randomUUID();
    const pageId = randomUUID();
    const artifactId = randomUUID();
    const proposalId = randomUUID();
    const proposalItemId = randomUUID();
    const stepId = randomUUID();
    const exportJobId = randomUUID();
    const scope = { actorUserId, organizationId: null } as const;

    await synthetic.pool.query('INSERT INTO users(id,supabase_id,email) VALUES($1::uuid,$1::text,$2)', [
      actorUserId,
      `${actorUserId}@example.invalid`,
    ]);
    await synthetic.pool.query("INSERT INTO works(id,user_id,title) VALUES($1,$2,'旧client契約')", [workId, actorUserId]);
    await synthetic.pool.query('INSERT INTO chapters(id,work_id,"order",title) VALUES($1,$2,1,$3)', [chapterId, workId, '章']);
    await synthetic.pool.query('INSERT INTO episodes(id,chapter_id,"order",title) VALUES($1,$2,1,$3)', [episodeId, chapterId, '話']);
    await synthetic.pool.query('INSERT INTO pages(id,episode_id,page_number) VALUES($1,$2,1)', [pageId, episodeId]);

    const repository = new PostgresAgentRepository(synthetic.database);
    const chat = await repository.resolveChat({ ...scope, scope: { type: 'episode', id: episodeId } });
    const request = await repository.enqueueUserMessage({
      ...scope,
      chatId: chat.id,
      clientRequestId: randomUUID(),
      text: '保存済みページ画像を見せて',
      attachmentIds: [],
      context: { origin: 'orihime_v2' },
    });
    const runId = request.run.id;

    const choiceUnsigned = {
      id: randomUUID(),
      run_id: runId,
      version: 1,
      prompt: '次の操作を選んでください',
      options: [
        { id: randomUUID(), label: '続行', value: 'continue' },
        { id: randomUUID(), label: '停止', value: 'stop' },
      ],
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    };
    const choiceCard = { ...choiceUnsigned, digest: canonicalHash(choiceUnsigned) };
    const command = {
      operation: 'execute_work_action',
      target_id: pageId,
      payload: { action: 'show_page_image' },
    };

    await synthetic.pool.query(`UPDATE agent_runs SET status='completed',completed_at=NOW() WHERE id=$1`, [runId]);
    await synthetic.pool.query(`INSERT INTO agent_proposals(
      id,run_id,version,digest,status,summary,impact,outside_scope,amount_credits,expires_at
    ) VALUES($1,$2,1,$3,'executed','保存画像を表示','読み取りのみ',false,0,NOW()+INTERVAL '1 hour')`, [
      proposalId,
      runId,
      'a'.repeat(64),
    ]);
    await synthetic.pool.query(`INSERT INTO agent_proposal_items(
      id,proposal_id,ordinal,operation,target_type,target_id,base_revision,label,
      before_summary,after_summary,amount_credits,depends_on,command
    ) VALUES($1,$2,0,'update_page','page',$3,'page:1','保存済み画像を表示','','表示',0,'{}'::uuid[],$4::jsonb)`, [
      proposalItemId,
      proposalId,
      pageId,
      canonicalJson(command),
    ]);
    await synthetic.pool.query(`INSERT INTO agent_run_steps(
      id,run_id,proposal_item_id,ordinal,label,operation,target_type,target_id,idempotency_key,
      status,after_revision,result,completed_at
    ) VALUES($1,$2,$3,0,'保存済み画像を表示','update_page','page',$4,$5,
      'completed','page:1',$6::jsonb,NOW())`, [
      stepId,
      runId,
      proposalItemId,
      pageId,
      randomUUID(),
      JSON.stringify({ workflow: 'export_episode', status: 'completed', job_id: exportJobId, filename: '作品.pdf', format: 'pdf' }),
    ]);
    await synthetic.pool.query(`INSERT INTO agent_image_artifacts(
      id,chat_id,run_id,step_id,owner_user_id,work_id,kind,status,purpose,mime_type,size_bytes,s3_key
    ) VALUES($1,$2,$3,$4,$5,$6,'reference','available','result','image/png',1024,$7)`, [
      artifactId,
      chat.id,
      runId,
      stepId,
      actorUserId,
      workId,
      `saved/${actorUserId}/agent/${artifactId}.png`,
    ]);
    await synthetic.pool.query(`INSERT INTO agent_chat_messages(
      chat_id,sequence,role,run_id,text,attachment_ids,context
    ) VALUES($1,2,'assistant',$2,'保存済み画像です',ARRAY[$3]::uuid[],$4::jsonb)`, [
      chat.id,
      runId,
      artifactId,
      JSON.stringify({ choice_card: canonicalJson(choiceCard) }),
    ]);
    await synthetic.pool.query('UPDATE agent_chats SET latest_sequence=2 WHERE id=$1', [chat.id]);

    const application = new AgentApplicationService({
      enabled: true,
      database: synthetic.database,
      repository,
      artifacts: new AgentArtifactService(
        new PostgresAgentArtifactRepository(synthetic.database),
        {
          signedUrl: async (key) => `https://signed.example.invalid/${key}`,
          store: async () => { throw new Error('unexpected upload'); },
        },
      ),
      proposals: { preflight: async () => 'valid' },
      humanActions: {
        adopt: async () => { throw new Error('unexpected adoption'); },
        previewUndo: async () => { throw new Error('unexpected undo'); },
        confirmUndo: async () => { throw new Error('unexpected undo'); },
      },
    });

    const v2 = await application.episodeMessagesWithChoiceCards(scope, chat.id, { limit: 20, cursor: null });
    expect(v2.choice_cards).toHaveLength(1);
    expect(v2.downloads).toEqual([expect.objectContaining({ job_id: exportJobId, format: 'pdf' })]);

    const legacy = await application.messages(scope, chat.id, { limit: 20, cursor: null });
    expect(agentMessagesResponseSchema.safeParse(legacy).success).toBe(true);
    expect(legacy).not.toHaveProperty('choice_cards');
    expect(legacy).not.toHaveProperty('downloads');
    expect(legacy.runs[0]?.proposal?.changes[0]?.operation).toBe('update_page');
    expect(legacy.artifacts).toEqual([
      expect.objectContaining({
        id: artifactId,
        image_url: `https://signed.example.invalid/saved/${actorUserId}/agent/${artifactId}.png`,
      }),
    ]);
  });
});
