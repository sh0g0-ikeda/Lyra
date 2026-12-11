import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSyntheticPostgresDatabase, type SyntheticPostgresDatabase } from './postgresTestDatabase.js';
import { runPendingMigrations } from '../../src/lib/migrations.js';
import { PostgresEntityGenerationExecutionRepository } from '../../src/repositories/EntityGenerationExecutionRepository.js';
import { claimGenerationJobWithRetry } from '../../src/domain/generation/GenerationJobClaimRetry.js';

const suite=process.env.APP_ENV==='test' && process.env.DATABASE_URL ? describe : describe.skip;
// Real PostgreSQL regression for the observed works-row NOWAIT conflict. A failed
// claim must leave the job queued, then claim the same job after the lock releases.
suite('Orihime image claim rollback',()=>{
  let synthetic:SyntheticPostgresDatabase;
  beforeAll(async()=>{
    synthetic=await createSyntheticPostgresDatabase({databaseUrl:process.env.DATABASE_URL!,prefix:'releasecompat'});
    await runPendingMigrations(synthetic.database);
  },120000);
  afterAll(async()=>{await synthetic?.close();});
  it('作品の行ロックでclaimが中断した場合は未着手のまま残しロック解放後に同じjobをclaimする',async()=>{
    const userId=randomUUID(),workId=randomUUID(),entityId=randomUUID(),jobId=randomUUID();
    await synthetic.pool.query('INSERT INTO users(id,supabase_id,email) VALUES($1::uuid,$1::text,$2)',[userId,`${userId}@example.invalid`]);
    await synthetic.pool.query("INSERT INTO works(id,user_id,title) VALUES($1,$2,'Claim rollback')",[workId,userId]);
    await synthetic.pool.query("INSERT INTO entities(id,work_id,user_id,entity_type,name) VALUES($1,$2,$3,'character','愛')",[entityId,workId,userId]);
    await synthetic.pool.query("INSERT INTO generation_jobs(id,user_id,job_type,status,credit_cost,params) VALUES($1,$2,'entity_generate','queued',0,$3::jsonb)",[jobId,userId,JSON.stringify({entity_id:entityId,entity_type:'character'})]);
    const repository=new PostgresEntityGenerationExecutionRepository(synthetic.database);
    const blocker=await synthetic.pool.connect();
    try{
      await blocker.query('BEGIN');
      await blocker.query('SELECT id FROM works WHERE id=$1 FOR UPDATE',[workId]);
      await expect(claimGenerationJobWithRetry(()=>repository.claimQueuedEntityGenerationJob(jobId))).rejects.toMatchObject({phase:'preclaim',safeCode:'db_lock_unavailable'});
      expect((await synthetic.pool.query('SELECT status,started_at FROM generation_jobs WHERE id=$1',[jobId])).rows).toEqual([{status:'queued',started_at:null}]);
    }finally{await blocker.query('ROLLBACK');blocker.release();}
    await expect(claimGenerationJobWithRetry(()=>repository.claimQueuedEntityGenerationJob(jobId))).resolves.toMatchObject({id:jobId,status:'processing'});
    expect((await synthetic.pool.query('SELECT count(*)::int AS count FROM generation_jobs WHERE id=$1',[jobId])).rows[0]?.count).toBe(1);
  },30000);
});
