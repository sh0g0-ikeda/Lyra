import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import QRCode from 'qrcode';
import type { LyraApiClient } from '../lib/api';
import type { PageRecord } from '../types/api';
import { printOrihimeFourUp } from './print';
import { parseOrihimeScreenplay } from './screenplay';
import { buildReceiptLandingUrl, createShortReceipt, parseReceiptLocation, ReceiptError, resolveShortReceipt } from './receipt';
import { OrihimePdfExporter } from './pdfExport';
import { Stardust } from './Stardust';
import { renderOrihimeScenarioPage } from './scenarioPage';

const IOS_STORE_URL = 'https://apps.apple.com/jp/app/lyra-mobile/id6797564060';
const ANDROID_STORE_URL = 'https://play.google.com/store/apps/details?id=com.lyra.mobile';
const apiBaseUrl = typeof import.meta.env.VITE_API_BASE_URL === 'string' ? import.meta.env.VITE_API_BASE_URL : '';
const qrEnabled = import.meta.env.VITE_ORIHIME_QR_ENABLED !== 'false';
const storeDownloadDelayMs = 2_000;

export function Delivery(props: { api: LyraApiClient; token: string; session: { workId: string; episodeId: string; title: string }; pages: PageRecord[]; story: string; organizationId?: string | null }): React.JSX.Element {
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [qr, setQr] = useState<string | null>(null);
  const [progress, setProgress] = useState('');
  const busyRef = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const exporter = useMemo(() => new OrihimePdfExporter({storage:sessionStorage,baseUrl:apiBaseUrl}), []);
  useEffect(() => () => { controller.current?.abort(); }, []);
  const pages = useMemo(() => [...props.pages].sort((a,b)=>a.page_number-b.page_number), [props.pages]);
  const run = (work:(signal:AbortSignal)=>Promise<void>):void => {
    if(busyRef.current)return;
    const abort=new AbortController();controller.current=abort;busyRef.current=true;
    setBusy(true);setError('');setProgress('出力を準備しています。この画面を開いたままお待ちください。');
    void work(abort.signal).catch(cause=>{if(!abort.signal.aborted)setError(cause instanceof Error?cause.message:'出力できませんでした。');}).finally(()=>{if(controller.current===abort&&!abort.signal.aborted){busyRef.current=false;setBusy(false);setProgress('');}});
  };
  return <section className="ori-delivery"><h2>印刷・持ち帰り</h2><p>{qrEnabled?'印刷して持ち帰るか、QRコードをスマホで読み取って漫画を受け取れます。':'印刷して持ち帰れます。スマホでの受取は準備中です。'}</p>
    <button disabled={busy || pages.length!==4} onClick={()=>run(signal=>printFourUp(props,pages,signal))}>A4両面を印刷</button>
    {qrEnabled && <button disabled={busy} onClick={()=>run(async signal=>{setQr(null);const image=await createQr(props,pages,exporter,signal,message=>{if(!signal.aborted)setProgress(message);});if(!signal.aborted)setQr(image);})}>スマホ受取QRを表示</button>}
    {busy && <p role="status" aria-live="polite">{progress}</p>}
    {error && <p role="alert">{error}</p>}{qr && <div className="ori-receipt-qr"><img alt="漫画PDFを受け取るQRコード" src={qr}/><p>スマホのカメラで読み取ってください。<br/>リンクは短時間で失効するため、その場でダウンロードしてください。</p></div>}</section>;
}

export function ReceivePage(): React.JSX.Element {
  const [hash,setHash] = useState(()=>window.location.hash);
  const [url,setUrl] = useState<string|null>(null);
  const [loading,setLoading] = useState(true);
  const [linkError,setLinkError] = useState<'invalid'|'expired'|'unavailable'>('invalid');
  const [downloadPending,setDownloadPending] = useState(false);
  const pendingRef = useRef<{ url: string; dueAt: number; timer: number | null } | null>(null);
  const clearPending = useCallback((): void => {
    const pending = pendingRef.current;
    if (pending !== null && pending.timer !== null) window.clearTimeout(pending.timer);
    pendingRef.current = null;
    setDownloadPending(false);
  }, []);
  const dispatchPending = useCallback(function dispatchPendingDownload(): void {
    const pending = pendingRef.current;
    if (pending === null) return;
    const remaining = pending.dueAt - Date.now();
    if (remaining > 0) {
      if (pending.timer !== null) window.clearTimeout(pending.timer);
      pending.timer = window.setTimeout(dispatchPendingDownload, remaining);
      return;
    }
    pendingRef.current = null;
    setDownloadPending(false);
    window.location.assign(pending.url);
  }, []);
  const queueStoreDownload = (event: ReactMouseEvent<HTMLAnchorElement>): void => {
    if (pendingRef.current !== null) {
      event.preventDefault();
      return;
    }
    if (url === null) return;
    const pending = { url, dueAt: Date.now() + storeDownloadDelayMs, timer: null as number | null };
    pendingRef.current = pending;
    setDownloadPending(true);
    pending.timer = window.setTimeout(dispatchPending, storeDownloadDelayMs);
  };
  useEffect(()=>{const update=():void=>{clearPending();setHash(window.location.hash);};window.addEventListener('hashchange',update);return()=>{window.removeEventListener('hashchange',update);clearPending();};},[clearPending]);
  useEffect(()=>{const catchUp=():void=>{if(document.visibilityState!=='hidden')dispatchPending();};document.addEventListener('visibilitychange',catchUp);window.addEventListener('pageshow',catchUp);window.addEventListener('focus',catchUp);return()=>{document.removeEventListener('visibilitychange',catchUp);window.removeEventListener('pageshow',catchUp);window.removeEventListener('focus',catchUp);};},[dispatchPending]);
  useEffect(()=>{
    let live=true;
    const controller=new AbortController();
    setLoading(true);setUrl(null);
    const load=async():Promise<void>=>{
      try{
        const location=parseReceiptLocation(hash);
        if(location.type==='invalid')throw new ReceiptError('invalid');
        const raw=location.type==='legacy'?location.url:(await resolveShortReceipt(location.token,controller.signal)).download_url;
        const valid=validateSignedExportUrl(raw);
        if(valid===null)throw new ReceiptError('invalid');
        if(live)setUrl(valid);
      }catch(cause:unknown){
        if(live&&!controller.signal.aborted)setLinkError(cause instanceof ReceiptError?cause.kind:'unavailable');
      }finally{if(live)setLoading(false);}
    };
    void load();
    return()=>{live=false;controller.abort();};
  },[hash]);
  if(loading)return <main className="orihime ori-receive" aria-busy="true"><Stardust/><meta name="referrer" content="no-referrer"/><h1>漫画の受取を準備しています…</h1><p>そのままお待ちください。</p></main>;
  if(url===null)return <main className="orihime ori-receive"><Stardust/><meta name="referrer" content="no-referrer"/><h1>{linkError==='expired'?'受取リンクの有効期限が切れています':'受取リンクを確認できません'}</h1><p>{linkError==='unavailable'?'通信を確認し、この画面を再読み込みしてください。':'展示端末で新しいQRを表示して、もう一度読み取ってください。'}</p></main>;
  return <main className="orihime ori-receive"><Stardust/><meta name="referrer" content="no-referrer"/><p className="ori-kicker">Lyra Orihime</p><h1>作った漫画を、スマホへ。</h1><p className="ori-receive-lead">ストアを開いてから<br/>漫画を受け取る</p><p>お使いのストアを開くと、約2秒後、またはストアからこの画面に戻ったときに漫画PDFを開きます。アプリのインストールは不要です。</p>
    <div className="ori-store-buttons">
      <a className="ori-store-button" href={IOS_STORE_URL} target="_blank" rel="noopener noreferrer" aria-label="App Storeを開いて漫画を受け取る" onClick={queueStoreDownload}><StoreLogo platform="apple"/><span><strong>iPhone / iPad</strong><small>App Storeを開いて受け取る</small></span></a>
      <a className="ori-store-button" href={ANDROID_STORE_URL} target="_blank" rel="noopener noreferrer" aria-label="Google Playを開いて漫画を受け取る" onClick={queueStoreDownload}><StoreLogo platform="android"/><span><strong>Android</strong><small>Google Playを開いて受け取る</small></span></a>
    </div>
    {downloadPending && <p className="ori-receive-status" role="status">ストアを開いています。漫画PDFは約2秒後、またはこの画面に戻ったときに開きます。表示されない場合は同じボタンをもう一度押してください。</p>}
    <p className="ori-receive-note">受取リンクには有効期限があります。表示されない場合は、同じストアのボタンをもう一度押してください。</p></main>;
}

function StoreLogo({platform}:{platform:'apple'|'android'}):React.JSX.Element {
  return platform==='apple' ? <svg viewBox="0 0 24 24" width="42" height="48" aria-hidden="true" fill="currentColor"><path d="M17.1 12.6c0-2 1.7-3 1.8-3.1-1-1.5-2.5-1.7-3-1.7-1.3-.2-2.5.8-3.2.8-.6 0-1.6-.8-2.6-.8-1.4 0-2.8.9-3.5 2.1-1.5 2.6-.4 6.5 1.1 8.6.7 1 1.4 2.1 2.5 2.1 1 0 1.4-.7 2.7-.7 1.2 0 1.6.7 2.7.6 1.1 0 1.8-1 2.5-2 .8-1.1 1.1-2.2 1.1-2.3-.1 0-2.1-.8-2.1-3.6ZM15 6.4c.6-.8 1-1.8.9-2.9-.9 0-2 .6-2.6 1.4-.6.7-1.1 1.8-1 2.8 1 .1 2-.5 2.7-1.3Z"/></svg> : <svg viewBox="0 0 24 24" width="48" height="48" aria-hidden="true" fill="currentColor"><path d="m6.1 5.1-1.5-2.6.8-.5L7 4.7a10 10 0 0 1 10 0L18.6 2l.8.5-1.5 2.6A8 8 0 0 1 21 11H3a8 8 0 0 1 3.1-5.9ZM7 8.5a.8.8 0 1 0 0-1.6.8.8 0 0 0 0 1.6Zm10 0a.8.8 0 1 0 0-1.6.8.8 0 0 0 0 1.6ZM3 12h18v7a1 1 0 0 1-1 1h-2v3h-2v-3H8v3H6v-3H4a1 1 0 0 1-1-1v-7ZM0 12h2v7H0v-7Zm22 0h2v7h-2v-7Z"/></svg>;
}
async function printFourUp(props: React.ComponentProps<typeof Delivery>, pages: readonly PageRecord[], signal:AbortSignal): Promise<void> { if(pages.length!==4)throw new Error('A4両面印刷には4ページが必要です。'); const images=await loadImages(props,pages); if(signal.aborted)throw new DOMException('処理を中止しました。','AbortError'); await printOrihimeFourUp({title:props.session.title,script:props.story,imageUrls:images.map(i=>i.data)}); }
async function createQr(props: React.ComponentProps<typeof Delivery>, pages: readonly PageRecord[], exporter:OrihimePdfExporter, signal:AbortSignal, onProgress:(message:string)=>void): Promise<string> {
  const title=parseOrihimeScreenplay(props.story).filenameStem;
  const jobId=await exporter.prepare({token:props.token,episodeId:props.session.episodeId,pages,filename:`${safeName(title)}.pdf`,organizationId:props.organizationId,signal,onProgress});
  onProgress('ダウンロード用のシナリオ1ページを作成しています。');
  const scenarioPage=await renderOrihimeScenarioPage(props.story,signal);
  onProgress('スマホで受け取るQRコードを作成しています。');
  const receipt=await createShortReceipt(props.token,jobId,signal,scenarioPage);
  const landing=buildReceiptLandingUrl(window.location.origin,receipt.receipt_token);
  return QRCode.toDataURL(landing,{errorCorrectionLevel:'M',margin:4,width:640});
}
async function loadImages(props: React.ComponentProps<typeof Delivery>, pages: readonly PageRecord[]): Promise<Array<{data:string;type:'PNG'|'JPEG'|'WEBP'}>> { return Promise.all(pages.map(async page=>{if(!page.generated_image)throw new Error(`ページ ${page.page_number} の画像がありません。`);const response=await props.api.exportPageImage(page.id,props.organizationId,page.generated_image,true);return{data:await blobData(response.blob),type:response.contentType==='image/jpeg'?'JPEG':response.contentType==='image/webp'?'WEBP':'PNG'};})); }
function validateSignedExportUrl(value:string):string|null{const configured:unknown=import.meta.env.VITE_TRUSTED_EXPORT_HOST_SUFFIXES;const raw=typeof configured==='string'?configured:'';const allowed=raw.split(',').map((suffix:string)=>suffix.trim().toLowerCase()).filter(Boolean);try{const url=new URL(value);if(url.origin===window.location.origin&&!url.username&&!url.password&&!url.search&&!url.hash&&/^\/orihime-receipts\/download\/[A-Za-z0-9_-]{22}$/u.test(url.pathname))return url.toString();const host=url.hostname.toLowerCase();return url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&allowed.some((suffix:string)=>host===suffix||host.endsWith(`.${suffix}`))?url.toString():null;}catch{return null;}}
function blobData(blob:Blob):Promise<string>{return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>typeof reader.result==='string'?resolve(reader.result):reject(new Error('画像を読み込めませんでした。'));reader.onerror=()=>reject(new Error('画像を読み込めませんでした。'));reader.readAsDataURL(blob);});}
function safeName(value:string):string{const name=value.trim().replace(/[^A-Za-z0-9._ -]/gu,'-').replace(/[. ]+$/gu,'').slice(0,120);return name||'lyra-manga';}
