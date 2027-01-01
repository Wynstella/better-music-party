import { Button, Skeleton, Stack, Text } from '@chakra-ui/react';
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

  return <Stack>
    {platformError ? <Text role="alert">平台列表加载失败，请刷新重试。</Text>
      : apiName === '' ? <Text>请在设置中绑定音乐平台。</Text>
      : apiName && failedPlatform === apiName ? <Button onClick={() => setFailedPlatform('')}>重新加载歌单</Button>
      : <>
        <PlaylistCardGrid items={[...featuredItems, ...customItems]} onOpen={onOpen} />
        {showLoading && <Stack aria-label="正在加载歌单"><Skeleton height="20px" /><Skeleton height="20px" /></Stack>}
        {playlists?.length === 0 && <Text>这个平台还没有歌单。</Text>}
      </>}
  </Stack>;
};
