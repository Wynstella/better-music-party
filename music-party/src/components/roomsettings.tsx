import { Box, Button, Flex, Select, Stack, Switch, Text, useToast } from '@chakra-ui/react';
import { ReactElement, Children, isValidElement, ReactNode, useEffect, useState } from 'react';
import { downloadJobs, downloadNeteaseSongs, DownloadJob } from '../api/api';

import { Modal, ModalCloseButton, ModalHeader, Tabs, TabList, Tab, TabPanels, TabPanel, Icon } from '@chakra-ui/react';
import { ModalContent, WindowOverlay } from './windowmotion';

const paths: Record<string,string> = {
  '隐私与数据':'M12 2L3 6v6q0 6 9 10 9-4 9-10V6Z M8 12l3 3 5-6',
  '房间管理':'M4 5h16M4 12h16M4 19h16M9 2v6m6 1v6m-6 1v6',
  '播放与音频': 'M3 16v-4a9 9 0 0118 0v4M3 14h4v7H5a2 2 0 01-2-2zM21 14h-4v7h2a2 2 0 002-2z',
  '歌词': 'M4 5h16M4 10h10M4 15h16M4 20h8',
  '外观与背景': 'M12 3a9 9 0 100 18c4 0-1-6 4-6h2c6 0 3-12-6-12zM7 11h.5M10 7h.5M15 8h.5M18 11h.5',
  '一起听报告': 'M4 20V10M10 20V4M16 20V8M22 20V14',
  '下载与曲库': 'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
  '账号与歌单': 'M16 8a4 4 0 11-8 0 4 4 0 018 0zM4 21a8 7 0 0116 0',
  '聊天与邀请': 'M5 4h14a2 2 0 012 2v10a2 2 0 01-2 2H9l-5 3v-3a2 2 0 01-1-2V6a2 2 0 012-2zM8 9h8M8 13h5',
};

type SectionProps = { title:string; children:ReactNode; initial?:boolean };
export function Section({ title, children }: SectionProps) {
  return <TabPanel className="prefs-page">
    <Text as="h3" fontSize="xl" fontWeight="700" mb={4}>{title}</Text>
    <Stack spacing={4}>{children}</Stack>
  </TabPanel>;
}

export function SettingsWindow({ origin, isOpen, onClose, profile, children }: {
  origin?:DOMRectReadOnly; isOpen:boolean; onClose:()=>void; profile:ReactNode; children:ReactNode;
}) {
  const sections = Children.toArray(children).filter((item): item is ReactElement<SectionProps> => isValidElement<SectionProps>(item));
  const [selected,select] = useState('');
  const index = Math.max(0, sections.findIndex(s => selected ? s.props.title === selected : s.props.initial));
  return <Modal isOpen={isOpen} onClose={onClose} onCloseComplete={()=>select('')} isCentered size="4xl" scrollBehavior="inside">
    <WindowOverlay backdropFilter="blur(5px)" />
    <ModalContent origin={origin} className="party-settings">
      <ModalCloseButton aria-label="关闭设置" />
      <Tabs variant="unstyled" orientation="vertical" isLazy index={index}
        onChange={i=>select(sections[i].props.title)} height="100%" minH={0}>
        <Box className="prefs-rail">
          <ModalHeader>账号与设置</ModalHeader>
          <Box className="prefs-profile">{profile}</Box>
          <TabList aria-label="设置分类">
            {sections.map(({props:{title}})=><Tab key={title}>
              <Icon viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d={paths[title]} />
              </Icon>{title}
            </Tab>)}
          </TabList>
        </Box>
        <TabPanels minW={0} height="100%">{sections}</TabPanels>
      </Tabs>
    </ModalContent>
  </Modal>;
}

export function AutoPlay() {
  const [fade,setFade] = useState(0);
  const [radio,setRadio] = useState(false);
  const [enabled,setEnabled] = useState<boolean>();
  const [busy,setBusy] = useState(false);
  const toast = useToast();
  const sync = async (value?: boolean, mode=radio, seconds=fade) => {
    setBusy(true);
    try {
      const response = await fetch(value===undefined?'/api/autoplay':'/api/autoplay?radio='+mode+'&fade='+seconds,value === undefined ? {} : {
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(value)
      });
      if (!response.ok) throw Error();
      const state=await response.json();setEnabled(state.enabled);setRadio(!!state.radio);setFade(state.fade??0);
    } catch { toast({ title:'无法同步自动续播设置',status:'warning' }); }
    finally { setBusy(false); }
  };
  useEffect(()=>{ void sync(); },[]);
  return <Box><Flex as="label" justify="space-between">空队列自动续播
    {enabled === undefined ? <Button size="xs" isLoading={busy} onClick={()=>void sync()}>重试</Button> :
      <Switch isChecked={enabled} isDisabled={busy} onChange={e=>void sync(e.target.checked)} />}</Flex>
    {enabled && <Select mt={3} aria-label="自动续播模式" isDisabled={busy} value={radio?'radio':'similar'} onChange={e=>void sync(true,e.target.value==='radio')}>
      <option value="similar">相似续播</option><option value="radio">房间电台</option>
    </Select>}
    <Text mt={1} fontSize="xs" color="gray.500">本次房间有效，手动点歌优先。{radio?'参考在线成员的点歌和房间点赞，记录不足时使用近期点播。':'根据近期点播的网易云歌曲寻找相似曲目。'}</Text>
    <Flex mt={4} align="center" justify="space-between">全房间交叉淡化
      <Select width="104px" aria-label="全房间交叉淡化" value={fade} isDisabled={busy||enabled===undefined} onChange={e=>void sync(enabled,radio,+e.target.value)}>
        {Array.from({length:9},(_,i)=><option key={i} value={i}>{i?i+' 秒':'关闭'}</option>)}
      </Select></Flex><Text mt={1} fontSize="xs">仅在所有人使用浏览器且下一首已缓冲时生效。mpv 保留原始输出。</Text></Box>;
}

type Ranking = {name:string;value:number}[];
type Report = { seconds:number; partners:Ranking; orders:Ranking; artists:Ranking; shared:Ranking };
const duration = (s:number) => s < 60 ? Math.floor(s)+' 秒' : Math.floor(s/3600)+' 小时 '+Math.floor(s/60)%60+' 分';
export function ListeningReport() {
  const today = new Date(Date.now()+8*3600000).toISOString().slice(0,7);
  const [period,setPeriod] = useState(today);
  const [report,setReport] = useState<Report>();
  const [error,setError] = useState(false);
  const [revision,setRevision] = useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    setReport(undefined); setError(false);
    fetch('/api/reports/'+period,{signal:controller.signal}).then(r=>{if(!r.ok) throw Error();return r.json();})
      .then(data=>{if(!controller.signal.aborted)setReport(data);}).catch(()=>{if(!controller.signal.aborted)setError(true);});
    return ()=>controller.abort();
  },[period,revision]);
  const months=Array.from({length:24},(_,i)=>new Date(Date.UTC(+today.slice(0,4),+today.slice(5)-1-i)).toISOString().slice(0,7));
  return <Stack spacing={3}>
    <Select size="sm" value={period} aria-label="报告周期" onChange={e=>setPeriod(e.target.value)}>
      {Array.from(new Set(months.map(m=>m.slice(0,4)))).map(y=><option key={y} value={y}>{y} 年报</option>)}
      {months.map(m=><option key={m} value={m}>{m} 月报</option>)}
    </Select>
    {error ? <Button onClick={()=>setRevision(x=>x+1)}>加载失败，重试</Button> : !report ? <Text>正在读取…</Text> : <>
      <Text fontWeight="bold">我听了 {duration(report.seconds)}</Text>
      {([['partners','与我一起听'],['orders','房间点歌排行'],['artists','点播最多的歌手'],['shared','共同点赞的歌']] as const).map(([key,title])=>
        <Box key={key}><Text fontWeight="600" mb={1} fontSize="sm">{title}</Text>
          {!report[key].length && <Text fontSize="xs" color="gray.500">暂无记录</Text>}
          {report[key].map((row,i)=><Flex key={i} gap={3} justify="space-between" fontSize="sm" py={1}>
            <Text noOfLines={2} title={row.name}>{i+1}　{row.name}</Text><Text flexShrink={0}>{key==='partners'?duration(row.value):row.value+(key==='shared'?' 人':' 次')}</Text>
          </Flex>)}</Box>)}
      <Text fontSize="xs" color="gray.500">按北京时间统计，记录从本功能启用后开始。共同点赞按房间大拇指去重统计。</Text>
    </>}
  </Stack>;
}

export function DownloadCenter() {
  const [jobs,setJobs]=useState<DownloadJob[]>([]);
  const [error,setError]=useState(false);
  const [busy,setBusy]=useState(false);
  const [revision,setRevision]=useState(0);
  const toast=useToast();
  useEffect(()=>{
    const controller=new AbortController();
    let version=0;
    const read=()=>{
      const current=++version;
      void downloadJobs(controller.signal).then(items=>{
        if(current===version && !controller.signal.aborted){setJobs(items);setError(false);}
      }).catch(()=>{if(!controller.signal.aborted)setError(true);});
    };
    let timer:number|undefined;
    const progress=()=>{
      if(timer===undefined) timer=window.setTimeout(()=>{timer=undefined;read();},250);
    };
    read();
    const fallback=window.setInterval(read,15000);
    window.addEventListener('party-download',progress);
    window.addEventListener('party-download-refresh',progress);
    return ()=>{controller.abort();window.clearTimeout(timer);window.clearInterval(fallback);
      window.removeEventListener('party-download',progress);window.removeEventListener('party-download-refresh',progress);};
  },[revision]);
  const retry=async(ids:string[])=>{
    setBusy(true);
    try {await downloadNeteaseSongs(ids);setRevision(x=>x+1);}
    catch(e){toast({title:e instanceof Error?e.message:'重试失败',status:'error'});}
    finally{setBusy(false);}
  };
  const failed=jobs.filter(x=>x.error);
  const active=jobs.filter(x=>!x.error && x.stage!=='完成');
  return <Stack spacing={2}>
    {error ? <Button onClick={()=>setRevision(x=>x+1)}>读取任务失败，重试</Button> :
      <Text fontSize="sm">{jobs.length ? `进行中 ${active.length} · 失败 ${failed.length} · 最近完成 ${jobs.length-active.length-failed.length}`:'暂无下载任务'}</Text>}
    {failed.length>1 && <Button size="sm" isDisabled={busy} onClick={()=>void retry(failed.map(x=>x.id).slice(0,2000))}>重试失败项</Button>}
    <Box maxH="42vh" overflowY="auto">
      {[...active,...failed,...jobs.filter(j=>j.stage==='完成').reverse()].map(j=>
        <Flex key={j.id} gap={2} py={2} align="center" fontSize="sm" borderBottom="1px solid var(--line)">
          <Box flex={1} minW={0}><Text noOfLines={1} title={j.name}>{j.name}</Text>{j.error && <Text fontSize="xs">{j.error}</Text>}</Box>
          {j.error ? <Button size="xs" isDisabled={busy} onClick={()=>void retry([j.id])}>重试</Button>:<Text fontSize="xs">{j.stage}</Text>}
        </Flex>)}
    </Box>
  </Stack>;
}
