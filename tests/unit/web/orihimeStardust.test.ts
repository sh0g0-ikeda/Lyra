import {describe,expect,it} from 'vitest';
import {advanceStardust,createStardust} from '../../../apps/web/src/orihime/stardustField';

describe('Orihime stardust',()=>{
  it('seeds a dense, repeatable field within the viewport and caps large screens',()=>{
    const field=createStardust(1365,900);
    expect(field.length).toBeGreaterThan(300);
    expect(field).toEqual(createStardust(1365,900));
    expect(field.every(star=>star.x>=0&&star.x<=1365&&star.y>=0&&star.y<=900)).toBe(true);
    expect(createStardust(10000,10000).length).toBeLessThanOrEqual(480);
    expect(createStardust(390,844).length).toBeLessThan(field.length);
  });
  it('does not seed an unavailable or invalid viewport',()=>{
    for(const [width,height] of [[0,900],[900,0],[-1,900],[Infinity,900],[900,NaN]])expect(createStardust(width,height)).toEqual([]);
  });
  it('brightens a nearby star and pushes it away from the pointer',()=>{
    const star=createStardust(800,600)[0],control={...star};
    const pointer={x:star.homeX-30,y:star.homeY};
    for(let frame=0;frame<12;frame++){
      advanceStardust([star],pointer,frame*32,32);
      advanceStardust([control],null,frame*32,32);
    }
    expect(star.x-control.x).toBeGreaterThan(15);
    expect(star.light).toBeGreaterThan(.3);
    expect(control.light).toBe(0);
  });
  it('keeps distant stars on their ordinary path',()=>{
    const star=createStardust(800,600)[0],control={...star};
    advanceStardust([star],{x:-10000,y:-10000},600,32);
    advanceStardust([control],null,600,32);
    expect(star).toEqual(control);
  });
  it('handles a pointer exactly on the star without nonfinite coordinates',()=>{
    const star=createStardust(800,600)[0];
    advanceStardust([star],{x:star.homeX,y:star.homeY},0,32);
    expect([star.x,star.y,star.light].every(Number.isFinite)).toBe(true);
    expect(Math.hypot(star.x-star.homeX,star.y-star.homeY)).toBeGreaterThan(0);
    expect(star.light).toBeGreaterThan(0);
  });
  it('returns and fades back after the pointer leaves',()=>{
    const star=createStardust(800,600)[0],control={...star};
    const pointer={x:star.homeX-20,y:star.homeY};
    for(let frame=0;frame<30;frame++)advanceStardust([star],pointer,frame*32,32);
    expect(star.light).toBeGreaterThan(.3);
    for(let frame=30;frame<180;frame++){
      advanceStardust([star],null,frame*32,32);
      advanceStardust([control],null,frame*32,32);
    }
    expect(Math.hypot(star.x-control.x,star.y-control.y)).toBeLessThan(.1);
    expect(star.light).toBeLessThan(.001);
  });
  it('bounds long frame gaps instead of throwing particles across the page',()=>{
    const star=createStardust(800,600)[0],control={...star};
    const pointer={x:star.homeX-20,y:star.homeY};
    advanceStardust([star],pointer,1000,60_000);
    advanceStardust([control],pointer,1000,40);
    expect(star).toEqual(control);
    expect(Math.hypot(star.x-star.homeX,star.y-star.homeY)).toBeLessThan(60);
  });
});
