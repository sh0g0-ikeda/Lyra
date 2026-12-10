import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as pricing from '../release/orihime-pricing.mjs';

const DAY = 86400000;
const PRICING_URL = 'https://developers.openai.com/api/docs/pricing.md';
const FX_URL = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml';
const SERVICES = Object.freeze({api:'lyra-prod-api',generation:'lyra-prod-worker',agent_generation:'lyra-prod-agent-generation',agent:'lyra-prod-agent'});
const fail = (code) => { throw new Error(code); };
const pause = (ms) => new Promise((resolvePause) => setTimeout(resolvePause, ms));
const envMap = (td, name) => Object.fromEntries(td.containerDefinitions.find(c=>c.name===name).environment.map(e=>[e.name,e.value]));
const cleanDefinition = (td) => Object.fromEntries(Object.entries(td).filter(([k])=>!['taskDefinitionArn','revision','status','requiresAttributes','compatibilities','registeredAt','registeredBy','deregisteredAt'].includes(k)));

/** Primary-source FX; integer arithmetic rounds cost upward, never down. */
export function parseEcbFx(xml, now = new Date()) {
  const dates = [...xml.matchAll(/<Cube\s+time=['"]([0-9]{4}-[0-9]{2}-[0-9]{2})['"]\s*>/gu)];
  const rates = currency => [...xml.matchAll(new RegExp(`<Cube\\s+currency=['"]${currency}['"]\\s+rate=['"]([0-9]+(?:\\.[0-9]{1,8})?)['"]\\s*\\/>`, 'gu'))];
  const usd = rates('USD'), jpy = rates('JPY');
  if (dates.length !== 1 || usd.length !== 1 || jpy.length !== 1) fail('FX_AMBIGUOUS');
  const observedAt = dates[0][1]+'T00:00:00.000Z', date = Date.parse(observedAt);
  if (!Number.isFinite(date) || new Date(date).toISOString() !== observedAt) fail('FX_DATE_INVALID');
  if (date > now.getTime()) fail('FX_FUTURE');
  if (now.getTime()-date > 7*DAY) fail('FX_STALE');
  const integer = s => { const [a,b=''] = s.split('.'); return BigInt(a)*100000000n+BigInt(b.padEnd(8,'0')); };
  const numerator=integer(jpy[0][1]), denominator=integer(usd[0][1]);
  if(numerator<=0n||denominator<=0n) fail('FX_RATE_INVALID');
  const rate=Number((numerator*1000000n+denominator-1n)/denominator);
  if(!Number.isSafeInteger(rate)||rate<1000000||rate>1000000000) fail('FX_RATE_INVALID');
  return {observedAt,observedMicroJpyPerUsd:rate};
}

export function decideRefresh({active,now=new Date(),pricingMatches,observedFx}) {
  if(typeof pricingMatches!=='boolean'||!Number.isSafeInteger(observedFx)||observedFx<=0) fail('EVIDENCE_INCOMPLETE');
  if(!pricingMatches||BigInt(observedFx)>BigInt(active.fx.adoptedMicroJpyPerUsd)) return 'drain';
  const until=Date.parse(active.validUntil);
  if(!Number.isFinite(until)) fail('ACTIVE_EXPIRY_INVALID');
  return until-now.getTime()<DAY ? 'renew' : 'verified';
}

export function refreshSafetyReason({active,pricingMatches,observedFx}) {
  if(pricingMatches===false)return 'official_pricing_changed';
  if(pricingMatches===true&&Number.isSafeInteger(observedFx)&&observedFx>0
    &&BigInt(observedFx)>BigInt(active.fx.adoptedMicroJpyPerUsd))return 'fx_headroom_exceeded';
  fail('SAFETY_DRAIN_REASON_UNAVAILABLE');
}

export function canReplaceLease(lease,now,ownerStatus) {
  return Number.isFinite(Date.parse(lease?.expiresAt))&&Date.parse(lease.expiresAt)<now.getTime()&&ownerStatus==='STOPPED';
}

export function assertActiveRoles(roles,manifest) {
  const apiValues=envMap(roles.api.taskDefinition,roles.api.containerName);
  if(apiValues.ORIHIME_ENABLED!=='true'||apiValues.ORIHIME_DRAIN_ENABLED!=='false')return false;
  const expected={ORIHIME_PRICING_VERSION:manifest.identitySha256,ORIHIME_PRICING_VERIFIED_AT:manifest.verifiedAt,
    ORIHIME_PRICING_VALID_UNTIL:manifest.validUntil,ORIHIME_PROVIDER_FX_MICRO_JPY_PER_USD:manifest.fx?.adoptedMicroJpyPerUsd,
    ORIHIME_PROVIDER_SURCHARGE_BPS:String(manifest.tax?.surchargeBasisPoints),ORIHIME_CREDIT_REVENUE_FLOOR_MICRO_JPY:manifest.revenueFloor?.microJpyPerCredit};
  for(const role of Object.keys(SERVICES)) {
    if(!roles[role])fail('ACTIVE_RUNTIME_MISMATCH');
    const values=envMap(roles[role].taskDefinition,roles[role].containerName);
    if(Object.entries(expected).some(([k,v])=>typeof v!=='string'||values[k]!==v)
      ||(role!=='api'&&(values.ORIHIME_ENABLED!=='false'||values.ORIHIME_DRAIN_ENABLED!=='true')))fail('ACTIVE_RUNTIME_MISMATCH');
  }
  return true;
}

// Commands never use a shell. Errors/logs omit raw AWS output, task definitions,
// environment values and provider responses. The task has no app-secret access.
export function buildAwsCliArguments(service,operation,body,extra,region) {
  let parameters=['--cli-input-json',JSON.stringify(body)];
  if(service==='s3api') {
    // Streaming S3 CLI commands validate required flags before cli-input-json.
    const flags={Bucket:'--bucket',Key:'--key',ContentType:'--content-type',IfMatch:'--if-match',IfNoneMatch:'--if-none-match'};
    parameters=Object.entries(body).flatMap(([key,value])=>{
      if(!Object.hasOwn(flags,key)||typeof value!=='string')fail('S3_ARGUMENT_UNSUPPORTED');
      return [flags[key],value];
    });
  }
  return [service,operation,...parameters,...extra,'--region',region,'--output','json','--no-cli-pager'];
}

export function createAwsCli(region) {
  const run=promisify(execFile);
  return async (service,operation,body={},extra=[]) => {
    try {
      const {stdout}=await run('aws',buildAwsCliArguments(service,operation,body,extra,region),
        {timeout:60000,maxBuffer:16000000,windowsHide:true,env:{...process.env,AWS_PAGER:''}});
      return stdout.trim()?JSON.parse(stdout):{};
    } catch { fail('AWS_'+service.toUpperCase().replaceAll('-','_')+'_'+operation.toUpperCase().replaceAll('-','_')); }
  };
}

async function services(aws,cluster,names) {
  const result=await aws('ecs','describe-services',{cluster,services:names});
  if(result.failures?.length||result.services?.length!==names.length) fail('SERVICE_INVENTORY_INCOMPLETE');
  return result.services;
}

async function roleTasks(aws,cluster,name) {
  const listed=await aws('ecs','list-tasks',{cluster,serviceName:name,desiredStatus:'RUNNING'});
  if(!listed.taskArns?.length)return [];
  const tasks=await aws('ecs','describe-tasks',{cluster,tasks:listed.taskArns});
  if(tasks.failures?.length)fail('TASK_INVENTORY_INCOMPLETE');
  return tasks.tasks;
}

async function describedTaskDefinition(aws,taskDefinition) {
  const described=await aws('ecs','describe-task-definition',{taskDefinition,include:['TAGS']});
  if(!described.taskDefinition||!Array.isArray(described.tags))fail('TASK_DEFINITION_EVIDENCE_INCOMPLETE');
  // ECS returns [] for untagged definitions, but rejects an empty Tags request.
  return {...described.taskDefinition,...(described.tags.length ? {tags:described.tags} : {})};
}

function stable(service) {
  return service.deployments?.length===1&&service.deployments[0].rolloutState==='COMPLETED'
    &&service.runningCount===service.desiredCount&&service.pendingCount===0;
}

export async function readRoles(aws,cluster,pinnedImage) {
  const inventory=await services(aws,cluster,Object.values(SERVICES));
  const roles={};
  for(const [role,name] of Object.entries(SERVICES)) {
    const service=inventory.find(s=>s.serviceName===name);
    if(!stable(service))fail('CONCURRENT_DEPLOYMENT');
    const td=await describedTaskDefinition(aws,service.taskDefinition);
    const candidates=td.containerDefinitions.filter(c=>c.name!=='cloudflared');
    if(candidates.length!==1||candidates[0].image!==pinnedImage)fail('PINNED_IMAGE_MISMATCH');
    roles[role]={serviceName:name,containerName:candidates[0].name,taskDefinitionArn:service.taskDefinition,taskDefinition:cleanDefinition(td)};
  }
  return roles;
}

export function createEcsAdapter({aws,cluster,roles,pinnedImage,deadline,cleanupDeadline=deadline,wait=pause}) {
  const expected=Object.fromEntries(Object.entries(roles).map(([k,v])=>[k,v.taskDefinitionArn]));
  const oldTasks=new Map();
  const pendingDefinitions=new Map();
  const checkTime=(limit=deadline)=>{if(Date.now()>=limit)fail(limit!==deadline&&limit===cleanupDeadline?'ROLLOUT_CLEANUP_DEADLINE':'ROLLOUT_DEADLINE');};
  async function current(role,limit=deadline) {checkTime(limit);return (await services(aws,cluster,[roles[role].serviceName]))[0];}
  async function reconcileCurrent(role,limit) {
    const service=await current(role,limit),pending=pendingDefinitions.get(role);
    if(service.taskDefinition===expected[role])return service;
    if(pending!==undefined&&service.taskDefinition===pending){expected[role]=pending;pendingDefinitions.delete(role);return service;}
    fail('CONCURRENT_DEPLOYMENT');
  }
  async function waitStable(role,limit=deadline) {
    for(;;){checkTime(limit);const service=await current(role,limit);
      if(service.taskDefinition!==expected[role])fail('CONCURRENT_DEPLOYMENT');
      if(stable(service))return;
      await wait(15000);
    }
  }
  async function retire(role,limit=deadline) {
    for(;;){checkTime(limit);let previous=[];
      const ids=[...(oldTasks.get(role)??[])];
      if(ids.length){const r=await aws('ecs','describe-tasks',{cluster,tasks:ids});if(r.failures?.length)fail('OLD_TASK_EVIDENCE_MISSING');previous=r.tasks;}
      const running=await roleTasks(aws,cluster,roles[role].serviceName);
      if(previous.every(t=>t.lastStatus==='STOPPED')&&running.every(t=>t.taskDefinitionArn===expected[role]&&t.lastStatus==='RUNNING'))return;
      await wait(15000);
    }
  }
  async function deploy(step,limit=deadline) {
    checkTime(limit);const s=await current(step.role,limit);
    if(s.taskDefinition!==expected[step.role]||!stable(s))fail('CONCURRENT_DEPLOYMENT');
    const c=step.taskDefinition.containerDefinitions.find(x=>x.name===roles[step.role].containerName);
    if(c?.image!==pinnedImage)fail('PINNED_IMAGE_MISMATCH');
    const captured=await roleTasks(aws,cluster,s.serviceName);
    const receipt=await aws('ecs','register-task-definition',step.taskDefinition);
    const definition=receipt.taskDefinition?.taskDefinitionArn;
    if(!definition)fail('REGISTER_RECEIPT_MISSING');
    const latest=await current(step.role,limit);
    if(latest.taskDefinition!==expected[step.role]||!stable(latest))fail('CONCURRENT_DEPLOYMENT');
    oldTasks.set(step.role,new Set([...(oldTasks.get(step.role)??[]),...captured.map(t=>t.taskArn)]));
    pendingDefinitions.set(step.role,definition);
    try {await aws('ecs','update-service',{cluster,service:s.serviceName,taskDefinition:definition});}
    catch(error) {
      let observed;
      try {observed=await current(step.role,limit);} catch {throw error;}
      if(observed.taskDefinition===definition){expected[step.role]=definition;pendingDefinitions.delete(step.role);return;}
      if(observed.taskDefinition!==expected[step.role])fail('CONCURRENT_DEPLOYMENT');
      pendingDefinitions.delete(step.role);throw error;
    }
    expected[step.role]=definition;pendingDefinitions.delete(step.role);
  }
  const adapter={
    async apply(step) {
      checkTime(deadline);
      if(step.type==='wait_stable')return waitStable(step.role);
      if(step.type==='retire_old')return retire(step.role);
      if(['deploy_drain','deploy_manifest','enable_api','deploy_expired'].includes(step.type))return deploy(step);
      fail('ROLLOUT_STEP_UNSUPPORTED');
    },
    async observe() {
      const output={};
      for(const [role,entry] of Object.entries(roles)) {
        const s=await current(role),td=(await aws('ecs','describe-task-definition',{taskDefinition:s.taskDefinition})).taskDefinition;
        const c=td.containerDefinitions.find(x=>x.name===entry.containerName),values=envMap(td,entry.containerName);
        const tasks=await roleTasks(aws,cluster,entry.serviceName);
        const old=[...(oldTasks.get(role)??[])];
        const previous=old.length?(await aws('ecs','describe-tasks',{cluster,tasks:old})): {tasks:[],failures:[]};
        if(previous.failures?.length)fail('OLD_TASK_EVIDENCE_MISSING');
        output[role]={serviceStable:stable(s)&&s.taskDefinition===expected[role],oldTaskCount:new Set([
          ...tasks.filter(t=>t.taskDefinitionArn!==expected[role]||t.lastStatus!=='RUNNING').map(t=>t.taskArn),
          ...previous.tasks.filter(t=>t.lastStatus!=='STOPPED').map(t=>t.taskArn)]).size,
          pinnedImage:c?.image,pricingVersion:values.ORIHIME_PRICING_VERSION,pricingValidUntil:values.ORIHIME_PRICING_VALID_UNTIL,
          pricingSafetyReason:values.ORIHIME_PRICING_SAFETY_REASON,
          orihimeEnabled:values.ORIHIME_ENABLED==='true',orihimeDrainEnabled:values.ORIHIME_DRAIN_ENABLED==='true'};
      }
      return output;
    },
    async ensureApiDrained() {
      // Never clobber another deployment to perform failure cleanup.
      const s=await reconcileCurrent('api',cleanupDeadline);
      await waitStable('api',cleanupDeadline);
      const td=cleanDefinition(await describedTaskDefinition(aws,s.taskDefinition));
      const c=td.containerDefinitions.find(x=>x.name===roles.api.containerName);
      if(c?.image!==pinnedImage)fail('PINNED_IMAGE_MISMATCH');
      c.environment=[...(c.environment??[]).filter(e=>!['ORIHIME_ENABLED','ORIHIME_DRAIN_ENABLED'].includes(e.name)),{name:'ORIHIME_ENABLED',value:'false'},{name:'ORIHIME_DRAIN_ENABLED',value:'true'}];
      await deploy({type:'deploy_drain',role:'api',taskDefinition:td},cleanupDeadline);
      await waitStable('api',cleanupDeadline);await retire('api',cleanupDeadline);
    },
    async ensurePricingExpired(plan) {
      for(const role of ['api','generation','agent_generation','agent']) {
        const step=plan.steps.find(s=>s.role===role&&s.taskDefinition);
        if(!step)fail('SAFETY_ROLE_MISSING');
        await reconcileCurrent(role,cleanupDeadline);
        await waitStable(role,cleanupDeadline);await deploy(step,cleanupDeadline);
        await waitStable(role,cleanupDeadline);await retire(role,cleanupDeadline);
      }
    },
  };
  return adapter;
}

async function fetchBytes(url) {
  const response=await fetch(url,{signal:AbortSignal.timeout(30000),redirect:'error'});
  if(!response.ok)fail('PUBLIC_EVIDENCE_UNAVAILABLE');
  const bytes=Buffer.from(await response.arrayBuffer());if(bytes.length<100||bytes.length>1000000)fail('PUBLIC_EVIDENCE_SIZE_INVALID');
  return bytes;
}

async function main() {
  if(process.argv[2]!=='--execute')fail('EXPLICIT_EXECUTION_REQUIRED');
  const region=process.env.AWS_REGION??'ap-northeast-1',cluster='lyra-prod';
  const bucket=process.env.ORIHIME_PRICING_BUCKET,pinnedImage=process.env.ORIHIME_PINNED_IMAGE;
  if(!/^[a-z0-9.-]{3,63}$/.test(bucket??'')||!/@sha256:[a-f0-9]{64}$/.test(pinnedImage??''))fail('REFRESH_CONFIG_INVALID');
  const aws=createAwsCli(region),dir=await mkdtemp(join(tmpdir(),'orihime-pricing-'));
  const now=new Date(),startedAt=Date.now(),deadline=startedAt+40*60000,cleanupDeadline=startedAt+50*60000;
  let acquired=false,lockEtag;
  const get=async key=>{const file=join(dir,key.replaceAll('/','_'));const meta=await aws('s3api','get-object',{Bucket:bucket,Key:key},[file]);return {value:JSON.parse(await readFile(file,'utf8')),etag:meta.ETag};};
  const put=async(key,value,condition={})=>{const file=join(dir,'put.json');await writeFile(file,JSON.stringify(value));return aws('s3api','put-object',{Bucket:bucket,Key:key,ContentType:'application/json',...condition},['--body',file]);};
  const metric=async(ok,remaining)=>aws('cloudwatch','put-metric-data',{Namespace:'Lyra/OrihimePricing',MetricData:[
    {MetricName:'CheckSucceeded',Value:ok?1:0,Unit:'Count'},
    {MetricName:'SecondsUntilExpiry',Value:Math.max(0,remaining),Unit:'Seconds'}]});
  let active;
  try {
    const seed=(await get('seed.json')).value;
    if(pricing.sha256Hex(pricing.canonicalJson(seed))!==process.env.ORIHIME_PRICING_SEED_SHA256)fail('SEED_INTEGRITY_MISMATCH');
    const activeObject=await get('active.json');active=activeObject.value;
    // Expired policies may be refreshed, but their content still must be genuine.
    pricing.validatePricingManifest(active,new Date(active.verifiedAt));
    if(active.runtime.pinnedImage!==pinnedImage)fail('ACTIVE_IMAGE_MISMATCH');
    const roles=await readRoles(aws,cluster,pinnedImage);
    if(!assertActiveRoles(roles,active)){await metric(false,0);console.log(JSON.stringify({status:'operator_hold'}));return;}
    const [priceBytes,fxBytes]=await Promise.all([fetchBytes(PRICING_URL),fetchBytes(FX_URL)]);
    const fx=parseEcbFx(fxBytes.toString('utf8'),now);
    const pricingMatches=pricing.sha256Hex(priceBytes)===pricing.FROZEN_OFFICIAL_PRICING_SHA256;
    const decision=decideRefresh({active,now,pricingMatches,observedFx:fx.observedMicroJpyPerUsd});
    if(decision==='verified') {await metric(true,(Date.parse(active.validUntil)-now.getTime())/1000);console.log(JSON.stringify({status:'verified',version:active.identitySha256,validUntil:active.validUntil}));return;}
    const lock={expiresAt:new Date(Date.now()+65*60000).toISOString(),taskArn:await taskIdentity()};
    try {lockEtag=(await put('refresh.lock',lock,{IfNoneMatch:'*'})).ETag;acquired=true;}
    catch {
      const old=await get('refresh.lock');
      const owner=old.value.taskArn?.startsWith('arn:aws:ecs:')?(await aws('ecs','describe-tasks',{cluster,tasks:[old.value.taskArn]})).tasks?.[0]?.lastStatus:undefined;
      if(!canReplaceLease(old.value,now,owner))fail('REFRESH_LEASE_HELD');
      lockEtag=(await put('refresh.lock',lock,{IfMatch:old.etag})).ETag;acquired=true;
    }
    // Recheck pointer and all services after acquiring exclusivity.
    if((await get('active.json')).etag!==activeObject.etag)fail('ACTIVE_POLICY_CHANGED');
    const freshRoles=await readRoles(aws,cluster,pinnedImage);
    if(pricing.canonicalJson(roles)!==pricing.canonicalJson(freshRoles))fail('CONCURRENT_DEPLOYMENT');
    const adapter=createEcsAdapter({aws,cluster,roles,pinnedImage,deadline,cleanupDeadline});
    if(decision==='drain') {
      const plan=pricing.buildPricingSafetyDrainPlan({roles,manifest:active,
        reason:refreshSafetyReason({active,pricingMatches,observedFx:fx.observedMicroJpyPerUsd}),
        cutoffAt:now.toISOString(),detectedAt:now.toISOString()});
      const result=await pricing.executePricingSafetyDrain(plan,adapter,{execute:true});
      if(result.status!=='completed')fail('PRICING_SAFETY_DRAIN_FAILED');
      await metric(false,0);console.log(JSON.stringify(result));return;
    }
    const manifest=pricing.preparePricingManifest({
      sourceBuildSha256:pricing.FROZEN_SERVER_SOURCE_SHA256,pinnedImage,verifiedAt:now.toISOString(),
      officialPricing:{bytes:priceBytes,url:PRICING_URL,retrievedAt:now.toISOString(),frozenSha256:pricing.FROZEN_OFFICIAL_PRICING_SHA256},
      compiledModelCatalog:{bytes:seed.compiledModelCatalog,frozenSha256:pricing.FROZEN_MODEL_CATALOG_SHA256},
      fx:{...fx,sourceUrl:FX_URL,sourceBytes:fxBytes},tax:seed.tax,revenueFloor:seed.revenueFloor,
    });
    const plan=pricing.buildPricingRolloutPlan({manifest,roles});
    const result=await pricing.executePricingRollout(plan,adapter,{execute:true,manifest,beforeEnable:async()=>{
      await put('history/'+manifest.identitySha256+'.json',manifest,{IfNoneMatch:'*'});
      await put('active.json',manifest,{IfMatch:activeObject.etag});
    }});
    if(result.status!=='completed')fail('REFRESH_ROLLOUT_FAILED');
    await metric(true,(Date.parse(manifest.validUntil)-Date.now())/1000);
    console.log(JSON.stringify({status:'renewed',version:manifest.identitySha256,validUntil:manifest.validUntil}));
  } catch(error) {
    await metric(false,active?Math.max(0,(Date.parse(active.validUntil)-Date.now())/1000):0).catch(()=>{});
    throw error;
  } finally {
    if(acquired)await aws('s3api','delete-object',{Bucket:bucket,Key:'refresh.lock',IfMatch:lockEtag}).catch(()=>{console.error('REFRESH_LEASE_RELEASE_FAILED');});
    await rm(dir,{recursive:true,force:true});
  }
}

async function taskIdentity() {
  const uri=process.env.ECS_CONTAINER_METADATA_URI_V4;
  if(!uri)return 'local-operator';
  const u=new URL(uri);if(u.protocol!=='http:'||u.hostname!=='169.254.170.2')fail('TASK_METADATA_URI_INVALID');
  const r=await fetch(uri+'/task',{signal:AbortSignal.timeout(5000)});if(!r.ok)fail('TASK_IDENTITY_UNAVAILABLE');
  const body=await r.json();if(!/^arn:aws:ecs:ap-northeast-1:452284481392:task\/lyra-prod\/[a-f0-9]+$/.test(body.TaskARN))fail('TASK_IDENTITY_INVALID');return body.TaskARN;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const timer=setTimeout(()=>{console.error('REFRESH_HARD_DEADLINE');process.exit(1);},55*60000);timer.unref();
  main().catch(error=>{console.error(/^[A-Z0-9_]{3,100}$/.test(error?.message??'')?error.message:'REFRESH_FAILED');process.exitCode=1;});
}
