import { useEffect, useMemo, useRef, useState } from 'react';
import { flushSync, preload } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { LoaderCircle, ZoomIn, X, Check, BookOpen, Users, PenLine } from 'lucide-react';
import { LyraApiClient } from '../lib/api';
import type { EntityRecord, PageRecord } from '../types/api';
import { formatUserFacingError } from '../lib/userFacingErrors';
import { OrihimeWorkflow, type OrihimeSession } from './workflow';
import { CharacterEditor } from './CharacterEditor';
import { appearanceChangeDescriptionId, editAppearanceChange } from './characterEditorNavigation';
import { PageEditor } from './PageEditor';
import { Delivery } from './Delivery';
import { Stardust } from './Stardust';
import { GenerationSlideshow } from './GenerationSlideshow';
import firstSlide from './slides/scenaro-1.webp';
import './orihime.css';
import './orihimeTheme.css';
import './characterCards.css';

const labels = ['はじめる', 'ストーリー', 'キャラを作る', 'キャラを直す', '漫画を作る', '持ち帰り'];
const SESSION_PREFIX = 'lyra:orihime:';
interface StoredVisit { session: OrihimeSession; story: string; step: number }
function readVisit(key: string): StoredVisit | null {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (typeof value !== 'object' || value === null) return null;
    const v = value as Partial<StoredVisit>;
    if (!v.session || typeof v.session.workId !== 'string' || typeof v.session.episodeId !== 'string' || typeof v.session.chapterId !== 'string' || typeof v.session.title !== 'string' || typeof v.story !== 'string' || typeof v.step !== 'number' || v.step < 2 || v.step > 6) return null;
    return v as StoredVisit;
  } catch { return null; }
}

export function OrihimeStudio(props: { token: string; sessionKey: string }): React.JSX.Element {
  const api = useMemo(() => new LyraApiClient(() => props.token), [props.token]);
  const client = useQueryClient();
  const storageKey = `${SESSION_PREFIX}${props.sessionKey}:visit`;
  const [initial] = useState(() => readVisit(storageKey));
  const [session, setSession] = useState<OrihimeSession | null>(initial?.session ?? null);
  const [story, setStory] = useState(initial?.story ?? '');
  const [step, setStep] = useState(initial?.step ?? 1);
  if (step === 4 || step === 5) preload(firstSlide, { as: 'image', fetchPriority: 'high' });
  const [charactersComplete, setCharactersComplete] = useState(() => sessionStorage.getItem(`${storageKey}:characters-complete`) === 'true');
  const [operation, setOperation] = useState<'pages' | 'other' | null>(null);
  const busy = operation !== null;
  const busyRef = useRef(false);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const [selectedEntity, setSelectedEntity] = useState('');
  const [selectedPage, setSelectedPage] = useState('');
  const [zoom, setZoom] = useState<{ url: string; label: string } | null>(null);
  const controller = useRef<AbortController | null>(null);
  const visitEpoch = useRef(0);
  const scope = ['orihime', props.sessionKey, session?.workId ?? 'new'];
  const entitiesQuery = useQuery({queryKey: [...scope, 'entities'], queryFn: () => api.getEntities(session!.workId), enabled: session !== null});
  const pagesQuery = useQuery({queryKey: [...scope, 'pages'], queryFn: () => api.getPages(session!.episodeId), enabled: session !== null});
  const entities = entitiesQuery.data?.entities ?? [];
  const pages = [...(pagesQuery.data?.pages ?? [])].sort((a, b) => a.page_number - b.page_number);
  const hasCompleteBook = pages.length === 4 && pages.every(pageItem => pageItem.generated_image !== null);
  const entity = entities.find(e => e.id === selectedEntity) ?? entities[0];
  const page = pages.find(p => p.id === selectedPage) ?? pages[0];
  const statesQuery = useQuery({queryKey:[...scope,'states',entity?.id],queryFn:()=>api.getEntityStates(entity!.id),enabled:entity!==undefined});
  const states = statesQuery.data?.entity_states ?? [];
  const refresh = async (): Promise<void> => { await client.invalidateQueries({queryKey:['orihime',props.sessionKey]}); };

  useEffect(() => {
    if (session !== null) sessionStorage.setItem(storageKey, JSON.stringify({ session, story, step }));
  }, [session, story, step, storageKey]);
  useEffect(() => () => { controller.current?.abort(); }, []);
  useEffect(() => {
    if (!busy) return;
    const preventAccidentalClose = (event: BeforeUnloadEvent): void => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', preventAccidentalClose);
    return () => window.removeEventListener('beforeunload', preventAccidentalClose);
  }, [busy]);
  useEffect(() => {
    if (!zoom) return;
    const close = (e: KeyboardEvent): void => { if (e.key === 'Escape') setZoom(null); };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [zoom]);

  const run = async (action: (flow: OrihimeWorkflow) => Promise<void>, kind: 'pages' | 'other' = 'other'): Promise<void> => {
    if (busyRef.current) return;
    busyRef.current = true;
    setError('');
    // Open the native modal during the click, before the first page request.
    if (kind === 'pages') flushSync(() => setOperation('pages'));
    else setOperation(kind);
    const epoch = visitEpoch.current;
    const abort = new AbortController(); controller.current = abort;
    let lastRefresh = 0;
    const flow = new OrihimeWorkflow(api, {signal:abort.signal, storage:sessionStorage, onProgress:message=>{if(epoch === visitEpoch.current){setProgress(message); if(Date.now()-lastRefresh>3000){lastRefresh=Date.now();void client.invalidateQueries({queryKey:['orihime',props.sessionKey],predicate:query=>['entities','pages','states','references'].includes(String(query.queryKey[3]))});}}}});
    try { await action(flow); if(epoch === visitEpoch.current) await refresh(); }
    catch (cause) { if(epoch === visitEpoch.current && !abort.signal.aborted) setError(formatUserFacingError(cause, 'ja')); }
    finally {
      if (epoch === visitEpoch.current) {
        try { await refresh(); }
        finally {
          if (epoch === visitEpoch.current) {
            setOperation(null);
            busyRef.current = false;
            setProgress('');
          }
        }
      }
    }
  };
  const updateCharacter = (action: (flow: OrihimeWorkflow) => Promise<void>): Promise<void> => run(async flow=>{
    setCharactersComplete(false);sessionStorage.removeItem(storageKey+':characters-complete');
    await action(flow);
    setCharactersComplete(true);sessionStorage.setItem(storageKey+':characters-complete','true');
  });
  const finish = (): void => {
    if (!window.confirm(busy ? '処理中です。終了すると、この端末から作品に戻れなくなります。終了しますか？' : '印刷とダウンロードは済みましたか？ 終了すると、この端末から作品に戻れません。')) return;
    visitEpoch.current++; controller.current?.abort();
    client.removeQueries({queryKey:['orihime',props.sessionKey]});
    for (const key of Object.keys(sessionStorage)) { if ((key.startsWith(SESSION_PREFIX) && !key.endsWith(':counter')) || (key.startsWith('orihime.') && key !== 'orihime.title-counter')) sessionStorage.removeItem(key); }
    sessionStorage.removeItem(storageKey);
    setSession(null);setStory('');setStep(1);setCharactersComplete(false);setSelectedEntity('');setSelectedPage('');setZoom(null);setError('');setOperation(null);busyRef.current=false;
    window.history.replaceState(null, '', window.location.pathname);
  };


  return <div className="orihime">
    <Stardust/>
    <header className="ori-header"><a className="ori-wordmark" href="#" onClick={e=>e.preventDefault()}><img className="ori-brand-mark" src="/orihime/brand/orihime-logo.png" alt="" aria-hidden="true"/><span className="ori-brand-type">Lyra <em>Orihime</em></span></a><span className="ori-event">4ページの漫画制作体験</span></header>
    <nav className="ori-steps" aria-label="制作の手順">{labels.map((label,index)=><button key={label} type="button" disabled={busy || index===0 || index+1>step || (index===1 && entities.length>0)} aria-current={step===index+1?'step':undefined} onClick={()=>setStep(index+1)}><span>{index+1<step?<Check size={17}/>:index+1}</span>{label}</button>)}</nav>
    <main className="ori-main" aria-busy={busy}>
      {error && <div className="ori-error" role="alert"><strong>処理を完了できませんでした。</strong><p>{error}</p><p>保存済みの内容は残っています。同じボタンから再試行するか、スタッフにお声がけください。</p><button onClick={()=>setError('')}>閉じる</button></div>}
      {operation === 'other' && <div className="ori-progress" role="status" aria-live="polite"><LoaderCircle className="spin" size={22}/><span>{progress || '準備しています…'}</span><small>この画面を開いたままお待ちください。</small></div>}
      {step===1 && <section className="ori-start"><img className="ori-start-art" src="/orihime/brand/orihime-logo.png" alt="Lyra Orihimeのロゴ"/><p className="ori-kicker">Lyra Orihime</p><h1>シナロウで作った脚本を<span className="ori-title-tail">漫画に！</span></h1><p>作った脚本を貼り付けたらキャラや漫画を作れます！<br/>完成した漫画はダウンロードして持ち帰れます。</p><button className="ori-primary" disabled={busy} onClick={()=>void run(async flow=>{const created=await flow.create();setSession(created);setStep(2);})}>新規作成</button></section>}
      {step===2 && session && <section className="ori-story"><p className="ori-kicker">ストーリー</p><h1>ストーリーをコピペしてください！</h1><label className="ori-sr" htmlFor="ori-story">漫画4ページ分のストーリー</label><textarea id="ori-story" value={story} disabled={busy} onChange={e=>setStory(e.target.value)} placeholder="シナロウで作成した脚本を、ここに貼り付けてください。" autoFocus rows={17}/><div className="ori-bottom"><button className="ori-primary" disabled={busy || story.trim()===''} onClick={()=>void run(async flow=>{await flow.saveStory(session,story);setStep(3);})}>次へ</button></div></section>}
      {(step===3 || step===4) && session && <section><div className="ori-heading"><div><p className="ori-kicker">キャラクター</p><h1>{step===3?'物語の登場人物を作ります。':'キャラの見た目を調整する。'}</h1></div>{step===3 && <button className="ori-primary" disabled={busy} onClick={()=>void run(async flow=>{await flow.characters(session);setCharactersComplete(true);sessionStorage.setItem(storageKey+':characters-complete','true');})}>キャラを自動で作成する</button>}</div>
        <div className="ori-character-grid">{entities.map(item=><EntityCard key={item.id} api={api} entity={item} scope={scope} selected={entity?.id===item.id} onSelect={()=>{if(busy)return;setSelectedEntity(item.id);if(step===3 && charactersComplete)setStep(4);}} onZoom={(url)=>setZoom({url,label:item.name})}/>)}</div>
        {!entities.length && <div className="ori-empty"><Users size={32}/><p>「キャラを自動で作成する」を押すと、ここに登場人物が並びます。</p></div>}
        {step===4 && entity && <>
          {states.length>0 && <div className="ori-character-grid">{states.map(state=><StateCard key={`${state.id}:${state.updated_at}`} api={api} entityId={entity.id} stateId={state.id} name={state.name ?? '外見の変化'} scope={scope} busy={busy} onSelect={()=>editAppearanceChange(state.id)} onZoom={url=>setZoom({url,label:state.name ?? '外見の変化'})}/>)}</div>}
          <CharacterEditor key={`${entity.id}:${entity.updated_at}`} entity={entity} states={states} busy={busy} onSaveAndRegenerate={patch=>updateCharacter(async flow=>{await flow.regenerateCharacter(entity.id,patch);})} onSaveState={(stateId,patch)=>updateCharacter(async flow=>{await api.saveNamedEntityState(entity.id,stateId,{name:String(patch.name ?? ''),description:String(patch.description ?? '')});await flow.regenerateState(entity.id,stateId);})}/>
        </>}
        <div className="ori-bottom"><button disabled={busy || (step===3 && entities.length>0)} onClick={()=>setStep(step===3?2:3)}>戻る</button><button className="ori-primary" disabled={busy || !entities.length || !charactersComplete} onClick={()=>setStep(step===3?4:5)}>次へ</button></div>
      </section>}
      {step===5 && session && <section><div className="ori-heading"><div><p className="ori-kicker">漫画</p><h1>物語を、カラー漫画に。</h1></div><button className="ori-primary" disabled={busy} onClick={()=>void run(flow=>flow.pages(session), 'pages')}>漫画を生成</button></div>
        {pages.length > 0 && <p className="ori-page-hint">右から左へ、横にスクロールして4ページを確認できます。直したいページを選んでください。</p>}
        <div className="ori-page-grid" role="region" aria-label="漫画ページ一覧（右から左）" tabIndex={0}>{pages.map(item=><PageCard key={item.id} api={api} page={item} scope={scope} selected={page?.id===item.id} onSelect={()=>setSelectedPage(item.id)} onZoom={url=>setZoom({url,label:`${item.page_number}ページ`})}/>)}</div>
        {!pages.length && <div className="ori-empty"><PenLine size={32}/><p>「漫画を生成」を押して、4ページをまとめて作成します。</p></div>}
        {page && <PageEditor key={`${page.id}:${page.updated_at}`} api={api} page={page} entities={entities} busy={busy} onRegenerate={()=>readVisit(storageKey)?.session.workId===session.workId?run(async flow=>{await flow.regeneratePage(page.id);}):Promise.resolve()} onChanged={refresh}/>}
<div className="ori-bottom"><button disabled={busy} onClick={()=>setStep(4)}>キャラに戻る</button><button className="ori-primary" disabled={busy || !hasCompleteBook} onClick={()=>{if (!busy && hasCompleteBook) setStep(6)}}>完成</button></div>
      </section>}
      {step===6 && session && <section className="ori-takeaway"><div className="ori-heading"><div><p className="ori-kicker">完成</p><h1>漫画の持ち帰り</h1></div></div>
        {pagesQuery.isFetching && <p className="ori-takeaway-status" role="status" aria-live="polite">持ち帰り用の漫画を読み込んでいます。</p>}
        {pagesQuery.isError && <p className="ori-takeaway-status" role="alert">漫画を読み込めませんでした。漫画に戻って、もう一度お試しください。</p>}
        {!pagesQuery.isFetching && !pagesQuery.isError && !hasCompleteBook && <p className="ori-takeaway-status" role="alert">4ページの画像がそろっていないため、持ち帰りを表示できません。漫画に戻って内容を確認してください。</p>}
        {hasCompleteBook && <Delivery api={api} token={props.token} session={session} pages={pages} story={story}/>}
        <div className="ori-bottom ori-session-end"><button disabled={busy} onClick={()=>setStep(5)}>漫画に戻る</button><button className="ori-end" onClick={finish}>終了</button></div>
      </section>}
      {session !== null && step !== 6 && <div className="ori-bottom ori-session-end"><button className="ori-end" onClick={finish}>終了</button></div>}
    </main>
    {operation === 'pages' && <GenerationSlideshow progress={progress}/>}
    <footer className="ori-footer">Lyra Orihime <span>わからないことがあれば、スタッフにお声がけください。</span></footer>
    {zoom && <div className="ori-lightbox" role="dialog" aria-modal="true" aria-label={zoom.label} onClick={()=>setZoom(null)}><button autoFocus aria-label="拡大表示を閉じる" onClick={()=>setZoom(null)}><X/></button><img src={zoom.url} alt={zoom.label} onClick={e=>e.stopPropagation()}/></div>}
  </div>;
}

function useBlobImage(load:()=>Promise<{blob:Blob}>, key:readonly unknown[]):{url:string;error:boolean} {
  const query=useQuery({queryKey:key,queryFn:load,staleTime:60_000});
  const [url,setUrl]=useState('');
  useEffect(()=>{if(!query.data?.blob)return;const created=URL.createObjectURL(query.data.blob);setUrl(created);return()=>URL.revokeObjectURL(created);},[query.data]);
  return {url,error:query.isError};
}
function ReferencePicture(props:{api:LyraApiClient;entity:EntityRecord;scope:readonly unknown[];refId:string;onZoom:(url:string)=>void}):React.JSX.Element {
  const {url,error}=useBlobImage(()=>props.api.exportEntityReferenceImage(props.entity.id,props.refId,undefined,undefined,true),[...props.scope,'reference-image',props.entity.id,props.refId,props.entity.updated_at]);
  return <>{url?<img src={url} alt={props.entity.name}/>:<span>{error?'画像を読み込めませんでした':'画像を読み込み中'}</span>}{url&&<button className="ori-zoom" aria-label={`${props.entity.name}を拡大`} onClick={e=>{e.stopPropagation();props.onZoom(url);}}><ZoomIn size={20}/></button>}</>;
}
function EntityCard(props:{api:LyraApiClient;entity:EntityRecord;scope:readonly unknown[];selected:boolean;onSelect:()=>void;onZoom:(url:string)=>void}):React.JSX.Element {
  const refs=useQuery({queryKey:[...props.scope,'references',props.entity.id,props.entity.updated_at],queryFn:()=>props.api.getEntityReferenceSet(props.entity.id)});
  const refId=refs.data?.primary_ref_id;
  return <article className={`ori-character-card ${props.selected?'selected':''}`}><div className="ori-card-crown" aria-hidden="true"><span>LYRA ORIHIME</span><i/></div><div className="ori-character-picture">{refId?<ReferencePicture {...props} refId={refId}/>:<div className="ori-image-placeholder"><Users size={32}/><span>画像の準備中</span></div>}</div><button className="ori-card-select" disabled={!refId} onClick={props.onSelect} aria-pressed={props.selected}><strong>{props.entity.name}</strong><span>見た目を調整</span></button></article>;
}
function PageCard(props:{api:LyraApiClient;page:PageRecord;scope:readonly unknown[];selected:boolean;onSelect:()=>void;onZoom:(url:string)=>void}):React.JSX.Element {
  return <article className={`ori-page-card ${props.selected?'selected':''}`}><div className="ori-page-picture">{props.page.generated_image?<PagePicture {...props}/>:<div className="ori-image-placeholder"><BookOpen size={30}/><span>{props.page.status==='generating'?'生成中':'未生成'}</span></div>}</div><button className="ori-card-select" onClick={props.onSelect} aria-pressed={props.selected}><strong>{props.page.page_number}ページ</strong><span>このページを編集</span></button></article>;
}
function PagePicture(props:{api:LyraApiClient;page:PageRecord;scope:readonly unknown[];onZoom:(url:string)=>void}):React.JSX.Element {
  const {url,error}=useBlobImage(()=>props.api.exportPageImage(props.page.id,undefined,props.page.generated_image,true),[...props.scope,'page-image',props.page.id,props.page.generated_image?.generated_at]);
  return <>{url?<img src={url} alt={`${props.page.page_number}ページ`}/>:<span>{error?'画像を読み込めませんでした':'画像を読み込み中'}</span>}{url&&<button className="ori-zoom" aria-label={`${props.page.page_number}ページを拡大`} onClick={()=>props.onZoom(url)}><ZoomIn size={20}/></button>}</>;
}

function StateCard(props:{api:LyraApiClient;entityId:string;stateId:string;name:string;scope:readonly unknown[];busy:boolean;onSelect:()=>void;onZoom:(url:string)=>void}):React.JSX.Element {
  const {url,error}=useBlobImage(()=>props.api.exportEntityStateReferenceImage(props.entityId,props.stateId),[...props.scope,'state-image',props.stateId]);
  return <article className="ori-character-card ori-character-state-card"><div className="ori-card-crown" aria-hidden="true"><span>LYRA ORIHIME</span><i/></div><button className="ori-state-select" type="button" disabled={props.busy} aria-label={`${props.name}の外見の変化を編集`} aria-controls={appearanceChangeDescriptionId(props.stateId)} onClick={props.onSelect}><span className="ori-character-picture">{url?<img src={url} alt={props.name}/>:<span>{error?'画像を準備してください':'読み込み中'}</span>}</span><span className="ori-state-name">{props.name}</span></button>{url&&<button className="ori-zoom" type="button" aria-label={`${props.name}を拡大`} onClick={()=>props.onZoom(url)}><ZoomIn size={20}/></button>}</article>;
}
