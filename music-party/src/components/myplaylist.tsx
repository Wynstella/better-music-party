import { Box, Button, SimpleGrid, Skeleton, Stack, Text } from '@chakra-ui/react';
import { useEffect, useState } from 'react';
import * as api from '../api/api';
import { getFeaturedPlaylistItems, PlaylistCardGrid } from './featuredplaylists';
import { OpenCatalog } from './songrows';

export const MyPlaylist = ({ enabledApis, apiName, platformError, enqueue, onOpen, onLogin }: {
  enabledApis: string[];
  apiName?: string;
  platformError: boolean;
  enqueue: (id: string, apiName: string) => Promise<void>;
  onOpen: OpenCatalog;
  onLogin: () => void;
}) => {
  const [cache, setCache] = useState<Record<string, api.Playlist[]>>({});
  const [failedPlatform, setFailedPlatform] = useState('');
  const playlists = apiName ? cache[apiName] : undefined;
  const featuredItems = enabledApis.includes('NeteaseCloudMusic') ? getFeaturedPlaylistItems(true) : [];
  const isPrivateRadar = (playlist: api.Playlist) => playlist.name.replace(/\s/g, '').includes('私人雷达');

  useEffect(() => {
    if (!apiName || playlists || failedPlatform === apiName) return;
    let active = true;
    api.getMyPlaylist(apiName).then(result => {
      if (!Array.isArray(result)) throw new Error('歌单格式异常');
      if (active) setCache(current => ({ ...current, [apiName]: result }));
    }).catch(() => { if (active) setFailedPlatform(apiName); });
    return () => { active = false; };
  }, [apiName, playlists, failedPlatform]);

  const customItems = playlists?.filter(p => !isPrivateRadar(p)).map(p => ({
    id: p.id,
    name: p.name,
    subtitle: apiName === 'NeteaseCloudMusic' ? '我的网易云歌单' : `${apiName}歌单`,
    playlistType: 'custom' as const,
    apiName: apiName || '',
  })) || [];
  const showLoading = !playlists && apiName !== '' && failedPlatform !== apiName;

  return <Stack className="my-playlist-panel">
    {platformError ? <Text role="alert">平台列表加载失败，请刷新重试。</Text>
      : apiName === '' ? <Text>请在设置中绑定音乐平台。</Text>
      : apiName && failedPlatform === apiName ? <Box className="playlist-load-error" role="alert"><Text>歌单暂时没有加载出来</Text><Button mt={3} onClick={() => setFailedPlatform('')}>重新加载歌单</Button></Box>
      : <>
        <PlaylistCardGrid items={[...featuredItems, ...customItems]} onOpen={onOpen} />
        {showLoading && <SimpleGrid className="playlist-card-skeleton-grid" aria-label="正在加载歌单" columns={{ base: 2, md: 3 }} spacing={{ base: 3, md: 5 }}>
          {[0, 1, 2].map(index => <Box className="playlist-card-skeleton" key={index}><Skeleton aspectRatio={1} borderRadius="14px" /><Skeleton mt={3} h="14px" w="72%" /><Skeleton mt={2} h="11px" w="48%" /></Box>)}
        </SimpleGrid>}
        {playlists?.length === 0 && <Text className="playlist-empty-state">这个平台还没有歌单。</Text>}
      </>}
  </Stack>;
};
