/** Viewport-only decoration: no user data, storage, networking or API dependencies. */
export interface StardustPointer { x:number; y:number }
export interface StardustParticle {
  homeX:number; homeY:number; x:number; y:number;
  size:number; phase:number; speed:number; tone:number; glint:boolean; light:number;
}
const MAX_PARTICLES=480;
const AREA_PER_PARTICLE=2800;
const POINTER_RADIUS=170;
const MAX_PUSH=58;
const MAX_FRAME_GAP_MS=40;
const GLINT_RETAIN_FRACTION=.3;

/** Retain three of every ten former crosses, distributed across their original positions. */
export function retainStardustGlint(index:number):boolean {
  return Math.round((index+1)*GLINT_RETAIN_FRACTION)>Math.round(index*GLINT_RETAIN_FRACTION);
}

export function createStardust(width:number,height:number):StardustParticle[] {
  if(!Number.isFinite(width)||!Number.isFinite(height)||width<=0||height<=0)return [];
  let seed=0x6f726968;
  const random=():number=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/0x100000000;};
  const count=Math.min(MAX_PARTICLES,Math.max(24,Math.round(width*height/AREA_PER_PARTICLE)));
  const columns=Math.max(1,Math.ceil(Math.sqrt(count*width/height)));
  const rows=Math.ceil(count/columns);
  let glintIndex=0;
  return Array.from({length:count},(_,index)=>{
    const homeX=((index%columns)+.08+random()*.84)/columns*width;
    const homeY=(Math.floor(index/columns)+.08+random()*.84)/rows*height;
    const glint=random()<.13 && retainStardustGlint(glintIndex++);
    return {homeX,homeY,x:homeX,y:homeY,size:glint?18+random()*18:5+random()*8,phase:random()*Math.PI*2,speed:.45+random()*.55,tone:Math.floor(random()*3),glint,light:0};
  });
}

/** Soft target displacement springs home when the pointer leaves; long frames cannot overshoot. */
export function advanceStardust(stars:StardustParticle[],pointer:StardustPointer|null,timeMs:number,deltaMs:number):void {
  const seconds=timeMs/1000;
  const step=Math.min(MAX_FRAME_GAP_MS,Math.max(0,deltaMs))/16.667;
  const follow=1-Math.pow(.91,step),lightFollow=1-Math.pow(.79,step);
  for(const star of stars){
    let pushX=0,pushY=0,light=0;
    if(pointer){
      const dx=star.homeX-pointer.x,dy=star.homeY-pointer.y,distance=Math.hypot(dx,dy);
      if(distance<POINTER_RADIUS){
        light=Math.pow(1-distance/POINTER_RADIUS,1.45);
        pushX=(distance>.001?dx/distance:Math.cos(star.phase))*light*MAX_PUSH;
        pushY=(distance>.001?dy/distance:Math.sin(star.phase))*light*MAX_PUSH;
      }
    }
    const driftX=Math.sin(seconds*.22+star.phase)*3.5;
    const driftY=Math.cos(seconds*.18+star.phase)*2.5;
    star.x+=(star.homeX+driftX+pushX-star.x)*follow;
    star.y+=(star.homeY+driftY+pushY-star.y)*follow;
    star.light+=(light-star.light)*lightFollow;
  }
}
