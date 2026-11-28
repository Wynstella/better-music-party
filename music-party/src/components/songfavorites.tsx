import { IconButton, Tooltip, useToast } from '@chakra-ui/react';
import { createContext, ReactNode, useContext, useEffect, useRef, useState } from 'react';
import { getNeteaseFavorites, likeNeteaseSong, NeteaseLoginRequiredError } from '../api/api';
import { Heart } from './reactionicons';

type Favorites = { ids: Set<string>; pending: Set<string>; add: (id: string) => Promise<void> };
const FavoritesContext = createContext<Favorites>({ ids: new Set(), pending: new Set(), add: async () => undefined });
export const useSongFavorites = () => useContext(FavoritesContext);

export function SongFavoritesProvider({ authenticated, onLogin, children }: {
  authenticated: boolean; onLogin: () => void; children: ReactNode;
}) {
  const [ids, setIds] = useState(new Set<string>());
  const [pending, setPending] = useState(new Set<string>());
  const busy = useRef(new Set<string>());
  const version = useRef(0);
  const toast = useToast();
  useEffect(() => {
    const controller = new AbortController();
    const current = ++version.current;
    setIds(new Set());
    if (authenticated) void getNeteaseFavorites(controller.signal).then(result => {
      if (!controller.signal.aborted && version.current === current)
        setIds(previous => new Set([...Array.from(previous), ...result.ids]));
    }).catch(() => undefined);
    return () => { controller.abort(); version.current++; };
  }, [authenticated]);
  const add = async (id: string) => {
    if (!authenticated) { onLogin(); return; }
    if (ids.has(id) || busy.current.has(id)) return;
    const current = version.current;
    busy.current.add(id); setPending(new Set(busy.current));
    try {
      await likeNeteaseSong(id);
      if (version.current === current) {
        setIds(previous => new Set(previous).add(id));
        toast({ title: '已加入你的网易云红心', status: 'success', duration: 2200 });
      }
    } catch (error) {
      if (version.current !== current) return;
      if (error instanceof NeteaseLoginRequiredError) onLogin();
      toast({ title: error instanceof Error ? error.message : '收藏失败，请重试', status: 'error' });
    } finally { busy.current.delete(id); setPending(new Set(busy.current)); }
  };
  return <FavoritesContext.Provider value={{ ids, pending, add }}>{children}</FavoritesContext.Provider>;
}

export function FavoriteSongButton({ id, name }: { id: string; name: string }) {
  const favorites = useSongFavorites();
  const liked = favorites.ids.has(id);
  return <Tooltip label={liked ? '已加入网易云红心' : '收藏到自己的网易云红心'}>
    <IconButton size="sm" variant="ghost" className="favorite-button" flexShrink={0}
      aria-label={`${liked ? '已红心' : '红心'} ${name}`} aria-pressed={liked} isDisabled={liked}
      color={liked ? 'red.500' : 'gray.500'} _disabled={{ opacity: 1, cursor: 'default' }}
      icon={<Heart filled={liked} />} isLoading={favorites.pending.has(id)} onClick={() => void favorites.add(id)} />
  </Tooltip>;
}
