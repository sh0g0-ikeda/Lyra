import { describe, expect, it, vi } from 'vitest';
import { OpenAIClient } from '../../../../src/infrastructure/openai/OpenAIClient.js';
import { OpenAIAgentPlanner } from '../../../../src/infrastructure/openai/OpenAIAgentPlanner.js';

const id='11111111-1111-4111-8111-111111111111',operationId='22222222-2222-4222-8222-222222222222';
const context={scope:{type:'episode',id},selected:{origin:'orihime_v2'}};
const respond={kind:'respond',message:'次の設定を一緒に決めよう！',summary:'設定を相談',impact:'会話のみ',reads:[],operations:[]};
const reply=(value:unknown):Response=>new Response(JSON.stringify({output_text:JSON.stringify(value),status:'completed'}),{status:200,headers:{'Content-Type':'application/json'}});
const draft=['タイトル：図書館の約束','登場人物','・アキ（十七）　黒髪のボブで、紺の制服を着ている。','○図書館（夕方）','　　　アキは本を閉じる。','アキ「また明日」'].join('\n');
const setup={characters:[{name:'アキ',name_quote:'アキ',entity_type:'character',appearance:[{field:'hair.color',value:'黒髪',quote:'・アキ（十七）　黒髪のボブで、紺の制服を着ている。'}]}]};
const episode={id,version:1,storyInputMode:'full',storyFullDraft:draft,introduction:null,middle:null,climax:null,endingHook:null,productionNotesEnabled:false};
function planner(fetchFn:typeof fetch):OpenAIAgentPlanner{return new OpenAIAgentPlanner(new OpenAIClient({apiKey:'test-only',baseUrl:'https://example.invalid',timeoutMs:1000,fetchFn}));}
const choose={...respond,kind:'choose',message:'名前と外見を先に決めよう！',choices:[{label:'名前から',value:'name'},{label:'外見から',value:'appearance'}]};
const proposal=(fields:Record<string,unknown>,proof:unknown=setup):Record<string,unknown>=>({...respond,kind:'propose',operations:[{id:operationId,label:'脚本を入力',operation:'update_story',target_id:id,payload_json:JSON.stringify({layer:'episode',fields,...(proof===null?{}:{story_setup:proof})}),depends_on:[]}]});

describe('Orihime screenplay planning',()=>{
 it('本文入力と一緒にページ数を勝手に設定する提案は確認用の案へ戻す',async()=>{
  const fetchFn=vi.fn<typeof fetch>().mockResolvedValueOnce(reply(proposal({story_input_mode:'full',story_full_draft:draft,estimated_pages:4}))).mockResolvedValue(reply(choose));
  const result=await planner(fetchFn).plan({instruction:'脚本を入力して',context,images:[],read:vi.fn(async()=>({data:{source:'official',content_json:JSON.stringify({story:episode}),next_cursor:null},images:[]}))});
  expect(result.kind).toBe('choose');
 });
 it('Orihimeの会話はコト！で終わり、通常agentの返事は変えない',async()=>{
  const fetchFn=vi.fn<typeof fetch>(async()=>reply(respond));
  const p=planner(fetchFn);
  expect((await p.plan({instruction:'こんにちは',context,images:[],read:vi.fn(async()=>({data:{},images:[]}))})).message).toMatch(/コト！$/u);
  expect((await p.plan({instruction:'こんにちは',context:{},images:[],read:vi.fn(async()=>({data:{},images:[]}))})).message).toBe(respond.message);
 });
 it('脚本の体裁を満たさない本文入力は修正され、名前・外見の相談へ戻る',async()=>{
  const fetchFn=vi.fn<typeof fetch>().mockResolvedValueOnce(reply(proposal({story_input_mode:'full',story_full_draft:'アキとユイの友情の物語。'}))).mockResolvedValue(reply(choose));
  const result=await planner(fetchFn).plan({instruction:'今の設定でストーリーを作る',context,images:[],read:vi.fn(async()=>({data:{source:'official',content_json:JSON.stringify({story:episode}),next_cursor:null},images:[]}))});
  expect(result.kind).toBe('choose');expect(fetchFn).toHaveBeenCalledTimes(2);
 });
 it('原稿に人物の外見があっても根拠なしの新規入力は受け入れない',async()=>{
  const fetchFn=vi.fn<typeof fetch>().mockResolvedValueOnce(reply(proposal({story_input_mode:'full',story_full_draft:draft},null))).mockResolvedValue(reply(choose));
  const result=await planner(fetchFn).plan({instruction:'脚本を入力して',context,images:[],read:vi.fn(async()=>({data:{source:'official',content_json:JSON.stringify({story:episode}),next_cursor:null},images:[]}))});
  expect(result.kind).toBe('choose');
 });
 it('冒頭人物・外見・場面・話者が揃った脚本を入力提案し本文の台詞にはコト！を混ぜない',async()=>{
  const fetchFn=vi.fn<typeof fetch>(async()=>reply(proposal({story_input_mode:'full',story_full_draft:draft})));
  const result=await planner(fetchFn).plan({instruction:'この脚本を入力',context,images:[],read:vi.fn(async()=>({data:{source:'official',content_json:JSON.stringify({story:episode}),next_cursor:null},images:[]}))});
  expect(result.kind).toBe('propose');
  expect(result.operations[0]?.command).toMatchObject({payload:{fields:{story_full_draft:draft}}});
  expect(result.message).toMatch(/コト！$/u);
 });
 it('四つの方向性が固まったstory directionは深掘りと一旦作成の二択になる',async()=>{
  const fetchFn=vi.fn<typeof fetch>(async()=>reply({...choose,choice_purpose:'story_direction',choices:[{label:'A',value:'a'},{label:'B',value:'b'},{label:'C',value:'c'},{label:'D',value:'d'}]}));
  const result=await planner(fetchFn).plan({instruction:'物語の続きを相談',context:{...context,current_user_followups:[
    {value:'親友との信頼を描く'},{value:'祭りの夜を舞台にする'},{value:'秘密の約束を明かす'},{value:'最後は二人で帰る'},
  ]},images:[],read:vi.fn(async()=>({data:{},images:[]}))});
  expect(result.choices?.map(choice=>choice.label)).toEqual(['ストーリーをもっと深ぼる','いったん今の設定でストーリーを作る']);
 });
 it('モデルが二回答で早期checkpointを返した場合は方向相談へ修復して二択を表示しない',async()=>{
  const early={...choose,choice_purpose:'story_checkpoint',choices:[
   {label:'ストーリーをもっと深ぼる',value:'ストーリーをもっと深ぼる'},
   {label:'いったん今の設定でストーリーを作る',value:'いったん今の設定でストーリーを作る'},
  ]};
  const direction={...choose,message:'次は結末の雰囲気を決めよう！',choice_purpose:'story_direction',choices:[
   {label:'明るい結末',value:'明るく終える'},{label:'余韻を残す',value:'余韻のある終わり'},
  ]};
  const fetchFn=vi.fn<typeof fetch>().mockResolvedValueOnce(reply(early)).mockResolvedValueOnce(reply(direction));
  const result=await planner(fetchFn).plan({instruction:'物語の続きを相談',context:{...context,current_user_followups:[
   {value:'昼'},{value:'親友との約束'},
  ]},images:[],read:vi.fn(async()=>({data:{},images:[]}))});
  expect(result).toMatchObject({kind:'choose',choices:direction.choices});
  expect(result.message).toContain('結末');
  expect(fetchFn).toHaveBeenCalledTimes(2);
  expect(String(fetchFn.mock.calls[1]?.[1]?.body)).toContain('story_checkpoint is premature');
 });
 it('キャラ抽出には保存本文を読み直した原文根拠を要求する',async()=>{
  const bad={...respond,kind:'propose',operations:[{id:operationId,label:'人物抽出',operation:'autofill_episode_characters',target_id:id,payload_json:'{}',depends_on:[]}]};
  const fetchFn=vi.fn<typeof fetch>().mockResolvedValueOnce(reply(bad)).mockResolvedValue(reply(choose));
  const result=await planner(fetchFn).plan({instruction:'キャラを抽出',context,images:[],read:vi.fn(async()=>({data:{source:'official',content_json:JSON.stringify({story:episode}),next_cursor:null},images:[]}))});
  expect(result.kind).toBe('choose');
 });
});
