import { openSong, useRules,post } from './studio';
import { ArrowUpIcon, DeleteIcon } from '@chakra-ui/icons';
import { Button, Box, Flex, Image, Text, IconButton, Tooltip, useToast } from '@chakra-ui/react';
import { memo, useCallback, useRef, useState, type DragEvent } from 'react';
import { Music, MusicOrderAction } from '../api/musichub';
import { OpenCatalog, SongMetadata } from './songrows';

type DropTarget = { actionId: string; after: boolean };
const queueDragType = 'application/x-musicparty-order';

function dropTarget(event: DragEvent<HTMLElement>, actionId: string): DropTarget {
  const row = event.currentTarget.getBoundingClientRect();
  return { actionId, after: event.clientY >= row.top + row.height / 2 };
}

function QueueProgress({start,paused,seconds,total}:{start?:number;paused:boolean;seconds:number;total:number}){
  const elapsed=paused || start===undefined ? seconds*1000 : Date.now()-start;
  const ratio=Math.max(0,Math.min(1,elapsed/total));
  return <div className="queue-progress" aria-hidden="true"><i key={String(start)+paused+seconds}
    style={{transform:'scaleX('+ratio+')',animationDuration:(paused?0:total*(1-ratio))+'ms', animationName:paused?'none':'queue-elapse'}}/></div>;
}

export const MusicQueue = ({ discover,seconds,queue, start, paused, top, move, remove, current, onOpen }: {
  discover:()=>void;seconds:number;queue: MusicOrderAction[]; start?: number; paused: boolean; top: (actionId: string) => void;
  move: (actionId: string, targetId: string, after: boolean) => void;
  remove: (actionId: string) => Promise<boolean>; current?: Music;
  onOpen: OpenCatalog;
}) => {
  let next = current && current.length && start !== undefined ? start + current.length : undefined;
  const estimates = queue.map(entry => {
    const eta = paused ? '房间已暂停' : next === undefined ? '时间待定' :
      '预计 ' + new Date(next).toLocaleTimeString('zh-CN', { hour12:false, hour:'2-digit', minute:'2-digit', second:'2-digit' });
    next = next !== undefined && entry.music.durationMs ? next + entry.music.durationMs : undefined;
    return eta;
  });
  const [removing, setRemoving] = useState(new Set<string>());
  const [dragging, setDragging] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState<DropTarget | null>(null);
  const dragSource = useRef<string | null>(null);
  const busy = useRef(new Set<string>());
  const toast = useToast();
  const deleteEntry = useCallback(async (entry: MusicOrderAction) => {
    if (busy.current.has(entry.actionId)) return;
    busy.current.add(entry.actionId); setRemoving(new Set(busy.current));
    try {
      const removed = await remove(entry.actionId);
      if(removed){const key=toast({duration:12000,render:()=><Box bg="gray.800" color="white" p={3} borderRadius="14px">已移除《{entry.music.name}》 <button onClick={()=>{toast.close(key);void post('undo?actionId='+encodeURIComponent(entry.actionId)).catch(()=>toast({title:'撤销已过期'}))}}>撤销</button></Box>});return;}
      toast({ title:'这首歌已不在待播队列中', status:'info', duration:2000 });
    } catch { toast({ title: '删除失败，请检查连接后重试', status: 'error' }); }
    finally { busy.current.delete(entry.actionId); setRemoving(new Set(busy.current)); }
  }, [remove, toast]);
  const endDrag = useCallback(() => {
    dragSource.current = null;
    setDragging(null);
    setDragOver(null);
  }, []);
  const startDrag = useCallback((event: DragEvent<HTMLElement>, actionId: string) => {
    if (event.target instanceof Element && event.target.closest('button, a')) { event.preventDefault(); return; }
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData(queueDragType, actionId);
    dragSource.current = actionId;
    setDragging(actionId);
  }, []);
  const overDrag = useCallback((event: DragEvent<HTMLElement>, actionId: string) => {
    if (!dragSource.current) return;
    if (dragSource.current === actionId) { setDragOver(null); return; }
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const target = dropTarget(event, actionId);
    setDragOver(previous => previous?.actionId === actionId && previous.after === target.after ? previous : target);
  }, []);
  const drop = useCallback((event: DragEvent<HTMLElement>, actionId: string) => {
    const source = dragSource.current;
    if (!source) return;
    event.preventDefault();
    const target = dropTarget(event, actionId);
    endDrag();
    if (source !== actionId && event.dataTransfer.getData(queueDragType) === source)
      move(source, target.actionId, target.after);
  }, [endDrag, move]);
  const moveAdjacent = useCallback((id: string, direction: -1 | 1) => {
    const index = queue.findIndex(entry => entry.actionId === id);
    if (index < 0) return;
    const target = queue[index + direction];
    if (target) move(id, target.actionId, direction > 0);
  }, [move, queue]);
  return <Box onDragLeave={event => {
    if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragOver(null);
  }}>
  {current && <Flex className="room-queue-current" gap={3} p={3} borderRadius="14px" align="center" mb={4}>
    {current.coverUrl && <Image src={current.coverUrl} alt="" boxSize="42px" borderRadius="9px" objectFit="cover"/>}
    {!!current.length && <QueueProgress start={start} paused={paused} seconds={seconds} total={current.length}/>}
    <Box minW={0}><Text fontSize="xs" color="teal.600" mb={1}>{paused?'房间已暂停':'正在一起听'}</Text><Text fontWeight="600" fontSize="sm" noOfLines={1}>{current.name}</Text></Box>
  </Flex>}
  <Flex justify="space-between" mb={3}><Text fontSize="sm" fontWeight="600">接下来播放</Text><Text fontSize="xs" color="gray.500">{queue.length} 首</Text></Flex>
  {queue.length ? queue.map((entry, index) => <QueueRow key={entry.actionId}
    eta={estimates[index]} entry={entry} index={index} removing={removing.has(entry.actionId)} dragging={dragging === entry.actionId}
    dropSide={dragOver?.actionId === entry.actionId ? (dragOver.after ? 'after' : 'before') : undefined}
    startDrag={startDrag} overDrag={overDrag} endDrag={endDrag} drop={drop}
    moveAdjacent={moveAdjacent} top={top} remove={deleteEntry} onOpen={onOpen} />
  ) : <Box className="empty-state" py={10}><Text fontSize="3xl" color="teal.400">♫</Text><Text mt={2} fontSize="sm">好歌不该一个人听</Text><Text mt={1} fontSize="xs" color="gray.500">搜索一首歌，把它加入派对</Text><Button variant="soft" size="sm" mt={4} onClick={discover}>去点歌</Button></Box>}
</Box>;
};

const QueueRow = memo(function QueueRow({ eta, entry, index, removing, dragging, dropSide, startDrag, overDrag, endDrag, drop, moveAdjacent, top, remove, onOpen }: {
  eta: string; entry: MusicOrderAction; index: number; removing: boolean; dragging: boolean; dropSide?: 'before' | 'after';
  startDrag: (event: DragEvent<HTMLElement>, actionId: string) => void;
  overDrag: (event: DragEvent<HTMLElement>, actionId: string) => void;
  drop: (event: DragEvent<HTMLElement>, actionId: string) => void;
  endDrag: () => void; moveAdjacent: (actionId: string, direction: -1 | 1) => void;
  top: (actionId: string) => void; remove: (entry: MusicOrderAction) => Promise<void>; onOpen: OpenCatalog;
}) {
  const {owner,options,user}=useRules();
  const canMove=owner||options.guestsMove;
  return <Flex data-action-id={entry.actionId} data-drop-side={dropSide} draggable={canMove}
    tabIndex={0} aria-label={`${entry.music.name}，按 Alt 和方向键调整顺序`} aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
    onKeyDown={event => {
      if (event.target !== event.currentTarget || !canMove || !event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      moveAdjacent(entry.actionId, event.key === 'ArrowUp' ? -1 : 1);
    }}
    onDragStart={event => startDrag(event, entry.actionId)} onDragOver={event => overDrag(event, entry.actionId)}
    onDragEnd={endDrag} onDrop={event => drop(event, entry.actionId)}
    className={`song-row queue-item ${dragging ? 'is-dragging' : ''}`} align="center" gap={2} py={3}>
    <Text w="16px" flexShrink={0} color="gray.400" fontSize="xs">{String(index + 1).padStart(2, '0')}</Text>
    <Image src={entry.music.coverUrl || undefined} fallback={<Box className="cover-placeholder" boxSize="42px">♪</Box>} boxSize="42px" flexShrink={0} objectFit="cover" borderRadius="9px" alt="" loading="lazy" draggable={false} />
    <Box flex={1} minW={0} title={`${entry.music.name} · ${entry.music.artists.join(' / ')}`}>
      <Text fontSize="sm" fontWeight="600" noOfLines={1}>{/^\d+$/.test(entry.music.id)?<button className="mp-song" onClick={e=>openSong(entry.music.id,entry.music,e.currentTarget)}>{entry.music.name}</button>:entry.music.name}</Text>
      <Box fontSize="xs" color="gray.500" className="song-metadata" overflowWrap="anywhere"><SongMetadata music={entry.music} onOpen={onOpen} /></Box>
    </Box>
    <Text className="ordered-by" title={entry.enqueuerName} noOfLines={1}>{entry.enqueuerName}</Text>
    <Text className="queue-eta" title={eta}>{eta.replace(/^预计 /,'').replace(/^(\d+:\d+):\d+$/,'$1')}</Text>
    <Flex className="queue-tools" direction="row" gap={1} flexShrink={0}>
      {canMove && index > 0 && <Tooltip label="移到队首"><IconButton size="sm" variant="ghost" aria-label={`置顶 ${entry.music.name}`} icon={<ArrowUpIcon />} onClick={() => top(entry.actionId)} isDisabled={removing} /></Tooltip>}
      {(owner||options.guestsDelete||user===entry.enqueuerId)&&<Tooltip label="从待播队列删除"><IconButton size="sm" variant="ghost" color="gray.500" _hover={{ color: 'red.500', bg: 'red.50' }} aria-label={`删除 ${entry.music.name}`} icon={<DeleteIcon />} isLoading={removing} onClick={() => void remove(entry)} /></Tooltip>}
    </Flex>
  </Flex>;
});
