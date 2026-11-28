import { CalendarIcon, RepeatIcon } from '@chakra-ui/icons';
import { AccordionButton, AccordionIcon, AccordionItem, AccordionPanel, Alert, AlertIcon,
  Box, Button, Flex, Skeleton, Stack, Text, useAccordionItemState } from '@chakra-ui/react';
import { useEffect, useState } from 'react';
import { DailyRecommendations, getNeteaseDailyRecommendations, NeteaseLoginRequiredError } from '../api/api';
import { OpenCatalog, SongRows } from './songrows';

export function DailyPlaylist({ enqueue, onOpen, onLogin }: {
  enqueue: (id: string) => Promise<void>; onOpen: OpenCatalog; onLogin: () => void;
}) {
  return <AccordionItem className="daily-playlist" borderRadius="14px" overflow="hidden">
    <h2><AccordionButton py={4} aria-label="展开今日日推">
      <CalendarIcon color="var(--accent)" mr={3} />
      <Box flex={1} textAlign="left"><Text fontWeight="700" color="var(--accent-strong)">今日日推</Text>
        <Text fontSize="xs" color="gray.500" mt={1}>来自你登录的网易云账号</Text></Box><AccordionIcon />
    </AccordionButton></h2>
    <AccordionPanel pb={4}><DailySongs enqueue={enqueue} onOpen={onOpen} onLogin={onLogin} /></AccordionPanel>
  </AccordionItem>;
}

function DailySongs({ enqueue, onOpen, onLogin }: {
  enqueue: (id: string) => Promise<void>; onOpen: OpenCatalog; onLogin: () => void;
}) {
  const { isOpen } = useAccordionItemState();
  const [result, setResult] = useState<DailyRecommendations>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [requiresLogin, setRequiresLogin] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!isOpen) return;
    const controller = new AbortController();
    setLoading(true); setError(''); setRequiresLogin(false); setResult(undefined);
    void getNeteaseDailyRecommendations(controller.signal).then(data => {
      if (!controller.signal.aborted) setResult(data);
    }).catch(e => {
      if (controller.signal.aborted) return;
      setError(e instanceof Error ? e.message : '读取日推失败，请稍后重试。');
      setRequiresLogin(e instanceof NeteaseLoginRequiredError);
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [isOpen, revision]);
  // Fetch again on reopening, refreshing, or returning to this tab after the date changes.
  useEffect(() => {
    if (!isOpen || !result) return;
    const refreshOnNewDay = () => {
      if (!document.hidden && new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10) !== result.date)
        setRevision(value => value + 1);
    };
    const timer = window.setInterval(refreshOnNewDay, 60000);
    document.addEventListener('visibilitychange', refreshOnNewDay);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', refreshOnNewDay); };
  }, [isOpen, result]);
  return <Stack spacing={3}>
    <Flex align="center" justify="space-between" gap={2}>
      <Text fontSize="xs" color="gray.500">{result ? `${result.date} · ${result.songs.length} 首推荐` : '每日为你精选'}</Text>
      <Button size="xs" variant="ghost" leftIcon={<RepeatIcon />} isDisabled={loading}
        onClick={() => setRevision(value => value + 1)} aria-label="刷新今日日推">刷新</Button>
    </Flex>
    {loading ? <Stack aria-label="正在加载今日日推"><Skeleton height="52px" /><Skeleton height="52px" /><Skeleton height="52px" /></Stack> :
      error ? <Box><Alert status={requiresLogin ? 'info' : 'error'} fontSize="sm" borderRadius="10px"><AlertIcon />{error}</Alert>
        <Button size="sm" mt={3} colorScheme="teal" onClick={requiresLogin ? onLogin : () => setRevision(value => value + 1)}>
          {requiresLogin ? '登录网易云账号' : '重试'}</Button></Box> :
      result && (result.songs.length ? <Box px={2}>
        <SongRows key={result.date} songs={result.songs} enqueue={enqueue} onOpen={onOpen} showFavorites />
      </Box> : <Text fontSize="sm" color="gray.600" py={4}>网易云暂未返回今日推荐，稍后刷新再看看。</Text>)}
  </Stack>;
}
