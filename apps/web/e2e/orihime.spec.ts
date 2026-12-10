import {test,expect} from '@playwright/test';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import QRCode from 'qrcode';
import {buildReceiptLandingUrl} from '../src/orihime/receipt';
import {applyPageLayoutTemplateBodySchema,updatePageSettingsBodySchema} from '../../../src/lib/validators/page.schema';
import {updatePanelBodySchema} from '../../../src/lib/validators/panel.schema';
import {replacePanelFramesBodySchema} from '../../../src/lib/validators/panelFrame.schema';
import {buildPanelFrameTemplateInputs} from '../../../src/domain/constants/panelFrameTemplates';
import {replacePanelEntityAssignmentsBodySchema} from '../../../src/lib/validators/panelEntityAssignment.schema';
import {createEpisodeExportBodySchema} from '../../../src/lib/validators/episodeExport.schema';
import {updateEntityBodySchema,parseStructuredFields,confirmEntityReferenceBodySchema} from '../../../src/lib/validators/entity.schema';
const stamp='2026-11-29T00:00:00.000Z';
const ids={work:'11111111-1111-4111-8111-111111111111',chapter:'22222222-2222-4222-8222-222222222222',episode:'33333333-3333-4333-8333-333333333333',entity:'44444444-4444-4444-8444-444444444444',batch:'55555555-5555-4555-8555-555555555555'};
const pixel=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j7ZkAAAAASUVORK5CYII=','base64');
// A local, synthetic full-body fixture makes card framing/cropping visible in CI screenshots.
const portraitFixture=Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="480" height="720" viewBox="0 0 480 720"><defs><linearGradient id="bg" x2="0" y2="1"><stop stop-color="#e3dbef"/><stop offset="1" stop-color="#a39bb5"/></linearGradient></defs><rect width="480" height="720" fill="url(#bg)"/><ellipse cx="240" cy="681" rx="95" ry="12" fill="#81788f"/><path d="M190 202Q151 137 176 77Q215 20 267 52Q327 77 301 202L277 243H195Z" fill="#242033"/><ellipse cx="240" cy="130" rx="49" ry="64" fill="#efd8c6"/><path d="M187 116Q186 42 249 53Q304 60 291 124L258 87L231 116L219 89Z" fill="#242033"/><path d="M224 181L257 181L261 223H220Z" fill="#efd8c6"/><path d="M176 218L218 201L240 223L263 201L306 218L335 386L305 398L275 286L286 425H196L204 286L174 398L145 386Z" fill="#4b3b68"/><path d="M215 205L240 224L266 205L260 276L220 276Z" fill="#f9f1e8"/><path d="M197 419L285 419L307 486H175Z" fill="#322c43"/><path d="M189 482H229L221 641H187Z M250 482H291L294 641H259Z" fill="#dbbfac"/><path d="M186 611H223L225 670Q206 687 177 674Z M257 611H294L306 673Q277 689 258 671Z" fill="#242033"/><circle cx="223" cy="131" r="4" fill="#59456e"/><circle cx="259" cy="131" r="4" fill="#59456e"/><path d="M232 161Q241 167 250 161" fill="none" stroke="#ac7c78" stroke-width="2"/></svg>`);
const receiptToken='a'.repeat(22);
test.beforeEach(async({context})=>{
  await context.route('**/*',route=>{const url=new URL(route.request().url());return url.hostname==='127.0.0.1'||url.hostname==='localhost'?route.continue():route.abort();});
});

test('paused manga batch stops with a staff message and resumes the same batch once after funding',async({page})=>{
  const pageIds=['66666666-6666-4666-8666-666666666660','66666666-6666-4666-8666-666666666661','66666666-6666-4666-8666-666666666662','66666666-6666-4666-8666-666666666663'];
  const requestKey='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  let funded=false;let generated=false;let resumeCalls=0;let quoteCalls=0;
  const pages=()=>pageIds.map((id,index)=>({id,episode_id:ids.episode,page_number:index+1,layout_config:{},story_source_scene_ids:[],story_page_purpose:null,story_continuity_note:null,dialogue_mode:'image_baked',page_dialogue_toggle:true,generation_mode:'standard',generated_image:generated?{generated_at:stamp,generation_mode:'standard'}:null,status:generated?'generated':'draft',panel_count:2,frame_count:2,balloon_count:0,created_at:stamp,updated_at:stamp}));
  const paused=()=>({batch_id:ids.batch,work_id:ids.work,kind:'pages',episode_id:ids.episode,status:'paused',selection:'missing_only',render_style:'color',image_model:'gpt-image-2.5-sunburst',pricing_version:'v1',maximum_credits:12,auto_confirm:true,expires_at:'2099-01-01T00:00:00.000Z',accepted_at:stamp,created_at:stamp,updated_at:stamp,progress:{total:4,completed:0,skipped:0,failed:0,active:0,pending:4},items:[],blockers:[{code:'INSUFFICIENT_CREDITS',item_id:null,target_id:null,message:'Credit balance is insufficient',retryable:true}],active_job_ids:[]});
  const completed=()=>({...paused(),status:'completed',blockers:[],progress:{total:4,completed:4,skipped:0,failed:0,active:0,pending:0}});
  await page.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname;const method=route.request().method();
    if(path==='/api/work-bootstraps')return route.fulfill({json:{work:{id:ids.work,title:'test'},chapter:{id:ids.chapter},episode:{id:ids.episode},mode:'one_shot'}});
    if(path===`/api/episodes/${ids.episode}/pages`)return route.fulfill({json:{pages:pages()}});
    if(path===`/api/works/${ids.work}/entities`)return route.fulfill({json:{entities:[]}});
    if(path==='/api/generation-batches')return route.fulfill({json:{batches:[paused()]}});
    if(path===`/api/generation-batches/${ids.batch}/resume`){
      resumeCalls+=1;expect(route.request().postDataJSON()).toEqual({request_key:requestKey});if(funded)generated=true;
      return route.fulfill({json:funded?completed():paused()});
    }
    if(path==='/api/generation-batch-quotes'){quoteCalls+=1;return route.fulfill({json:paused()});}
    return route.fulfill({status:404,json:{error:{code:'NOT_FOUND',message:`not mocked: ${method} ${path}`}}});
  });
  await page.goto('/');
  await expect(page.getByRole('button',{name:'終了',exact:true})).toHaveCount(0);
  await page.locator('.ori-start .ori-primary').click();
  await expect(page.locator('#ori-story')).toBeVisible();
  await expect(page.locator('header').getByRole('button',{name:'終了',exact:true})).toHaveCount(0);
  await expect(page.locator('main .ori-session-end').getByRole('button',{name:'終了',exact:true})).toHaveCount(1);
  expect(await page.getByRole('button',{name:'終了',exact:true}).evaluate(button=>getComputedStyle(button).backgroundColor)).not.toBe('rgb(242, 201, 76)');
  await page.evaluate(({requestKey})=>{
    const visitKey=Object.keys(sessionStorage).find(key=>key.startsWith('lyra:orihime:')&&key.endsWith(':visit'));
    if(!visitKey)throw new Error('Orihime visit key was not created');
    sessionStorage.setItem(visitKey,JSON.stringify({session:{workId:'11111111-1111-4111-8111-111111111111',chapterId:'22222222-2222-4222-8222-222222222222',episodeId:'33333333-3333-4333-8333-333333333333',title:'test'},story:'test',step:5}));
    sessionStorage.setItem(`${visitKey}:characters-complete`,'true');
    sessionStorage.setItem('orihime.pages.33333333-3333-4333-8333-333333333333.stage','autofilled');
    sessionStorage.setItem('orihime.batch.55555555-5555-4555-8555-555555555555.request-key',requestKey);
  },{requestKey});
  await page.reload();
  const generate=page.locator('.ori-heading .ori-primary');
  await generate.click();
  await expect(page.locator('.ori-progress')).toHaveCount(0);
  await expect(page.locator('.ori-error')).toContainText('展示用アカウントのクレジットが不足しています。スタッフにお声がけください。補充後、同じボタンから再試行できます。');
  await expect(page.getByRole('dialog',{name:'漫画を生成しています'})).toHaveCount(0);
  expect(resumeCalls).toBe(1);expect(quoteCalls).toBe(0);
  await page.waitForTimeout(250);
  expect(resumeCalls).toBe(1);
  funded=true;
  await page.locator('.ori-error button').click();
  await generate.click();
  await expect(page.locator('.ori-error')).toHaveCount(0);
  await expect.poll(()=>resumeCalls).toBe(2);
  expect(quoteCalls).toBe(0);
  await expect(page.locator('.ori-page-card')).toHaveCount(4);
});

test('ページ自動補完から初回4ページの画像が揃うまで生成待機モーダルを閉じない',async({page},info)=>{
  // Spec §§6/10: batch polling is held by this test, so the modal must remain
  // modal throughout autofill and must only disappear after the terminal batch.
  const start=Date.now();
  await page.clock.install({time:start});
  const pageIds=Array.from({length:4},(_,index)=>`66666666-6666-4666-8666-6666666666${String(index).padStart(2,'0')}`);
  let autofillComplete=false;
  let completedImages=0;
  let lastReported=-1;
  let accepted=false;
  const pages=()=>pageIds.map((id,index)=>({id,episode_id:ids.episode,page_number:index+1,layout_config:{},story_source_scene_ids:[],story_page_purpose:null,story_continuity_note:null,dialogue_mode:'image_baked',page_dialogue_toggle:true,generation_mode:'standard',generated_image:index<completedImages?{generated_at:stamp,generation_mode:'standard'}:null,status:index<completedImages?'generated':'generating',panel_count:2,frame_count:2,balloon_count:0,created_at:stamp,updated_at:stamp}));
  const autofillJob=()=>({id:'autofill-job',job_type:'episode_story_autofill',status:autofillComplete?'completed':'processing',generation_mode:null,credit_cost:0,params:{episode_id:ids.episode},result:autofillComplete?{}:null,error_message:null,retry_count:0,created_at:stamp,started_at:stamp,completed_at:autofillComplete?stamp:null,expires_at:null});
  const imageBatch=()=>({batch_id:ids.batch,work_id:ids.work,kind:'pages',episode_id:ids.episode,status:accepted&&completedImages===pageIds.length?'completed':accepted?'running':'quoted',selection:'missing_only',render_style:'color',image_model:'gpt-image-2.5-sunburst',pricing_version:'v1',maximum_credits:4,auto_confirm:accepted,expires_at:'2099-01-01T00:00:00.000Z',accepted_at:accepted?stamp:null,created_at:stamp,updated_at:stamp,progress:{total:pageIds.length,completed:completedImages,skipped:0,failed:0,active:accepted?pageIds.length-completedImages:0,pending:accepted?0:pageIds.length},items:[],blockers:[],active_job_ids:[]});
  await page.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname;
    if(path==='/api/work-bootstraps')return route.fulfill({json:{work:{id:ids.work,title:'test'},chapter:{id:ids.chapter},episode:{id:ids.episode},mode:'one_shot'}});
    if(path===`/api/episodes/${ids.episode}/pages`)return route.fulfill({json:{pages:pages()}});
    if(path===`/api/works/${ids.work}/entities`)return route.fulfill({json:{entities:[]}});
    if(path===`/api/episodes/${ids.episode}/autofill-pages-from-story`)return route.fulfill({json:{job_id:'autofill-job'}});
    if(path==='/api/jobs/autofill-job')return route.fulfill({json:autofillJob()});
    if(path==='/api/generation-batches')return route.fulfill({json:{batches:autofillComplete?[imageBatch()]:[]}});
    if(path==='/api/generation-batch-quotes')return route.fulfill({json:imageBatch()});
    if(path===`/api/generation-batches/${ids.batch}/accept`){accepted=true;return route.fulfill({json:imageBatch()});}
    if(path===`/api/generation-batches/${ids.batch}`){
      lastReported=completedImages;
      return route.fulfill({json:imageBatch()});
    }
    if(/^\/api\/pages\/[^/]+\/(?:image|export-image)$/u.test(path))return route.fulfill({contentType:'image/png',body:pixel});
    return route.fulfill({status:404,json:{error:{code:'NOT_FOUND',message:`not mocked: ${path}`}}});
  });
  await page.goto('/');
  await page.getByRole('button',{name:'新規作成',exact:true}).click();
  await expect(page.locator('.ori-steps [aria-current=step]')).toContainText('ストーリー');
  await page.evaluate(()=>{
    const visitKey=Object.keys(sessionStorage).find(key=>key.startsWith('lyra:orihime:')&&key.endsWith(':visit'));
    if(!visitKey)throw new Error('Orihime visit key was not created');
    sessionStorage.setItem(visitKey,JSON.stringify({session:{workId:'11111111-1111-4111-8111-111111111111',chapterId:'22222222-2222-4222-8222-222222222222',episodeId:'33333333-3333-4333-8333-333333333333',title:'test'},story:'4ページの物語',step:5}));
    sessionStorage.setItem(`${visitKey}:characters-complete`,'true');
    sessionStorage.setItem('orihime.pages.33333333-3333-4333-8333-333333333333.stage','skeleton');
  });
  // Spec §§3/6: prepare the first ad before clicking and open the modal within
  // the click itself, independent of the initial page lookup and batch polling.
  const firstSlide=page.waitForResponse(response=>response.url().includes('/scenaro-1') &&
    response.request().resourceType()==='image' && response.ok());
  await page.reload();
  const generate=page.getByRole('button',{name:'漫画を生成',exact:true});
  await expect(generate).toBeEnabled();
  await firstSlide;
  await page.clock.pauseAt(start+60_000);
  const openedOnClick=await generate.evaluate(button=>{
    (button as HTMLButtonElement).click();
    return document.querySelector('dialog:modal img')?.getAttribute('src');
  });
  expect(openedOnClick).toContain('scenaro-1');
  const dialog=page.getByRole('dialog',{name:'漫画を生成しています'});
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('画像の生成が完了すると自動で閉じます。');
  await expect(dialog).toContainText('1 / 12');
  await expect(dialog.getByRole('img')).toHaveCount(1);
  await expect(dialog.getByRole('img')).toHaveAttribute('src',/.+/u);
  await expect.poll(()=>dialog.getByRole('img').evaluate(image=>(image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await page.screenshot({path:info.outputPath('slideshow.png')});
  await page.mouse.click(1,1);
  await expect(dialog).toBeVisible();
  // Check both sides of each deadline, including the wrap after 103 seconds.
  const durations=[5,8,12,10,6,6,8,10,12,8,8,10];
  const promoSlides=[
    'アイデアひとつで','顔の細かい部分','各コマの詳細設定','Lyraで楽しむ漫画作り体験',
    'ひとりの「やってみたい」が','こんなこと、やってきました','遊び方も、関わり方も自由','まず、気になる遊びに一度',
  ];
  for(const [index,seconds] of durations.entries()){
    if(index>=4){
      const image=dialog.getByRole('img');
      await expect(image).toHaveAccessibleName(new RegExp(promoSlides[index-4]!));
      await image.evaluate(element=>(element as HTMLImageElement).decode());
      await expect(image).toBeVisible();
      await page.screenshot({path:info.outputPath(`promo-slide-${index+1}.png`)});
    }
    await page.clock.fastForward(seconds*1_000-1);
    await expect(dialog).toContainText(`${index+1} / 12`);
    await page.clock.fastForward(1);
    await expect(dialog).toContainText(`${(index+1)%durations.length+1} / 12`);
  }
  await page.clock.fastForward(4_000);
  await dialog.getByRole('button',{name:'前へ',exact:true}).click();
  await expect(dialog).toContainText('12 / 12');
  await expect(dialog.getByRole('img')).toHaveAttribute('alt',/QRコード/u);
  await page.setViewportSize({width:390,height:844});
  await expect.poll(()=>dialog.getByRole('img').evaluate(image=>(image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await page.screenshot({path:info.outputPath('slideshow-phone.png')});
  await page.clock.fastForward(9_999);
  await expect(dialog).toContainText('12 / 12');
  await dialog.getByRole('button',{name:'次へ',exact:true}).click();
  await page.clock.fastForward(4_999);
  await expect(dialog).toContainText('1 / 12');
  await page.clock.fastForward(1);
  await expect(dialog).toContainText('2 / 12');
  autofillComplete=true;
  await expect.poll(async()=>{await page.clock.fastForward(1_000);return accepted;}).toBe(true);
  await expect(dialog).toContainText('ページ画像を生成しています');
  completedImages=3;
  await expect.poll(async()=>{await page.clock.fastForward(1_000);return lastReported;}).toBe(3);
  await expect(dialog).toBeVisible();
  completedImages=pageIds.length;
  await expect.poll(async()=>{await page.clock.fastForward(1_000);return lastReported;}).toBe(4);
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.ori-page-card')).toHaveCount(pageIds.length);
});

for(const width of [1280,390]){
test('派生カードから対応する外見の変化の説明へ移動する（'+width+'px）',async({page},info)=>{
  // Spec §§2/3/10: state IDs distinguish identically named changes.
  // Navigation must preserve drafts without saving or regenerating them.
  await page.setViewportSize({width,height:844});
  await page.emulateMedia({reducedMotion:width===390?'reduce':'no-preference'});
  const entity={id:ids.entity,work_id:ids.work,entity_type:'character',name:'春',free_description:'元の外見',structured_fields:{},prompt_supplement:null,speech_profile:{},status:'ready',created_at:stamp,updated_at:stamp};
  const states=[{id:'state-one',name:'冬服',description:'赤いコート'},{id:'state-two',name:'冬服',description:'青いコート'}];
  const writes:string[]=[];
  await page.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname;
    if(route.request().method()!=='GET')writes.push(path);
    if(path==='/api/work-bootstraps')return route.fulfill({json:{work:{id:ids.work,title:'test'},chapter:{id:ids.chapter},episode:{id:ids.episode},mode:'one_shot'}});
    if(path==='/api/works/'+ids.work+'/entities')return route.fulfill({json:{entities:[entity]}});
    if(path.endsWith('/pages'))return route.fulfill({json:{pages:[]}});
    if(path.endsWith('/states'))return route.fulfill({json:{entity_states:states}});
    if(path.endsWith('/reference-set'))return route.fulfill({json:{entity_id:ids.entity,primary_ref_id:null,status:'empty',updated_at:stamp,reference_images:[]}});
    if(path.endsWith('/reference-image'))return route.fulfill({contentType:'image/png',body:pixel});
    return route.fulfill({status:404,json:{error:{code:'NOT_FOUND',message:path}}});
  });
  await page.goto('/');
  await page.getByRole('button',{name:'新規作成',exact:true}).click();
  await expect(page.getByRole('textbox',{name:'漫画4ページ分のストーリー'})).toBeVisible();
  await page.evaluate(()=>{
    const key=Object.keys(sessionStorage).find(key=>key.startsWith('lyra:orihime:')&&key.endsWith(':visit'));
    if(!key)throw new Error('visit missing');
    const visit=JSON.parse(sessionStorage.getItem(key)!);
    sessionStorage.setItem(key,JSON.stringify({...visit,step:4}));
    sessionStorage.setItem(key+':characters-complete','true');
  });
  await page.reload();
  const cards=page.locator('.ori-character-state-card');
  await expect(cards).toHaveCount(2);
  await cards.nth(1).scrollIntoViewIfNeeded();
  await page.screenshot({path:info.outputPath('appearance-change-cards.png')});
  await expect(page.getByRole('heading',{name:'外見の変化',exact:true})).toBeVisible();
  const descriptions=page.getByRole('textbox',{name:'外見の変化の説明',exact:true});
  await descriptions.nth(0).fill('編集中の赤いコート');
  await cards.nth(1).getByRole('button',{name:'冬服の外見の変化を編集',exact:true}).click();
  await expect(descriptions.nth(1)).toBeFocused();
  await expect(descriptions.nth(1)).toBeInViewport();
  await expect(descriptions.nth(1)).toHaveValue('青いコート');
  await expect(descriptions.nth(0)).toHaveValue('編集中の赤いコート');
  await page.screenshot({path:info.outputPath('appearance-change-editor.png')});
  const first=cards.nth(0).getByRole('button',{name:'冬服の外見の変化を編集',exact:true});
  await first.scrollIntoViewIfNeeded();
  await first.focus();
  await first.press('Enter');
  await expect(descriptions.nth(0)).toBeFocused();
  await expect(descriptions.nth(0)).toBeInViewport();
  await first.scrollIntoViewIfNeeded();
  await first.focus();
  await first.press('Space');
  await expect(descriptions.nth(0)).toBeFocused();
  await cards.nth(1).getByRole('button',{name:'冬服を拡大',exact:true}).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('textbox',{name:'自由な説明',exact:true}).fill('基礎外見も編集中');
  await cards.nth(1).getByRole('img',{name:'冬服',exact:true}).click();
  await expect(descriptions.nth(1)).toBeFocused();
  await expect(page.getByRole('textbox',{name:'自由な説明',exact:true})).toHaveValue('基礎外見も編集中');
  expect(writes).toEqual(['/api/work-bootstraps']);
});
}

for(const entityType of ['character','nonhuman','object'] as const){
test(`新規作成からキャラ修正と4ページ生成を完了し終了で履歴を消す（${entityType}）`,async({page},info)=>{
  // Spec §§2/3/10: keep the session-ending action inside the final delivery step,
  // after its user-facing delivery controls, so intermediate authoring has no exit affordance.
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  const calls:string[]=[];let extracted=false;let ready=false;let designed=false;let generated=false;let kind='character_references';let bootstrap=0;let failSave=false;let regenerations=0;let exportAdmissions=0;let exportPolls=0;
  const episode={id:ids.episode,chapter_id:ids.chapter,order:1,title:'織姫 001',version:1,updated_at:stamp,estimated_pages:4,story_full_draft:'',page_skeleton_generated:false};
  const entity={id:ids.entity,work_id:ids.work,entity_type:entityType,name:'春',free_description:'外見の説明',structured_fields:entityType==='nonhuman'?{base_form:'wolf',size:'human_scale'}:entityType==='object'?{category:'tool',material:'metal'}:{hair:{color:'brown'},first_impression:'bright_friendly',face_detail:{mouth_default:'closed'},clothing:{category:'school_uniform',impression:'neat'}},prompt_supplement:null,speech_profile:{},status:'ready',created_at:stamp,updated_at:stamp};
  const entityUpdates:Record<string,unknown>[]=[];let referenceConfirmations=0;
  const pages=()=>Array.from({length:4},(_,i)=>({id:`66666666-6666-4666-8666-66666666666${i}`,episode_id:ids.episode,page_number:i+1,layout_config:{},story_source_scene_ids:[],story_page_purpose:null,story_continuity_note:null,dialogue_mode:'image_baked',page_dialogue_toggle:true,generation_mode:'standard',generated_image:generated?{generated_at:stamp,generation_mode:'standard'}:null,status:generated?'generated':'draft',panel_count:2,frame_count:2,balloon_count:0,created_at:stamp,updated_at:stamp}));
  const batch=(status='quoted')=>({batch_id:ids.batch,work_id:ids.work,kind,episode_id:kind==='pages'?ids.episode:null,status,selection:'missing_only',render_style:'color',image_model:'gpt-image-2.5-sunburst',pricing_version:'v1',maximum_credits:1,auto_confirm:status==='completed',expires_at:'2099-01-01T00:00:00.000Z',accepted_at:status==='completed'?stamp:null,created_at:stamp,updated_at:stamp,progress:{total:0,completed:0,skipped:0,failed:0,active:0,pending:0},items:[],blockers:[],active_job_ids:[]});
  const panel={id:'77777777-7777-4777-8777-777777777777',page_id:'66666666-6666-4666-8666-666666666660',order:1,panel_role:'action',panel_size:'standard',situation_text:'教室で振り返る',composition:{source:'custom',gallery_item_id:null,composition_prompt:'教室',shot_type:'half_body',angle:'front',custom_note:null},dialogue_in_panel:true,dialogue:[{entity_id:ids.entity,text:'こんにちは',type:'speech',position:'top'}],sfx_text:null,background_note:'教室',panel_notes:null,entities:[{entity_id:ids.entity,role:'primary',expression:'calm',custom_expression:null,action:'standing_firm',custom_action:null,position:'center',facing_direction:'front',effect_note:null,state_id:null}]};
  const secondPanel={...panel,id:'77777777-7777-4777-8777-777777777778',order:2,situation_text:'友人が笑う'};
  const frame={id:'88888888-8888-4888-8888-888888888888',page_id:panel.page_id,panel_id:panel.id,vertices:[{x:0,y:0},{x:1,y:0},{x:1,y:0.5},{x:0,y:0.5}],border_style:'solid',border_width:3,border_color:'#000000',z_index:1,reading_order:1};
  let currentFrames=[frame,{...frame,id:'88888888-8888-4888-8888-888888888889',panel_id:secondPanel.id,vertices:[{x:0,y:0.5},{x:1,y:0.5},{x:1,y:1},{x:0,y:1}],reading_order:2}];
  const appliedTemplates:string[]=[];
  const savedPanels:Array<{id:string;body:Record<string,unknown>}>=[];
  await page.route('**/orihime-receipts',async route=>{
    expect(route.request().method()).toBe('POST');
    const receiptBody=route.request().postDataJSON() as {job_id:string;scenario_page?:unknown};
    expect(receiptBody.job_id).toBe(ids.batch);
    expect(receiptBody.scenario_page).toMatch(/^iVBORw0KGgo/u);
    const scenarioPng=Buffer.from(receiptBody.scenario_page as string,'base64');
    expect(scenarioPng.subarray(12,16).toString('ascii')).toBe('IHDR');
    expect(scenarioPng.readUInt32BE(16)).toBe(1588);
    expect(scenarioPng.readUInt32BE(20)).toBe(2246);
    expect(route.request().headers()['x-orihime-authorization']).toBeTruthy();
    expect(route.request().headers()['x-amz-content-sha256']).toBe(createHash('sha256').update(route.request().postData()!).digest('hex'));
    return route.fulfill({status:201,json:{receipt_token:receiptToken,expires_at:'2099-01-01T00:00:00.000Z'}});
  });
  await page.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname;const method=route.request().method();calls.push(method+' '+path);
    if(path==='/api/work-bootstraps'){bootstrap++;return route.fulfill({json:{work:{id:ids.work,title:'織姫 '+bootstrap},chapter:{id:ids.chapter},episode,mode:'one_shot'}});}
    if(path===`/api/chapters/${ids.chapter}/episodes`)return route.fulfill({json:{episodes:[episode]}});
    if(path===`/api/episodes/${ids.episode}`)return route.fulfill({json:episode});
    if(path===`/api/works/${ids.work}/entities`)return route.fulfill({json:{entities:extracted?[entity]:[]}});
    if(path===`/api/entities/${ids.entity}` && method==='PUT'){
      const body=route.request().postDataJSON();
      try{const parsed=updateEntityBodySchema.parse(body);parseStructuredFields(parsed.entity_type??entity.entity_type,parsed.structured_fields??{});if(parsed.expected_updated_at!==entity.updated_at)throw new Error('Revision missing');}
      catch{return route.fulfill({status:422,json:{error:{code:'VALIDATION_ERROR',message:'見た目と種類が一致しません'}}});}
      entityUpdates.push(body);Object.assign(entity,body);return route.fulfill({json:entity});
    }
    if(path===`/api/entities/${ids.entity}/generate-reference`)return route.fulfill({json:{job_id:'entity-job'}});
    if(path==='/api/jobs/entity-job')return route.fulfill({json:{id:'entity-job',status:'completed',result:{candidates:[{candidate_token:'test-new-reference'}]}}});
    if(path===`/api/entities/${ids.entity}/reference/confirm`){confirmEntityReferenceBodySchema.parse(route.request().postDataJSON());referenceConfirmations++;return route.fulfill({json:{entity_id:ids.entity,primary_ref_id:'ref-1',status:'ready',updated_at:stamp,reference_images:[]}});}
    if(path===`/api/episodes/${ids.episode}/pages`)return route.fulfill({json:{pages:designed?pages():[]}});
    if(path===`/api/episodes/${ids.episode}/character-autofill`){extracted=true;return route.fulfill({json:{version:1,characters:[{entity_id:ids.entity,name:'春',created:true,states_added:0}],skipped_names:[]}});}
    if(path==='/api/generation-batches')return route.fulfill({json:{batches:[]}});
    if(path==='/api/generation-batch-quotes'){kind=route.request().postDataJSON().kind;return route.fulfill({json:batch()});}
    if(path.endsWith('/accept')){if(kind==='pages')generated=true;else ready=true;return route.fulfill({json:batch('completed')});}
    if(path.endsWith('/reference-set'))return route.fulfill({json:{entity_id:ids.entity,primary_ref_id:ready?'ref-1':null,status:ready?'ready':'empty',updated_at:stamp,reference_images:[]}});
    if(path.endsWith('/states'))return route.fulfill({json:{entity_states:[]}});
    if(path.includes('/entities/')&&(path.endsWith('/image')||path.endsWith('/export-image')))return route.fulfill({contentType:'image/svg+xml',body:portraitFixture});
    if(path.endsWith('/image')||path.endsWith('/export-image'))return route.fulfill({contentType:'image/png',body:pixel});
    if(path.endsWith('/generate-page-skeleton')){designed=true;return route.fulfill({json:{pages_created:4,panels_created:4,story_plan_applied:false}});}
    if(path.endsWith('/autofill-pages-from-story'))return route.fulfill({json:{job_id:'job-1'}});
    if(path==='/api/jobs/job-1')return route.fulfill({json:{id:'job-1',status:'completed',result:{}}});
    if(path==='/api/compositions')return route.fulfill({json:{compositions:[]}});
    if(path===`/api/web/episodes/${ids.episode}/exports`){exportAdmissions++;createEpisodeExportBodySchema.parse(route.request().postDataJSON());expect(route.request().headers().authorization).toBeTruthy();expect(route.request().headers()['idempotency-key']).toBeTruthy();return route.fulfill({status:202,json:{job_id:ids.batch,status:'queued'}});}
    if(path===`/api/web/exports/${ids.batch}`){exportPolls++;if(entityType==='character'&&exportPolls===1)return route.fulfill({status:503,json:{error:{code:'SERVICE_UNAVAILABLE',message:'temporary interruption'}}});return route.fulfill({json:{status:'completed',download_url:'https://downloads.example.test/comic.pdf?signature=test'}});}
    if(path.endsWith('/panels'))return route.fulfill({json:{panels:[panel,secondPanel]}});
    if(path.endsWith('/layout-template')){
      const body=applyPageLayoutTemplateBodySchema.parse(route.request().postDataJSON());expect(body.allow_panel_truncation).toBe(false);appliedTemplates.push(body.template_id);
      currentFrames=buildPanelFrameTemplateInputs(body.template_id).map((input,index)=>({...currentFrames[index],vertices:input.vertices,border_style:input.borderStyle,border_width:input.borderWidth,border_color:input.borderColor,z_index:input.zIndex,reading_order:input.readingOrder,panel_id:[panel.id,secondPanel.id][index]}));
      return route.fulfill({json:{template_id:body.template_id,panel_count:2,created_panel_count:0,deleted_panel_count:0,frames:currentFrames}});
    }
    if(path.endsWith('/frames')){if(method==='PUT')replacePanelFramesBodySchema.parse(route.request().postDataJSON());return route.fulfill({json:{frames:currentFrames}});}
    if(path.startsWith('/api/panels/')){if(method==='PUT'){if(path.endsWith('/entities'))replacePanelEntityAssignmentsBodySchema.parse(route.request().postDataJSON());else{const body=updatePanelBodySchema.parse(route.request().postDataJSON());savedPanels.push({id:path.split('/').at(-1)!,body});}}return route.fulfill({json:path.endsWith('/entities')?{entities:panel.entities}:panel});}
    if(path.endsWith('/panels/order'))return route.fulfill({json:{panels:[panel]}});
    if(path.endsWith('/generate')){regenerations++;return route.fulfill({json:{job_id:'job-1'}});}
    if(/^\/api\/pages\/[^/]+$/u.test(path)){if(method==='PUT'){updatePageSettingsBodySchema.parse(route.request().postDataJSON());if(failSave)return route.fulfill({status:400,json:{error:{code:'VALIDATION_ERROR',message:'保存できません'}}});}return route.fulfill({json:pages()[0]});}
    return route.fulfill({status:404,json:{error:{code:'NOT_FOUND',message:'not mocked: '+path}}});
  });
  await page.goto('/');
  await expect(page.getByRole('heading',{name:'シナロウで作った脚本を漫画に！',exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'終了',exact:true})).toHaveCount(0);
  await expect(page.getByAltText('Lyra Orihimeのロゴ')).toBeVisible();
  await expect.poll(()=>page.getByAltText('Lyra Orihimeのロゴ').evaluate(element=>(element as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await expect(page.getByText('クレジット',{exact:true})).toHaveCount(0);
  const stardust=page.locator('.ori-stardust');
  await expect(stardust).toHaveCount(1);
  await expect(stardust).toHaveAttribute('aria-hidden','true');
  expect(await stardust.evaluate(element=>getComputedStyle(element).pointerEvents)).toBe('none');
  await expect.poll(()=>stardust.evaluate(element=>(element as HTMLCanvasElement).width)).toBeGreaterThan(0);
  if(entityType==='character'){
    await expect(stardust).toHaveAttribute('data-motion','interactive');
    const before=await stardust.evaluate(element=>(element as HTMLCanvasElement).toDataURL());
    await page.mouse.move(660,380,{steps:12});
    await expect.poll(()=>stardust.evaluate(element=>(element as HTMLCanvasElement).toDataURL())).not.toBe(before);
    await page.screenshot({path:info.outputPath('orihime-stardust-pointer.png'),fullPage:true});
    await page.emulateMedia({reducedMotion:'reduce'});
    await expect(stardust).toHaveAttribute('data-motion','still');
    const still=await stardust.evaluate(element=>(element as HTMLCanvasElement).toDataURL());
    await page.mouse.move(420,520,{steps:8});
    await page.waitForTimeout(160);
    expect(await stardust.evaluate(element=>(element as HTMLCanvasElement).toDataURL())).toBe(still);
    await page.emulateMedia({reducedMotion:'no-preference'});
    await expect(stardust).toHaveAttribute('data-motion','interactive');
    await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'));});
    await expect(stardust).toHaveAttribute('data-motion','paused');
    const paused=await stardust.evaluate(element=>(element as HTMLCanvasElement).toDataURL());
    await page.waitForTimeout(120);
    expect(await stardust.evaluate(element=>(element as HTMLCanvasElement).toDataURL())).toBe(paused);
    await page.evaluate(()=>{Reflect.deleteProperty(document,'hidden');document.dispatchEvent(new Event('visibilitychange'));});
    await expect(stardust).toHaveAttribute('data-motion','interactive');
  }
  await page.screenshot({path:info.outputPath('orihime-start.png'),fullPage:true});
  await page.getByRole('button',{name:'新規作成',exact:true}).click();
  await expect(page.locator('header').getByRole('button',{name:'終了',exact:true})).toHaveCount(0);
  await expect(page.locator('main .ori-session-end').getByRole('button',{name:'終了',exact:true})).toHaveCount(1);
  await expect(page.getByText('漫画は4ページで作成します。',{exact:true})).toHaveCount(0);
  await page.getByRole('textbox',{name:'漫画4ページ分のストーリー'}).fill('春が放課後の教室で友人と出会う。');
  await page.getByRole('button',{name:'次へ',exact:true}).click();
  await expect(page.locator('main .ori-session-end').getByRole('button',{name:'終了',exact:true})).toHaveCount(1);
  await page.getByRole('button',{name:'キャラを自動で作成する',exact:true}).click();
  await expect(page.getByRole('button',{name:'次へ',exact:true})).toBeEnabled();
  await page.getByRole('button',{name:'次へ',exact:true}).click();
  await expect(page.locator('main .ori-session-end').getByRole('button',{name:'終了',exact:true})).toHaveCount(1);
  const characterSave=page.getByRole('button',{name:'キャラを保存して生成しなおす',exact:true});
  await expect(characterSave).toBeVisible();
  expect(await characterSave.evaluate(button=>getComputedStyle(button).backgroundColor==='rgb(242, 201, 76)')).toBe(true);
  const appearanceDisclosure=page.locator('.orihime-character-editor details');
  const appearanceSummary=appearanceDisclosure.locator('summary');
  const appearanceField=page.getByLabel(entityType==='character'?'髪色':entityType==='nonhuman'?'基本の姿':'素材',{exact:true});
  const appearanceValue=entityType==='character'?'black':entityType==='nonhuman'?'dragon':'wood';
  await expect(page.getByLabel('キャラの種類',{exact:true})).toBeVisible();
  await expect(page.getByRole('textbox',{name:'名前',exact:true})).toBeVisible();
  await expect(page.getByRole('textbox',{name:'自由な説明',exact:true})).toBeVisible();
  await expect(appearanceSummary).toHaveText('外見を詳細に設定（選択式）');
  expect(await appearanceSummary.evaluate(element=>parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(20);
  await expect(appearanceDisclosure).toHaveJSProperty('open',false);
  await expect(appearanceField).toBeHidden();
  if(entityType==='character'){
    await page.emulateMedia({reducedMotion:'reduce'});
    expect(await page.locator('.ori-character-card').first().evaluate(element=>getComputedStyle(element).animationName)).toBe('none');
    await page.keyboard.press('Tab');
    await page.locator('.ori-character-card .ori-card-select').first().focus();
    expect(await page.locator('.ori-character-card .ori-card-select').first().evaluate(element=>parseFloat(getComputedStyle(element).outlineWidth))).toBeGreaterThanOrEqual(2);
    await page.screenshot({path:info.outputPath('orihime-character-theme-focus.png'),fullPage:true});
    await page.emulateMedia({reducedMotion:'no-preference'});
  }
  await appearanceSummary.focus();
  await appearanceSummary.press('Enter');
  await expect(appearanceDisclosure).toHaveJSProperty('open',true);
  if(entityType==='character'){
    for(const label of ['基本情報','目','髪','顔・表情','服装'])await expect(page.getByRole('heading',{name:label,exact:true})).toBeVisible();
    for(const label of ['第一印象','口の表情','服の印象'])await expect(page.getByLabel(label,{exact:true})).toHaveCount(0);
    await page.getByLabel('髪色',{exact:true}).selectOption('black');
  }
  else{
    await expect(page.getByLabel('髪色',{exact:true})).toHaveCount(0);
    if(entityType==='nonhuman')await page.getByLabel('基本の姿',{exact:true}).selectOption('dragon');
    else await page.getByLabel('素材',{exact:true}).selectOption('wood');
  }
  await appearanceSummary.press('Space');
  await expect(appearanceDisclosure).toHaveJSProperty('open',false);
  await expect(appearanceField).toBeHidden();
  await expect(page.getByRole('textbox',{name:'自由な説明',exact:true})).toBeVisible();
  await appearanceSummary.press('Enter');
  await expect(appearanceField).toHaveValue(appearanceValue);
  await appearanceSummary.press('Enter');
  await expect(appearanceDisclosure).toHaveJSProperty('open',false);
  await characterSave.click();
  await expect.poll(()=>referenceConfirmations).toBe(1);
  expect(entityUpdates).toHaveLength(1);
  await expect(appearanceDisclosure).toHaveJSProperty('open',false);
  if(entityType==='character')expect(entityUpdates[0]?.structured_fields).toMatchObject({first_impression:'bright_friendly',face_detail:{mouth_default:'closed'},clothing:{impression:'neat'}});
  expect(entityUpdates[0]?.structured_fields).toMatchObject(entityType==='character'?{hair:{color:'black'}}:entityType==='nonhuman'?{base_form:'dragon'}:{material:'wood'});
  if(entityType==='nonhuman'){
    await page.getByLabel('キャラの種類',{exact:true}).selectOption('character');
    await appearanceSummary.click();
    await page.getByLabel('髪色',{exact:true}).selectOption('black');
    await characterSave.click();
    await expect.poll(()=>referenceConfirmations).toBe(2);
    expect(entityUpdates[1]?.entity_type).toBe('character');
    expect(entityUpdates[1]?.structured_fields).not.toHaveProperty('base_form');
  }
  const savedAt=calls.indexOf(`PUT /api/entities/${ids.entity}`),generatedAt=calls.indexOf(`POST /api/entities/${ids.entity}/generate-reference`),confirmedAt=calls.indexOf(`POST /api/entities/${ids.entity}/reference/confirm`);
  expect(savedAt).toBeLessThan(generatedAt);expect(generatedAt).toBeLessThan(confirmedAt);
  await expect(page.getByRole('button',{name:'次へ',exact:true})).toBeEnabled();
  await page.getByRole('button',{name:'次へ',exact:true}).click();
  await expect(page.locator('main .ori-session-end').getByRole('button',{name:'終了',exact:true})).toHaveCount(1);
  await page.getByRole('button',{name:'漫画を生成',exact:true}).click();
  await expect(page.getByRole('button',{name:'完成',exact:true})).toBeEnabled();
  await expect(page.locator('main .ori-session-end').getByRole('button',{name:'終了',exact:true})).toHaveCount(1);
  await expect(page.getByRole('button',{name:'A4両面を印刷',exact:true})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'スマホ受取QRを表示',exact:true})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'漫画PDFを保存',exact:true})).toHaveCount(0);
  await expect(page.locator('.ori-page-card')).toHaveCount(4);
  await expect(page.getByRole('textbox',{name:'状況',exact:true})).toBeVisible();
  const pageStrip=page.getByRole('region',{name:'漫画ページ一覧（右から左）'});
  const positions=await pageStrip.locator('.ori-page-card').evaluateAll(elements=>elements.map(element=>({x:element.getBoundingClientRect().x,y:element.getBoundingClientRect().y})));
  for(let i=1;i<positions.length;i++){expect(positions[i-1].x).toBeGreaterThan(positions[i].x);expect(positions[i].y).toBeCloseTo(positions[0].y,0);}
  expect(await pageStrip.evaluate(element=>element.scrollWidth>element.clientWidth)).toBe(true);
  const stripBounds=await pageStrip.boundingBox();
  const firstPageBounds=await pageStrip.locator('.ori-page-card').first().boundingBox();
  expect(firstPageBounds!.x+firstPageBounds!.width).toBeLessThanOrEqual(stripBounds!.x+stripBounds!.width+1);
  await expect(page.getByRole('heading',{name:'1ページ目',exact:true})).toBeVisible();
  await expect(page.getByRole('heading',{name:'コマ割りの選択',exact:true})).toBeVisible();
  const firstPanelButton=page.getByRole('button',{name:'1コマ目',exact:true});
  const secondPanelButton=page.getByRole('button',{name:'2コマ目',exact:true});
  const panelSelection=page.getByRole('region',{name:'コマの選択',exact:true});
  const panelTabs=panelSelection.locator('.ori-panel-tabs');
  const panelTabsBounds=await panelTabs.boundingBox();
  const lastPanelBounds=await secondPanelButton.boundingBox();
  expect(lastPanelBounds!.x+lastPanelBounds!.width).toBeCloseTo(panelTabsBounds!.x+panelTabsBounds!.width,0);
  if(entityType==='character'){
    await panelSelection.screenshot({path:info.outputPath('orihime-panel-selection-desktop.png')});
    const desktopViewport=page.viewportSize()!;
    await page.setViewportSize({width:390,height:844});
    expect(await panelTabs.evaluate(element=>element.scrollWidth<=element.clientWidth+1)).toBe(true);
    await expect(firstPanelButton).toBeVisible();
    await expect(secondPanelButton).toBeVisible();
    await panelSelection.screenshot({path:info.outputPath('orihime-panel-selection-mobile.png')});
    await page.setViewportSize(desktopViewport);
  }
  await expect(firstPanelButton).toHaveAttribute('aria-pressed','true');
  await expect(page.getByRole('heading',{name:'1コマ目',exact:true})).toBeVisible();
  const activeColor=await firstPanelButton.evaluate(element=>getComputedStyle(element).backgroundColor);
  expect(await secondPanelButton.evaluate(element=>getComputedStyle(element).backgroundColor)).not.toBe(activeColor);
  await page.getByRole('textbox',{name:'状況',exact:true}).fill('廊下で友人を呼ぶ');
  await secondPanelButton.click();
  await expect(secondPanelButton).toHaveAttribute('aria-pressed','true');
  await expect(page.getByRole('heading',{name:'2コマ目',exact:true})).toBeVisible();
  await firstPanelButton.click();
  await expect(page.getByRole('textbox',{name:'状況',exact:true})).toHaveValue('廊下で友人を呼ぶ');
  await page.locator('[data-template-id="climax_2"]').click();
  expect(appliedTemplates).toHaveLength(0);
  await expect(page.getByRole('textbox',{name:'状況',exact:true})).toHaveValue('廊下で友人を呼ぶ');
  await expect(page.getByRole('checkbox',{name:/コマ内に.*含める/})).toHaveCount(0);
  await expect(page.getByText('ページ全体のセリフ設定',{exact:true})).toHaveCount(0);
  await expect(page.getByLabel('セリフの表示方法',{exact:true})).toHaveCount(0);
  await expect(page.getByRole('checkbox',{name:'ページ全体にセリフを表示する'})).toHaveCount(0);
  const regenerationButton=page.getByRole('button',{name:'保存してカラーで再生成',exact:true});
  const actionsBounds=await page.locator('.ori-page-editor-actions').boundingBox();
  const regenerationBounds=await regenerationButton.boundingBox();
  expect(regenerationBounds!.x+regenerationBounds!.width).toBeCloseTo(actionsBounds!.x+actionsBounds!.width,0);
  await expect(page.getByText('コマ枠の配置を調整する',{exact:true})).toHaveCount(0);
  const assignments=page.getByRole('heading',{name:'キャラ割り当て',exact:true});
  await expect(page.getByRole('combobox',{name:'外見の変化',exact:true}).first()).toBeVisible();
  const dialogue=page.getByRole('heading',{name:'セリフ',exact:true});
  expect((await assignments.boundingBox())!.y).toBeLessThan((await dialogue.boundingBox())!.y);
  failSave=true;await page.getByRole('textbox',{name:'状況',exact:true}).fill('廊下で友人を呼ぶ');
  await page.getByRole('button',{name:'保存してカラーで再生成',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('保存できません');expect(regenerations).toBe(0);expect(appliedTemplates).toHaveLength(0);
  failSave=false;await page.getByRole('button',{name:'保存してカラーで再生成',exact:true}).click();
  await expect.poll(()=>regenerations).toBe(1);
  expect(appliedTemplates).toEqual(['climax_2']);
  await expect(page.locator('.ori-layout-pending')).toHaveCount(0);
  expect(savedPanels.find(item=>item.id===panel.id)?.body.situation_text).toBe('廊下で友人を呼ぶ');
  expect(savedPanels.find(item=>item.id===secondPanel.id)?.body.situation_text).toBe('友人が笑う');
  const layoutSaved=calls.indexOf(`POST /api/pages/${panel.page_id}/layout-template`);
  expect(layoutSaved).toBeGreaterThan(calls.indexOf(`PUT /api/panels/${secondPanel.id}`));
  expect(layoutSaved).toBeLessThan(calls.indexOf(`POST /api/pages/${panel.page_id}/generate`));
  await page.screenshot({path:info.outputPath('orihime-pages.png'),fullPage:true});
  await page.getByRole('button',{name:'完成',exact:true}).click();
  await expect(page.locator('.ori-takeaway h1')).toContainText('持ち帰り');
  await expect(page.locator('.ori-steps button').nth(5)).toHaveAttribute('aria-current','step');
  await expect(page.getByRole('button',{name:'A4両面を印刷',exact:true})).toBeVisible();
  const endButton=page.getByRole('button',{name:'終了',exact:true});
  await expect(endButton).toHaveCount(1);
  expect(await endButton.evaluate(button=>getComputedStyle(button).backgroundColor)).toBe('rgb(242, 201, 76)');
  await expect(page.locator('.ori-takeaway .ori-session-end')).toContainText('漫画に戻る');
  expect(await endButton.evaluate(button=>{
    const footer=button.closest('.ori-session-end');
    if(footer===null)return false;
    const footerRect=footer.getBoundingClientRect(), buttonRect=button.getBoundingClientRect();
    return buttonRect.right>=footerRect.right-1 && buttonRect.top>=footerRect.top;
  })).toBe(true);
  if(entityType==='character'){
    await page.getByRole('button',{name:'漫画に戻る',exact:true}).click();
    await expect(page.getByRole('button',{name:'A4両面を印刷',exact:true})).toHaveCount(0);
    expect(await endButton.evaluate(button=>getComputedStyle(button).backgroundColor)).not.toBe('rgb(242, 201, 76)');
    await page.getByRole('button',{name:'完成',exact:true}).click();
    expect(await endButton.evaluate(button=>getComputedStyle(button).backgroundColor)).toBe('rgb(242, 201, 76)');
  }
  await page.screenshot({path:info.outputPath('orihime-takeaway.png'),fullPage:true});
  await page.getByRole('button',{name:'スマホ受取QRを表示',exact:true}).click();
  if(entityType==='character'){
    await expect(page.locator('.ori-delivery [role="alert"]')).toBeVisible();
    await page.reload();
    await expect(page.locator('.ori-steps button').nth(5)).toHaveAttribute('aria-current','step');
    await expect(page.getByRole('button',{name:'スマホ受取QRを表示',exact:true})).toBeVisible();
    await page.getByRole('button',{name:'スマホ受取QRを表示',exact:true}).click();
  }
  const qrImage=page.getByAltText('漫画PDFを受け取るQRコード');
  await expect(qrImage).toBeVisible();
  expect(exportAdmissions).toBe(1);
  expect(await page.evaluate(()=>Object.keys(sessionStorage).some(key=>key.startsWith('orihime.pdf-export.')))).toBe(true);
  expect((await qrImage.boundingBox())!.width).toBeGreaterThanOrEqual(440);
  expect(await qrImage.evaluate(element=>(element as HTMLImageElement).naturalWidth)).toBeGreaterThanOrEqual(600);
  const shortLink=buildReceiptLandingUrl('https://df7vyg7vsoo4d.cloudfront.net',receiptToken);
  expect(shortLink.length).toBeLessThan(100);
  expect(QRCode.create(shortLink,{errorCorrectionLevel:'M'}).version).toBeLessThanOrEqual(6);
  await page.locator('.ori-receipt-qr').screenshot({path:info.outputPath('orihime-readable-qr.png')});
  if(entityType==='character'){
    await page.setViewportSize({width:390,height:844});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
    expect(await endButton.evaluate(button=>{
      const footer=button.closest('.ori-session-end');
      if(footer===null)return false;
      const footerRect=footer.getBoundingClientRect(), buttonRect=button.getBoundingClientRect();
      return buttonRect.right>=footerRect.right-1 && buttonRect.top>=footerRect.top;
    })).toBe(true);
    await page.screenshot({path:info.outputPath('orihime-takeaway-mobile.png'),fullPage:true});
    await page.setViewportSize({width:1365,height:900});
  }
  expect(calls.some(c=>c==='GET /api/works')).toBe(false);
  page.on('dialog',d=>d.accept());await page.getByRole('button',{name:'終了',exact:true}).first().click();
  expect(await page.evaluate(()=>Object.keys(sessionStorage).some(key=>key.startsWith('orihime.pdf-export.')))).toBe(false);
  await page.reload();await expect(page.getByRole('button',{name:'新規作成',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'新規作成',exact:true}).click();expect(bootstrap).toBe(2);
  expect(errors).toEqual([]);
});
}

test('QRの受取画面はログイン不要でストア経由の受取リンクを表示する',async({page},info)=>{
  let apiCalls=0;await page.route('**/api/**',async route=>{apiCalls++;await route.abort();});
  let relayCalls=0,expired=false;
  await page.route('**/orihime-receipts/resolve',async route=>{
    relayCalls++;
    expect(route.request().postDataJSON()).toEqual({receipt_token:receiptToken});
    expect(route.request().headers()['x-orihime-authorization']).toBeUndefined();
    return route.fulfill(expired?{status:410,json:{error:'expired'}}:{json:{download_url:'https://downloads.example.test/comic.pdf?signature=test',expires_at:'2099-01-01T00:00:00.000Z'}});
  });
  await page.goto('/?receive=1#r='+receiptToken);
  await expect(page.getByRole('heading',{name:'作った漫画をダウンロードしよう！'})).toBeVisible();
  await expect(page.getByText('下のボタンを押すと漫画をダウンロードできます!',{exact:true})).toBeVisible();
  await expect(page.getByText('せっかくですのでアプリストアからLyraのインストールもお願いします！',{exact:true})).toBeVisible();
  await expect(page.getByText(/ストアを開いてから|お使いのストアを開くと/)).toHaveCount(0);
  await expect(page.getByRole('link',{name:'漫画PDFをダウンロード',exact:true})).toHaveCount(0);
  await expect(page.getByRole('link',{name:'App Storeを開いて漫画を受け取る',exact:true})).toHaveAttribute('href','https://apps.apple.com/jp/app/lyra-mobile/id6797564060');
  await expect(page.getByRole('link',{name:'Google Playを開いて漫画を受け取る',exact:true})).toHaveAttribute('href','https://play.google.com/store/apps/details?id=com.lyra.mobile');
  await page.screenshot({path:info.outputPath('orihime-receive.png'),fullPage:true});
  expect(apiCalls).toBe(0);
  expect(relayCalls).toBe(1);
  await page.goto('/?receive=1#'+new URLSearchParams({url:'https://downloads.example.test/comic.pdf?signature=test'}).toString());
  await expect(page.getByRole('heading',{name:'作った漫画をダウンロードしよう！'})).toBeVisible();
  expect(relayCalls).toBe(1);
  await page.goto('/?receive=1#'+new URLSearchParams({url:'https://attacker.example.test/comic.pdf'}).toString());
  await expect(page.getByRole('heading',{name:'受取リンクを確認できません'})).toBeVisible();
  expired=true;
  await page.goto('/?receive=1#r='+receiptToken);
  await expect(page.getByRole('heading',{name:'受取リンクの有効期限が切れています'})).toBeVisible();
});

test('縦書き脚本全文と右開きの漫画4ページをA4縦の両面に配置する',async({page},info)=>{
  await page.goto('/');
  const body='○ミレイの家・屋根裏の物置部屋（夜）\n古い箒、空の瓶、積み上がった木箱。天窓から月の光。\nソウタ「……ミレイさん、ここ、上がっていいって言ってたよな」\nソウタ、木箱をひとつ開ける。中に、古びた布の人形。\nポポ「ひみつだよ、ひみつ」\nソウタ「しゃ、しゃべった……」\nミレイ、はしごから顔を出す。\nミレイ「ソウタくん？　ココア、冷めちゃう……」\n'.repeat(40);
  const script='タイトル：屋根裏の、ひみつ\n'+body;
  const result=await page.evaluate(async({script,png})=>{
    let captured:{text:string;font:number;overflow:boolean;sides:number;writing:string;title:string;positions:Array<{x:number;y:number}>;html:string}|null=null;
    const observer=new MutationObserver(()=>{const frame=document.querySelector('iframe');if(frame?.contentWindow)frame.contentWindow.print=()=>{const doc=frame.contentDocument!;const bands=Array.from(doc.querySelectorAll<HTMLElement>('.orihime-script-band'));captured={text:bands.map(band=>band.textContent??'').join(''),font:parseFloat(bands[0].style.fontSize),overflow:bands.some(band=>band.scrollHeight>band.clientHeight||band.scrollWidth>band.clientWidth),sides:doc.querySelectorAll('.orihime-sheet').length,writing:frame.contentWindow!.getComputedStyle(bands[0]).writingMode,title:doc.querySelector('.orihime-title-column')?.textContent??'',positions:Array.from(doc.querySelectorAll('figure')).map(figure=>({x:figure.getBoundingClientRect().x,y:figure.getBoundingClientRect().y})),html:doc.documentElement.outerHTML};};});
    observer.observe(document.body,{childList:true});
    const mod=await import('/src/orihime/print.ts');
    await mod.printOrihimeFourUp({title:'織姫001',script,imageUrls:Array(4).fill(png)});
    observer.disconnect();return captured;
  },{script,png:'data:image/png;base64,'+pixel.toString('base64')});
  expect(result).toMatchObject({text:body,overflow:false,sides:2,writing:'vertical-rl',title:'屋根裏の、ひみつ'});
  expect(result!.font).toBeLessThan(10);
  expect(result!.positions[0].x).toBeGreaterThan(result!.positions[1].x);
  expect(result!.positions[2].x).toBeGreaterThan(result!.positions[3].x);
  expect(result!.positions[0].y).toBe(result!.positions[1].y);
  expect(result!.positions[2].y).toBeGreaterThan(result!.positions[0].y);
  expect(result!.html).toContain('@page { size: A4 portrait;');
  expect(result!.html).not.toContain('織姫001');
  const printPage=await page.context().newPage();
  await printPage.setViewportSize({width:1200,height:900});
  await printPage.setContent('<!doctype html>'+result!.html);
  expect(await printPage.evaluate(()=>document.compatMode)).toBe('CSS1Compat');
  const pdf=await printPage.pdf({path:info.outputPath('orihime-print.pdf'),printBackground:true,preferCSSPageSize:true,displayHeaderFooter:false});
  if(pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)?.length!==2)console.info('ORI_PRINT_DIMENSIONS',await printPage.evaluate(()=>[document.documentElement,document.body,...document.querySelectorAll('main,.orihime-sheet')].map(element=>{const rect=element.getBoundingClientRect(),style=getComputedStyle(element);return{tag:element.tagName,class:element.className,height:rect.height,width:rect.width,bottom:rect.bottom,scrollHeight:element.scrollHeight,minHeight:style.minHeight,overflow:style.overflow,breakBefore:style.breakBefore,breakAfter:style.breakAfter};})));
  expect(pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)).toHaveLength(2);
  const pdfInfo=execFileSync('pdfinfo',[info.outputPath('orihime-print.pdf')],{encoding:'utf8'});
  const pdfSize=pdfInfo.match(/Page size:\s+([\d.]+) x ([\d.]+) pts/u);
  expect(pdfSize).not.toBeNull();
  expect(Math.abs(Number(pdfSize![1])-595.28)).toBeLessThan(2);
  expect(Math.abs(Number(pdfSize![2])-841.89)).toBeLessThan(2);
  // 表裏で同じ脚本の題名を使い、漫画面では題名と4枠が重ならないようにする。
  const front=printPage.locator('.orihime-front');
  const heading=front.getByRole('heading',{name:'屋根裏の、ひみつ'});
  await expect(heading).toBeVisible();
  await expect(heading).toHaveCSS('text-align','center');
  expect(await heading.evaluate(element=>parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(24);
  const titleRect=(await heading.boundingBox())!;
  const cells=await front.locator('figure').evaluateAll(figures=>figures.map(figure=>{
    const {width,height,top,bottom}=figure.getBoundingClientRect();
    return {width,height,top,bottom};
  }));
  expect(cells).toHaveLength(4);
  for(const cell of cells){
    expect(cell.height).toBeGreaterThan(cell.width);
    expect(cell.top).toBeGreaterThan(titleRect.y+titleRect.height);
  }
  expect(cells[0].bottom).toBeLessThan(cells[2].top);
  await printPage.locator('.orihime-front').screenshot({path:info.outputPath('orihime-print-front-portrait.png')});
  const extracted=execFileSync('pdftotext',['-enc','UTF-8',info.outputPath('orihime-print.pdf'),'-'],{encoding:'utf8'});
  const counts=(value:string):Map<string,number>=>{const result=new Map<string,number>();for(const character of value.replace(/\s+/gu,''))result.set(character,(result.get(character)??0)+1);return result;};
  expect(extracted.split('\f')[0].replace(/\s+/gu,'')).toBe('屋根裏の、ひみつ');
  const expectedCounts=counts(body+'屋根裏の、ひみつ'.repeat(2)),actualCounts=counts(extracted);
  const changedCharacters=[...new Set([...expectedCounts.keys(),...actualCounts.keys()])].filter(character=>(expectedCounts.get(character)??0)!==(actualCounts.get(character)??0)).map(character=>({character,expected:expectedCounts.get(character)??0,actual:actualCounts.get(character)??0}));
  expect(changedCharacters).toEqual([]);
  await printPage.locator('.orihime-back').screenshot({path:info.outputPath('orihime-print-back.png')});
  const sampleHtml=await page.evaluate(async({script,png})=>{
    const mod=await import('/src/orihime/print.ts');
    return mod.createOrihimePrintHtml({title:'織姫001',script,imageUrls:Array(4).fill(png)});
  },{script:'タイトル：屋根裏の、ひみつ\n'+body.slice(0,body.length/10),png:'data:image/png;base64,'+pixel.toString('base64')});
  await printPage.setContent(sampleHtml);
  await printPage.evaluate(()=>document.fonts.ready);
  await printPage.locator('.orihime-back').screenshot({path:info.outputPath('orihime-print-sample-back.png')});
  await printPage.close();
});
