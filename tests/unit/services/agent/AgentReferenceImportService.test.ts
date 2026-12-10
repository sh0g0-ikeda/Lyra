import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { AgentWorkActionCommand } from '../../../../src/domain/agent/AgentCommand.js';
import type { AgentActionExecutionContext } from '../../../../src/services/agent/AgentOperationService.js';
import { AgentReferenceImportService } from '../../../../src/services/agent/AgentReferenceImportService.js';

const actorUserId='11111111-1111-4111-8111-111111111111';
const workId='22222222-2222-4222-8222-222222222222';
const chatId='33333333-3333-4333-8333-333333333333';
const runId='44444444-4444-4444-8444-444444444444';
const stepId='55555555-5555-4555-8555-555555555555';
const entityId='66666666-6666-4666-8666-666666666666';
const artifactId='77777777-7777-4777-8777-777777777777';
const jobId='88888888-8888-4888-8888-888888888888';
const png=Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,1]);

describe('AgentReferenceImportService',()=>{
  it('検証済みartifactを既存quoteで課金しjob linkを同一TX callbackへ渡す',async()=>{
    const transactionClient={query:vi.fn()};
    const persist=vi.fn(async()=>undefined);
    const acceptLinkedImport=vi.fn(async(input:{onJobPersisted(client:typeof transactionClient,jobId:string):Promise<void>})=>{
      await input.onJobPersisted(transactionClient,jobId);
      return{quote:{acceptedJobId:jobId}};
    });
    const tokens={createOrRefreshTrusted:vi.fn(async(input:unknown)=>input)};
    const service=new AgentReferenceImportService({
      artifacts:{get:vi.fn(async()=>artifact())} as never,
      images:{loadByS3Key:vi.fn(async()=>({imageData:png,mimeType:'image/png' as const}))},
      uploads:{storeTrustedUpload:vi.fn(async()=>({eTag:'"etag"'})),createPresignedPutUrl:vi.fn(),loadUploadedImage:vi.fn(),stabilizeUploadedImage:vi.fn()},
      tokens:tokens as never,
      entities:{findReferenceContextByIdAndUserId:vi.fn(async()=>({entityId,workId,entityType:'character'}))} as never,
      quotes:{issue:vi.fn(async()=>({quote:{id:randomUUID(),plan:{amountCredits:1}},quoteToken:'server-only'})),acceptLinkedImport} as never,
      admission:{persist},now:()=>new Date('2026-12-10T00:00:00Z'),
    });
    await expect(service.start(context(),artifactId)).resolves.toEqual({jobId,durablyLinked:true});
    expect(tokens.createOrRefreshTrusted).toHaveBeenCalledWith(expect.objectContaining({
      userId:actorUserId,entityId,sizeBytes:png.length,s3Key:`tmp/${actorUserId}/entities/imports/${stepId}.png`,
    }));
    expect(persist).toHaveBeenCalledWith(expect.objectContaining({step:expect.objectContaining({id:stepId})}),jobId,
      expect.objectContaining({artifact_id:artifactId,entity_id:entityId}),transactionClient);
  });

  it('artifactのcontent hashが一致しない場合はquote前に拒否する',async()=>{
    const issue=vi.fn();
    const service=new AgentReferenceImportService({
      artifacts:{get:vi.fn(async()=>artifact({contentSha256:'0'.repeat(64)}))} as never,
      images:{loadByS3Key:vi.fn(async()=>({imageData:png,mimeType:'image/png' as const}))},
      uploads:{storeTrustedUpload:vi.fn(),createPresignedPutUrl:vi.fn(),loadUploadedImage:vi.fn(),stabilizeUploadedImage:vi.fn()},
      tokens:{createOrRefreshTrusted:vi.fn()} as never,
      entities:{findReferenceContextByIdAndUserId:vi.fn(async()=>({entityId,workId,entityType:'character'}))} as never,
      quotes:{issue,acceptLinkedImport:vi.fn()} as never,admission:{persist:vi.fn()},
    });
    await expect(service.start(context(),artifactId)).rejects.toThrow('content changed');
    expect(issue).not.toHaveBeenCalled();
  });
});

function context():AgentActionExecutionContext&{command:AgentWorkActionCommand}{
  const command={operation:'execute_work_action',target_id:entityId,payload:{action:'analyze_reference_attachment',artifact_id:artifactId}} as const;
  const now=new Date();const leaseToken=randomUUID();
  return{scope:{actorUserId,organizationId:null,workId},chat:{id:chatId,workId,scope:{type:'episode',id:randomUUID()},maxSelfRegenerations:2,
    settingsVersion:1,createdAt:now,updatedAt:now},claim:{run:{id:runId,chatId,requestMessageId:randomUUID(),actorUserId,organizationId:null,
      status:'running',waitReason:null,stateVersion:1,processingToken:leaseToken,leaseExpiresAt:new Date(now.getTime()+60_000),cancelRequestedAt:null,
      cancelRequestedBy:null,partialInfo:{},errorCode:null,createdAt:now,updatedAt:now,completedAt:null},leaseToken,reclaimed:false},
    proposal:{id:randomUUID(),runId,version:1,digest:'a'.repeat(64),status:'approved',summary:'',impact:'',outsideScope:false,amountCredits:1,
      createdAt:now,expiresAt:new Date(now.getTime()+60_000),items:[]},item:{id:stepId,proposalId:randomUUID(),ordinal:0,operation:'update_entity',
      targetType:'entity',targetId:entityId,baseRevision:'entity:1',label:'import',beforeSummary:'',afterSummary:'',amountCredits:1,dependsOn:[],command},
    step:{id:stepId,runId,proposalItemId:stepId,ordinal:0,label:'import',operation:'update_entity',targetType:'entity',targetId:entityId,
      idempotencyKey:stepId,status:'pending',beforeRevision:null,afterRevision:null,result:null,errorCode:null},command,expectedRevision:'entity:1',jobs:[]};
}

function artifact(overrides:Record<string,unknown>={}):never{return{actorUserId,organizationId:null,workId,chatId,id:artifactId,runId:null,stepId:null,
  generationJobId:null,kind:'reference',status:'available',purpose:'character',revision:1,targetType:null,targetId:null,targetRevision:null,
  generationInputRevision:null,sourceArtifactIds:[],regenerationCount:0,provenance:{},review:null,s3Key:`saved/${actorUserId}/agent/${workId}/${artifactId}/reference.png`,
  thumbnailS3Key:null,mimeType:'image/png',sizeBytes:png.length,uploadState:'ready',clientRequestId:randomUUID(),contentSha256:createHash('sha256').update(png).digest('hex'),
  adoptionKey:null,createdAt:new Date(),retainedUntil:null,imageUrl:'signed',thumbnailUrl:null,...overrides} as never;}
