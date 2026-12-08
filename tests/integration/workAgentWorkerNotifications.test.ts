import { randomUUID } from 'node:crypto';
import { Pool, type QueryResultRow } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DatabaseClient, TransactionRunner } from '../../src/lib/db.js';
import { runPendingMigrations } from '../../src/lib/migrations.js';
import { PostgresAgentNotificationRepository } from '../../src/repositories/AgentNotificationRepository.js';
import { PostgresAgentRepository } from '../../src/repositories/AgentRepository.js';
import { AgentNotificationService } from '../../src/services/agent/AgentNotificationService.js';
import { withPostgresTestMigrationLock } from './postgresTestMigrationLock.js';

const databaseUrl=process.env.DATABASE_URL;const dbDescribe=process.env.APP_ENV==='test'&&databaseUrl?describe:describe.skip;
dbDescribe('work agent worker notifications',()=>{let admin:Pool,pool:Pool,database:DatabaseClient&TransactionRunner;
  const schema=`work_agent_notify_${process.pid}_${Date.now()}`;
  beforeAll(async()=>{admin=new Pool({connectionString:databaseUrl});await admin.query(`CREATE SCHEMA ${schema}`);
    pool=new Pool({connectionString:databaseUrl,options:`-c search_path=${schema},public`,max:8});database=testDatabase(pool);
    await withPostgresTestMigrationLock(admin,()=>runPendingMigrations(database));},120_000);
  afterAll(async()=>{if(pool)await pool.end();if(admin){await admin.query(`DROP SCHEMA ${schema} CASCADE`);await admin.end();}});
  it('capability登録済tokenだけに重複なしでagent payloadを配信する',async()=>{const f=await fixture(pool);const repository=new PostgresAgentNotificationRepository(database);
    expect((await repository.enqueueForRun(f.runId))?.deliveryCount).toBe(0);await repository.setWorkChatAgentV1(f.userId,f.installationId,true);
    expect(await repository.enqueueForRun(f.runId)).toMatchObject({created:false});
    expect((await pool.query(`SELECT COUNT(*)::int AS count FROM agent_notification_deliveries`)).rows[0].count).toBe(1);
    const send=vi.fn(async()=>({outcome:'sent' as const}));const service=new AgentNotificationService(repository,{decrypt:async()=>f.deviceToken},{send});
    await expect(service.dispatchPending()).resolves.toMatchObject({claimed:1,sent:1});expect(send).toHaveBeenCalledWith(expect.objectContaining({
      data:{target_tab:'AgentChat',organization_id:null,work_id:f.workId,agent_chat_id:f.chatId,agent_run_id:f.runId,event:'terminal'}}));
    expect((await pool.query(`SELECT status FROM agent_notification_deliveries`)).rows[0].status).toBe('sent');});
  it('worker failureを期限までclaimせず上限または非retryableでfence付きfailedにする',async()=>{const f=await fixture(pool,'queued');const repository=new PostgresAgentRepository(database);
    const first=await repository.claimNextRun({workerId:'worker-a',leaseDurationMs:30_000});expect(first?.run.id).toBe(f.runId);
    await expect(repository.settleWorkerFailure({runId:f.runId,leaseToken:first!.leaseToken,errorCode:'TRANSIENT',retryable:true,maxAttempts:2,
      nextAttemptAt:new Date(Date.now()+60_000)})).resolves.toMatchObject({outcome:'retry_scheduled',attemptCount:1});
    await expect(repository.claimNextRun({workerId:'worker-b',leaseDurationMs:30_000})).resolves.toBeNull();
    await pool.query(`UPDATE agent_run_worker_failures SET next_attempt_at=NOW()-INTERVAL '1 second' WHERE run_id=$1`,[f.runId]);
    const second=await repository.claimNextRun({workerId:'worker-b',leaseDurationMs:30_000});expect(second?.reclaimed).toBe(false);
    await expect(repository.settleWorkerFailure({runId:f.runId,leaseToken:second!.leaseToken,errorCode:'INVALID',retryable:false,maxAttempts:2,
      nextAttemptAt:new Date()})).resolves.toMatchObject({outcome:'terminal_failed',attemptCount:2});
    expect((await pool.query(`SELECT status,processing_token,completed_at IS NOT NULL AS completed FROM agent_runs WHERE id=$1`,[f.runId])).rows[0])
      .toEqual({status:'failed',processing_token:null,completed:true});});
  it('権限失効sweepを通知回復より先に実行する',async()=>{const calls:string[]=[];const f=await fixture(pool,'queued');
    const repository={settleUnauthorizedWaitingRuns:vi.fn(async()=>{calls.push('sweep');return 1;}),wakeCompletedJobRuns:vi.fn(async()=>{calls.push('wake');return 0;}),
      claimNextRun:vi.fn(async()=>null),renewRunLease:vi.fn(async()=>true),settleWorkerFailure:vi.fn(),deferCancellationRecovery:vi.fn()};
    const notifications={recoverMissing:vi.fn(async()=>{calls.push('notify');return 1;}),captureRun:vi.fn()};
    const {AgentRunWorkerService}=await import('../../src/services/agent/AgentRunWorkerService.js');
    const worker=new AgentRunWorkerService(repository as never,{process:vi.fn()} as never,notifications,{workerId:f.runId});
    await expect(worker.runOnce()).resolves.toMatchObject({outcome:'idle'});expect(calls).toEqual(['sweep','notify','wake']);});
});

async function fixture(pool:Pool,status:'completed'|'queued'='completed'){const userId=randomUUID(),workId=randomUUID(),chatId=randomUUID(),messageId=randomUUID(),runId=randomUUID();
  const installationId=randomUUID(),tokenId=randomUUID(),deviceToken='device-token-1234567890';
  await pool.query(`INSERT INTO users(id,supabase_id,email) VALUES($1::uuid,$1::text,$2)`,[userId,`${userId}@example.invalid`]);
  await pool.query(`INSERT INTO works(id,user_id,title) VALUES($1,$2,'Notify')`,[workId,userId]);
  await pool.query(`INSERT INTO agent_chats(id,work_id,scope_type,created_by_user_id) VALUES($1,$2,'work',$3)`,[chatId,workId,userId]);
  await pool.query(`INSERT INTO agent_chat_messages(id,chat_id,sequence,role,actor_user_id,text,client_request_id,request_hash)
    VALUES($1,$2,1,'user',$3,'request',$4,$5)`,[messageId,chatId,userId,randomUUID(),'a'.repeat(64)]);
  await pool.query(`INSERT INTO agent_runs(id,chat_id,request_message_id,actor_user_id,status,completed_at)
    VALUES($1,$2,$3,$4,$5,CASE WHEN $5='completed' THEN NOW() END)`,[runId,chatId,messageId,userId,status]);
  await pool.query(`INSERT INTO mobile_push_tokens(id,user_id,installation_id,platform,locale,token_hash,token_ciphertext,encryption_key_id)
    VALUES($1,$2,$3,'android','ja',$4,$5,'test-v1')`,[tokenId,userId,installationId,tokenId.replaceAll('-','').repeat(2),`v1.${'c'.repeat(16)}.${'d'.repeat(40)}.${'e'.repeat(22)}`]);
  return{userId,workId,chatId,runId,installationId,deviceToken};}
function testDatabase(pool:Pool):DatabaseClient&TransactionRunner{return{query:<T extends QueryResultRow=QueryResultRow>(sql:string,values?:readonly unknown[])=>pool.query<T>(sql,values as unknown[]|undefined),
  transaction:async<T>(work:(client:DatabaseClient)=>Promise<T>)=>{const client=await pool.connect();try{await client.query('BEGIN');const value=await work({query:<R extends QueryResultRow=QueryResultRow>(sql:string,values?:readonly unknown[])=>client.query<R>(sql,values as unknown[]|undefined)});await client.query('COMMIT');return value;}catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}}};}
