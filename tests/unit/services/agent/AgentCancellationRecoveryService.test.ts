import {describe,expect,it,vi} from 'vitest';
import type {QueryResultRow} from 'pg';
import {AgentCancellationRecoveryService,AgentPrivilegedJobCancellationAdapter} from '../../../../src/services/agent/AgentCancellationRecoveryService.js';
import type {DatabaseClient,TransactionRunner} from '../../../../src/lib/db.js';
import type {AgentRunClaim} from '../../../../src/services/agent/AgentRepository.js';

describe('AgentCancellationRecoveryService',()=>{
  it('現在membershipなしでもlocked runに結び付くjobをserver scopeで精算する',async()=>{
    let read=0;
    const database={query:vi.fn(),transaction:async<T>(work:(client:DatabaseClient)=>Promise<T>)=>work({query:async<T extends QueryResultRow>(sql:string)=>{
      if(sql.startsWith('UPDATE episode_export_jobs'))return{rows:[],rowCount:0,command:'UPDATE',oid:0,fields:[]};
      read+=1;
      if(read%2===1)return{rows:[{id:'run',cancel_requested_at:new Date()}] as unknown as T[],rowCount:1,command:'SELECT',oid:0,fields:[]};
      return{rows:[{step_id:'step',step_status:'waiting_job',job_id:'job',job_status:read<4?'queued':'cancelled'}] as unknown as T[],rowCount:1,command:'SELECT',oid:0,fields:[]};
    }})} as unknown as DatabaseClient&TransactionRunner;
    const cancel=vi.fn().mockResolvedValue({status:'cancelled'});
    await expect(new AgentCancellationRecoveryService(database,{cancel}).recoverIfRequested(claim()))
      .resolves.toEqual({stepIds:['step'],completedSteps:0,totalSteps:1});
    expect(cancel).toHaveBeenCalledWith({jobId:'job',actorUserId:'user',organizationId:'org'});
  });
  it('privileged adapterはactorとtenantを変えずserver-only repositoryへ渡す',async()=>{
    const cancelAgentGenerationJob=vi.fn().mockResolvedValue({status:'cancelled'});
    const adapter=new AgentPrivilegedJobCancellationAdapter({cancelAgentGenerationJob} as never);
    await expect(adapter.cancel({jobId:'job',actorUserId:'user',organizationId:'org'})).resolves.toEqual({status:'cancelled'});
    expect(cancelAgentGenerationJob).toHaveBeenCalledWith('job','user','org');
  });
});
function claim():AgentRunClaim{return{leaseToken:'lease',reclaimed:false,run:{id:'run',chatId:'chat',requestMessageId:'message',actorUserId:'user',organizationId:'org',
  status:'cancel_requested',waitReason:null,stateVersion:1,processingToken:'lease',leaseExpiresAt:new Date(Date.now()+60000),cancelRequestedAt:new Date(),cancelRequestedBy:'user',completedAt:null,
  errorCode:null,partialInfo:{},createdAt:new Date(),updatedAt:new Date()}};}
