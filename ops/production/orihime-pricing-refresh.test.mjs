import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseEcbFx, decideRefresh, canReplaceLease, createEcsAdapter, assertActiveRoles, refreshSafetyReason, readRoles, buildAwsCliArguments } from './orihime-pricing-refresh.mjs';

// Design: scheduled verification may only renew reviewed prices. Concurrent
// deployments and unreadable evidence never authorize a service change.
const now = new Date('2026-12-10T03:00:00.000Z');
test('AWS CLIのS3転送では必須引数を直接渡し条件付き書込みと出力先を保持する', () => {
  const args=buildAwsCliArguments('s3api','get-object',{Bucket:'evidence',Key:'seed.json'},['/tmp/seed.json'],'ap-northeast-1');
  assert.equal(args.includes('--cli-input-json'),false);
  assert.equal(args[args.indexOf('--bucket')+1],'evidence');
  assert.equal(args[args.indexOf('--key')+1],'seed.json');
  assert.ok(args.includes('/tmp/seed.json'));
  const put=buildAwsCliArguments('s3api','put-object',{Bucket:'evidence',Key:'history/a.json',ContentType:'application/json',IfNoneMatch:'*'},['--body','/tmp/manifest.json'],'ap-northeast-1');
  assert.equal(put[put.indexOf('--if-none-match')+1],'*');
  assert.equal(put[put.indexOf('--body')+1],'/tmp/manifest.json');
  const remove=buildAwsCliArguments('s3api','delete-object',{Bucket:'evidence',Key:'refresh.lock',IfMatch:'"etag"'},[],'ap-northeast-1');
  assert.equal(remove[remove.indexOf('--if-match')+1],'"etag"');
  assert.throws(()=>buildAwsCliArguments('s3api','get-object',{Unknown:'value'},[],'ap-northeast-1'),/S3_ARGUMENT_UNSUPPORTED/);
  const ecs=buildAwsCliArguments('ecs','describe-services',{cluster:'lyra-prod',services:['api']},[],'ap-northeast-1');
  assert.deepEqual(JSON.parse(ecs[ecs.indexOf('--cli-input-json')+1]),{cluster:'lyra-prod',services:['api']});
});
test('既存taskのタグが空ならECS登録で拒否される空配列を省略し、既存タグは保持する', async () => {
  const names=['lyra-prod-api','lyra-prod-worker','lyra-prod-agent-generation','lyra-prod-agent'];
  const aws=async (_service,operation,body) => {
    if(operation==='describe-services')return {failures:[],services:names.map(name=>({serviceName:name,taskDefinition:name,deployments:[{rolloutState:'COMPLETED'}],runningCount:1,desiredCount:1,pendingCount:0}))};
    if(operation==='describe-task-definition')return {taskDefinition:{family:body.taskDefinition,containerDefinitions:[{name:'app',image:'pinned',environment:[]}]},tags:body.taskDefinition==='lyra-prod-agent'?[{key:'release',value:'existing'}]:[]};
    throw new Error('UNEXPECTED_CALL');
  };
  const roles=await readRoles(aws,'lyra-prod','pinned');
  assert.equal(Object.hasOwn(roles.api.taskDefinition,'tags'),false);
  assert.equal(Object.hasOwn(roles.generation.taskDefinition,'tags'),false);
  assert.deepEqual(roles.agent.taskDefinition.tags,[{key:'release',value:'existing'}]);
});
const xml = `<Envelope><Cube><Cube time='2026-12-09'><Cube currency='USD' rate='1.0880'/><Cube currency='JPY' rate='175.38'/></Cube></Cube></Envelope>`;
test('ECBのクロスレートを切り上げ、重複と古い日付を拒否する', () => {
  assert.equal(parseEcbFx(xml, now).observedMicroJpyPerUsd, 161194853);
  assert.throws(() => parseEcbFx(xml.replace('2026-12-09', '2026-11-30'), now), /FX_STALE/);
  assert.throws(() => parseEcbFx(xml.replace('</Envelope>', "<Cube currency='USD' rate='1'/></Envelope>"), now), /FX_AMBIGUOUS/);
  assert.throws(() => parseEcbFx(xml.replace('1.0880', '0'), now), /FX_RATE_INVALID/);
  assert.throws(() => parseEcbFx(xml.replace('2026-12-09', '2026-12-11'), now), /FX_FUTURE/);
});

const active = { validUntil: '2026-12-12T03:00:00.000Z', fx: { adoptedMicroJpyPerUsd: '180000000' } };
test('確認済み単価に変化がなく期限に余裕があれば再配置しない', () => {
  assert.equal(decideRefresh({active, now, pricingMatches: true, observedFx: 161194853}), 'verified');
  assert.equal(decideRefresh({active:{...active,validUntil:'2026-12-10T22:00:00.000Z'}, now, pricingMatches:true, observedFx:161194853}), 'renew');
});
test('価格変更または為替余裕超過では延長ではなく停止を選ぶ', () => {
  assert.equal(decideRefresh({active, now, pricingMatches:false, observedFx:161194853}), 'drain');
  assert.equal(decideRefresh({active, now, pricingMatches:true, observedFx:180000001}), 'drain');
  assert.equal(refreshSafetyReason({active,pricingMatches:false,observedFx:161194853}),'official_pricing_changed');
  assert.equal(refreshSafetyReason({active,pricingMatches:true,observedFx:180000001}),'fx_headroom_exceeded');
  assert.throws(() => decideRefresh({active, now, pricingMatches:undefined, observedFx:161194853}), /EVIDENCE_INCOMPLETE/);
});
test('期限切れロックでも所有タスクが終了した証拠がなければ奪わない', () => {
  const lease = {expiresAt:'2026-12-10T02:00:00.000Z',taskArn:'arn:aws:ecs:ap-northeast-1:452284481392:task/lyra-prod/abc'};
  assert.equal(canReplaceLease(lease, now, 'RUNNING'), false);
  assert.equal(canReplaceLease(lease, now, undefined), false);
  assert.equal(canReplaceLease(lease, now, 'STOPPED'), true);
  assert.equal(canReplaceLease({...lease,expiresAt:'2026-12-10T04:00:00.000Z'}, now, 'STOPPED'), false);
});

test('運用者が新規受付またはdrainを指定している場合は料金更新から勝手に有効化しない', () => {
  const manifest=activeManifest();
  const roles=roleInventory(manifest);
  environment(roles.api).set('ORIHIME_ENABLED','false');
  environment(roles.api).set('ORIHIME_DRAIN_ENABLED','false');
  assert.equal(assertActiveRoles(roles,manifest),false);
  environment(roles.api).set('ORIHIME_ENABLED','true');
  environment(roles.api).set('ORIHIME_DRAIN_ENABLED','true');
  assert.equal(assertActiveRoles(roles,manifest),false);
  environment(roles.api).set('ORIHIME_DRAIN_ENABLED','false');
  assert.equal(assertActiveRoles(roles,manifest),true);
  environment(roles.agent).set('ORIHIME_PROVIDER_SURCHARGE_BPS','999');
  assert.throws(()=>assertActiveRoles(roles,manifest),/ACTIVE_RUNTIME_MISMATCH/);
});

test('同時デプロイを検出すると新しいtask definitionで上書きしない', async () => {
  const calls = [];
  const td = {family:'api',containerDefinitions:[{name:'api',image:'repo@sha256:'+ 'a'.repeat(64),environment:[]}]};
  const roles = {api:{serviceName:'api',containerName:'api',taskDefinitionArn:'old',taskDefinition:td}};
  const aws = async (service, operation) => {
    calls.push(operation);
    if (operation === 'describe-services') return {services:[{serviceName:'api',taskDefinition:'concurrent'}],failures:[]};
    throw new Error('UNEXPECTED_MUTATION');
  };
  const adapter = createEcsAdapter({aws,cluster:'cluster',roles,pinnedImage:td.containerDefinitions[0].image,deadline:Date.now()+10000});
  await assert.rejects(adapter.apply({type:'deploy_manifest',role:'api',serviceName:'api',previousTaskDefinitionArn:'old',taskDefinition:td}), /CONCURRENT_DEPLOYMENT/);
  assert.deepEqual(calls,['describe-services']);
});

test('待機期限を超えたら成功とせず終了する', async () => {
  const adapter = createEcsAdapter({aws:async()=>{throw new Error('SHOULD_NOT_CALL');},cluster:'cluster',roles:{},pinnedImage:'repo@sha256:'+ 'a'.repeat(64),deadline:Date.now()-1});
  await assert.rejects(adapter.apply({type:'wait_stable',role:'api'}),/ROLLOUT_DEADLINE/);
});

const IMAGE='repo@sha256:'+'a'.repeat(64);
function activeManifest(){return {identitySha256:'pricing-v1',verifiedAt:'2026-12-10T03:00:00.000Z',validUntil:'2026-12-12T03:00:00.000Z',
  runtime:{pinnedImage:IMAGE},fx:{adoptedMicroJpyPerUsd:'180000000'},tax:{surchargeBasisPoints:1000},revenueFloor:{microJpyPerCredit:'10000000'}};}
function pricingEnvironment(manifest,{enabled=false,drain=true,validUntil=manifest.validUntil,reason}={}){
  const values={ORIHIME_ENABLED:String(enabled),ORIHIME_DRAIN_ENABLED:String(drain),ORIHIME_PRICING_VERSION:manifest.identitySha256,
    ORIHIME_PRICING_VERIFIED_AT:manifest.verifiedAt,ORIHIME_PRICING_VALID_UNTIL:validUntil,
    ORIHIME_PROVIDER_FX_MICRO_JPY_PER_USD:manifest.fx.adoptedMicroJpyPerUsd,
    ORIHIME_PROVIDER_SURCHARGE_BPS:String(manifest.tax.surchargeBasisPoints),
    ORIHIME_CREDIT_REVENUE_FLOOR_MICRO_JPY:manifest.revenueFloor.microJpyPerCredit};
  if(reason!==undefined)values.ORIHIME_PRICING_SAFETY_REASON=reason;
  return Object.entries(values).map(([name,value])=>({name,value}));
}
function definition(role,env){return {family:`lyra-prod-${role}`,networkMode:'awsvpc',runtimePlatform:{operatingSystemFamily:'LINUX'},
  containerDefinitions:[{name:role,image:IMAGE,environment:env,essential:true}],volumes:[],tags:[{key:'lyra:role',value:role}]};}
function roleInventory(manifest=activeManifest()){
  return Object.fromEntries(['api','generation','agent_generation','agent'].map(role=>[role,{serviceName:`service-${role}`,containerName:role,
    taskDefinitionArn:`arn:task-definition/${role}:1`,taskDefinition:definition(role,pricingEnvironment(manifest,{enabled:role==='api',drain:role!=='api'}))}]));
}
function environment(entry){
  const values=new Map(entry.taskDefinition.containerDefinitions[0].environment.map(item=>[item.name,item.value]));
  return {set(name,value){values.set(name,value);entry.taskDefinition.containerDefinitions[0].environment=[...values].map(([key,item])=>({name:key,value:item}));}};
}
function fakeEcs(roles,{timeoutAfterUpdate=new Set(),failReconcileReadAfterTimeout=new Set(),concurrentAfterUpdate=new Set()}={}){
  const services=new Map(),definitions=new Map(),tasks=new Map();let revision=1,failNextDescribe=false,updateCalls=0;
  for(const [role,entry] of Object.entries(roles)){
    definitions.set(entry.taskDefinitionArn,structuredClone(entry.taskDefinition));
    const taskArn=`arn:task/${role}:1`;tasks.set(taskArn,{taskArn,taskDefinitionArn:entry.taskDefinitionArn,lastStatus:'RUNNING'});
    services.set(entry.serviceName,{role,serviceName:entry.serviceName,taskDefinition:entry.taskDefinitionArn,taskArn});
  }
  const serviceRecord=entry=>({serviceName:entry.serviceName,taskDefinition:entry.taskDefinition,deployments:[{rolloutState:'COMPLETED'}],runningCount:1,desiredCount:1,pendingCount:0});
  const aws=async(service,operation,body)=>{
    assert.equal(service,'ecs');
    if(operation==='describe-services'){
      if(failNextDescribe){failNextDescribe=false;throw new Error('TEMPORARY_DESCRIBE_FAILURE');}
      return {services:body.services.map(name=>serviceRecord(services.get(name))),failures:[]};
    }
    if(operation==='describe-task-definition'){
      const stored=structuredClone(definitions.get(body.taskDefinition)),tags=stored.tags;delete stored.tags;
      return {taskDefinition:stored,tags};
    }
    if(operation==='list-tasks'){const entry=services.get(body.serviceName);return {taskArns:[entry.taskArn]};}
    if(operation==='describe-tasks')return {tasks:body.tasks.map(arn=>structuredClone(tasks.get(arn))).filter(Boolean),failures:[]};
    if(operation==='register-task-definition'){
      const role=body.family.replace('lyra-prod-',''),arn=`arn:task-definition/${role}:${++revision}`;
      assert.deepEqual(body.runtimePlatform,{operatingSystemFamily:'LINUX'});
      definitions.set(arn,structuredClone(body));return {taskDefinition:{taskDefinitionArn:arn}};
    }
    if(operation==='update-service'){
      updateCalls+=1;
      const entry=services.get(body.service);tasks.get(entry.taskArn).lastStatus='STOPPED';
      const taskArn=`arn:task/${entry.role}:${revision}`;tasks.set(taskArn,{taskArn,taskDefinitionArn:body.taskDefinition,lastStatus:'RUNNING'});
      entry.taskDefinition=body.taskDefinition;entry.taskArn=taskArn;
      if(concurrentAfterUpdate.delete(entry.role)){entry.taskDefinition='arn:task-definition/external:999';throw new Error('AWS_ECS_UPDATE_SERVICE');}
      if(failReconcileReadAfterTimeout.delete(entry.role))failNextDescribe=true;
      if(timeoutAfterUpdate.delete(entry.role))throw new Error('AWS_ECS_UPDATE_SERVICE');
      return {service:serviceRecord(entry)};
    }
    throw new Error(`UNEXPECTED_${operation}`);
  };
  return {aws,services,definitions,get updateCalls(){return updateCalls;}};
}
async function deployAndSettle(adapter,role,type,taskDefinition){
  await adapter.apply({type,role,taskDefinition});await adapter.apply({type:'wait_stable',role});await adapter.apply({type:'retire_old',role});
}

test('fake ECSで通常の全role更新とAPI再有効化を完了しtask definition全fieldを保持する',async()=>{
  const manifest=activeManifest(),roles=roleInventory(manifest),fake=fakeEcs(roles);
  const adapter=createEcsAdapter({aws:fake.aws,cluster:'cluster',roles,pinnedImage:IMAGE,deadline:Date.now()+10000,cleanupDeadline:Date.now()+20000,wait:async()=>{}});
  for(const role of ['api','generation','agent_generation','agent']){
    const projected=definition(role,pricingEnvironment({...manifest,identitySha256:'pricing-v2'},{enabled:false,drain:true}));
    await deployAndSettle(adapter,role,'deploy_manifest',projected);
  }
  await deployAndSettle(adapter,'api','enable_api',definition('api',pricingEnvironment({...manifest,identitySha256:'pricing-v2'},{enabled:true,drain:false})));
  const observed=await adapter.observe();
  assert.equal(observed.api.pricingVersion,'pricing-v2');assert.equal(observed.api.orihimeEnabled,true);assert.equal(observed.api.oldTaskCount,0);
  assert.deepEqual(fake.definitions.get(fake.services.get('service-api').taskDefinition).runtimePlatform,{operatingSystemFamily:'LINUX'});
});

test('fake ECSで全role safety drainを適用し理由まで観測する',async()=>{
  const manifest=activeManifest(),roles=roleInventory(manifest),fake=fakeEcs(roles);
  const adapter=createEcsAdapter({aws:fake.aws,cluster:'cluster',roles,pinnedImage:IMAGE,deadline:Date.now()+10000,cleanupDeadline:Date.now()+20000,wait:async()=>{}});
  for(const role of ['api','generation','agent_generation','agent'])await deployAndSettle(adapter,role,'deploy_expired',
    definition(role,pricingEnvironment(manifest,{enabled:false,drain:true,validUntil:now.toISOString(),reason:'official_pricing_changed'})));
  const observed=await adapter.observe();
  for(const value of Object.values(observed)){assert.equal(value.pricingSafetyReason,'official_pricing_changed');assert.equal(value.orihimeEnabled,false);assert.equal(value.oldTaskCount,0);}
});

test('update-serviceが成功後timeoutでも登録済みdesired ARNだけを再読して継続する',async()=>{
  const manifest=activeManifest(),roles={api:roleInventory(manifest).api},fake=fakeEcs(roles,{timeoutAfterUpdate:new Set(['api'])});
  const adapter=createEcsAdapter({aws:fake.aws,cluster:'cluster',roles,pinnedImage:IMAGE,deadline:Date.now()+10000,cleanupDeadline:Date.now()+20000,wait:async()=>{}});
  await adapter.apply({type:'deploy_manifest',role:'api',taskDefinition:definition('api',pricingEnvironment(manifest,{enabled:false,drain:true}))});
  await adapter.apply({type:'wait_stable',role:'api'});
  assert.notEqual(fake.services.get('service-api').taskDefinition,roles.api.taskDefinitionArn);
});

test('primary deadline後も別cleanup期限でAPIをdrainできる',async()=>{
  const manifest=activeManifest(),roles={api:roleInventory(manifest).api},fake=fakeEcs(roles);
  const adapter=createEcsAdapter({aws:fake.aws,cluster:'cluster',roles,pinnedImage:IMAGE,deadline:Date.now()-1,cleanupDeadline:Date.now()+10000,wait:async()=>{}});
  await adapter.ensureApiDrained();
  const current=fake.definitions.get(fake.services.get('service-api').taskDefinition);
  const values=Object.fromEntries(current.containerDefinitions[0].environment.map(item=>[item.name,item.value]));
  assert.equal(values.ORIHIME_ENABLED,'false');assert.equal(values.ORIHIME_DRAIN_ENABLED,'true');
  assert.deepEqual(current.tags,[{key:'lyra:role',value:'api'}]);
});

test('timeout後の一時read失敗でも許可済みdesired ARNをcleanupまで保持する',async()=>{
  const manifest=activeManifest(),roles={api:roleInventory(manifest).api};
  const fake=fakeEcs(roles,{timeoutAfterUpdate:new Set(['api']),failReconcileReadAfterTimeout:new Set(['api'])});
  const adapter=createEcsAdapter({aws:fake.aws,cluster:'cluster',roles,pinnedImage:IMAGE,deadline:Date.now()+10000,cleanupDeadline:Date.now()+20000,wait:async()=>{}});
  await assert.rejects(adapter.apply({type:'deploy_manifest',role:'api',taskDefinition:definition('api',pricingEnvironment(manifest,{enabled:false,drain:true}))}),/AWS_ECS_UPDATE_SERVICE/);
  await adapter.ensureApiDrained();
  const current=fake.definitions.get(fake.services.get('service-api').taskDefinition),values=Object.fromEntries(current.containerDefinitions[0].environment.map(item=>[item.name,item.value]));
  assert.equal(values.ORIHIME_ENABLED,'false');assert.equal(values.ORIHIME_DRAIN_ENABLED,'true');
});

test('timeout後に別task definitionを観測した場合は上書きしない',async()=>{
  const manifest=activeManifest(),roles={api:roleInventory(manifest).api},fake=fakeEcs(roles,{concurrentAfterUpdate:new Set(['api'])});
  const adapter=createEcsAdapter({aws:fake.aws,cluster:'cluster',roles,pinnedImage:IMAGE,deadline:Date.now()+10000,cleanupDeadline:Date.now()+20000,wait:async()=>{}});
  await assert.rejects(adapter.apply({type:'deploy_manifest',role:'api',taskDefinition:definition('api',pricingEnvironment(manifest,{enabled:false,drain:true}))}),/CONCURRENT_DEPLOYMENT/);
  assert.equal(fake.updateCalls,1);assert.equal(fake.services.get('service-api').taskDefinition,'arn:task-definition/external:999');
});
