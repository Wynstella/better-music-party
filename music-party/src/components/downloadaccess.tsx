import { Button, Portal } from '@chakra-ui/react';
import { createContext, MouseEvent, ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Music, downloadNeteaseSongs, getDownloadLibrary } from '../api/api';

type Track = Pick<Music, 'name' | 'artists' | 'album'>;
function tagKey(song: Track) {
  const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
  const artists = song.artists.flatMap(a => norm(a).split(/\s+&\s+|\s+\/\s+|\s*;\s*/)).map(a => a.trim()).filter(Boolean).sort();
  return [norm(song.name), norm(song.album || ''), artists.join('\x1e')].join('\x1f');
}
const Context = createContext({ owner: false, has: (_song: Music): boolean => false, download: downloadNeteaseSongs,
  contextMenu: (_e: MouseEvent, _song: Music, _action: () => void) => {} });
export const useDownloadAccess = () => useContext(Context);
export function DownloadAccessProvider({owner, children}: { owner: boolean; children: ReactNode }) {
  const [library, setLibrary] = useState({ids: new Set<string>(), keys: new Set<string>()});
  const [menu, setMenu] = useState<{song: Music; x: number; y: number; action: () => void} | null>(null);
  const refresh = useCallback(async (signal?: AbortSignal) => {
    const result = await getDownloadLibrary(signal);
    if (!signal?.aborted) setLibrary({ids: new Set(result.ids), keys: new Set(result.tracks.map(tagKey))});
  }, []);
  useEffect(() => {
    if (!owner) { setLibrary({ids: new Set(), keys: new Set()}); setMenu(null); return; }
    const controller = new AbortController();
    const sync = () => { void refresh(controller.signal).catch(() => {}); };
    sync(); window.addEventListener('focus', sync);
    return () => { controller.abort(); window.removeEventListener('focus', sync); };
  }, [owner, refresh]);
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('click', close); window.addEventListener('keydown', key); window.addEventListener('scroll', close, true);
    return () => { window.removeEventListener('click', close); window.removeEventListener('keydown', key); window.removeEventListener('scroll', close, true); };
  }, [menu]);
  const access = useMemo(() => ({owner, has: (s: Music) => library.ids.has(s.id) || library.keys.has(tagKey(s)),
    download: async (ids: string[]) => {
      try {
        const result = await downloadNeteaseSongs(ids);
        setLibrary(previous => ({...previous, ids: new Set([...Array.from(previous.ids), ...ids])}));
        return result;
      } catch (error) { await refresh().catch(() => {}); throw error; }
    }, contextMenu: (e: MouseEvent, song: Music, action: () => void) => {
      if (!owner) return;
      e.preventDefault(); setMenu({song, action, x: Math.min(e.clientX, window.innerWidth - 110), y: Math.min(e.clientY, window.innerHeight - 44)});
    }}), [owner, library, refresh]);
  return <Context.Provider value={access}>{children}{owner && menu && <Portal><Button position="fixed" zIndex="tooltip" left={menu.x} top={menu.y}
    isDisabled={access.has(menu.song)} onClick={() => { menu.action(); setMenu(null); }} onBlur={() => setMenu(null)} autoFocus>{access.has(menu.song) ? '已下载' : '下载'}</Button></Portal>}</Context.Provider>;
}
