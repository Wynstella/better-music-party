import {Box,Button,Flex,Input,Progress,Stack,Switch,Text} from '@chakra-ui/react';
import {useEffect,useState} from 'react';
import {post} from './studio';

type Options={enabled:boolean;limit:number;reserve:number;day:number;interval:number};
type Sync={options:Options;summary?:{checked:string;total:number;owned:number;unclear:number;new:number;platform:number|null;review:string[]};state:string;busy:boolean;used:number;lyricState:string;working:boolean;done:number;total:number;updated:number;errors:number;canUndo:boolean};
export function PersonalSync(){
 const [data,set]=useState<Sync>(),[draft,edit]=useState<Options>(),[error,msg]=useState(''),[pending,wait]=useState(false);
 async function refresh(){
  const res=await fetch('/api/studio/personal',{cache:'no-store'});
  if(!res.ok)throw Error();
  const snapshot:Sync=await res.json();set(snapshot);edit(v=>v??snapshot.options);
 }
 useEffect(()=>{const load=()=>refresh().catch(()=>msg('暂时无法获取同步状态'));load();const timer=setInterval(load,6000);return()=>clearInterval(timer)},[]);
 async function run(op:string){
  if(op==='undo'&&!window.confirm('还原上一批歌词？之后手动修改过的文件会跳过。'))return;
  wait(true);msg('');
  try{await post('personal/'+op,draft);await refresh();if(op==='settings')msg('已保存');}
  catch{msg('未能完成，请检查设置或稍后重试')}finally{wait(false)}
 }
 if(!data||!draft)return <Text>{error||'正在读取曲库状态…'}</Text>;
 const s=data.summary,o=data.options,cap=o.limit-o.reserve;
 const fields=[['limit','每期上限',5000],['reserve','手动预留',5000],['day','每月重置日',28],['interval','间隔（小时）',168]] as const;
 return <Stack spacing={4} fontSize="sm">
 <Flex align="center" justify="space-between"><Text fontWeight="bold" fontSize="md">红心自动同步</Text><Switch aria-label="红心自动同步" isChecked={draft.enabled} onChange={e=>edit({...draft,enabled:e.target.checked})}/></Flex>
 <Text>优先下载新增红心，再用剩余预算补齐已核对的旧红心。仅下载无损 FLAC，取消红心不会删除文件。</Text>
 <Box p={4} bg="blackAlpha.100" rounded="xl">
 <Flex justify="space-between"><Text>本期 MP 入库 {data.used} 首</Text><Text>自动预留线 {cap} 首</Text></Flex>
 <Progress my={3} rounded="full" size="xs" value={Math.min(100,100*Math.max(data.used,s?.platform??0)/Math.max(1,cap))}/>
 <Text fontSize="xs">平台本月记录 {s?.platform??'未知'} · MP 入库含可能免费的歌曲。按两者较大值保守控制，非官方余额。</Text>
 </Box>
 <Flex gap={2} wrap="wrap">{fields.map(([k,label,max])=><Box key={k} flex="1" minW="95px"><Text mb={1} fontSize="xs">{label}</Text><Input size="sm" rounded="md" type="number" min={k==='day'||k==='interval'?1:0} max={max} aria-label={label} value={draft[k]} onChange={e=>edit({...draft,[k]:Number(e.target.value)})}/></Box>)}</Flex>
 <Flex gap={2}><Button size="sm" colorScheme="blue" isDisabled={pending} onClick={()=>run('settings')}>保存设置</Button><Button size="sm" isDisabled={pending||data.busy} onClick={()=>run('check')}>立即同步</Button></Flex>
 <Text role="status">{error||data.state}</Text>
 {s&&<Box><Text>{new Date(s.checked).toLocaleString()} · 红心 {s.total} · 已匹配 {s.owned} · 待下载 {s.new}</Text><details><summary style={{cursor:'pointer'}}>保留待核对 · {s.unclear} 首</summary><Box maxH="175px" overflowY="auto">{s.review.map((r,i)=><Text key={i} py={1} noOfLines={1} title={r}>{r}</Text>)}</Box></details></Box>}
 <Box borderTopWidth="1px" pt={4}><Text fontWeight="bold" fontSize="md">歌词维护</Text>
 <Text my={2}>{data.lyricState}</Text>
 {data.total>0&&<Text mb={2}>已查 {data.done}/{data.total} · 更新 {data.updated} · 异常 {data.errors}</Text>}
 {data.working&&<Progress size="xs" mb={2} value={100*data.done/Math.max(1,data.total)}/>}
 <Flex gap={2}><Button size="sm" isDisabled={pending||data.working} onClick={()=>run('repair')}>全库更新 LRC</Button><Button variant="ghost" size="sm" isDisabled={pending||data.working||!data.canUndo} onClick={()=>run('undo')}>撤销上一批</Button></Flex>
 <Text mt={2} fontSize="xs">仅更新匹配可靠的外挂歌词，写入前自动备份。保留原音频和手动偏移。</Text></Box>
 </Stack>
}
