import { AccordionItem, AccordionButton, AccordionPanel, AccordionIcon, Box, Button, useAccordionItemState, Select, Text } from '@chakra-ui/react';
import { useEffect, useState } from 'react';
import { getDailyHistoryDates, getDailyHistorySongs, NeteaseLoginRequiredError, SearchSong } from '../api/api';
import { OpenCatalog, SongRows } from './songrows';

type Props = { enqueue: (id: string) => Promise<void>; onOpen: OpenCatalog; onLogin: () => void };
export function HistoryPlaylist(props: Props) {
  return <AccordionItem><h2><AccordionButton py={4}><Box flex={1} textAlign="left" fontWeight="700">历史日推</Box><AccordionIcon /></AccordionButton></h2>
    <AccordionPanel>{/* Only request private lists while expanded. */}<HistoryPanel {...props} /></AccordionPanel></AccordionItem>;
}
function HistoryPanel(props: Props) { return useAccordionItemState().isOpen ? <HistoryContents {...props} /> : null; }
function HistoryContents({ enqueue, onOpen, onLogin }: Props) {
  const [dates, setDates] = useState<string[]>();
  const [date, choose] = useState('');
  const [songs, setSongs] = useState<SearchSong[]>();
  const [error, setError] = useState<Error>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    getDailyHistoryDates(controller.signal).then(list => {
      if (!controller.signal.aborted) { setDates(list); choose(list[0] ?? ''); }
    }).catch(e => { if (!controller.signal.aborted) setError(e); });
    return () => controller.abort();
  }, [retry]);
  useEffect(() => {
    if (!date) return;
    const controller = new AbortController();
    getDailyHistorySongs(date, controller.signal).then(data => {
      if (!controller.signal.aborted) setSongs(data.songs);
    }).catch(e => { if (!controller.signal.aborted) setError(e); });
    return () => controller.abort();
  }, [date]);
  return <Box>{!!dates?.length && <Select aria-label="历史日推日期" value={date} onChange={e => { setError(undefined); setSongs(undefined); choose(e.target.value); }}>
    {dates.map(d => <option key={d}>{d}</option>)}</Select>}
    {error ? <Box role="alert">{error.message} <Button size="sm" onClick={error instanceof NeteaseLoginRequiredError ? onLogin : () => {
      choose(''); setDates(undefined); setSongs(undefined); setError(undefined); setRetry(n => n + 1);
    }}>{error instanceof NeteaseLoginRequiredError ? '登录网易云' : '重新加载'}</Button></Box> : dates?.length === 0 ? <Text>账号暂无可查看的历史日推</Text> : !songs ? <Text>正在读取历史日推…</Text> : songs.length ?
    <SongRows key={date} songs={songs} enqueue={enqueue} onOpen={onOpen} showFavorites /> : <Text>这一天没有推荐歌曲</Text>}</Box>;
}

