import { Box, Button, Flex, Progress, Text } from '@chakra-ui/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Track } from './library';

type Pair={a:string;b:string;kind:'same'|'tags'|'version'|'conflict';reason:string;similarity:number;samples:number};
type Result={
  phase:'idle'|'reading'|'comparing'|'done'|'cancelled'|'error';
  total:number;done:number;reused:number;skipped:number;comparisons:number;
  pairs:Pair[];at?:string;error?:string;truncated:boolean;
};
const types={all:'全部',same:'同一录音',tags:'标签疑点',version:'不同版本',conflict:'编号冲突'};
type Filter=keyof typeof types;
export function RecordingCheck({tracks,back,render,scanning}:{
  tracks:Track[];back:()=>void;render:(t:Track)=>React.ReactNode;scanning:boolean;
}){
  const [data,setData]=useState<Result>();
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [filter,choose]=useState<Filter>('all');
  const [limit,show]=useState(12);
  const scroll=useRef<HTMLDivElement>(null);
  const flight=useRef<AbortController>();
  const load=async(action?:'start'|'cancel')=>{
    flight.current?.abort();
    const controller=new AbortController();
    flight.current=controller;
    if(action) setBusy(true);
    try{
      const reply=await fetch('/api/studio/recordings'+(action==='cancel'?'?cancel=true':''),{
        method:action?'POST':'GET',headers:{'X-Party':'1'},cache:'no-store',signal:controller.signal,
      });
      if(!reply.ok && reply.status!==409) throw Error(reply.status===403?'仅房主可用':'暂时无法读取比对结果');
      const result=await reply.json() as Result;
      if(controller.signal.aborted) return;
      setData(result);
      setError(reply.status===409 && !['reading','comparing'].includes(result.phase)?'曲库正在更新，稍后再试。':'');
      if(action==='start'){choose('all');show(12);}
    }catch(err){
      if(!controller.signal.aborted) setError(err instanceof Error?err.message:'暂时无法读取比对结果');
    }finally{if(!controller.signal.aborted) setBusy(false);}
  };
  const running=data?.phase==='reading'||data?.phase==='comparing';
  useEffect(()=>{void load();return()=>flight.current?.abort();},[]);
  useEffect(()=>{
    if(!running || busy || error) return;
    const timer=window.setTimeout(()=>void load(),1450);
    return ()=>window.clearTimeout(timer);
  },[running,data,busy,error]);
  const byId=useMemo(()=>new Map(tracks.map(t=>[t.id,t])),[tracks]);
  const pairs=(data?.pairs??[]).filter(p=>byId.has(p.a)&&byId.has(p.b));
  const visible=pairs.filter(p=>filter==='all'||p.kind===filter);
  return <Box className="recording-check" display="flex" flexDirection="column" minH={0} flex={1}>
    <Flex gap={3} align="center" wrap="wrap" pb={2}>
      <Button size="sm" variant="ghost" onClick={back}>← 曲库</Button>
      <Text as="h3" fontSize="lg" fontWeight="bold" mr="auto">录音比对</Text>
      <Button size="sm" variant={running?'ghost':'solid'} isLoading={busy} isDisabled={(!running&&scanning)||!data}
        onClick={()=>void load(running?'cancel':'start')}>{running?'停止比对':data?.phase==='done'?'重新比对':'开始比对'}</Button>
    </Flex>
    <Text className="check-caption" role="status" pb={3}>{!data?'正在读取…':
      data.phase==='idle'?'提取本机音频指纹，找出可能相同的录音和标签疑点。':
      data.phase==='reading'?'正在提取指纹　'+data.done+' / '+data.total+' 首':
      data.phase==='comparing'?'正在比较　'+data.comparisons.toLocaleString()+' 组':
      data.phase==='error'?data.error:data.phase==='cancelled'?'已停止，下次会复用缓存。':
      [data.total+' 首',pairs.length+' 组候选',data.skipped?data.skipped+' 首未识别':'',data.reused?'复用 '+data.reused+' 首':'',
       data.at?new Date(data.at).toLocaleString('zh-CN',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}):''].filter(Boolean).join('　·　')}</Text>
    {running&&<Progress size="xs" mb={2} isIndeterminate={data.phase==='comparing'} value={data.done*100/Math.max(1,data.total)}/>}
    {error&&<Flex align="center"><Text role="alert">{error}</Text><Button variant="ghost" size="sm" onClick={()=>void load()}>重试</Button></Flex>}
    {data?.phase==='done'&&<>
      <Flex gap={1} pb={2} wrap="wrap" role="group" aria-label="比对类别">
        {(Object.keys(types) as Filter[]).map(k=>{
          const count=k==='all'?pairs.length:pairs.filter(p=>p.kind===k).length;
          return (count>0||k==='all')&&<Button key={k} size="sm" variant={filter===k?'solid':'ghost'} aria-pressed={filter===k}
            onClick={()=>{choose(k);show(12);scroll.current?.scrollTo(0,0);}}>{types[k]} {count}</Button>;
        })}
      </Flex>
      <div className="library-scroll soft-scroll" ref={scroll} role="list" aria-label="录音比对结果">
        {!visible.length&&<Text py={6}>没有需要核对的候选。</Text>}
        {visible.slice(0,limit).map(pair=><section className="check-pair" key={pair.a+':'+pair.b} role="listitem">
          <Flex align="baseline" justify="space-between" gap={2} wrap="wrap">
            <Text fontSize="sm" fontWeight="semibold">{pair.reason}</Text>
            <span className="check-caption">{pair.samples} 段 · 相似度 {pair.similarity}%</span>
          </Flex>
          <div className="check-files">{render(byId.get(pair.a)!)}{render(byId.get(pair.b)!)}</div>
        </section>)}
        {visible.length>limit && <Button w="100%" variant="ghost" size="sm" onClick={()=>show(n=>n+12)}>查看更多</Button>}
        {data.truncated&&<Text fontSize="sm">只显示前 500 组候选。</Text>}
      </div>
    </>}
    <Text className="check-caption" pt={2}>仅在本机比对片段，不会修改文件。相似度和编码规格仅供参考，不能确定母带或实际听感。</Text>
  </Box>;
}
