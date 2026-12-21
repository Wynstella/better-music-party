import { DownloadIcon } from '@chakra-ui/icons';
import { IconButton, Portal, Tooltip } from '@chakra-ui/react';
import { AnimatePresence, motion, useIsPresent } from 'framer-motion';
import { createContext, MouseEvent, ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Music, downloadNeteaseSongs, getDownloadLibrary } from '../api/api';
import { useWindowMotion } from './windowmotion';

type DownloadMenu = { song: Music; x: number; y: number; action: () => void };
function DownloadPopup({ menu, downloaded, close }: { menu: DownloadMenu; downloaded: boolean; close: () => void }) {
  const present = useIsPresent();
  const animation = useWindowMotion({ opacity: 0, scale: .96, y: 3 }, { opacity: 1, scale: 1, y: 0 });
  return <motion.div {...animation} style={{ position: 'fixed', zIndex: 'var(--chakra-zIndices-tooltip)', left: menu.x, top: menu.y,
    transformOrigin: 'top left', pointerEvents: present ? 'auto' : 'none' }}>
    <Tooltip label={downloaded ? '已下载' : `下载《${menu.song.name}》`}>
      <IconButton icon={<DownloadIcon />} aria-label={`下载 ${menu.song.name}`} isDisabled={downloaded || !present}
        onClick={() => { menu.action(); close(); }} onBlur={present ? close : undefined} autoFocus />
    </Tooltip>
  </motion.div>;
}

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
  const [menu, setMenu] = useState<DownloadMenu | null>(null);
  const refresh = useCallback(async (signal?: AbortSignal) => {
    const result = await getDownloadLibrary(signal);
    if (!signal?.aborted) setLibrary({ids: new Set(result.ids), keys: new Set(result.tracks.map(tagKey))});
  }, []);
  useEffect(() => {
    if (!owner) { setLibrary({ids: new Set(), keys: new Set()}); setMenu(null); return; }
    const controller = new AbortController();
    const sync = () => { void refresh(controller.signal).catch(() => {}); };
    let timer: number | undefined;
    const progress = (e: Event) => {
      const job = (e as CustomEvent).detail;
      if (job.stage !== '完成') return;
      setLibrary(prev => ({...prev,ids:new Set(prev.ids).add(job.id)}));
      window.clearTimeout(timer);
      timer=window.setTimeout(sync,1800);
    };
    window.addEventListener('party-download', progress);
    sync(); window.addEventListener('focus', sync);
    return () => { controller.abort(); window.clearTimeout(timer); window.removeEventListener('party-download',progress); window.removeEventListener('focus', sync); };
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
        window.dispatchEvent(new Event('party-download-refresh'));
        return result;
      } catch (error) { await refresh().catch(() => {}); throw error; }
    }, contextMenu: (e: MouseEvent, song: Music, action: () => void) => {
      if (!owner) return;
      e.preventDefault(); setMenu({song, action, x: Math.min(e.clientX, window.innerWidth - 110), y: Math.min(e.clientY, window.innerHeight - 44)});
    }}), [owner, library, refresh]);
  return <Context.Provider value={access}>{children}{owner && <Portal><AnimatePresence>
    {menu && <DownloadPopup key="download" menu={menu} downloaded={access.has(menu.song)} close={() => setMenu(null)} />}
  </AnimatePresence></Portal>}</Context.Provider>;
}
