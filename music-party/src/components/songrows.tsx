import { AddIcon, CheckIcon } from '@chakra-ui/icons';
import { Box, Button, Checkbox, Flex, Image, Text, useToast } from '@chakra-ui/react';
import { Fragment, useRef, useState } from 'react';
import { ArtistReference, Music, SearchSong } from '../api/api';
import { FavoriteSongButton } from './songfavorites';
import { useDownloadAccess } from './downloadaccess';

export type CatalogTarget = { kind: 'artist' | 'album'; id: string; name: string };
export type OpenCatalog = (target: CatalogTarget) => void;
export const usableId = (id?: string) => Boolean(id && /^[1-9]\d*$/.test(id));

export function SongMetadata({ music, onOpen }: { music: Music; onOpen: OpenCatalog }) {
  return <>
    <ArtistLinks artists={music.artistRefs} names={music.artists} onOpen={onOpen} />
    {music.album && <><span aria-hidden="true"> · </span>{usableId(music.albumId) ?
      <button type="button" className="music-text-link" aria-label={`查看专辑 ${music.album}`} title={`查看专辑 ${music.album}`}
        onClick={() => onOpen({ kind: 'album', id: music.albumId!, name: music.album! })}>{music.album}</button> : <span>{music.album}</span>}</>}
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
      onClick={() => onOpen({ kind: 'artist', ...artist })}>{artist.name}</button> : <span>{artist.name}</span>}
  </Fragment>)}</>;
}

export function OrderButton({ song, enqueue }: { song: Music; enqueue: (id: string) => Promise<void> }) {
  const [added, setAdded] = useState(false);
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const toast = useToast();
  async function add() {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    try {
      await enqueue(song.id);
      setAdded(true);
      toast({ title: `「${song.name}」已加入待播队列`, status: 'success', duration: 2200 });
    } catch { toast({ title: '点歌失败，请检查连接后重试', status: 'error', duration: 3000 }); }
    finally { busy.current = false; setPending(false); }
  }
  return <Button size="sm" flexShrink={0} px={{ base: 2, md: 3 }} variant={added ? 'ghost' : 'soft'} colorScheme="teal"
      leftIcon={added ? <CheckIcon boxSize={3} /> : <AddIcon boxSize={3} />}
      aria-label={`点歌 ${song.name}`} isLoading={pending} onClick={() => void add()}>{added ? '再点' : '点歌'}</Button>;
}

export function SongRows({ songs, enqueue, onOpen, showFavorites = false }: {
  songs: SearchSong[]; enqueue: (id: string) => Promise<void>; onOpen: OpenCatalog; showFavorites?: boolean;
}) {
  const access = useDownloadAccess();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [downloading, setDownloading] = useState(false);
  const toast = useToast();
  const available = songs.filter(song => !access.has(song));
  const chosen = available.filter(song => selected.has(song.id));
  const download = async (ids: string[]) => {
    if (downloading) return;
    if (ids.length > 20) { toast({ title: '一次最多下载 20 首，请减少选择数量', status: 'warning' }); return; }
    setDownloading(true);
    try { const result = await access.download(ids); setSelected(new Set()); toast({ title: `已处理 ${result.count} 首，保存到 ${result.path}`, status: 'success', duration: 5000 }); }
    catch (error) { toast({ title: error instanceof Error ? error.message : '下载或整理失败', status: 'error', duration: 5000 }); }
    finally { setDownloading(false); }
  };
  return <>{access.owner && songs.length > 1 && <Flex align="center" justify="space-between" px={2} py={2}>
    <Checkbox isDisabled={!available.length} isChecked={available.length > 0 && chosen.length === available.length} onChange={e => setSelected(current => {
      const next = new Set(current); for (const song of available) e.target.checked ? next.add(song.id) : next.delete(song.id); return next;
    })}>选择本页歌曲{chosen.length ? ` · ${chosen.length} 首` : ''}</Checkbox>
    {!!chosen.length && <Button size="sm" colorScheme="teal" isLoading={downloading} onClick={() => void download(chosen.map(song => song.id))}>下载所选</Button>}
  </Flex>}{songs.map(song => <Flex key={song.id} className="song-row catalog-song" align="center" gap={{ base: 2, md: 3 }} py={3} px={2} data-song-id={song.id} onContextMenu={e => access.contextMenu(e, song, () => void download([song.id]))}>
    {access.owner && <Checkbox isDisabled={access.has(song)} aria-label={`选择下载 ${song.name}`} isChecked={!access.has(song) && selected.has(song.id)} onChange={e => setSelected(current => { const next = new Set(current); e.target.checked ? next.add(song.id) : next.delete(song.id); return next; })} />}
    <Image src={song.coverUrl || undefined} fallback={<Box className="cover-placeholder" boxSize="44px">♪</Box>}
      alt="" boxSize="44px" flexShrink={0} borderRadius="10px" objectFit="cover" loading="lazy" />
    <Box flex={1} minW={0}>
      <Text fontSize="sm" fontWeight="600" noOfLines={1} title={song.name}>{song.name}</Text>
      <Box fontSize="xs" color="gray.500" mt={1} className="song-metadata">
        <ArtistLinks artists={song.artistRefs} names={song.artists} onOpen={onOpen} />
        {song.album && <><span aria-hidden="true"> · </span>{usableId(song.albumId) ?
          <button type="button" className="music-text-link" aria-label={`查看专辑 ${song.album}`} title={`查看专辑 ${song.album}`}
            onClick={() => onOpen({ kind: 'album', id: song.albumId!, name: song.album })}>{song.album}</button> : <span>{song.album}</span>}</>}
      </Box>
    </Box>
    <Text fontSize="xs" color="gray.500" flexShrink={0} display={{ base: 'none', md: 'block' }}>{Math.floor(song.duration / 60000)}:{String(Math.floor(song.duration / 1000) % 60).padStart(2, '0')}</Text>
    <OrderButton song={song} enqueue={enqueue} />
    {access.owner && <Button size="sm" variant="ghost" isDisabled={access.has(song)} aria-label={`${access.has(song) ? '已下载' : '下载'} ${song.name}`} isLoading={downloading} onClick={() => void download([song.id])}>{access.has(song) ? '已下载' : '下载'}</Button>}
    {showFavorites && <FavoriteSongButton id={song.id} name={song.name} />}
  </Flex>)}</>;
}
