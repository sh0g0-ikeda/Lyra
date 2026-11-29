import {useEffect,useRef} from 'react';
import {advanceStardust,createStardust,retainStardustGlint,type StardustParticle,type StardustPointer} from './stardustField';
import './stardust.css';

const COLORS=['255,253,248','246,208,139','217,199,255'];
const FRAME_INTERVAL_MS=1000/30;
const TRAIL_LIFETIME_MS=1050;
const MAX_TRAIL_PARTICLES=80;
interface TrailParticle {x:number;y:number;vx:number;vy:number;born:number;size:number;tone:number;glint:boolean}

function glowSprite(color:string,glint:boolean):HTMLCanvasElement {
  const sprite=document.createElement('canvas');sprite.width=64;sprite.height=64;
  const ctx=sprite.getContext('2d');if(!ctx)return sprite;
  const glow=ctx.createRadialGradient(32,32,0,32,32,32);
  glow.addColorStop(0,`rgba(${color},1)`);glow.addColorStop(.08,`rgba(${color},.95)`);
  glow.addColorStop(.24,`rgba(${color},.30)`);glow.addColorStop(1,`rgba(${color},0)`);
  ctx.fillStyle=glow;ctx.fillRect(0,0,64,64);
  ctx.fillStyle='rgba(255,253,248,.97)';
  if(glint){
    ctx.beginPath();ctx.moveTo(32,3);ctx.lineTo(35,28);ctx.lineTo(60,32);ctx.lineTo(35,36);
    ctx.lineTo(32,61);ctx.lineTo(29,36);ctx.lineTo(4,32);ctx.lineTo(29,28);ctx.closePath();ctx.fill();
  }else{ctx.beginPath();ctx.arc(32,32,2.8,0,Math.PI*2);ctx.fill();}
  return sprite;
}

/** A passive layer below the UI; all motion lives in canvas memory, never React render state. */
export function Stardust():React.JSX.Element {
  const ref=useRef<HTMLCanvasElement>(null);
  useEffect(()=>{
    const canvas=ref.current;if(!canvas)return;
    const ctx=canvas.getContext('2d');if(!ctx)return;
    const reduced=window.matchMedia('(prefers-reduced-motion: reduce)');
    const fine=window.matchMedia('(any-pointer: fine)');
    const sprites=COLORS.map(color=>[glowSprite(color,false),glowSprite(color,true)]);
    let stars:StardustParticle[]=[],trail:TrailParticle[]=[];
    let pointer:StardustPointer|null=null,width=0,height=0,raf=0,lastPaint=0,lastTrail=0,trailGlintIndex=0,interactive=false;

    const draw=(now:number,still=false):void=>{
      ctx.clearRect(0,0,width,height);ctx.globalCompositeOperation='lighter';
      for(const star of stars){
        const twinkle=still ? .7 : .56+.32*Math.sin(now/1000*star.speed+star.phase);
        ctx.globalAlpha=Math.min(1,twinkle+star.light*.65);
        const size=star.size*(1+star.light*.85);
        ctx.drawImage(sprites[star.tone][star.glint?1:0],star.x-size/2,star.y-size/2,size,size);
      }
      trail=trail.filter(particle=>now-particle.born<TRAIL_LIFETIME_MS);
      for(const particle of trail){
        const age=Math.max(0,(now-particle.born)/TRAIL_LIFETIME_MS);
        const size=particle.size*(1-age*.7);
        ctx.globalAlpha=Math.pow(1-age,1.6)*.9;
        ctx.drawImage(sprites[particle.tone][particle.glint?1:0],particle.x+particle.vx*age-size/2,particle.y+particle.vy*age-size/2,size,size);
      }
      ctx.globalAlpha=1;ctx.globalCompositeOperation='source-over';
    };
    const frame=(now:number):void=>{
      if(!interactive||document.hidden)return;
      if(!lastPaint||now-lastPaint>=FRAME_INTERVAL_MS){
        advanceStardust(stars,pointer,now,lastPaint?now-lastPaint:FRAME_INTERVAL_MS);
        draw(now);lastPaint=now;
      }
      raf=window.requestAnimationFrame(frame);
    };
    const syncMotion=():void=>{
      window.cancelAnimationFrame(raf);raf=0;lastPaint=0;pointer=null;trail=[];
      interactive=!reduced.matches&&fine.matches&&!document.hidden;
      canvas.dataset.motion=document.hidden?'paused':interactive?'interactive':'still';
      if(document.hidden)return;
      if(interactive){draw(performance.now());raf=window.requestAnimationFrame(frame);}
      else{stars=createStardust(width,height);draw(0,true);}
    };
    const resize=():void=>{
      width=window.innerWidth;height=window.innerHeight;
      const ratio=Math.min(1.5,window.devicePixelRatio||1);
      canvas.width=Math.round(width*ratio);canvas.height=Math.round(height*ratio);
      ctx.setTransform(ratio,0,0,ratio,0,0);stars=createStardust(width,height);syncMotion();
    };
    const move=(event:PointerEvent):void=>{
      if(!interactive||event.pointerType==='touch')return;
      const previous=pointer;pointer={x:event.clientX,y:event.clientY};
      const now=performance.now();if(now-lastTrail<28)return;lastTrail=now;
      const dx=previous?pointer.x-previous.x:0,dy=previous?pointer.y-previous.y:0;
      const count=Math.min(6,Math.max(2,Math.ceil(Math.hypot(dx,dy)/14)));
      for(let i=0;i<count;i++){
        const along=(i+1)/count,angle=Math.random()*Math.PI*2;
        trail.push({x:pointer.x-dx*(1-along),y:pointer.y-dy*(1-along),vx:Math.cos(angle)*22,vy:Math.sin(angle)*22+12,born:now,size:7+Math.random()*15,tone:i%3,glint:i===count-1&&retainStardustGlint(trailGlintIndex++)});
      }
      if(trail.length>MAX_TRAIL_PARTICLES)trail.splice(0,trail.length-MAX_TRAIL_PARTICLES);
    };
    const leave=(event:PointerEvent):void=>{if(event.relatedTarget===null)pointer=null;};
    const blur=():void=>{pointer=null;};
    resize();
    window.addEventListener('pointermove',move,{passive:true});
    window.addEventListener('pointerout',leave,{passive:true});
    window.addEventListener('blur',blur);window.addEventListener('resize',resize,{passive:true});
    document.addEventListener('visibilitychange',syncMotion);
    reduced.addEventListener('change',syncMotion);fine.addEventListener('change',syncMotion);
    return()=>{
      interactive=false;window.cancelAnimationFrame(raf);
      window.removeEventListener('pointermove',move);window.removeEventListener('pointerout',leave);
      window.removeEventListener('blur',blur);window.removeEventListener('resize',resize);
      document.removeEventListener('visibilitychange',syncMotion);
      reduced.removeEventListener('change',syncMotion);fine.removeEventListener('change',syncMotion);
    };
  },[]);
  return <canvas ref={ref} className="ori-stardust" aria-hidden="true"/>;
}
