import type { QueryResultRow } from 'pg';
import { ConflictError } from '../../domain/errors/index.js';
import type { DatabaseClient, TransactionRunner } from '../../lib/db.js';
import type { AgentCancellationRecoveryPort } from './AgentRunProcessor.js';
import type { AgentRunClaim } from './AgentRepository.js';
import type { PostgresGenerationJobRepository } from '../../repositories/GenerationJobRepository.js';
import { AgentCancellationSettlementPendingError } from './AgentRunSignals.js';

export interface AgentPrivilegedJobCancellationPort {
  /** Server-only: ownership comes from the locked run/job relation, not current membership. */
  cancel(input:{jobId:string;actorUserId:string;organizationId:string|null}):Promise<{status:'queued'|'processing'|'completed'|'failed'|'cancelled'}|null>;
}

export class AgentPrivilegedJobCancellationAdapter implements AgentPrivilegedJobCancellationPort{
  public constructor(private readonly jobs:Pick<PostgresGenerationJobRepository,'cancelAgentGenerationJob'>){}
  public async cancel(input:{jobId:string;actorUserId:string;organizationId:string|null}):Promise<{status:'queued'|'processing'|'completed'|'failed'|'cancelled'}|null>{
    const job=await this.jobs.cancelAgentGenerationJob(input.jobId,input.actorUserId,input.organizationId);
    return job===null?null:{status:job.status};
  }
}

interface RecoveryRow extends QueryResultRow { step_id:string; step_status:string; job_id:string|null; job_status:string|null }

export class AgentCancellationRecoveryService implements AgentCancellationRecoveryPort {
  public constructor(
    private readonly database:DatabaseClient&TransactionRunner,
    private readonly jobs:AgentPrivilegedJobCancellationPort,
  ){}

  public async recoverIfRequested(claim:AgentRunClaim):Promise<{stepIds:string[];completedSteps:number;totalSteps:number}|null>{
    const rows=await this.read(claim,true);
    if(rows===null)return null;
    for(const row of rows){
      if(row.job_id===null||!(row.job_status==='queued'||row.job_status==='processing'))continue;
      const cancelled=await this.jobs.cancel({jobId:row.job_id,actorUserId:claim.run.actorUserId,organizationId:claim.run.organizationId});
      if(cancelled!==null&&(cancelled.status==='queued'||cancelled.status==='processing')){
        throw new AgentCancellationSettlementPendingError();
      }
    }
    const settled=await this.read(claim,false);
    if(settled===null)throw new ConflictError('Agent cancellation lease is stale');
    if(settled.some((row)=>row.job_status==='queued'||row.job_status==='processing')){
      throw new AgentCancellationSettlementPendingError();
    }
    return {stepIds:settled.filter((row)=>!finished(row.step_status)).map((row)=>row.step_id),
      completedSteps:settled.filter((row)=>row.step_status==='completed').length,totalSteps:settled.length};
  }

  private async read(claim:AgentRunClaim,allowNotRequested:boolean):Promise<RecoveryRow[]|null>{
    return this.database.transaction(async(client)=>{
      const run=await client.query(`SELECT id,cancel_requested_at FROM agent_runs
        WHERE id=$1::uuid AND processing_token=$2::uuid AND lease_expires_at>NOW()
          AND status IN ('running','waiting_job','waiting_user','cancel_requested') FOR SHARE`,[claim.run.id,claim.leaseToken]);
      if(run.rows[0]===undefined)return null;
      if(run.rows[0].cancel_requested_at===null)return allowNotRequested?null:null;
      const result=await client.query<RecoveryRow>(`SELECT step.id AS step_id,step.status AS step_status,
        link.job_id,job.status AS job_status FROM agent_run_steps step
        LEFT JOIN agent_step_generation_jobs link ON link.step_id=step.id
        LEFT JOIN generation_jobs job ON job.id=link.job_id
        WHERE step.run_id=$1::uuid ORDER BY step.ordinal,link.attempt_number`,[claim.run.id]);
      const byStep=new Map<string,RecoveryRow>();
      for(const row of result.rows){const previous=byStep.get(row.step_id);if(previous===undefined||active(row.job_status)||!active(previous.job_status))byStep.set(row.step_id,row);}
      return [...byStep.values()];
    });
  }
}
function active(status:string|null):boolean{return status==='queued'||status==='processing'}
function finished(status:string):boolean{return ['completed','failed','skipped','cancelled','undo_completed','undo_conflict'].includes(status)}
