import {useSyncExternalStore} from 'react';

const dateKey = () => new Date(Date.now()+8*3600000).toISOString().slice(0,10);
let day = '', keys = new Set<string>(), timer: ReturnType<typeof setTimeout>;
const listeners = new Set<()=>void>();
function subscribe(fn:()=>void) { listeners.add(fn); return ()=>{listeners.delete(fn)} }
function notify(){listeners.forEach(fn=>fn())}
export function syncToday(state:{day:string;keys:string[]}) {
  if (!state || !Array.isArray(state.keys) || state.day < day) return;
  if (state.day===day && state.keys.length<=keys.size) return;
  day=state.day;
  keys=new Set(state.keys);
  clearTimeout(timer);
  timer=setTimeout(()=>{keys=new Set();notify()}, Math.max(1,Date.parse(day+'T00:00:00+08:00')+86400000-Date.now()));
  notify();
}
export function useRequested(id:string,service='NeteaseCloudMusic'){
  return useSyncExternalStore(subscribe,()=>day===dateKey() && keys.has(service+'/'+id),()=>false);
}
export function RequestText({id,normal='点歌',service}:{id:string;normal?:string;service?:string}){
  return <>{useRequested(id,service)?'再点':normal}</>;
}
