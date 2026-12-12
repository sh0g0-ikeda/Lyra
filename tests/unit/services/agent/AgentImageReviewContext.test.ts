import { describe, expect, it } from 'vitest';
import type { GenerationQuotePlan } from '../../../../src/domain/types/generationQuote.js';
import {
  AgentImageReviewContextUnavailableError,
  buildAgentImageReviewContext,
} from '../../../../src/services/agent/AgentImageReviewContext.js';

const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;

describe('AgentImageReviewContext',()=>{
  // Design: review context is projected only from the immutable accepted quote
  // for the exact candidate. It never rereads mutable saved data, duplicates the
  // raw provider prompt, or invents a previous-page image reference.
  it('承認済みpage snapshotから構図・台詞・登場entityと実際の参照集合だけを構築する',()=>{
    const built=buildAgentImageReviewContext({plan:pagePlan(),artifact:pageArtifact(),approvedInstruction:'明るい朝の場面'});
    expect(built.context).toMatchObject({
      version:'v1',source:'accepted_generation_quote',target:{type:'page',id:id(6),inputRevision:'input-r1'},
      page:{compilerBrief:expect.stringContaining('Composition beat'),panelCount:1,previousPageImageSupplied:false,
        panels:[{order:1,entityNames:['ハル','ユイ'],dialogue:[{speakerName:'ハル',text:'おはよう'}]}],
        inputImages:[
          {role:'entity_reference',label:'ユイ',source:'official_entity'},
          {role:'entity_reference',label:'ハル',source:'approved_agent_artifact'},
          {role:'layout_reference',label:'page-layout-reference',source:'generated_layout'},
        ],references:[
          {entityId:id(41),refId:id(52),subjectLabel:'ユイ',modelInputOrder:1},
          {entityId:id(40),refId:id(15),subjectLabel:'ハル',modelInputOrder:2},
        ]},
    });
    expect(built.images).toEqual([
      {id:id(52),s3Key:`saved/${id(1)}/entities/${id(41)}/yui.png`,label:'ユイ'},
      {id:id(15),s3Key:`saved/${id(1)}/agent/${id(2)}/${id(15)}/reference.png`,label:'ハル'},
    ]);
    const providerDto=JSON.stringify(built.context);
    expect(providerDto).not.toContain('s3Key');
    expect(providerDto).not.toContain('s3_key');
    expect(providerDto).not.toContain('provider-model-secret');
    expect(providerDto).not.toContain('draftPrompt');
  });

  it('対象と承認境界が異なれば安定codeでfail closedする',()=>{
    const plan=pagePlan();
    expect(()=>buildAgentImageReviewContext({plan,artifact:{...pageArtifact(),generationInputRevision:'newer'},approvedInstruction:'明るい朝の場面'}))
      .toThrowError(AgentImageReviewContextUnavailableError);
    try {
      buildAgentImageReviewContext({plan,artifact:pageArtifact(),approvedInstruction:'別の指示'});
      throw new Error('expected fail closed');
    } catch(error) {
      expect(error).toMatchObject({code:'IMAGE_REVIEW_CONTEXT_UNAVAILABLE',statusCode:409});
    }
    expect(()=>buildAgentImageReviewContext({plan,artifact:{...pageArtifact(),sourceArtifactIds:[id(99)]},approvedInstruction:'明るい朝の場面'}))
      .toThrowError(AgentImageReviewContextUnavailableError);
  });

  it('非常に大きい不変contextは切り捨てずfail closedする',()=>{
    const plan=pagePlan();
    if(plan.snapshot.kind!=='page')throw new Error('page fixture expected');
    plan.snapshot.prompt.compilerBrief='あ'.repeat(64_000);
    expect(()=>buildAgentImageReviewContext({plan,artifact:pageArtifact(),approvedInstruction:'明るい朝の場面'}))
      .toThrowError(AgentImageReviewContextUnavailableError);
  });

  it('実画像参照がprovider上限12枚を超えるsnapshotはfail closedする',()=>{
    const plan=pagePlan();
    if(plan.snapshot.kind!=='page'||plan.snapshot.agentInput===undefined)throw new Error('page agent fixture expected');
    plan.snapshot.prompt.inputSnapshot.references=[];
    const agentInput=plan.snapshot.agentInput;
    agentInput.references=Array.from({length:13},(_,index)=>({
      ...agentReference(),artifact_id:id(100+index),s3_key:`saved/${id(1)}/agent/${id(2)}/${id(100+index)}/reference.png`,
    }));
    expect(()=>buildAgentImageReviewContext({plan,artifact:{...pageArtifact(),sourceArtifactIds:agentInput.references.map((entry)=>entry.artifact_id)},
      approvedInstruction:'明るい朝の場面'})).toThrowError(AgentImageReviewContextUnavailableError);
  });

  it('entity snapshotは保存済み外見と承認済みagent参照だけを含む',()=>{
    const built=buildAgentImageReviewContext({plan:entityPlan(),approvedInstruction:'ハルの立ち絵',
      artifact:{...pageArtifact(),targetType:'entity',targetId:id(40),sourceArtifactIds:[id(15)]}});
    expect(built.context).toMatchObject({target:{type:'entity',id:id(40)},entity:{entityType:'character',name:'ハル',
      structuredFields:{hair:{color:'red'}},state:null,inputImages:[{role:'entity_reference',source:'approved_agent_artifact'}]}});
    expect(JSON.stringify(built.context)).not.toContain('/agent/');
  });
});

function pageArtifact(){return{targetType:'page' as const,targetId:id(6),workId:id(2),generationInputRevision:'input-r1',sourceArtifactIds:[id(15)]};}

function pagePlan():GenerationQuotePlan{return{
  operation:'page_generate',targetId:id(6),workId:id(2),inputRevision:'input-r1',imageModel:'gpt-image-2',providerModelId:'provider-model-secret',
  quality:'medium',renderStyle:'color',referenceCount:3,amountCredits:3,pricingVersion:'test',generationMode:'standard',jobParams:{},
  snapshot:{kind:'page',layoutConfig:{type:'custom'},prompt:{workId:id(2),draftPrompt:'raw prompt must not be duplicated',
    compilerBrief:'[GLOBAL STYLE]\nsoft color\n[PANEL INSTRUCTIONS]\nPanel 1\n- Composition beat: 二人を左右に配置',
    layoutControl:{version:'page_layout_v1',source:'custom',templateId:null,frames:[],detailedInstruction:'1コマ',finalSuffix:'keep borders'},
    inputSnapshot:{pageId:id(6),requestKind:'initial',generationMode:'standard',renderStyle:'color',panelCount:1,
      panels:[{panelId:id(50),order:1,entityIds:[id(40),id(41)],entityNames:['ハル','ユイ'],dialogue:[{entityId:id(40),speakerName:'ハル',type:'speech',position:'right',text:'おはよう'}]}],
      references:[
        {entityId:id(40),stateId:null,refId:id(51),s3Key:`saved/${id(1)}/entities/${id(40)}/haru.png`,imageModel:'gpt-image-2',providerModelId:'provider-model-secret',provider:'openai',subjectLabel:'ハル',modelInputOrder:1},
        {entityId:id(41),stateId:null,refId:id(52),s3Key:`saved/${id(1)}/entities/${id(41)}/yui.png`,imageModel:'gpt-image-2',providerModelId:'provider-model-secret',provider:'openai',subjectLabel:'ユイ',modelInputOrder:2},
      ]}},agentInput:{version:1,instructions:'明るい朝の場面',references:[agentReference()]},},
};}

function entityPlan():GenerationQuotePlan{return{
  operation:'entity_preview',targetId:id(40),workId:id(2),inputRevision:'input-r1',imageModel:'gpt-image-2',providerModelId:'gpt-image-2',
  quality:'medium',renderStyle:'color',referenceCount:1,amountCredits:1,pricingVersion:'test',generationMode:null,jobParams:{},
  snapshot:{kind:'entity',entity:{entityId:id(40),workId:id(2),userId:id(1),entityType:'character',name:'ハル',freeDescription:'元気',
    structuredFields:{hair:{color:'red'}},promptSupplement:'明るい表情',status:'ready',referenceSet:{entityId:id(40),images:[],primaryRefId:null,status:'empty',updatedAt:new Date()}},
    state:null,sourceS3Key:null,agentInput:{version:1,instructions:'ハルの立ち絵',references:[agentReference()]},},
};}

function agentReference(){return{artifact_id:id(15),purpose:'character' as const,s3_key:`saved/${id(1)}/agent/${id(2)}/${id(15)}/reference.png`,
  mime_type:'image/png' as const,size_bytes:123,subject_entity_id:id(40),image_model:'gpt-image-2',provider_model_id:'gpt-image-2',provider:'openai'};}
