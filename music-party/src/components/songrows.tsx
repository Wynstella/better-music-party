import {useRequested} from './today';
import { openSong } from './studio';
import { AddIcon, CheckIcon, DownloadIcon } from '@chakra-ui/icons';
import { Box, Button, Checkbox, Flex, IconButton, Image, Text, Tooltip, useToast } from '@chakra-ui/react';
import { Fragment, useRef, useState } from 'react';
import { ArtistReference, Music, SearchSong } from '../api/api';
import { FavoriteSongButton } from './songfavorites';
import { useDownloadAccess } from './downloadaccess';
import { catalogOrigin, CatalogOrigin } from './catalogmotion';
import { QueueOrderError } from '../api/musichub';

export type CatalogTarget = {
  kind: 'artist' | 'album' | 'playlist';
  id: string;
  name: string;
  origin?: CatalogOrigin;
  playlistType?: 'daily' | 'radar' | 'custom';
  apiName?: string;
};
export type OpenCatalog = (target: CatalogTarget) => void;
export const usableId = (id?: string) => Boolean(id && /^[1-9]\d*$/.test(id));

export function SongArtwork({ music, onOpen }: { music: Music; onOpen: OpenCatalog }) {
  const [failed, setFailed] = useState<string>();
  const cover = music.coverUrl && failed !== music.coverUrl
    ? <Image src={music.coverUrl} ignoreFallback onError={() => setFailed(music.coverUrl)} decoding="async"
        alt="" boxSize="44px" flexShrink={0} borderRadius="10px" objectFit="cover" loading="lazy" />
    : <Box className="cover-placeholder" boxSize="44px">♪</Box>;
  if (!music.album || !usableId(music.albumId)) return cover;
  return <button type="button" className="song-art-trigger" aria-label={`打开专辑封面 ${music.album}`}
    onClick={e => onOpen({ kind: 'album', id: music.albumId!, name: music.album!, origin: catalogOrigin(e.currentTarget, music.coverUrl) })}>{cover}</button>;
}

export function SongMetadata({ music, onOpen }: { music: Music; onOpen: OpenCatalog }) {
  return <>
    <ArtistLinks artists={music.artistRefs} names={music.artists} onOpen={onOpen} />
    {music.album && <><span aria-hidden="true"> · </span>{usableId(music.albumId) ?
      <button type="button" className="music-text-link" aria-label={`查看专辑 ${music.album}`} title={`查看专辑 ${music.album}`}
        onClick={e => onOpen({ kind: 'album', id: music.albumId!, name: music.album!, origin: catalogOrigin(e.currentTarget) })}>{music.album}</button> : <span>{music.album}</span>}</>}
  </>;
}

export function ArtistLinks({ artists, names = [], onOpen }: {
  artists?: ArtistReference[]; names?: string[]; onOpen: OpenCatalog;
}) {
  const entries = artists?.length ? artists : names.map(name => ({ id: '', name }));
  return <>{entries.map((artist, index) => <Fragment key={`${artist.id}-${index}`}>
    {index > 0 && <span aria-hidden="true"> / </span>}
    {usableId(artist.id) ? <button type="button" className="music-text-link"
      title={`查看歌手 ${artist.name}`} aria-label={`查看歌手 ${artist.name}`}
      onClick={e => onOpen({ kind: 'artist', ...artist, origin: catalogOrigin(e.currentTarget) })}>{artist.name}</button> : <span>{artist.name}</span>}
  </Fragment>)}</>;
}

export function OrderButton({ song, enqueue, service = 'NeteaseCloudMusic' }: { song: Pick<Music,'id'|'name'>; enqueue: (id: string) => Promise<void>; service?: string }) {
  const added = useRequested(song.id,service);
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const toast = useToast();
  async function add() {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    try {
      await enqueue(song.id);
    } catch (error) { toast({ title: error instanceof QueueOrderError ? error.message : '点歌失败，请检查连接后重试', status: 'error', duration: 3000 }); }
    finally { busy.current = false; setPending(false); }
  }
  return <Button className="quick-order" data-again={added} size="sm" flexShrink={0} px={{ base: 2, md: 3 }} variant={added ? 'ghost' : 'soft'} colorScheme="teal"
      leftIcon={added ? <CheckIcon boxSize={3} /> : <AddIcon boxSize={3} />}
      aria-label={`点歌 ${song.name}`} isLoading={pending} onClick={() => void add()}><span className="order-label">{added ? '再点' : '点歌'}</span></Button>;
}

export function SongRows({ trackOrder, songs, enqueue, onOpen, showFavorites = false, albumArtists }: {
  albumArtists?:string; trackOrder?: SearchSong[]; songs: SearchSong[]; enqueue: (id: string) => Promise<void>; onOpen: OpenCatalog; showFavorites?: boolean;
}) {
  const [multi,setMulti] = useState(false);
  const access = useDownloadAccess();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [downloading, setDownloading] = useState(false);
  const toast = useToast();
  const indices = trackOrder && new Map(trackOrder.map((s,i)=>[s,i+1]));
  const available = songs.filter(song => !access.has(song));
  const chosen = available.filter(song => selected.has(song.id));
  const download = async (ids: string[]) => {
    if (downloading) return;
    setDownloading(true);
    try { const result = await access.download(ids); setSelected(new Set()); toast({ title: result.count ? `已加入下载任务 · ${result.count} 首` : '已下载或正在处理中', status: 'success', duration: 5000 }); }
    catch (error) { toast({ title: error instanceof Error ? error.message : '下载或整理失败', status: 'error', duration: 5000 }); }
    finally { setDownloading(false); }
  };
  return <>{access.owner && songs.length > 1 && <button type="button" className="pick-many" aria-pressed={multi} onClick={()=>{setMulti(!multi);setSelected(new Set())}}>{multi?'完成':'多选'}</button>}
  {multi && access.owner && songs.length > 1 && <Flex className="download-selection-bar" align="center" justify="space-between" px={2} py={2}>
    <Checkbox isDisabled={!available.length} isChecked={available.length > 0 && chosen.length === available.length} onChange={e => setSelected(current => {
      const next = new Set(current); for (const song of available) e.target.checked ? next.add(song.id) : next.delete(song.id); return next;
    })}>选择本页歌曲</Checkbox><Flex align="center" gap={2}>{chosen.length > 0 && <Text className="download-selection-count" fontSize="xs">已选 {chosen.length} 首</Text>}{!!chosen.length && <Button size="sm" leftIcon={<DownloadIcon />} colorScheme="teal" isLoading={downloading} onClick={() => void download(chosen.map(song => song.id))}>下载所选</Button>}</Flex>
  </Flex>}{songs.map(song => <Flex key={song.id} className="song-row catalog-song" align="center" gap={{ base: 2, md: 3 }} py={3} px={2} data-song-id={song.id} onContextMenu={e => access.contextMenu(e, song, () => void download([song.id]))}>
    {multi && access.owner && <Checkbox isDisabled={access.has(song)} aria-label={`选择下载 ${song.name}`} isChecked={!access.has(song) && selected.has(song.id)} onChange={e => setSelected(current => { const next = new Set(current); e.target.checked ? next.add(song.id) : next.delete(song.id); return next; })} />}
    {trackOrder ? <span className="track-no">{String(indices?.get(song)).padStart(2,'0')}</span> : <SongArtwork music={song} onOpen={onOpen} />}
    <Box flex={1} minW={0}>
      <Text fontSize="sm" fontWeight="600" noOfLines={1} title={song.name}><button className="mp-song" onClick={e=>openSong(song.id,song,e.currentTarget)}>{song.name}</button></Text>
      {(!trackOrder || song.artists.join()!==albumArtists || song.artists.length>1) && <Box fontSize="xs" color="gray.500" mt={1} className="song-metadata">
        <ArtistLinks artists={song.artistRefs} names={song.artists} onOpen={onOpen} />
        {!trackOrder && song.album && <><span aria-hidden="true"> · </span>{usableId(song.albumId) ?
          <button type="button" className="music-text-link" aria-label={`查看专辑 ${song.album}`} title={`查看专辑 ${song.album}`}
            onClick={e => onOpen({ kind: 'album', id: song.albumId!, name: song.album, origin: catalogOrigin(e.currentTarget) })}>{song.album}</button> : <span>{song.album}</span>}</>}
      </Box>}
    </Box>
    <Text fontSize="xs" color="gray.500" flexShrink={0} display={{ base: 'none', md: 'block' }}>{song.duration>0 ? Math.floor(song.duration/60000)+':'+String(Math.floor(song.duration/1000)%60).padStart(2,'0') : '—'}</Text>
    <OrderButton song={song} enqueue={enqueue} />
    {access.owner && <Tooltip label={access.has(song) ? '已下载' : `下载《${song.name}》`}><IconButton className={access.has(song) ? "saved-track":"save-track"} size="sm" variant="ghost" icon={access.has(song) ? <CheckIcon /> : <DownloadIcon />} isDisabled={access.has(song)} aria-label={`${access.has(song) ? '已下载' : '下载'} ${song.name}`} isLoading={downloading} onClick={() => void download([song.id])} /></Tooltip>}
    {showFavorites && <FavoriteSongButton id={song.id} name={song.name} />}
  </Flex>)}</>;
}
