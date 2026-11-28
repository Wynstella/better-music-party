import {
  Text,
  AccordionItem,
  AccordionButton,
  Box,
  AccordionIcon,
  AccordionPanel,
  List,
  ListItem,
  Flex,
  Checkbox,
  Button,
  Skeleton,
  Stack,
  Divider,
  Image,
} from '@chakra-ui/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { getMusicsByPlaylist, Music } from '../api/api';
import { ArtistLinks, OrderButton, OpenCatalog, usableId } from './songrows';
import { useToast } from '@chakra-ui/react';
import { toastError } from '../utils/toast';
import { useDownloadAccess } from './downloadaccess';

export const Playlist = (props: {
  id: string;
  name: string;
  apiName: string;
  enqueue: (id: string, apiName: string) => Promise<void>;
  onOpen: OpenCatalog;
}) => {
  const [loaded, setLoaded] = useState(false);
  const [musics, setMusics] = useState<Music[]>([]);
  const [canshow, setCanshow] = useState(false);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const requestInFlight = useRef(false);
  const sentinel = useRef<HTMLDivElement>(null);
  const toast = useToast();
  const downloadAccess = useDownloadAccess();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [downloading, setDownloading] = useState(false);

  const available = musics.filter(song => !downloadAccess.has(song));
  const chosen = available.filter(song => selected.has(song.id));
  const download = async (ids: string[]) => {
    if (downloading) return;
    if (ids.length > 20) { toast({ title: '一次最多下载 20 首，请减少选择数量', status: 'warning' }); return; }
    setDownloading(true);
    try {
      const result = await downloadAccess.download(ids);
      setSelected(new Set());
      toast({ title: `已处理 ${result.count} 首，保存到 ${result.path}`, status: 'success', duration: 5000 });
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : '下载或整理失败', status: 'error', duration: 5000 });
    } finally { setDownloading(false); }
  };

  const loadNextPage = useCallback(async () => {
    if (requestInFlight.current || loading || !hasMore) return;
    requestInFlight.current = true;
    setLoading(true);
    try {
      const result = await getMusicsByPlaylist(props.id, page, props.apiName);
      setMusics((current) => current.concat(result));
      setPage((current) => current + 1);
      setHasMore(result.length === 10);
      setCanshow(true);
    } catch (error) {
      toastError(toast, error instanceof Error ? error.message : String(error));
    } finally {
      requestInFlight.current = false;
      setLoading(false);
    }
  }, [hasMore, loading, page, props.apiName, props.id, toast]);

  useEffect(() => {
    if (!loaded || !hasMore || !sentinel.current) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) void loadNextPage();
    }, { rootMargin: '220px' });
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [loaded, hasMore, loadNextPage]);

  return (
    <AccordionItem>
      <h2>
        <AccordionButton
          onClick={async () => {
            if (loaded) return;
            setLoaded(true);
            void loadNextPage();
          }}
        >
          <Box as='span' flex='1' textAlign='left'>
            {props.name}
          </Box>
          <AccordionIcon />
        </AccordionButton>
      </h2>
      <AccordionPanel pb={4}>
        <Skeleton isLoaded={canshow}>
          {musics.length > 0 ? (
            <Stack>
              {downloadAccess.owner && props.apiName === 'NeteaseCloudMusic' && <Flex align="center" justify="space-between" gap={3}>
                <Text fontSize="sm" color="gray.600">选择已加载歌曲{chosen.length ? ` · ${chosen.length} 首` : ''}</Text>
                <Flex align="center" gap={3}>
                  <Button size="xs" variant="ghost" isDisabled={!available.length} onClick={() => setSelected(() => chosen.length === available.length ? new Set() : new Set(available.map(music => music.id)))}>
                    {chosen.length === available.length ? '取消全选' : '全选已加载'}
                  </Button>
                  {!!chosen.length && <Button size="sm" colorScheme="teal" isLoading={downloading} onClick={() => void download(chosen.map(song => song.id))}>下载所选</Button>}
                </Flex>
              </Flex>}
              <Divider />
              <List spacing={2}>
                {musics.map((m, index) => (
                  <ListItem key={`${m.id}-${index}`} onContextMenu={props.apiName === 'NeteaseCloudMusic' ? e => downloadAccess.contextMenu(e, m, () => void download([m.id])) : undefined}>
                    <Flex align="center" gap={3} minH="52px">
                      {downloadAccess.owner && props.apiName === 'NeteaseCloudMusic' && <Checkbox size="sm" isDisabled={downloadAccess.has(m)} aria-label={`选择下载 ${m.name}`} isChecked={!downloadAccess.has(m) && selected.has(m.id)} onChange={event => setSelected(current => {
                        const next = new Set(current);
                        if (event.target.checked) next.add(m.id); else next.delete(m.id);
                        return next;
                      })} />}
                      {m.coverUrl && <Image src={m.coverUrl} alt="" boxSize="44px" borderRadius="sm" objectFit="cover" />}
                      <Box flex={1} minW={0}>
                        <Text noOfLines={1} fontWeight="600" title={m.name}>{m.name}</Text>
                        <Box fontSize="xs" color="gray.500" mt={1} className="song-metadata" noOfLines={1}>
                          <ArtistLinks artists={m.artistRefs} names={m.artists} onOpen={props.onOpen} />
                          {m.album && <><span aria-hidden="true"> · </span>{usableId(m.albumId) ?
                            <button type="button" className="music-text-link" aria-label={`查看专辑 ${m.album}`} title={`查看专辑 ${m.album}`}
                              onClick={() => props.onOpen({ kind: 'album', id: m.albumId!, name: m.album! })}>{m.album}</button> : <span>{m.album}</span>}</>}
                        </Box>
                      </Box>
                      <OrderButton song={m} enqueue={id => props.enqueue(id, props.apiName)} />
                      {downloadAccess.owner && props.apiName === 'NeteaseCloudMusic' && <Button size="sm" variant="ghost" isDisabled={downloadAccess.has(m)} aria-label={`${downloadAccess.has(m) ? '已下载' : '下载'} ${m.name}`} isLoading={downloading} onClick={() => void download([m.id])}>{downloadAccess.has(m) ? '已下载' : '下载'}</Button>}
                    </Flex>
                  </ListItem>
                ))}
              </List>
              <Divider />
            </Stack>
          ) : (
            canshow && <Text>歌单为空</Text>
          )}
          <Box ref={sentinel} height="1px" />
          {loading && <Text textAlign="center" color="gray.500" py={3}>正在加载…</Text>}
          {!hasMore && musics.length > 0 && <Text textAlign="center" color="gray.500" py={2}>已加载全部歌曲</Text>}
        </Skeleton>
      </AccordionPanel>
    </AccordionItem>
  );
};
