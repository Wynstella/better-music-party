import {useEffect, useRef, useState} from 'react';

const mediaKey = 'music-party.system-media.v1';

export function useMediaPreference() {
  const [enabled, set] = useState(false);
  useEffect(() => {
    const refresh = () => { try { set(localStorage.getItem(mediaKey) !== 'off'); } catch { set(true); } };
    const storage = (event: StorageEvent) => { if (!event.key || event.key === mediaKey) refresh(); };
    refresh();
    window.addEventListener('storage', storage);
    return () => window.removeEventListener('storage', storage);
  }, []);
  return {enabled, toggle: () => {
    try { localStorage.setItem(mediaKey, enabled ? 'off' : 'on'); } catch { }
    set(!enabled);
  }};
}

type Media = { track:string; title:string; artist:string; position:number; duration:number;
  playing:boolean; canPause:boolean; canSkip:boolean };

// Leave selection of the active media app to Windows/the browser. Commands
// affect the current output tab only and never seek a shared room implicitly.
export function useBrowserMedia(active:boolean, data:Media, artwork:string | undefined,
  action:(key:'pause'|'next')=>void) {
  const latest = useRef({active, data, action});
  latest.current = {active, data, action};
  const [available,setAvailable] = useState(false);
  useEffect(()=>{ setAvailable(!!navigator.mediaSession && typeof MediaMetadata !== 'undefined'); },[]);
  const on = active && available;
  useEffect(()=>{
    if(!on) return;
    const media = navigator.mediaSession;
    const set = (key:MediaSessionAction, fn:MediaSessionActionHandler | null) => {
      try { media.setActionHandler(key,fn); } catch { /* Not all browsers support every key. */ }
    };
    let last = -1000;
    const perform = (key:'play'|'pause'|'next') => () => {
      const {active, data:now, action} = latest.current;
      if (!active || performance.now() - last < 300) return;
      if (key === 'next' ? !now.canSkip : (!now.canPause || now.playing !== (key === 'pause'))) return;
      last = performance.now();
      action(key === 'next' ? 'next' : 'pause');
    };
    set('play',perform('play'));
    set('pause',perform('pause'));
    set('nexttrack',data.canSkip ? perform('next') : null);
    const ignore = () => {};
    for (const key of ['seekbackward','seekforward','seekto'] as const) set(key,ignore);
    return () => {
      for (const key of ['play','pause','nexttrack','seekbackward','seekforward','seekto'] as const) set(key,null);
    };
  },[on,data.canSkip]);
  useEffect(()=>{
    if(!on) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title:data.title, artist:data.artist, artwork: artwork ? [{src:artwork, sizes:'48x48', type:'image/png'}] : [],
      });
    } catch { }
  },[on,data.track,data.title,data.artist,artwork]);
  const tick = Math.floor(data.position / 5);
  useEffect(()=>{
    if(!on) return;
    const media=navigator.mediaSession;
    try {
      media.playbackState=data.playing?'playing':'paused';
      if (data.duration > 0) media.setPositionState({duration:data.duration,
        position:Math.min(data.duration, Math.max(0, latest.current.data.position)), playbackRate:1});
      else media.setPositionState();
    } catch { }
  },[on, tick, data.playing, data.duration, data.track]);
  useEffect(()=>{
    if(!on) return;
    return () => {
      try { navigator.mediaSession.metadata=null; navigator.mediaSession.playbackState='none'; navigator.mediaSession.setPositionState(); } catch { }
    };
  },[on]);
  return available;
}
