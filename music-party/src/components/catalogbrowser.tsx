import { Share } from './studio';
import { ModalContent, WindowOverlay } from './windowmotion';
import { flushSync } from 'react-dom';
import { catalogOrigin,moveCover,stopCover } from './catalogmotion';
import { AddIcon, ArrowBackIcon, CheckIcon, SearchIcon } from '@chakra-ui/icons';
import { Accordion, Box, Button, Flex, Heading, Image, Input, InputGroup, InputLeftElement, Modal, ModalBody, ModalCloseButton, ModalHeader, SimpleGrid, Skeleton, Stack, TabPanel, TabPanels, Tabs, Text, useToast } from '@chakra-ui/react';
import { RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { AlbumDetail, AlbumSummary, ArtistDetail, getAlbumSubscription, getMusicsByPlaylist, getNeteaseAlbum, getNeteaseArtist, getNeteaseArtistAlbums, getNeteaseDailyRecommendations, getNeteasePrivateRadar, Music, NeteaseLoginRequiredError, SearchSong, subscribeAlbum } from '../api/api';
import { QueueOrderError } from '../api/musichub';
import { ArtistLinks, CatalogTarget, OpenCatalog, SongRows } from './songrows';
import { ArtistFollow } from './artistfollow';
import { HistoryPlaylist } from './historyplaylist';
import { MovingTabList } from './movingtablist';

function Failure({ message, retry }: { message: string; retry: () => void }) {
  return <Box className="catalog-inline-error" role="alert" textAlign="center" p={6}><Text color="red.500" fontSize="sm">{message}</Text><Button mt={3} size="sm" variant="soft" onClick={retry}>重试</Button></Box>;
}
function Loading() { return <Stack py={5} spacing={4}>{[0, 1, 2].map(n => <Skeleton key={n} height="64px" borderRadius="14px" />)}</Stack>; }
function Description({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  if (!text) return null;
  return <Box className="sleeve-notes" mt={4}><Text fontSize="sm" color="gray.600" lineHeight={1.8} noOfLines={expanded || text.length<=55 ? undefined : 3} whiteSpace="pre-line" overflowWrap="anywhere">{text}</Text>
    {text.length > 55 && <Button size="xs" variant="link" colorScheme="teal" mt={2} onClick={() => setExpanded(value => !value)}>{expanded ? '收起简介' : '展开简介'}</Button>}</Box>;
}
const date = (time: number) => time > 0 ? new Date(time).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }) : '发行时间未知';
const toSearchSong = (music: Music): SearchSong => ({ ...music, album: music.album ?? '', duration: music.durationMs ?? 0 });

function SongSection({ songs, albumArtists, label, enqueue, onOpen, showFavorites }: {
  songs: SearchSong[]; albumArtists?:string; label: string; enqueue: (id: string) => Promise<void>; onOpen: OpenCatalog; showFavorites?: boolean;
}) {
  const [filter, setFilter] = useState('');
  const matches = songs.filter(song => `${song.name} ${song.artists.join(' ')} ${song.album}`.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()));
  return <Box className="track-section">
    <Flex align="center" justify="space-between" gap={3} mb={3} wrap="wrap">
      <Text fontSize="xs" color="gray.500">{filter ? `找到 ${matches.length} 首` : `${label} · ${songs.length} 首`}</Text>
      {(label!=='专辑歌曲'||songs.length>5)&&<InputGroup size="sm" w={{ base: 'full', sm: '240px' }}><InputLeftElement pointerEvents="none"><SearchIcon color="gray.400" /></InputLeftElement>
        <Input aria-label={`筛选${label}`} placeholder="在这些歌曲中查找" value={filter} onChange={event => setFilter(event.target.value)} bg="var(--surface-muted)" borderColor="transparent" maxLength={100} /></InputGroup>}
    </Flex>
    <SongRows albumArtists={albumArtists} trackOrder={label === "专辑歌曲" ? songs : undefined} songs={matches} enqueue={enqueue} onOpen={onOpen} showFavorites={showFavorites} />
    {!matches.length && <Text className="empty-state" py={10}>{filter ? '没有匹配的歌曲，试试其他关键词' : '网易云暂未收录可展示的歌曲'}</Text>}
  </Box>;
}

function Albums({ artistId, scrollRoot, active, onOpen }: { artistId: string; scrollRoot: RefObject<HTMLDivElement>; active: boolean; onOpen: OpenCatalog }) {
  const [albums, setAlbums] = useState<AlbumSummary[]>([]);
  const [more, setMore] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const sentinel = useRef<HTMLDivElement>(null);
  const offset = useRef(0);
  const busy = useRef(false);
  const request = useRef<AbortController>();
  const load = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    const controller = new AbortController(); request.current = controller;
    setLoading(true); setError('');
    try {
      const result = await getNeteaseArtistAlbums(artistId, offset.current, controller.signal);
      if (controller.signal.aborted) return;
      offset.current += result.albums.length;
      setAlbums(current => {
        const ids = new Set(current.map(album => album.id));
        return [...current, ...result.albums.filter(album => !ids.has(album.id))].sort((a, b) => b.publishedAt - a.publishedAt);
      });
      setMore(result.hasMore && result.albums.length > 0);
    } catch (e) { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : '专辑加载失败。'); }
    finally { if (request.current === controller) { busy.current = false; setLoading(false); } }
  }, [artistId]);
  useEffect(() => { void load(); return () => { request.current?.abort(); busy.current = false; }; }, [load]);
  useEffect(() => {
    if (!active || !more || loading || error || !sentinel.current) return;
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) void load(); }, { root: scrollRoot.current, rootMargin: '100px' });
    observer.observe(sentinel.current); return () => observer.disconnect();
  }, [active, more, loading, error, load, scrollRoot]);
  return <Box aria-label="最近专辑列表" aria-busy={loading}>
    <Text fontSize="xs" color="gray.500" mb={4}>按发行时间从新到旧 · 下滑发现更多</Text>
    <SimpleGrid columns={{ base: 2, md: 3 }} spacing={{ base: 3, md: 5 }}>
      {albums.map(album => <button type="button" className="catalog-album" key={album.id} aria-label={`查看专辑 ${album.name}`} onClick={e => onOpen({ kind: 'album', id: album.id, name: album.name, origin: catalogOrigin(e.currentTarget, album.coverUrl) })}>
        <Box aspectRatio={1} overflow="hidden" borderRadius="14px" bg="var(--accent-soft)"><Image w="full" h="full" src={album.coverUrl || undefined} objectFit="cover" alt="" loading="lazy" fallback={<Box className="cover-placeholder" h="full" />} /></Box>
        <Text mt={3} fontWeight="600" fontSize="sm" noOfLines={2} title={album.name}>{album.name}</Text>
        <Text fontSize="xs" color="gray.500" mt={1}>{date(album.publishedAt)}</Text><Text fontSize="xs" color="gray.500" mt={1}>{album.type} · {album.songCount} 首</Text>
      </button>)}
    </SimpleGrid>
    {loading && <Loading />}
    {error && <Failure message={error} retry={() => void load()} />}
    {!loading && !error && !albums.length && <Text className="empty-state" py={10}>暂无专辑</Text>}
    <Box ref={sentinel} h="1px" />
    {more && !loading && !error && <Button w="full" mt={4} size="sm" variant="ghost" onClick={() => void load()}>加载更多专辑</Button>}
    {!more && albums.length > 0 && <Text fontSize="xs" color="gray.500" textAlign="center" py={6}>已看完全部专辑</Text>}
  </Box>;
}

function AlbumActions({ albumId, albumName, songs, enqueue, authenticated, onLogin }: {
  albumId: string; albumName: string; songs: SearchSong[]; enqueue: (id: string) => Promise<void>; authenticated: boolean; onLogin: () => void;
}) {
  const [subscribed, setSubscribed] = useState(false);
  const [subChecking, setSubChecking] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [batch, setBatch] = useState<{ mode: 'all' | 'shuffle'; done: number; total: number } | null>(null);
  const batchBusy = useRef(false);
  const subBusy = useRef(false);
  const unmounted = useRef(false);
  const session = useRef(0);
  const toast = useToast();

  useEffect(() => {
    unmounted.current = false;
    return () => { unmounted.current = true; };
  }, []);
  useEffect(() => {
    const current = ++session.current;
    if (!authenticated) {
      setSubscribed(false);
      setSubChecking(false);
      return;
    }
    const controller = new AbortController();
    setSubChecking(true);
    void getAlbumSubscription(albumId, controller.signal)
      .then(result => {
        if (!controller.signal.aborted && session.current === current) setSubscribed(result);
      })
      .catch(() => undefined)
      .finally(() => {
        if (!controller.signal.aborted && session.current === current) setSubChecking(false);
      });
    return () => { controller.abort(); session.current++; };
  }, [albumId, authenticated]);

  const enqueueBatch = async (mode: 'all' | 'shuffle') => {
    if (!songs.length || batchBusy.current) return;
    const queue = [...songs];
    if (mode === 'shuffle') {
      for (let i = queue.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [queue[i], queue[j]] = [queue[j], queue[i]];
      }
    }
    batchBusy.current = true;
    setBatch({ mode, done: 0, total: queue.length });
    let done = 0;
    try {
      for (const song of queue) {
        await enqueue(song.id);
        done += 1;
        if (!unmounted.current) setBatch({ mode, done, total: queue.length });
      }
      if (!unmounted.current) {
        toast({ title: `已${mode === 'shuffle' ? '随机' : '全部'}点歌 ${done} 首`, status: 'success', duration: 3000 });
      }
    } catch (error) {
      if (!unmounted.current) {
        const reason = error instanceof QueueOrderError
          ? error.message
          : error instanceof Error && error.message
            ? error.message
            : '请检查连接后重试';
        toast({
          title: done > 0 ? `点歌已停止：已成功 ${done}/${queue.length} 首` : `点歌失败：已成功 0/${queue.length} 首`,
          description: reason,
          status: 'error',
          duration: 4000,
        });
      }
    } finally {
      batchBusy.current = false;
      if (!unmounted.current) setBatch(null);
    }
  };

  const subscribe = async () => {
    if (!authenticated) { onLogin(); return; }
    if (subscribed || subChecking || subBusy.current) return;
    const current = session.current;
    subBusy.current = true;
    setSubmitting(true);
    try {
      await subscribeAlbum(albumId);
      if (!unmounted.current && session.current === current) {
        setSubscribed(true);
        toast({ title: `已收藏专辑《${albumName}》`, status: 'success', duration: 2500 });
      }
    } catch (error) {
      if (!unmounted.current && session.current === current) {
        if (error instanceof NeteaseLoginRequiredError) onLogin();
        toast({ title: error instanceof Error && error.message ? error.message : '收藏专辑失败，请重试', status: 'error', duration: 3000 });
      }
    } finally {
      subBusy.current = false;
      if (!unmounted.current) setSubmitting(false);
    }
  };

  const busy = batch !== null;
  return <Flex className="album-actions" gap={2} align="center" wrap="wrap" mt={3}>
    {songs.length>1 && <><Button size="sm" variant="soft" colorScheme="teal" leftIcon={<AddIcon boxSize={3} />}
      isDisabled={!songs.length || busy} isLoading={batch?.mode === 'all'}
      loadingText={batch ? `点歌中 ${batch.done}/${batch.total}` : undefined}
      onClick={() => void enqueueBatch('all')}>全部点歌</Button>
    <Button size="sm" variant="soft" colorScheme="teal"
      isDisabled={!songs.length || busy} isLoading={batch?.mode === 'shuffle'}
      loadingText={batch ? `随机点歌 ${batch.done}/${batch.total}` : undefined}
      onClick={() => void enqueueBatch('shuffle')}>随机点歌</Button></>}
    <Button size="sm" variant={subscribed ? 'ghost' : 'outline'} colorScheme="teal"
      leftIcon={subscribed ? <CheckIcon boxSize={3} /> : <AddIcon boxSize={3} />}
      isDisabled={subscribed || subChecking} isLoading={submitting} aria-pressed={subscribed}
      _disabled={subscribed ? { opacity: 1, cursor: 'default' } : undefined}
      onClick={() => void subscribe()}>{subscribed ? '已收藏专辑' : '收藏专辑'}</Button>
  </Flex>;
}

function MoreRecords({album,onOpen,enqueue}:{album:AlbumDetail;onOpen:OpenCatalog;enqueue:(id:string)=>Promise<void>}){
  const [records,setRecords]=useState<AlbumSummary[]>([]);
  const [similar,setSimilar]=useState<SearchSong[]>([]);
  const artist=album.album.artistRefs?.[0];
  const seed=album.songs[0];
  useEffect(()=>{
    const request=new AbortController();
    const signal=request.signal;
    if(artist?.id) void getNeteaseArtistAlbums(artist.id,0,signal).then(result=>{
      if(!signal.aborted)setRecords(result.albums.filter(x=>x.id!==album.album.id).slice(0,3));
    }).catch(()=>{});
    if(seed && album.songs.length<=3)void fetch('/api/studio/song/'+encodeURIComponent(seed.id),{signal})
      .then(r=>r.ok?r.json():null).then(data=>{
        if(!signal.aborted && Array.isArray(data?.similar))setSimilar(data.similar.filter((s:SearchSong)=>s.albumId!==album.album.id&&!album.songs.some(x=>x.id===s.id)).slice(0,4).map((s:SearchSong)=>({...s,duration:s.duration||s.durationMs||0})));
      }).catch(()=>{});
    return ()=>request.abort();
  },[album,artist?.id,seed]);
  return <div className="related-records">
    {!!records.length && <><h3>{artist?.name} 的其他专辑</h3><div className="related-grid">{records.map(r=>
      <button type="button" key={r.id} title={r.name} onClick={e=>onOpen({kind:'album',id:r.id,name:r.name,origin:catalogOrigin(e.currentTarget,r.coverUrl)})}>
        <Image src={r.coverUrl} alt="" fallback={<span>♫</span>}/><strong>{r.name}</strong><small>{date(r.publishedAt)}</small>
      </button>)}</div></>}
    {!!similar.length && <><h3>相似歌曲</h3><SongRows songs={similar} enqueue={enqueue} onOpen={onOpen} showFavorites/></>}
  </div>;
}

function CatalogPage({ target, active, enqueue, onOpen, authenticated, onLogin }: {

  target: CatalogTarget; active: boolean; enqueue: (id: string, apiName?: string) => Promise<void>; onOpen: OpenCatalog; authenticated: boolean; onLogin: () => void;
}) {
  const [artist, setArtist] = useState<ArtistDetail>();
  const [album, setAlbum] = useState<AlbumDetail>();
  const [playlistSongs, setPlaylistSongs] = useState<SearchSong[]>([]);
  const [playlistPage, setPlaylistPage] = useState(1);
  const [playlistMore, setPlaylistMore] = useState(false);
  const [playlistLoadingMore, setPlaylistLoadingMore] = useState(false);
  const [playlistLoadError, setPlaylistLoadError] = useState('');
  const playlistLoadLock = useRef(false);
  const playlistSentinel = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [tab, setTab] = useState(0);
  const scrollRoot = useRef<HTMLDivElement>(null);
  const playlistApi = target.apiName ?? 'NeteaseCloudMusic';
  const isCustomPlaylist = target.kind === 'playlist' && target.playlistType === 'custom';
  const enqueueForTarget = (id: string) => enqueue(id, target.kind === 'playlist' ? target.apiName : undefined);
  useEffect(() => {
    const controller = new AbortController(); setLoading(true); setError('');
    setPlaylistSongs([]); setPlaylistPage(1); setPlaylistMore(false); setPlaylistLoadError('');
    const fetchDetail = async () => {
      try {
        if (target.kind === 'artist') { const result = await getNeteaseArtist(target.id, controller.signal); if (!controller.signal.aborted) setArtist(result); }
        else if (target.kind === 'album') { const result = await getNeteaseAlbum(target.id, controller.signal); if (!controller.signal.aborted) setAlbum(result); }
        else if (target.playlistType === 'daily' || target.playlistType === 'radar') {
          const result = target.playlistType === 'daily'
            ? (await getNeteaseDailyRecommendations(controller.signal)).songs
            : (await getNeteasePrivateRadar(controller.signal)).songs;
          if (!controller.signal.aborted) setPlaylistSongs(result);
        } else {
          const result = await getMusicsByPlaylist(target.id, 1, playlistApi, controller.signal);
          if (!controller.signal.aborted) {
            setPlaylistSongs(result.map(toSearchSong));
            setPlaylistPage(2);
            setPlaylistMore(result.length === 10);
          }
        }
      } catch (e) { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : '信息加载失败。'); }
      finally { if (!controller.signal.aborted) setLoading(false); }
    };
    void fetchDetail(); return () => controller.abort();
  }, [playlistApi, target.id, target.kind, target.playlistType, attempt]);
  const loadMorePlaylist = useCallback(async () => {
    if (!isCustomPlaylist || !playlistMore || playlistLoadingMore || playlistLoadLock.current) return;
    playlistLoadLock.current = true;
    setPlaylistLoadingMore(true); setPlaylistLoadError('');
    try {
      const result = await getMusicsByPlaylist(target.id, playlistPage, playlistApi);
      setPlaylistSongs(current => {
        const existing = new Set(current.map(song => song.id));
        return [...current, ...result.filter(song => !existing.has(song.id)).map(toSearchSong)];
      });
      setPlaylistPage(current => current + 1);
      setPlaylistMore(result.length === 10);
    } catch (e) {
      setPlaylistLoadError(e instanceof Error ? e.message : '更多歌曲加载失败。');
    } finally { playlistLoadLock.current = false; setPlaylistLoadingMore(false); }
  }, [isCustomPlaylist, playlistApi, playlistLoadingMore, playlistMore, playlistPage, target.id]);
  useEffect(() => {
    if (!isCustomPlaylist || !playlistMore || playlistLoadError || playlistLoadingMore) return;
    const sentinel = playlistSentinel.current;
    const root = scrollRoot.current;
    if (!sentinel || !root || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) void loadMorePlaylist();
    }, { root, rootMargin: '420px 0px' });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [isCustomPlaylist, loadMorePlaylist, playlistLoadError, playlistLoadingMore, playlistMore]);
  const detail = artist ?? album?.album;
  const preview=target.origin?.image;
  return <Box ref={scrollRoot} hidden={!active} flex="1" minH={0} minW={0} overflowY="auto" data-kind={target.kind} className="soft-scroll catalog-page" p={{ base: 4, md: 7 }}>
    {(detail || target.name) && <>
      <Box className="sleeve-tone" aria-hidden="true" style={{backgroundImage: 'url(' + JSON.stringify(detail?.coverUrl || target.origin?.image || '') + ')'}} />
      <Flex className="catalog-hero" gap={{ base: 4, md: 6 }} align="center">
        <div className="sleeve"><Box className="catalog-hero-art" boxSize={{ base: '90px', md: '152px' }} flexShrink={0} borderRadius={target.kind === 'artist' ? '50%' : '18px'} overflow="hidden" boxShadow="0 10px 26px #244d4720">
          {preview && (!detail || detail.coverUrl) && <div className="cover-underlay" style={{backgroundImage:'url('+JSON.stringify(preview)+')'}}/>}
          <Image className="cover-in" src={detail?.coverUrl || (!detail && target.kind !== 'artist' ? preview : undefined)} alt="" w="full" h="full" objectFit="cover"
            fallback={<Box className="cover-loading" h="full" opacity={preview?.length ? .45 : 1} />} />
        </Box></div>
        <Box minW={0}>

          <Heading as="h2" fontSize={{ base: '22px', md: '32px' }} mt={2} overflowWrap="anywhere">{detail?.name ?? target.name}</Heading>
          {target.kind === 'playlist' ? <Text fontSize="xs" color="gray.500" mt={3}>
            {target.playlistType === 'daily' ? '每日更新' : target.playlistType === 'radar' ? '根据你的听歌偏好' : '我的歌单'}{playlistSongs.length ? ` · ${playlistSongs.length} 首歌曲` : ''}
          </Text> : artist ? <Flex gap={3} align="center" wrap="wrap" mt={3}>
            <Text fontSize="xs" color="gray.500">{artist.songCount} 首歌曲 · {artist.albumCount} 张专辑</Text>
            <ArtistFollow id={artist.id} name={artist.name} authenticated={authenticated} onLogin={onLogin} />
          </Flex> : album && <>
            <Box fontSize="sm" color="teal.700" mt={2}><ArtistLinks artists={album.album.artistRefs} onOpen={onOpen} /></Box>
            <Text fontSize="xs" color="gray.500" mt={2}>{date(album.album.publishedAt)} · {album.songs.length} 首歌曲</Text>
            <AlbumActions albumId={album.album.id} albumName={album.album.name} songs={album.songs} enqueue={enqueue} authenticated={authenticated} onLogin={onLogin} />
          </>}
          <Description text={artist?.description || album?.description || ''} />
        </Box>
      </Flex>
    </>}
    {loading ? <Loading /> : error ? <Failure message={error} retry={() => setAttempt(value => value + 1)} /> : target.kind === 'playlist' ? <Box mt={6}>
      <SongSection songs={playlistSongs} label={target.playlistType === 'daily' ? '今日推荐' : target.playlistType === 'radar' ? '私人雷达' : '歌单歌曲'} enqueue={enqueueForTarget} onOpen={onOpen} showFavorites />
      {isCustomPlaylist && playlistLoadError && <Failure message={playlistLoadError} retry={() => void loadMorePlaylist()} />}
      {isCustomPlaylist && playlistMore && !playlistLoadError && <Box ref={playlistSentinel} role="status" aria-live="polite" textAlign="center" py={4}>
        <Text fontSize="xs" color="gray.500">{playlistLoadingMore ? '正在自动加载更多歌曲…' : '下滑后自动加载更多歌曲'}</Text>
      </Box>}
      {isCustomPlaylist && !playlistMore && playlistSongs.length > 0 && <Text fontSize="xs" color="gray.500" textAlign="center" py={5}>已加载全部歌曲</Text>}
      {target.playlistType === 'daily' && <Accordion allowToggle mt={5}><HistoryPlaylist enqueue={id => enqueue(id, 'NeteaseCloudMusic')} onOpen={onOpen} onLogin={onLogin} /></Accordion>}
    </Box> : detail && <>

      {artist ? <Tabs index={tab} onChange={setTab} colorScheme="teal" variant="soft-rounded" isLazy lazyBehavior="keepMounted" mt={6}>
        <MovingTabList underline labels={['热门歌曲', '最近专辑']} />
        <TabPanels><TabPanel p={0}><SongSection songs={artist.songs} label="热门歌曲" enqueue={enqueue} onOpen={onOpen} showFavorites /></TabPanel>
          <TabPanel p={0}><Albums artistId={artist.id} scrollRoot={scrollRoot} active={active && tab === 1} onOpen={onOpen} /></TabPanel></TabPanels>
      </Tabs> : album && <Box mt={6}><SongSection albumArtists={album.album.artistRefs?.map(a=>a.name).join()} songs={album.songs} label="专辑歌曲" enqueue={enqueue} onOpen={onOpen} showFavorites /></Box>}

      {album && album.songs.length<=8 && <MoreRecords album={album} enqueue={enqueue} onOpen={onOpen}/>}

    </>}
  </Box>;
}

export function CatalogBrowser({ target, onClose, enqueue, authenticated, onLogin }: {
  target?: CatalogTarget; onClose: () => void; enqueue: (id: string, apiName?: string) => Promise<void>; authenticated: boolean; onLogin: () => void;
}) {
  const [history, setHistory] = useState<CatalogTarget[]>([]);
  const [direction, setDirection] = useState<'forward' | 'back' | 'art'>();

  const body = useRef<HTMLDivElement>(null);

  const pages = target && history[0] !== target ? [target] : history;
  const mountedFrom = Math.max(0, pages.length - 3);
  useEffect(() => {
    if (target) { setDirection(undefined); setHistory([target]); }
  }, [target]);
  const current = pages[pages.length - 1];
  const open: OpenCatalog = next => {
    if (current?.id === next.id && current.kind === next.kind) return;
    const shared=(next.kind==='album' || next.kind==='playlist') && next.origin?.source instanceof HTMLImageElement;
    flushSync(()=>{setDirection(shared?'art':'forward');setHistory(items=>[...items,next])});
    if(shared) moveCover(next.origin,body.current?.querySelector<HTMLElement>('.catalog-page:not([hidden]) .catalog-hero-art')??null);
    else stopCover();
  };
  const back = () => {
    const origin = current?.origin;

    const shared=(current.kind==='album' || current.kind==='playlist') && origin?.source instanceof HTMLImageElement;
    if(shared)moveCover(origin,body.current?.querySelector<HTMLElement>('.catalog-page:not([hidden]) .catalog-hero-art')??null,true);
    else stopCover();
    flushSync(() => { setDirection(shared?'art':'back'); setHistory(items => items.slice(0, -1)); });
    origin?.trigger.focus({ preventScroll: true });
  };
  const trigger = (target ?? pages[0])?.origin?.rect;
  return <Modal isOpen={Boolean(target)} onClose={history.length>1 ? back : onClose} onCloseComplete={() => setHistory([])} size="4xl" scrollBehavior="inside" isCentered>
    <WindowOverlay backdropFilter="blur(7px)" bg="blackAlpha.400" />
    <ModalContent data-surface="catalog" data-catalog-kind={current?.kind} coverOrigin={pages.length===1 && (pages[0]?.kind==='album' || pages[0]?.kind==='playlist')?pages[0].origin:undefined} origin={trigger} className="catalog-modal record-window" mx={{ base: 2, md: 6 }} my={4} h="min(88dvh, 920px)" maxH="calc(100dvh - 32px)" borderRadius="24px" overflow="hidden">
      <ModalHeader flexShrink={0} borderBottom="1px solid var(--line)" py={4} pr={14}>
        <Flex align="center" gap={3} minW={0}>
          {history.length > 1 && <Button leftIcon={<ArrowBackIcon />} size="sm" variant="ghost" onClick={back} aria-label="返回上一页">返回</Button>}
          <Box minW={0}><Text fontSize="sm" mt={1} noOfLines={1}>{current?.kind === 'album' ? '专辑详情' : current?.kind === 'playlist' ? '歌单详情' : '歌手详情'}{history.length > 1 ? ` / ${history[history.length - 2].name}` : ''}</Text></Box>
        </Flex>
        {current && current.kind !== 'playlist' && <Box ml="auto" flexShrink={0}><Share kind={current.kind} id={current.id} name={current.name}/></Box>}
      </ModalHeader>
      <Button className="chakra-modal__close-btn" variant="ghost" position="absolute" top={4} right={4} minW="32px" w="32px" h="32px" p={0} fontSize="22px" aria-label="关闭音乐详情" onClick={onClose}>×</Button>
      {/* Each history page owns its scroll position within the bounded modal body. */}
      <ModalBody ref={body} data-catalog-navigation={direction} p={0} display="flex" flexDirection="column" flex="1" minH={0} overflow="hidden">
        {pages.slice(mountedFrom).map((entry, offset) => {
          const index = mountedFrom + offset;
          return <CatalogPage key={`${index}-${entry.kind}-${entry.id}`} target={entry} active={index === pages.length - 1} enqueue={enqueue} onOpen={open} authenticated={authenticated} onLogin={onLogin} />;
        })}
      </ModalBody>
      <Text className="page-footnote" textAlign="center" py={2} flexShrink={0}>音乐信息来自网易云音乐</Text>
    </ModalContent>
  </Modal>;
}
