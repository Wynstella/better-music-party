import { useEffect, useState, useRef } from "react";

type Analysis={peaks?:number[];bass?:number[];gain?:number;url?:string};
export function useVisual(id:string, kind:"cover"|"audio", enabled:boolean) {
  const [state,set]=useState<{key:string; data:Analysis}>();
  useEffect(()=>{
    if(!id || !enabled) return;
    const abort=new AbortController();
    const timer=setTimeout(async()=>{
      try {
        const r=await fetch('/api/visuals/'+encodeURIComponent(id)+'/'+kind,{signal:abort.signal});
        if(!r.ok) throw new Error();
        {
          const data=await r.json();
          if(!abort.signal.aborted && data) set({key:id,data});
        }
      } catch { if(!abort.signal.aborted) set({key:id,data:{}}); }
    },kind==='cover'?200:1100);
    return ()=>{clearTimeout(timer);abort.abort();};
  },[id,kind,enabled]);
  return enabled && state?.key===id ? state.data : undefined;
}

export function MotionCover({url,playing}:{url:string;playing:boolean}) {
  const ref=useRef<HTMLVideoElement>(null);
  useEffect(()=>{
    const video=ref.current;
    if(!video) return;
    const update=()=>{if(playing && !document.hidden) void video.play().catch(()=>{}); else video.pause();};
    update();
    document.addEventListener('visibilitychange',update);
    return ()=>{video.pause();document.removeEventListener('visibilitychange',update);};
  },[playing,url]);
  return <video ref={ref} src={url} aria-hidden muted loop playsInline disablePictureInPicture
    className="room-motion-cover" onPlaying={e=>e.currentTarget.style.opacity='1'}
    onError={e=>e.currentTarget.style.opacity='0'}/>;
}

let beatStatus = '等待播放';
const listeners = new Set<() => void>();
export function reportBeat(status:string) {
  if (status === beatStatus) return;
  beatStatus = status;
  listeners.forEach(fn=>fn());
}
export const beatStore = {
  read:()=>beatStatus,
  subscribe(fn:()=>void) { listeners.add(fn); return ()=>{listeners.delete(fn);}; }
};
