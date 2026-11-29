import { useEffect, useMemo, useState } from 'react';
import { jsPDF } from 'jspdf';
import QRCode from 'qrcode';
import type { LyraApiClient } from '../lib/api';
import type { PageRecord } from '../types/api';
import { printOrihimeFourUp } from './print';

const IOS_STORE_URL = 'https://apps.apple.com/jp/app/lyra-mobile/id6797564060';
const ANDROID_STORE_URL = 'https://play.google.com/store/apps/details?id=com.lyra.mobile';
const apiBaseUrl = typeof import.meta.env.VITE_API_BASE_URL === 'string' ? import.meta.env.VITE_API_BASE_URL : '';
const qrEnabled = import.meta.env.VITE_ORIHIME_QR_ENABLED !== 'false';

export function Delivery(props: { api: LyraApiClient; token: string; session: { workId: string; episodeId: string; title: string }; pages: PageRecord[]; story: string; organizationId?: string | null }): React.JSX.Element {
  const [busy, setBusy] = useState(false); const [error, setError] = useState(''); const [qr, setQr] = useState<string | null>(null);
  const pages = useMemo(() => [...props.pages].sort((a,b)=>a.page_number-b.page_number), [props.pages]);
  const run = (work:()=>Promise<void>):void => { setBusy(true); setError(''); void work().catch(e=>setError(e instanceof Error ? e.message : '出力できませんでした。')).finally(()=>setBusy(false)); };
  return <section className="ori-delivery"><h2>印刷・持ち帰り</h2><p>{qrEnabled?'スマホで読み取って、漫画とアプリを受け取れます。リンクは短時間で失効します。':'漫画PDFをこの端末で保存するか、印刷して持ち帰れます。スマホでの受取は準備中です。'}</p>
    <button disabled={busy} onClick={()=>run(()=>downloadPdf(props,pages))}>漫画PDFを保存</button>
    <button disabled={busy || pages.length!==4} onClick={()=>run(()=>printFourUp(props,pages))}>A4両面を印刷</button>
    {qrEnabled && <button disabled={busy} onClick={()=>run(async()=>setQr(await createQr(props,pages)))}>スマホ受取QRを表示</button>}
    {error && <p role="alert">{error}</p>}{qr && <img alt="漫画PDFを受け取るQRコード" src={qr}/>}</section>;
}

export function ReceivePage(): React.JSX.Element {
  const [platform,setPlatform] = useState<'ios'|'android'>(()=>/Android/iu.test(navigator.userAgent)?'android':'ios');
  const [raw,setRaw] = useState(()=>new URLSearchParams(window.location.hash.slice(1)).get('url'));
  useEffect(()=>{const update=():void=>setRaw(new URLSearchParams(window.location.hash.slice(1)).get('url'));window.addEventListener('hashchange',update);return()=>window.removeEventListener('hashchange',update);},[]);
  const url = raw === null ? null : validateSignedExportUrl(raw);
  if (url === null) return <main className="orihime ori-receive"><meta name="referrer" content="no-referrer"/><h1>受取リンクを確認できません</h1><p>QRコードをもう一度読み取ってください。リンクは短時間で失効します。</p></main>;
  const store = platform === 'ios' ? IOS_STORE_URL : ANDROID_STORE_URL;
  const get = ():void => downloadSignedPdf(url);
  return <main className="orihime ori-receive"><meta name="referrer" content="no-referrer"/><h1>漫画を持ち帰ろう。</h1><p>下のボタンでLyraのストアを開くと、漫画PDFのダウンロードも始まります。</p>
    <label><input checked={platform==='ios'} name="platform" onChange={()=>setPlatform('ios')} type="radio"/>iPhone / iPad</label><label><input checked={platform==='android'} name="platform" onChange={()=>setPlatform('android')} type="radio"/>Android</label>
    <p><button className="ori-primary" onClick={()=>{window.open(store,'_blank','noopener,noreferrer');get();}}>Lyraアプリをダウンロードして漫画を受け取る</button></p><p><button onClick={get}>漫画PDFをもう一度保存</button></p><a href={store} referrerPolicy="no-referrer" rel="noreferrer" target="_blank">ストアを手動で開く</a></main>;
}

async function downloadPdf(props: React.ComponentProps<typeof Delivery>, pages: readonly PageRecord[]): Promise<void> {
  const images = await loadImages(props,pages); const pdf = new jsPDF({orientation:'portrait',unit:'pt',format:'a4'});
  images.forEach((image,index)=>{if(index)pdf.addPage('a4','portrait');const info=pdf.getImageProperties(image.data);const scale=Math.min(595.28/info.width,841.89/info.height);pdf.addImage(image.data,image.type,(595.28-info.width*scale)/2,(841.89-info.height*scale)/2,info.width*scale,info.height*scale);});
  pdf.save(`${safeName(props.session.title)}.pdf`);
}
async function printFourUp(props: React.ComponentProps<typeof Delivery>, pages: readonly PageRecord[]): Promise<void> { if(pages.length!==4)throw new Error('A4両面印刷には4ページが必要です。'); const images=await loadImages(props,pages); await printOrihimeFourUp({title:props.session.title,script:props.story,imageUrls:images.map(i=>i.data)}); }
async function createQr(props: React.ComponentProps<typeof Delivery>, pages: readonly PageRecord[]): Promise<string> { const url=await exportSignedUrl(props.token,props.session.episodeId,pages.map(p=>p.id),props.session.title,props.organizationId); const landing=new URL('/',window.location.origin);landing.searchParams.set('receive','1');landing.hash=new URLSearchParams({url}).toString();return QRCode.toDataURL(landing.toString(),{errorCorrectionLevel:'M',margin:2,width:360}); }
async function loadImages(props: React.ComponentProps<typeof Delivery>, pages: readonly PageRecord[]): Promise<Array<{data:string;type:'PNG'|'JPEG'|'WEBP'}>> { return Promise.all(pages.map(async page=>{if(!page.generated_image)throw new Error(`ページ ${page.page_number} の画像がありません。`);const response=await props.api.exportPageImage(page.id,props.organizationId,page.generated_image,true);return{data:await blobData(response.blob),type:response.contentType==='image/jpeg'?'JPEG':response.contentType==='image/webp'?'WEBP':'PNG'};})); }
async function exportSignedUrl(token:string,episodeId:string,pageIds:string[],title:string,organizationId?:string|null):Promise<string>{const scope=organizationId?`?organization_id=${encodeURIComponent(organizationId)}`:'';const response=await fetch(`${apiBaseUrl}/api/web/episodes/${encodeURIComponent(episodeId)}/exports${scope}`,{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json','Idempotency-Key':crypto.randomUUID()},body:JSON.stringify({format:'pdf',page_ids:pageIds,filename:`${safeName(title)}.pdf`})});if(!response.ok)throw new Error('PDF出力を開始できませんでした。');const job=(await response.json()) as {job_id:string};for(let n=0;n<900;n+=1){await pause(1000);const status=await fetch(`${apiBaseUrl}/api/web/exports/${encodeURIComponent(job.job_id)}${scope}`,{headers:{Authorization:`Bearer ${token}`}});if(!status.ok)throw new Error('PDF出力の状態を確認できませんでした。');const result=(await status.json()) as {status:string;download_url?:string};if(result.status==='completed'&&result.download_url){if(validateSignedExportUrl(result.download_url)===null)throw new Error('受取URLを検証できませんでした。');return result.download_url;}if(result.status==='failed'||result.status==='canceled'||result.status==='cancelled')throw new Error('PDF出力に失敗しました。');}throw new Error('PDF出力が時間内に完了しませんでした。');}
function validateSignedExportUrl(value:string):string|null{const configured:unknown=import.meta.env.VITE_TRUSTED_EXPORT_HOST_SUFFIXES;const raw=typeof configured==='string'?configured:'';const allowed=raw.split(',').map((suffix:string)=>suffix.trim().toLowerCase()).filter(Boolean);if(!allowed.length)return null;try{const url=new URL(value);const host=url.hostname.toLowerCase();return url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&allowed.some((suffix:string)=>host===suffix||host.endsWith(`.${suffix}`))?url.toString():null;}catch{return null;}}
function downloadSignedPdf(url:string):void{const link=document.createElement('a');link.href=url;link.referrerPolicy='no-referrer';link.rel='noreferrer';link.download='';document.body.append(link);link.click();link.remove();}
function blobData(blob:Blob):Promise<string>{return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>typeof reader.result==='string'?resolve(reader.result):reject(new Error('画像を読み込めませんでした。'));reader.onerror=()=>reject(new Error('画像を読み込めませんでした。'));reader.readAsDataURL(blob);});}
function safeName(value:string):string{const name=value.trim().replace(/[^A-Za-z0-9._ -]/gu,'-').replace(/[. ]+$/gu,'').slice(0,120);return name||'lyra-manga';}function pause(ms:number):Promise<void>{return new Promise(resolve=>setTimeout(resolve,ms));}
