// Run inside the candidate ARM image with --network none, before publication.
import {createRequire,syncBuiltinESMExports} from 'node:module';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const root=process.env.CAST_RUNTIME_ROOT??'/app';
const require=createRequire(root+'/package.json');
const block=()=>{throw Error('Application network is disabled during runtime proof');};
globalThis.fetch=block;
for(const protocol of ['node:http','node:https']){const module=require(protocol);module.request=block;module.get=block;}
syncBuiltinESMExports();
const expected=JSON.parse(process.env.CAST_EXPECTED_MODULES??'[]');
for(const row of expected){
  assert.match(row.path,/^dist\/src\/[A-Za-z/]+\.js$/u);
  assert.equal(createHash('sha256').update(readFileSync(root+'/'+row.path)).digest('hex'),row.sha256);
}
const sharp=require('sharp');
assert.equal(process.arch,'arm64');
assert.equal(process.getuid(),65532);
const png=await sharp({create:{width:2,height:3,channels:4,background:{r:0,g:0,b:0,alpha:1}}}).png().toBuffer();
const metadata=await sharp(png).metadata();
assert.equal(metadata.width,2);assert.equal(metadata.height,3);
const {extractCharacterAutofillWithCoverage}=await import(root+'/dist/src/services/story/CharacterAppearanceCoverage.js');
const {EntityReferencePromptBuilder}=await import(root+'/dist/src/services/entity/EntityReferencePromptBuilder.js');
const {ENTITY_REFERENCE_PROMPT_COMPILER_VERSION}=await import(root+'/dist/src/domain/constants/entityReference.js');
assert.equal(ENTITY_REFERENCE_PROMPT_COMPILER_VERSION,'entity_ref_v3');
const first={name:'アキ',name_quote:'アキ「はい」',entity_type:'character',appearance:[],changes:[]};
const second={name:'ユイ',name_quote:'ユイ「いないよ」',entity_type:'character',appearance:[],changes:[]};
const episode={storyInputMode:'full',storyFullDraft:'アキ「はい」\nユイ「いないよ」',introduction:null,middle:null,climax:null,endingHook:null};
let reconciliations=0;
const client={extractCharacterAutofill:async()=>[first],reconcileCharacterAutofillCoverage:async()=>({additions:++reconciliations===2?[second]:[],unresolved:[]})};
const result=await extractCharacterAutofillWithCoverage(client,episode);
assert.deepEqual(result.candidates.map(row=>row.name),['アキ','ユイ']);
assert.equal(reconciliations,2);
await assert.rejects(extractCharacterAutofillWithCoverage({extractCharacterAutofill:async()=>[],reconcileCharacterAutofillCoverage:async()=>({additions:[],unresolved:[]})},episode),error=>error.code==='CHARACTER_AUTOFILL_INCOMPLETE');
const prompt=new EntityReferencePromptBuilder().buildGenerationPrompt({name:'テスト',entityType:'nonhuman',freeDescription:'学ランを着た人型の幽霊',structuredFields:{},promptSupplement:null});
assert.ok(!prompt.includes('manga creature reference'));
assert.ok(prompt.includes('学ラン'));
assert.ok(prompt.includes('Do not invent a species'));
console.log(JSON.stringify({runtime:Bun.version,architecture:process.arch,uid:process.getuid(),moduleChecks:expected.length,imageDecode:'passed',castRecovery:'passed',incompleteFailsBeforeSave:'passed',neutralNonhumanPrompt:'passed',compilerVersion:ENTITY_REFERENCE_PROMPT_COMPILER_VERSION,applicationNetwork:'blocked'}));
