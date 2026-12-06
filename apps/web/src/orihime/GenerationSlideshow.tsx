import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, LoaderCircle } from 'lucide-react';
import scenarioIntro from './slides/scenaro-1.webp';
import scenarioChat from './slides/scenaro-2.webp';
import scenarioScript from './slides/scenaro-3.webp';
import scenarioLink from './slides/scenaro-4.png';
import lyraIntro from './slides/lyra-1.png';
import lyraCast from './slides/lyra-2.png';
import lyraPanels from './slides/lyra-3.png';
import lyraLink from './slides/lyra-4.png';
import asobibaIntro from './slides/asobiba-1.png';
import asobibaActivities from './slides/asobiba-2.png';
import asobibaParticipation from './slides/asobiba-3.png';
import asobibaContact from './slides/asobiba-4.png';
import './generationSlideshow.css';

const slides = [
  { src: scenarioIntro, durationMs: 5_000, alt: 'シナロウ。賢いフクロウと紡ぐ、あなただけの物語' },
  { src: scenarioChat, durationMs: 8_000, alt: 'フクロウが場面の例や選択肢を出して、物語づくりをお手伝いします' },
  { src: scenarioScript, durationMs: 12_000, alt: '話したことを設計図にまとめ、完成ボタンで脚本にします' },
  { src: scenarioLink, durationMs: 10_000, alt: 'シナロウの物語をLyraで漫画に。シナロウの利用案内とQRコード' },
  { src: lyraIntro, durationMs: 6_000, alt: 'アイデアひとつで漫画が作れるAI漫画エディタ、Lyra' },
  { src: lyraCast, durationMs: 6_000, alt: 'キャラクターの顔の細かい部分まで設定できます。シナリオからの自動設定も可能です' },
  { src: lyraPanels, durationMs: 8_000, alt: 'シナリオから各コマの詳細設定を自動化。場面、構図、背景、カメラの設定例' },
  { src: lyraLink, durationMs: 10_000, alt: 'Lyraで楽しむ漫画作り体験。iPhone版、Android版、ウェブ版のQRコード。検索は「Lyra 漫画」。会場で生成した漫画の受け取り用とは別のコードです' },
  { src: asobibaIntro, durationMs: 12_000, alt: '東大生の遊び場＋α。ひとりの「やってみたい」が、誰かとなら本当にできる。' },
  { src: asobibaActivities, durationMs: 8_000, alt: '東大生の遊び場＋α。こんなこと、やってきました。これまでの活動紹介' },
  { src: asobibaParticipation, durationMs: 8_000, alt: '東大生の遊び場＋α。遊び方も、関わり方も自由。' },
  { src: asobibaContact, durationMs: 10_000, alt: 'まず、気になる遊びに一度。会費なし、1回だけの参加も歓迎。Instagram @ut_plusalpha のQRコード' },
];

export function GenerationSlideshow({ progress }: { progress: string }): React.JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null);
  const [index, setIndex] = useState(0);
  const slide = slides[index]!;
  const move = (step: number): void => setIndex(current => (current + step + slides.length) % slides.length);

  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    return () => modal.close();
  }, []);

  // A manual turn gets a full interval. Polling updates must not restart the clock.
  useEffect(() => {
    const next = new Image();
    next.src = slides[(index + 1) % slides.length]!.src;
    const timer = window.setTimeout(() => setIndex((index + 1) % slides.length), slide.durationMs);
    return () => window.clearTimeout(timer);
  }, [index, slide.durationMs]);

  return (
    <dialog ref={dialog} className="ori-slideshow" aria-label="漫画を生成しています"
      aria-describedby="ori-slide-notice" onCancel={event => event.preventDefault()}
      onKeyDown={event => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        move(event.key === 'ArrowLeft' ? -1 : 1);
      }}>
      <div className="ori-slide-status">
        <strong role="status"><LoaderCircle className="spin" size={21} aria-hidden="true"/>{progress || '漫画を生成しています'}</strong>
        <span id="ori-slide-notice">画像の生成が完了すると自動で閉じます。</span>
      </div>
      <img className="ori-slide-image" src={slide.src} alt={slide.alt} width="1920" height="1080" />
      <div className="ori-slide-controls">
        <button type="button" onClick={() => move(-1)}><ChevronLeft size={20} aria-hidden="true"/>前へ</button>
        <span aria-live="polite" aria-atomic="true">{index + 1} / {slides.length}</span>
        <button type="button" onClick={() => move(1)}>次へ<ChevronRight size={20} aria-hidden="true"/></button>
      </div>
    </dialog>
  );
}
