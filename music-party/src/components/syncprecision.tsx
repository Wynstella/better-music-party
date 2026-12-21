import {Box, Button, Flex, Select, Text} from '@chakra-ui/react';
import {useEffect, useRef, useState} from 'react';
import {delayMs, precisionPlan, readOffset, type Peer, type Reading, type Sampler} from '../utils/precision';
import {schedulePlayback} from '../utils/playbackscheduler';
import {correctBrowserClock} from './roomaudio';
import {helperRequest, helperToken} from '../api/mpv';

const profiles = ['当前输出','蓝牙耳机','USB 小尾巴'] as const;
type Profile = typeof profiles[number];
function read(key:string) { try {return localStorage.getItem('music-party.delay.v1.'+key);} catch { return null; } }
function save(key:string,value:string) {try {localStorage.setItem('music-party.delay.v1.'+key,value);} catch {}}

export function useDelayProfile(leader:boolean, mpv:boolean, device:string, exclusive:boolean) {
  const [endpoint,setEndpoint]=useState<{key:string;name:string}>();
  const auto=!mpv || device==='auto';
  useEffect(()=>{
    setEndpoint(undefined);
    if(!leader || !auto || location.origin!=='http://127.0.0.1:5000') return;
    let active=true;
    const refresh=async()=>{
      if(!helperToken()) return;
      try{
        const {endpoint:out}=await helperRequest<{endpoint?:{key:string;name:string}}>('endpoint',{device:'auto'},1900);
        if(active && out?.key) setEndpoint(old=>old?.key===out.key ? old : {key:out.key,name:out.name});
        if(active && !out) setEndpoint(undefined);
      }catch{ /* A temporary helper outage should not change a playing track's delay. */ }
    };
    void refresh();
    const timer=window.setInterval(refresh,20000);
    navigator.mediaDevices?.addEventListener?.('devicechange',refresh);
    window.addEventListener('music-party-local-paired',refresh);
    return ()=>{active=false;window.clearInterval(timer);navigator.mediaDevices?.removeEventListener?.('devicechange',refresh);
      window.removeEventListener('music-party-local-paired',refresh);};
  },[leader,auto,mpv]);
  const route=(mpv?(exclusive?'exclusive:':'shared:'):'browser:')+(auto?(endpoint?.key || 'default'):device);
  const [config,set]=useState<{route:string;profile:Profile;ms:number}>({route:'',profile:'当前输出',ms:0});
  const load=(value?:Profile)=>{
    const stored=read(route) as Profile;
    const profile=value ?? (profiles.includes(stored)?stored:'当前输出');
    set({route,profile,ms:delayMs(Number(read(route+'.'+profile)))});
    if(value) save(route,profile);
  };
  useEffect(()=>load(),[route]);
  const label=(mpv?(exclusive?'mpv 独占':'mpv 共享'):'浏览器')+' · '+(auto ? endpoint?.name || '默认输出' : '指定设备');
  return {label,route,profile:config.profile,ms:config.route===route?config.ms:0,
    choose:(profile:Profile)=>load(profile), adjust:(ms:number)=>{
      const value=delayMs(ms);
      save(route+'.'+config.profile,String(value));
      set({...config,route,ms:value});
    }};
}

type Options={
  id:string; active:boolean; duration:number; delay:ReturnType<typeof useDelayProfile>;
  sample:Sampler; live:(now:number)=>number|undefined; mpv:boolean;
  media:()=>HTMLAudioElement|undefined|null;
  align:(position:number,at:number)=>void; seekMpv:()=>void;
};
export function useRoomPrecision(options:Options) {
  const {active,id,mpv,delay}=options;
  const [expanded,setExpanded]=useState(false);
  const [reading,setReading]=useState<Reading>();
  const [peers,setPeers]=useState<Peer[]>([]);
  const [status,setStatus]=useState('');
  const measure=useRef<(manual?:boolean)=>void>(()=>{});
  const latest=useRef({...options,expanded});
  latest.current={...options,expanded};

  useEffect(()=>{
    setReading(undefined);setPeers([]);setStatus('');
    if(!id || !active) return;
    let pending=false, closed=false, manualPending=false, cooldown=0;
    let compensateOnce=delay.ms!==0;
    let samples:Reading[]=[];
    let finish:(()=>void)|undefined;
    const poll=async(manual=false)=>{
      if(closed) return;
      if(pending){manualPending ||= manual;return;}
      pending=true;
      const start=performance.now();
      const prior=samples.at(-1);
      const previous=prior && start-prior.at<9500 ? prior : undefined;
      if(manual) setStatus('正在对时…');
      try {
        const reply=await latest.current.sample(id,previous?.offset??null,previous?.rtt??null,latest.current.expanded);
        const ctx=latest.current;
        if(closed || ctx.id!==id || !ctx.active || ctx.delay.route!==delay.route || ctx.delay.ms!==delay.ms) return;
        const now=performance.now();
        const live=ctx.live(now);
        const current=readOffset(id,reply,start,now,live,delay.ms,ctx.duration);
        if(!current){
          samples=[];setReading(undefined);setPeers([]);
          setStatus(now-start>500?'网络延迟较高，本次未校准':'等待稳定播放');return;
        }
        setReading(current);
        if(ctx.expanded) setPeers(reply?.peers??[]);
        samples=[...samples.slice(-2),current];
        const plan=precisionPlan(samples,mpv,manual,compensateOnce);
        if(!plan || (!manual && now<cooldown)) {
          setStatus(manual?'当前误差较小，已保持原速':now<cooldown?'校准中':'');return;
        }
        const media=mpv?null:ctx.media();
        if(!mpv && (!media || media.paused || media.ended || media.seeking || media.readyState<3 || media.dataset.mixing)) return;
        finish?.();finish=undefined;
        compensateOnce=false;
        ctx.align(current.position,now);
        if (plan.seek) {
          if (mpv) ctx.seekMpv();
          else if (media) finish=correctBrowserClock(media,()=>current.position+(performance.now()-now+delay.ms)/1000,.035);
          cooldown=now+11000;
          samples=[];
        } else if(media && media.playbackRate===1) {
          media.playbackRate=plan.rate;
          const reset=()=>{ if(Math.abs(media.playbackRate-plan.rate)<.0001) media.playbackRate=1; };
          const stop=schedulePlayback(reset,Math.min(6800, Math.abs(current.offset/(1-plan.rate))*.82));
          finish=()=>{stop();reset();};
          cooldown=now+6900;
        }
        setStatus('校准中');
      } catch {
        if(!closed){samples=[];setReading(undefined);setPeers([]);setStatus('暂未取得房间时钟，正在重试');}
      } finally {
        pending=false;
        if(manualPending && !closed){manualPending=false; void poll(true);}
      }
    };
    measure.current=poll;
    const start=schedulePlayback(()=>void poll(),800);
    const stop=schedulePlayback(()=>void poll(),4100,true);
    return ()=>{
      closed=true;start();stop();finish?.();measure.current=()=>{};
      if(!latest.current.active || latest.current.id!==id) void latest.current.sample(id,null,null,false).catch(()=>{});
    };
  },[active,id,mpv,delay.route,delay.profile,delay.ms]);
  return {delay,expanded,active,reading,status,peers,open:(on:boolean)=>{
    setExpanded(on);if(on) window.setTimeout(()=>measure.current(),0);
  },calibrate:()=>measure.current(true)};
}

const signed=(ms:number)=>(ms>0?'+':'')+ms+' ms';
export function PrecisionSettings({sync}:{sync:ReturnType<typeof useRoomPrecision>}) {
  const {delay,reading}=sync;
  const showPanel=useRef(sync.open);
  showPanel.current=sync.open;
  useEffect(()=>()=>showPanel.current(false),[]);
  const [draft,setDraft]=useState(delay.ms);
  useEffect(()=>setDraft(delay.ms),[delay.ms,delay.route,delay.profile]);
  return <details open={sync.expanded} onToggle={e=>sync.open(e.currentTarget.open)}>
    <Flex as="summary" cursor="pointer" align="center" justify="space-between" py={2} fontSize="sm">
      <span>同步与延迟</span><Text as="span" opacity={.74}>{reading?signed(reading.offset):'暂未测量'}　{sync.expanded?'−':'＋'}</Text>
    </Flex>
    <Box py={2} fontSize="sm">
      <Flex align="center" justify="space-between" gap={2}>
        <Text role="status">{reading?'本机 '+signed(reading.offset)+'　往返 '+reading.rtt+' ms':''} {sync.status||(!reading?'正在等待播放':'')}</Text>
        <Button size="sm" isDisabled={!sync.active} onClick={sync.calibrate}>立即校准</Button>
      </Flex>
      {sync.peers.filter(u=>!u.me).map((u,i)=><Flex mt={2} key={i} justify="space-between" gap={4}>
        <Text noOfLines={1}>{u.name}</Text>
        <Text whiteSpace="nowrap" opacity={.76}>{u.offsetMs==null?'暂无采样':signed(u.offsetMs)+'　往返 '+u.rttMs+' ms'}</Text>
      </Flex>)}
      <Text fontSize="xs" opacity={.72} mt={2}>正数表示进度偏快，负数表示偏慢。根据播放器和房间时钟估算，无法直接测量耳机出声时间。</Text>
      <Flex mt={4} align="center" gap={2} justify="space-between">
        <Text>{delay.label}</Text>
        <Select size="sm" w="9rem" aria-label="延迟配置" value={delay.profile} onChange={e=>delay.choose(e.target.value as Profile)}>
          {profiles.map(v=><option key={v}>{v}</option>)}
        </Select>
      </Flex>
      <Flex align="center" justify="space-between" mt={2}><span>输出延迟补偿　{signed(draft)}</span>
        <Button size="xs" variant="ghost" onClick={()=>{setDraft(0);delay.adjust(0);}}>重置</Button></Flex>
      <input aria-label="输出延迟补偿" type="range" min={-1000} max={1000} step={5} value={draft}
        style={{width:'100%',accentColor:'var(--player-color)'}} onChange={e=>setDraft(Number(e.target.value))}
        onPointerUp={e=>delay.adjust(Number(e.currentTarget.value))} onKeyUp={e=>delay.adjust(Number(e.currentTarget.value))}
        onBlur={e=>delay.adjust(Number(e.currentTarget.value))}/>
      <Text fontSize="xs" opacity={.72}>耳机出声偏晚时往右调。按设备与输出模式分别保存，未识别设备时可手选配置。调整后可点「立即校准」。</Text>
    </Box>
  </details>;
}
