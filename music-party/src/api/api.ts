let pendingProfile: Promise<User> | undefined;

export function getProfile(): Promise<User> {
  if (pendingProfile) return pendingProfile;
  const request = async () => {
    const response = await fetch('/api/profile', { cache: 'no-store' });
    if (!response.ok) throw new Error('访客信息加载失败');
    return await response.json() as User;
  };
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  pendingProfile = Promise.resolve(locks ? locks.request('musicparty-profile', request) : request())
    .finally(() => { pendingProfile = undefined; });
  return pendingProfile;
}

export async function getMusicApis(): Promise<string[]> {
  const resp = await fetch("/api/musicservices");
  const j = await resp.json();
  return j;
}

export const MAX_LOCAL_TRACK_MB = 300;
export async function enqueueLocalTrack(file: File, lyricFile?: File) {
  if (!file.size || file.size > MAX_LOCAL_TRACK_MB * 1024 * 1024)
    throw new Error(`单首音频须大于 0 且不超过 ${MAX_LOCAL_TRACK_MB} MB。`);
  const headers: Record<string, string> = { 'X-Track-Filename': encodeURIComponent(file.name) };
  let body: BodyInit = file;
  if (lyricFile) {
    if (!lyricFile.size || lyricFile.size > 128 * 1024) throw new Error('歌词文件须大于 0 且不超过 128 KB。');
    const bytes = new Uint8Array(await lyricFile.arrayBuffer());
    let lyrics: string;
    if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) {
      lyrics = new TextDecoder(bytes[0] === 0xff ? 'utf-16le' : 'utf-16be').decode(bytes);
    } else {
      try { lyrics = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
      catch { lyrics = new TextDecoder('gb18030').decode(bytes); }
    }
    const form = new FormData();
    form.append('lyrics', lyrics);
    form.append('audio', file);
    body = form;
  } else {
    headers['Content-Type'] = 'application/octet-stream';
  }
  const response = await fetch('/api/local-tracks', {
    method: 'POST',
    headers,
    body,
  });
  if (response.ok) return;
  const result = await response.json().catch(() => ({}));
  throw new Error(result.message ?? (response.status === 413
    ? '文件超过服务器的上传限制。' : '本地歌曲添加失败，请重试。'));
}

export async function searchUsers(
  keyword: string,
  apiName: string
): Promise<MusicServiceUser[]> {
  const resp = await fetch(`/api/${apiName}/searchuser/${keyword}`);
  const j = await resp.json();
  return j;
}

export async function bindAccount(identifier: string, apiName: string) {
  const response = await fetch(`/api/${apiName}/bind/${encodeURIComponent(identifier)}`);
  if (!response.ok) throw new Error('公开歌单绑定失败');
}

export async function startNeteaseQrLogin(): Promise<{ image: string }> {
  const response = await fetch("/api/neteasecloudmusic/qr", { method: "POST" });
  if (!response.ok) throw new Error("无法创建网易云登录二维码。");
  return response.json();
}

export async function pollNeteaseQrLogin(): Promise<{ state: string; name?: string }> {
  const response = await fetch("/api/neteasecloudmusic/qr");
  if (!response.ok) throw new Error("查询网易云登录状态失败。");
  return response.json();
}

export const setListeningSync = (account: string, enabled: boolean) =>
  visitorRequest<{ syncEnabled: boolean }>('listening-sync', 'POST', undefined, JSON.stringify({ account, enabled }));

export async function getNeteaseVisitorLoginStatus(): Promise<{ authenticated: boolean; account?: string; syncEnabled?: boolean }> {
  const response = await fetch("/api/neteasecloudmusic/visitor");
  if (!response.ok) throw new Error("查询网易云绑定状态失败。");
  return response.json();
}

export async function likeNeteaseSong(id: string): Promise<void> {
  await visitorRequest(`like/${encodeURIComponent(id)}`, 'POST');
}

export class NeteaseLoginRequiredError extends Error {}
async function visitorRequest<T>(path: string, method = 'GET', signal?: AbortSignal, body?: string): Promise<T> {
  const response = await fetch(`/api/NeteaseCloudMusic/${path}`, { method, signal, body,
    headers: body ? { 'Content-Type': 'application/json' } : undefined });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (result.requiresLogin) throw new NeteaseLoginRequiredError(result.message);
    throw new Error(result.message ?? '网易云操作失败，请重试。');
  }
  return result as T;
}
export const getNeteaseFavoriteStatus = (id: string, signal?: AbortSignal) => visitorRequest<{ liked: boolean }>(`like/${encodeURIComponent(id)}`, 'GET', signal);
export const getNeteaseFavorites = (signal?: AbortSignal) => visitorRequest<{ ids: string[] }>('favorites', 'GET', signal);
export const getAlbumSubscription = (id: string, signal: AbortSignal) => visitorRequest<boolean>(`album/${encodeURIComponent(id)}/subscription`, 'GET', signal);
export const subscribeAlbum = async (id: string) => { await visitorRequest(`album/${encodeURIComponent(id)}/subscription`, 'POST'); };
export const getArtistFollowStatus = (id: string, signal?: AbortSignal) => visitorRequest<{ followed: boolean }>(`artist/${encodeURIComponent(id)}/follow`, 'GET', signal);
export const followNeteaseArtist = (id: string) => visitorRequest<{ followed: boolean }>(`artist/${encodeURIComponent(id)}/follow`, 'POST');

export type AudioQuality = 'standard' | 'higher' | 'exhigh' | 'lossless' | 'hires';

export interface SearchSong extends Music { album: string; duration: number; }
export interface DailyRecommendations { date: string; songs: SearchSong[]; }
export const getNeteaseDailyRecommendations = (signal?: AbortSignal) =>
  visitorRequest<DailyRecommendations>('daily', 'GET', signal);
export interface PrivateRadarRecommendations { name: string; songs: SearchSong[]; }
export const getNeteasePrivateRadar = (signal?: AbortSignal) =>
  visitorRequest<PrivateRadarRecommendations>('radar', 'GET', signal);
export const getDownloadLibrary = (signal?: AbortSignal) => visitorRequest<{ ids: string[]; tracks: Pick<Music, 'name' | 'artists' | 'album'>[] }>('downloads', 'GET', signal);
export type DownloadJob = {id:string; name:string; stage:string; error?:string};
export const downloadJobs = (signal?:AbortSignal) => visitorRequest<DownloadJob[]>('jobs','GET',signal);
export const downloadNeteaseSongs = (ids: string[]) => visitorRequest<{ count: number }>('download', 'POST', undefined, JSON.stringify(ids));
export const getDailyHistoryDates = (signal: AbortSignal) => visitorRequest<string[]>('daily/history', 'GET', signal);
export const getDailyHistorySongs = (date: string, signal: AbortSignal) => visitorRequest<DailyRecommendations>(`daily/history/${encodeURIComponent(date)}`, 'GET', signal);
export interface ArtistReference { id: string; name: string; }
export interface ArtistDetail extends ArtistReference {
  coverUrl?: string; description: string; songCount: number; albumCount: number; songs: SearchSong[];
}
export interface AlbumSummary {
  id: string; name: string; coverUrl?: string; artistRefs: ArtistReference[];
  publishedAt: number; songCount: number; type: string;
}
export interface AlbumDetail { album: AlbumSummary; description: string; songs: SearchSong[]; }

async function getCatalog<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api/NeteaseCloudMusic/${path}`, { signal });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.message ?? '读取音乐信息失败，请重试。');
  return result as T;
}
export const getNeteaseArtist = (id: string, signal?: AbortSignal) =>
  getCatalog<ArtistDetail>(`artist/${encodeURIComponent(id)}`, signal);
export const getNeteaseArtistAlbums = (id: string, offset = 0, signal?: AbortSignal) =>
  getCatalog<{ albums: AlbumSummary[]; hasMore: boolean }>(`artist/${encodeURIComponent(id)}/albums?offset=${offset}`, signal);
export const getNeteaseAlbum = (id: string, signal?: AbortSignal) =>
  getCatalog<AlbumDetail>(`album/${encodeURIComponent(id)}`, signal);
export async function searchNeteaseSongs(keyword: string, offset = 0, signal?: AbortSignal): Promise<{ songs: SearchSong[]; hasMore: boolean }> {
  const response = await fetch(`/api/NeteaseCloudMusic/search?${new URLSearchParams({ keyword, offset: String(offset) })}`, { signal });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.message ?? '搜索失败，请稍后重试。');
  if (!Array.isArray(result.songs)) throw new Error('搜索结果格式异常，请重试。');
  return result;
}

export async function getPlayableMusic(
  id: string,
  apiName: string,
  quality: AudioQuality,
  signal?: AbortSignal
): Promise<{ url: string; quality: AudioQuality }> {
  const response = await fetch(
    `/api/${apiName}/playable/${encodeURIComponent(id)}?quality=${encodeURIComponent(quality)}`, { signal }
  );
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.message ?? '切换音质失败。');
  return result as { url: string; quality: AudioQuality };
}

export async function getBindInfo() {
  return (await fetch(`/api/bindinfo`)).json();
}

export async function getMyPlaylist(apiName: string): Promise<Playlist[]> {
  const resp = await fetch(`/api/${apiName}/myplaylists`);
  const j = await resp.json();
  if (!resp.ok) {
    const err = j as { code: number; message: string };
    if (err.code === 1) throw "UnknownApi";
    if (err.code === 2) throw "NeedBind";
  }
  return j;
}

export async function getMusicsByPlaylist(
  id: string,
  page: number,
  apiName: string,
  signal?: AbortSignal
): Promise<Music[]> {
  const resp = await fetch(`/api/${apiName}/playlistmusics/${id}?page=${page}`, { signal });
  const result = await resp.json().catch(() => null);
  if (!resp.ok) {
    const message = result && typeof result.message === 'string'
      ? result.message
      : '读取歌单失败，请稍后重试。';
    throw new Error(message);
  }
  if (!Array.isArray(result)) throw new Error('歌单响应格式异常，请稍后重试。');
  return result as Music[];
}

export interface User {
  name: string;
  id: string;
}

export interface MusicServiceUser {
  identifier: string;
  name: string;
}

export interface Playlist {
  id: string;
  name: string;
}

export interface Music {
  durationMs?: number;
  id: string;
  name: string;
  artists: string[];
  coverUrl?: string;
  artistRefs?: ArtistReference[];
  albumId?: string;
  album?: string;
  matchedNeteaseId?: string;
  startAt?: string;
}
