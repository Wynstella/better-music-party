import { openSong } from './studio';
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
  IconButton,
  Tooltip,
} from '@chakra-ui/react';
import { CheckIcon, DownloadIcon } from '@chakra-ui/icons';
import { useCallback, useEffect, useRef, useState } from 'react';
import { getMusicsByPlaylist, Music } from '../api/api';
import { ArtistLinks, OrderButton, OpenCatalog, SongArtwork, usableId } from './songrows';
import { FavoriteSongButton } from './songfavorites';
import { catalogOrigin } from './catalogmotion';
import { useToast } from '@chakra-ui/react';
import { toastError } from '../utils/toast';
import { useDownloadAccess } from './downloadaccess';

// Keep measured space for pages outside the scroll window. The server returns
// ten tracks per page. A focused page stays mounted during keyboard navigation.
function TrackPage({ count, children }: { count: number; children: () => React.ReactNode }) {
  const host = useRef<HTMLDivElement>(null);
  const height = useRef(count * 60 - 8);
  const [visible, setVisible] = useState(false);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    const node = host.current!;
    const observer = new IntersectionObserver(entries => setVisible(entries[entries.length - 1].isIntersecting),
      { root: node.closest('.chakra-tabs__tab-panel'), rootMargin: '400px 0px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const mounted = visible || focused;
  useEffect(() => {
    if (!mounted) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.height) height.current = entry.contentRect.height;
    });
    observer.observe(host.current!);
    return () => observer.disconnect();
  }, [mounted]);
  return <div ref={host} onFocus={() => setFocused(true)}
    onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false); }}
    style={{ height: mounted ? undefined : height.current }}>
    {mounted && <List spacing={2}>{children()}</List>}
  </div>;
}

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
  const [failed, setFailed] = useState(false);
  const requestInFlight = useRef(false);
  const [sentinel, setSentinel] = useState<HTMLDivElement | null>(null);

  const toast = useToast();
  const downloadAccess = useDownloadAccess();
  const [multi,setMulti] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [downloading, setDownloading] = useState(false);

  const available = musics.filter(song => !downloadAccess.has(song));
  const chosen = available.filter(song => selected.has(song.id));
  const download = async (ids: string[]) => {
    if (downloading) return;
    setDownloading(true);
    try {
      const result = await downloadAccess.download(ids);
      setSelected(new Set());
      toast({ title: result.count ? `已加入下载任务 · ${result.count} 首` : '已下载或正在处理中', status: 'success', duration: 5000 });
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : '下载或整理失败', status: 'error', duration: 5000 });
    } finally { setDownloading(false); }
  };

  const loadNextPage = useCallback(async () => {
    if (requestInFlight.current || loading || !hasMore) return;
    setFailed(false);
    requestInFlight.current = true;
    setLoading(true);
    try {
      const result = await getMusicsByPlaylist(props.id, page, props.apiName);
      setMusics((current) => current.concat(result));
      setPage((current) => current + 1);
      setHasMore(result.length === 10);
      setCanshow(true);
    } catch (error) {
      setFailed(true);
      setCanshow(true);
      toastError(toast, error instanceof Error ? error.message : String(error));
    } finally {
      requestInFlight.current = false;
      setLoading(false);
    }
  }, [hasMore, loading, page, props.apiName, props.id, toast]);

  useEffect(() => {
    if (!loaded || !hasMore || failed || loading || !sentinel) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) void loadNextPage();
    }, { rootMargin: '220px' });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [loaded, hasMore, failed, loading, loadNextPage, sentinel]);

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
      <AccordionPanel pb={4} motionProps={{ unmountOnExit: true }}>
        <Skeleton isLoaded={canshow}>
          {musics.length > 0 ? (
            <Stack>
              {downloadAccess.owner && props.apiName==='NeteaseCloudMusic' && <button type="button" className="pick-many" onClick={()=>{setMulti(!multi);setSelected(new Set())}}>{multi?'完成':'多选'}</button>}
              {multi && downloadAccess.owner && props.apiName === 'NeteaseCloudMusic' && <Flex className="download-selection-bar" align="center" justify="space-between" gap={3}>
                <Text fontSize="sm" color="gray.600">选择已加载歌曲</Text>
                <Flex align="center" gap={3}>
                  <Button size="xs" variant="ghost" isDisabled={!available.length} onClick={() => setSelected(() => chosen.length === available.length ? new Set() : new Set(available.map(music => music.id)))}>
                    {chosen.length === available.length ? '取消全选' : '全选已加载'}
                  </Button>
                  {chosen.length > 0 && <Text className="download-selection-count" fontSize="xs">已选 {chosen.length} 首</Text>}{!!chosen.length && <Button size="sm" leftIcon={<DownloadIcon />} colorScheme="teal" isLoading={downloading} onClick={() => void download(chosen.map(song => song.id))}>下载所选</Button>}
                </Flex>
              </Flex>}
              <Divider />
              {Array.from({ length: Math.ceil(musics.length / 10) }, (_, group) => (
                <TrackPage key={group} count={Math.min(10, musics.length - group * 10)}>
                  {() => musics.slice(group * 10, group * 10 + 10).map((m, index) => (
                  <ListItem key={`${m.id}-${index}`} onContextMenu={props.apiName === 'NeteaseCloudMusic' ? e => downloadAccess.contextMenu(e, m, () => void download([m.id])) : undefined}>
                    <Flex align="center" gap={3} minH="52px">
                      {multi && downloadAccess.owner && props.apiName === 'NeteaseCloudMusic' && <Checkbox size="sm" isDisabled={downloadAccess.has(m)} aria-label={`选择下载 ${m.name}`} isChecked={!downloadAccess.has(m) && selected.has(m.id)} onChange={event => setSelected(current => {
                        const next = new Set(current);
                        if (event.target.checked) next.add(m.id); else next.delete(m.id);
                        return next;
                      })} />}
                      {m.coverUrl && (props.apiName === 'NeteaseCloudMusic' ? <SongArtwork music={m} onOpen={props.onOpen} /> : <Image src={m.coverUrl} alt="" boxSize="44px" borderRadius="sm" objectFit="cover" />)}
                      <Box flex={1} minW={0}>
                        <Text noOfLines={1} fontWeight="600" title={m.name}>{props.apiName==='NeteaseCloudMusic'?<button className="mp-song" onClick={e=>openSong(m.id,m,e.currentTarget)}>{m.name}</button>:m.name}</Text>
                        <Box fontSize="xs" color="gray.500" mt={1} className="song-metadata" noOfLines={1}>
                          <ArtistLinks artists={m.artistRefs} names={m.artists} onOpen={props.onOpen} />
                          {m.album && <><span aria-hidden="true"> · </span>{usableId(m.albumId) ?
                            <button type="button" className="music-text-link" aria-label={`查看专辑 ${m.album}`} title={`查看专辑 ${m.album}`}
                              onClick={e => props.onOpen({ kind: 'album', id: m.albumId!, name: m.album!, origin: catalogOrigin(e.currentTarget) })}>{m.album}</button> : <span>{m.album}</span>}</>}
                        </Box>
                      </Box>
                      <OrderButton song={m} service={props.apiName} enqueue={async id => {
                        await props.enqueue(id, props.apiName);

                      }} />
                      {downloadAccess.owner && props.apiName === 'NeteaseCloudMusic' && <Tooltip label={downloadAccess.has(m) ? '已下载' : `下载《${m.name}》`}><IconButton className={downloadAccess.has(m) ? "saved-track":"save-track"} size="sm" variant="ghost" icon={downloadAccess.has(m) ? <CheckIcon /> : <DownloadIcon />} isDisabled={downloadAccess.has(m)} aria-label={`${downloadAccess.has(m) ? '已下载' : '下载'} ${m.name}`} isLoading={downloading} onClick={() => void download([m.id])} /></Tooltip>}
                      {props.apiName === 'NeteaseCloudMusic' && <FavoriteSongButton id={m.id} name={m.name} />}
                    </Flex>
                  </ListItem>
                  ))}
                </TrackPage>
              ))}
              <Divider />
            </Stack>
          ) : (
            canshow && !failed && !loading && <Text>歌单为空</Text>
          )}
          {failed && <Button size="sm" variant="soft" onClick={() => void loadNextPage()}>重新加载歌曲</Button>}
          <Box ref={setSentinel} height="1px" />
          {loading && <Text textAlign="center" color="gray.500" py={3}>正在加载…</Text>}
          {!hasMore && musics.length > 0 && <Text textAlign="center" color="gray.500" py={2}>已加载全部歌曲</Text>}
        </Skeleton>
      </AccordionPanel>
    </AccordionItem>
  );
};
