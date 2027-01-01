import {createContext,useContext,useEffect,useState, useRef} from 'react';
import {Box,Button,Flex,Select,Stack,Switch,Text,useToast} from '@chakra-ui/react';
import type {RoomMember} from '../api/musichub';
export const initial={shareLibrary:false,round:false,guestsSkip:false,guestsSeek:false,guestsMove:false,guestsDelete:false,limit:0,explore:50,personal:false,local:false};
type Options=typeof initial;
export const StudioContext=createContext({owner:false,user:'',options:initial});
export const useRules=()=>useContext(StudioContext);
export async function post(path:string,body?:unknown){
 const response=await fetch('/api/studio/'+path,{method:'POST',headers:{'X-Party':'1','Content-Type':'application/json'},body:JSON.stringify(body)});
 if(!response.ok)throw Error('未能完成操作');
}
export function useStudio(connected:boolean,owner:boolean){
 const [state,set]=useState({options:initial,reason:''});
 useEffect(()=>{
  if(!connected)return;
  let version=0;
  const refresh=()=>{const n=++version;void fetch('/api/studio/options',{cache:'no-store'}).then(r=>r.json()).then(s=>{if(n===version&&s?.options)set(s)}).catch(()=>{});};
  refresh();window.addEventListener('mp-options',refresh);window.addEventListener('focus',refresh);
  return ()=>{version++;window.removeEventListener('mp-options',refresh);window.removeEventListener('focus',refresh)};
 },[connected,owner]);
 return state;
}
export function Rules({members}:{members:RoomMember[]}){
 const {options,user}=useRules(),toast=useToast();
 const [log,set]=useState<{name:string;at:string;action:string}[]>([]);
 const [busy,wait]=useState(false);
 const [target,pick]=useState('');
 const change=async(path:string,body?:unknown)=>{
  wait(true);try{await post(path,body);window.dispatchEvent(new Event('mp-options'));toast({title:'房间规则已更新',duration:1400});}
  catch{toast({title:'未能更新房间规则',status:'error'})}finally{wait(false)}
 };
 const patch=(delta:Partial<Options>)=>void change('options',{...options,...delta});
 return <Stack spacing={3}>
 <Flex align="center" gap={4}><Text flex={1}>排队方式</Text><Select w="165px" isDisabled={busy} value={options.round?'turn':'order'} onChange={e=>patch({round:e.target.value==='turn'})}><option value="order">顺序播放</option><option value="turn">轮流点歌</option></Select></Flex>
 <Flex align="center"><Text flex={1}>每位访客的待播上限</Text><Select w="165px" isDisabled={busy} value={options.limit} onChange={e=>patch({limit:+e.target.value})}>{[0,1,3,5,10,20].map(n=><option key={n} value={n}>{n?n+' 首':'不限'}</option>)}</Select></Flex>
 <Text fontWeight="bold">允许访客</Text>
 {([['guestsSkip','切歌'],['guestsSeek','调整播放进度'],['guestsMove','拖动排序和置顶'],['guestsDelete','删除他人的待播歌曲']] as const).map(([k,title])=><Flex key={k} as="label" justify="space-between">{title}<Switch isDisabled={busy} isChecked={options[k]} onChange={e=>patch({[k]:e.target.checked})}/></Flex>)}
 <Flex as="label" justify="space-between" gap={4}>共享本地曲库<Switch aria-label="共享本地曲库" isDisabled={busy} isChecked={!!options.shareLibrary} onChange={e=>patch({shareLibrary:e.target.checked})}/></Flex>
 <Text fontSize="xs" opacity={.76}>开启后，所有在线成员都能浏览曲目、查看封面并点歌。仅房主可管理文件。关闭后不移除已点的歌曲。</Text>
 <Text fontWeight="bold">电台偏好</Text>
 <Flex as="label" justify="space-between">私人电台 · 仅使用房主偏好<Switch isDisabled={busy} isChecked={options.personal} onChange={e=>patch({personal:e.target.checked})}/></Flex>
 <Select aria-label="探索程度" value={options.explore} isDisabled={busy} onChange={e=>patch({explore:+e.target.value})}><option value={10}>熟悉优先</option><option value={50}>均衡</option><option value={90}>探索新歌</option></Select>
 <Text fontSize="xs">在播放与音频中开启房间电台后生效。私人电台仍由全房间一起听。</Text>
 <details><summary>成员管理 · 临时限制 10 分钟</summary>
 <Select my={2} placeholder="选择在线成员" value={target} onChange={e=>pick(e.target.value)}>{members.filter(m=>m.id!==user).map(m=><option key={m.id} value={m.id}>{m.name}</option>)}</Select>
 <Flex gap={2} wrap="wrap">{['禁言','限制点歌','移出房间','解除禁言','恢复点歌','解除移出'].map((t,i)=><Button size="sm" key={t} isDisabled={busy||!target} onClick={()=>{if(i!==2||window.confirm('将此成员移出房间 10 分钟？')) void change('moderate/'+encodeURIComponent(target)+'/'+['chat','order','kick'][i%3]+'?enabled='+(i<3))}}>{t}</Button>)}</Flex></details>
 <details onToggle={e=>{if(e.currentTarget.open)void fetch('/api/studio/log').then(r=>r.json()).then(r=>set(Array.isArray(r)?r:[])).catch(()=>set([]))}}><summary>最近操作记录</summary>{!log.length?'暂无记录':log.map((x,i)=><Text key={i} fontSize="sm" mt={2}>{new Date(x.at).toLocaleString()}　{x.name} · {x.action}</Text>)}</details>
 </Stack>
}
export function Missing(){
 const [items,set]=useState<{name:string;artists:string[]}[]>();
 return <Box><Button size="sm" onClick={()=>void fetch('/api/studio/missing').then(r=>r.json()).then(x=>set(Array.isArray(x)?x:[])).catch(()=>set(undefined))}>核对历史入库文件</Button>
 {items&&<Box mt={2} maxH="150px" overflowY="auto"><Text fontSize="xs">导入记录中有 {items.length} 首未匹配。标签变化也会导致不匹配。</Text>{items.map((x,i)=><Text fontSize="sm" key={i}>{x.name} · {x.artists.join(' / ')}</Text>)}</Box>}</Box>
}
export function Affinity(){
 const [list,set]=useState<{name:string;count:number;total:number;artists:string[];songs:{id:string;title:string}[]}[]>([]);
 useEffect(()=>{void fetch('/api/studio/affinity').then(r=>r.json()).then(r=>set(Array.isArray(r)?r:[])).catch(()=>{})},[]);
 return <Box my={4}><Text fontWeight="bold">在线成员 · 音乐品味</Text><Text fontSize="xs">最近三个月有记录的月份中，双方共同点播或点赞的歌曲占比</Text>{list.length?list.map((x,i)=><details key={i}><summary>{x.name} · {x.total?Math.round(100*x.count/x.total)+'% · '+x.count+' 首重合':'暂无数据'}</summary>
 {x.artists?.length>0&&<Text fontSize="sm">共同歌手 · {x.artists.join(' / ')}</Text>}
 {x.songs?.map(s=><button key={s.id} className="mp-song" onClick={()=>openSong(s.id)}>{s.title}</button>)}</details>):'暂无其他在线成员'}</Box>
}
import {catalogOrigin} from './catalogmotion';
export function openSong(id:string,preview?:import('../api/api').Music,trigger?:HTMLElement){if(/^\d{1,20}$/.test(id))window.dispatchEvent(new CustomEvent('mp-detail',{detail:{id,preview,cover:trigger?catalogOrigin(trigger,preview?.coverUrl):undefined}}))}
export function openCatalog(target: Pick<import('./songrows').CatalogTarget,'kind'|'id'|'name'>){
  if((target.kind==='artist'||target.kind==='album')&&/^\d{1,20}$/.test(target.id))
    window.dispatchEvent(new CustomEvent('mp-catalog',{detail:target}));
}
export function Share({kind,id,name}:{kind:'song'|'album'|'artist';id:string;name:string}){
 return <Button size="xs" variant="ghost" onClick={()=>window.dispatchEvent(new CustomEvent('mp-share',{detail:'['+kind+'/'+id+'] '+name.slice(0,100)}))}>分享到聊天</Button>
}
export function useAudioLeader(){
 const [leader,set]=useState(false);
 const channel=useRef<BroadcastChannel>();
 useEffect(()=>{
  if(!navigator.locks){
    if(!('BroadcastChannel' in window)){set(true);return}
    const bus=new BroadcastChannel('mp-tabs-fallback');channel.current=bus;
    const id=Date.now()+Math.random();let primary=false;
    let timer=window.setTimeout(()=>{primary=true;set(true);bus.postMessage({id})},240);
    const watch=()=>{clearTimeout(timer);timer=window.setTimeout(()=>{primary=true;set(true);bus.postMessage({id})},10000)};
    bus.onmessage=e=>{
      if(e.data==='claim'){clearTimeout(timer);primary=true;set(true);bus.postMessage({id});return}
      if(e.data==='ask'){if(primary)bus.postMessage({id});return}
      if(e.data==='take'){primary=false;set(false);watch();return}
      if(primary&&e.data?.id>id){bus.postMessage({id});return}
      if(e.data?.id!==undefined){primary=false;set(false);watch()}
    };
    bus.postMessage('ask');
    const heartbeat=window.setInterval(()=>{if(primary)bus.postMessage({id})},2200);
    return ()=>{clearTimeout(timer);clearInterval(heartbeat);bus.close();};
  }
  let release:(()=>void)|undefined,active=true;
  const controller=new AbortController();
  const take=()=>{if(!active)return;void navigator.locks.request('mp-output',{signal:controller.signal},async()=>{
   if(!active)return;
   set(true);await new Promise<void>(resolve=>{release=resolve});release=undefined;set(false);
   if(active)setTimeout(take,300);
  }).catch(()=>{})};
  take();
  const bus=new BroadcastChannel('mp-tabs');channel.current=bus;
  bus.onmessage=()=>{release?.()};
  const hide=()=>release?.();
  window.addEventListener('pagehide',hide);
  return ()=>{active=false;controller.abort();release?.();bus.close();window.removeEventListener('pagehide',hide)};
 },[]);
 return {leader,take:()=>{
   const bus=channel.current;
   if(bus?.name==='mp-tabs-fallback'){bus.postMessage('take');bus.dispatchEvent(new MessageEvent('message',{data:'claim'}));return}
   bus?.postMessage('take');
 }};
}
