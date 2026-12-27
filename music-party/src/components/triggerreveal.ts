import {CatalogOrigin,moveCover,stopCover} from './catalogmotion';
import { RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';

export type TriggerOrigin = RefObject<HTMLElement> | DOMRectReadOnly | undefined;
const useSafeLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

// Capture before the click handler mounts a portal or moves focus into it.
let click: {x:number;y:number;at:number}|undefined;
if (typeof window!=='undefined') {
  const remember=(e:MouseEvent)=>{
    if(e.detail || e.type==='contextmenu'){
      click={x:e.clientX,y:e.clientY,at:performance.now()}
      return
    }
    const rect=e.target instanceof Element ? e.target.closest('button,a,[role=button]')?.getBoundingClientRect() : undefined;
    click=rect ? {x:rect.left+rect.width/2,y:rect.top+rect.height/2,at:performance.now()} : undefined;
  };
  window.addEventListener('click',remember,true);
  window.addEventListener('contextmenu',remember,true);
  window.addEventListener('keydown',()=>{click=undefined},true);
}
export function useTriggerReveal(open: boolean, origin: TriggerOrigin, exited?:()=>void, cover?:CatalogOrigin) {
  const [panel,setPanel]=useState<HTMLElement|null>(null);
  const anchor=useRef<{x:number;y:number}>();
  const onExit=useRef(exited);
  onExit.current=exited;
  const artwork=useRef(cover);
  artwork.current=cover;
  const source=useRef(origin);
  source.current=origin;
  const interrupted=useRef<{transform:string;opacity:string}>();
  useSafeLayoutEffect(()=>{
    const skip=()=>{if(!open)onExit.current?.()};
    if(!panel || !panel.animate || matchMedia('(prefers-reduced-motion: reduce)').matches) return skip();
    const lite=navigator.hardwareConcurrency<=4;
    const target=panel.getBoundingClientRect();
    if(!target.width || !target.height) return skip();
    if(open){
      if(click && performance.now()-click.at<1200)anchor.current=click;
      else {
        const ref=source.current;
        const r=(ref && ('current' in ref ? ref.current?.getBoundingClientRect():ref)) || document.activeElement?.getBoundingClientRect();
        anchor.current=r?.width && r.height ? {x:r.left+r.width/2,y:r.top+r.height/2}:undefined;
      }
    }
    const at=anchor.current;
    if(!at) return skip();
    const dx=at.x-target.left-target.width/2,dy=at.y-target.top-target.height/2;
    const hero=panel.querySelector<HTMLElement>('.catalog-page:not([hidden]) .catalog-hero-art,.song-sleeve .sleeve');
    const shared=!lite && hero && artwork.current && moveCover(artwork.current,hero,!open);
    if(hero && !open && !shared)stopCover();
    const small=shared ? {transform:'translate3d(0,0,0) scale(1)',opacity:'0'} : {transform:`translate3d(${dx}px,${dy}px,0) scale(.14)`,opacity:'0'};
    const full={transform:'translate3d(0,0,0) scale(1)',opacity:'1'};
    const previous=interrupted.current;
    const start=previous || (open?small:full);
    const remaining=previous ? Math.max(.22,Math.abs(+start.opacity-(open?1:0))) : 1;
    interrupted.current=undefined;
    panel.style.transformOrigin='center';
    const prior=panel.style.willChange;
    panel.style.willChange='transform, opacity';
    const effect=panel.animate([start,open?full:small],{
      duration:(lite?150:open?290:200)*remaining,easing:open?'cubic-bezier(.26,.62,.23,1)':'cubic-bezier(.35,.04,.62,.48)',fill:'both'
    });
    const duration=(lite?150:open?290:200)*remaining;
    let finishTimer: number | undefined;
    const finish=()=>{
      if (finishTimer !== undefined) window.clearTimeout(finishTimer);
      panel.style.willChange=prior;
      if(open)effect.cancel();else onExit.current?.();
    };
    effect.onfinish=finish;
    // Chromium can leave a Web Animations effect pending while a portal is
    // reparented or its body is still decoding images. Never leave the panel
    // in an in-between state when that happens.
    finishTimer=window.setTimeout(()=>{
      if(effect.playState==='running') effect.finish();
      else if(!open) finish();
    },duration+120);
    return ()=>{
      if (finishTimer !== undefined) window.clearTimeout(finishTimer);
      effect.onfinish=null;
      panel.style.willChange=prior;
      if(effect.playState==='running'){
        const style=getComputedStyle(panel);
        interrupted.current={transform:style.transform,opacity:style.opacity};
      }
      effect.cancel();
    };
  },[panel,open]);
  return setPanel;
}
