import { Box, Image, SimpleGrid, Text } from '@chakra-ui/react';
import { MouseEvent, useEffect, useMemo, useRef, useState } from 'react';
import { getMusicsByPlaylist, getNeteaseDailyRecommendations, getNeteasePrivateRadar, Music } from '../api/api';
import { catalogOrigin } from './catalogmotion';
import { CatalogTarget, OpenCatalog } from './songrows';

export type PlaylistCardItem = {
  id: string;
  name: string;
  subtitle: string;
  playlistType: NonNullable<CatalogTarget['playlistType']>;
  apiName: string;
};

type PreviewSong = Pick<Music, 'coverUrl'>;
type CoverLayout = 'stack' | 'grid' | 'fan' | 'ribbon';

function coverLayoutFor(id: string): CoverLayout {
  let hash = 0;
  for (let index = 0; index < id.length; index += 1) hash = (hash * 31 + id.charCodeAt(index)) | 0;
  return (['stack', 'grid', 'fan', 'ribbon'] as const)[Math.abs(hash) % 4];
}

function Frame({ cover, index, layout }: { cover: string; index: number; layout: CoverLayout }) {
  const stackLeft = ['4%', '36%', '4%', '36%'];
  const stackTop = ['4%', '4%', '34%', '34%'];
  const stackRotate = [-8, 7, 6, -5];
  const gridLeft = ['-2%', '50%', '-2%', '50%'];
  const gridTop = ['-2%', '-2%', '50%', '50%'];
  const gridRotate = [-4, 5, 4, -3];
  const fanLeft = ['-4%', '16%', '36%', '56%'];
  const fanTop = ['11%', '5%', '9%', '14%'];
  const fanRotate = [-12, -4, 5, 12];
  const ribbonLeft = ['-10%', '18%', '46%', '74%'];
  const ribbonRotate = [-7, -2, 3, 7];
  const isGrid = layout === 'grid';
  const isFan = layout === 'fan';
  const isRibbon = layout === 'ribbon';
  return <Image
    src={cover}
    alt=""
    objectFit="cover"
    position="absolute"
    width={isRibbon ? '40%' : isGrid ? '52%' : isFan ? '67%' : '62%'}
    height={isRibbon ? '88%' : isGrid ? '52%' : isFan ? '78%' : '62%'}
    left={isRibbon ? ribbonLeft[index] : isGrid ? gridLeft[index] : isFan ? fanLeft[index] : stackLeft[index]}
    top={isRibbon ? '6%' : isGrid ? gridTop[index] : isFan ? fanTop[index] : stackTop[index]}
    zIndex={index + 1}
    borderRadius={isRibbon ? '8px' : '10px'}
    border={isRibbon ? '2px solid rgba(255,255,255,.72)' : '3px solid rgba(255,255,255,.72)'}
    boxShadow="0 8px 18px rgba(25,48,46,.22)"
    transform={`rotate(${isRibbon ? ribbonRotate[index] : isGrid ? gridRotate[index] : isFan ? fanRotate[index] : stackRotate[index]}deg)`}
    loading="lazy"
  />;
}

function PlaylistCover({ songs, name, playlistId }: { songs: PreviewSong[]; name: string; playlistId: string }) {
  const covers = useMemo(() => Array.from(new Set(songs.map(song => song.coverUrl).filter(Boolean))).slice(0, 4) as string[], [songs]);
  const layout = useMemo(() => coverLayoutFor(playlistId), [playlistId]);
  if (!covers.length) {
    return <Box className="cover-placeholder featured-playlist-cover" h="full" fontSize="34px">♫</Box>;
  }
  if (covers.length === 1) {
    return <Image className="featured-playlist-cover" w="full" h="full" src={covers[0]} alt={`${name}封面`} objectFit="cover" loading="lazy" />;
  }
  const visibleCovers = layout === 'fan' ? covers.slice(0, 3) : covers;
  return <Box className={`featured-playlist-cover featured-playlist-collage collage-${layout}`} position="relative" h="full" overflow="hidden" aria-label={`${name}歌曲封面拼贴`}>
    <Image position="absolute" inset="-8%" w="116%" h="116%" src={covers[0]} alt="" objectFit="cover" filter="blur(14px)" opacity={0.34} aria-hidden="true" />
    {visibleCovers.map((cover, index) => <Frame key={`${cover}-${index}`} cover={cover} index={index} layout={layout} />)}
  </Box>;
}

function loadPreview(item: PlaylistCardItem, signal: AbortSignal) {
  if (item.playlistType === 'daily') return getNeteaseDailyRecommendations(signal).then(result => Array.isArray(result.songs) ? result.songs : []);
  if (item.playlistType === 'radar') return getNeteasePrivateRadar(signal).then(result => Array.isArray(result.songs) ? result.songs : []);
  return getMusicsByPlaylist(item.id, 1, item.apiName, signal).then(result => Array.isArray(result) ? result : []);
}

function PlaylistCard({ item, onOpen }: { item: PlaylistCardItem; onOpen: OpenCatalog }) {
  const cardRef = useRef<HTMLButtonElement>(null);
  const [songs, setSongs] = useState<PreviewSong[]>([]);
  const [visible, setVisible] = useState(item.playlistType !== 'custom');
  const [loading, setLoading] = useState(item.playlistType !== 'custom');

  useEffect(() => {
    if (item.playlistType !== 'custom') {
      setVisible(true);
      return;
    }
    setVisible(false);
    const card = cardRef.current;
    if (!card || typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      setVisible(true);
      observer.disconnect();
    }, { rootMargin: '240px' });
    observer.observe(card);
    return () => observer.disconnect();
  }, [item.apiName, item.id, item.playlistType]);

  useEffect(() => {
    if (!visible) {
      setSongs([]);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    let active = true;
    setSongs([]);
    setLoading(true);
    void loadPreview(item, controller.signal).then(result => {
      if (active) setSongs(result);
    }).catch(() => {
      if (active && !controller.signal.aborted) setSongs([]);
    }).finally(() => {
      if (active && !controller.signal.aborted) setLoading(false);
    });
    return () => { active = false; controller.abort(); };
  }, [item.apiName, item.id, item.playlistType, visible]);

  const open = (event: MouseEvent<HTMLButtonElement>) => {
    const target: CatalogTarget = {
      kind: 'playlist',
      id: item.id,
      name: item.name,
      playlistType: item.playlistType,
      apiName: item.apiName,
      origin: catalogOrigin(event.currentTarget, songs[0]?.coverUrl),
    };
    onOpen(target);
  };

  const count = item.playlistType === 'custom' && !visible
    ? '滚动到这里读取封面'
    : item.playlistType === 'custom'
      ? '点击查看歌曲'
    : loading ? '正在读取封面…' : songs.length ? `${songs.length} 首歌曲` : '打开后读取歌曲';

  return <button ref={cardRef} type="button" className="catalog-album featured-playlist-card" data-playlist-type={item.playlistType} data-cover-loading={loading || undefined} aria-label={`打开歌单 ${item.name}`} onClick={open}>
    <Box aspectRatio={1} overflow="hidden" borderRadius="14px" bg="var(--accent-soft)">
      <PlaylistCover songs={songs} name={item.name} playlistId={item.id} />
    </Box>
    <Text mt={3} fontWeight="600" fontSize="sm" noOfLines={2} title={item.name}>{item.name}</Text>
    <Text fontSize="xs" color="gray.500" mt={1} noOfLines={1}>{item.subtitle}</Text>
    <Text fontSize="xs" color="gray.500" mt={1}>{count}</Text>
  </button>;
}

export function PlaylistCardGrid({ items, onOpen }: { items: PlaylistCardItem[]; onOpen: OpenCatalog }) {
  return <SimpleGrid className="featured-playlist-grid" aria-label="我的歌单卡片" columns={{ base: 2, md: 3 }} spacing={{ base: 3, md: 5 }}>
    {items.map(item => <PlaylistCard key={`${item.apiName}-${item.playlistType}-${item.id}`} item={item} onOpen={onOpen} />)}
  </SimpleGrid>;
}

export function getFeaturedPlaylistItems(hasRadar: boolean): PlaylistCardItem[] {
  return [
    { id: 'daily', name: '今日日推', subtitle: '每日为你精选', playlistType: 'daily', apiName: 'NeteaseCloudMusic' },
    ...(hasRadar ? [{ id: 'radar', name: '私人雷达', subtitle: '根据你的听歌偏好', playlistType: 'radar' as const, apiName: 'NeteaseCloudMusic' }] : []),
  ];
}

export function FeaturedPlaylists({ hasRadar, onOpen }: { hasRadar: boolean; onOpen: OpenCatalog }) {
  return <PlaylistCardGrid items={getFeaturedPlaylistItems(hasRadar)} onOpen={onOpen} />;
}
