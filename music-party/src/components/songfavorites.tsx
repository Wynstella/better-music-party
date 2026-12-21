import { IconButton, Tooltip, useToast } from '@chakra-ui/react';
import { createContext, ReactNode, useContext, useEffect, useRef, useState } from 'react';
import { getNeteaseFavorites, likeNeteaseSong, NeteaseLoginRequiredError } from '../api/api';
import { Heart } from './reactionicons';

export type FavoritesStatus = 'idle' | 'loading' | 'retrying' | 'ready' | 'error';
type Favorites = {
  ids: Set<string>;
  pending: Set<string>;
  status: FavoritesStatus;
  error: string;
  add: (id: string) => Promise<boolean>;
  retry: () => void;
};
const FavoritesContext = createContext<Favorites>({
  ids: new Set(),
  pending: new Set(),
  status: 'idle',
  error: '',
  add: async () => false,
  retry: () => undefined,
});
export const useSongFavorites = () => useContext(FavoritesContext);

const FAVORITES_RETRY_DELAYS = [2000, 4000, 8000];
const FAVORITES_ERROR_TOAST_ID = 'netease-favorites-load-error';

export function SongFavoritesProvider({ authenticated, onLogin, children }: {
  authenticated: boolean; onLogin: () => void; children: ReactNode;
}) {
  const [ids, setIds] = useState(new Set<string>());
  const [pending, setPending] = useState(new Set<string>());
  const [status, setStatus] = useState<FavoritesStatus>('idle');
  const [error, setError] = useState('');
  const busy = useRef(new Set<string>());
  const version = useRef(0);
  const fetchController = useRef<AbortController>();
  const retryTimer = useRef<number>();
  const reload = useRef<() => void>(() => undefined);
  const statusRef = useRef<FavoritesStatus>('idle');
  statusRef.current = status;
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;

  useEffect(() => {
    const clearRetry = () => {
      if (retryTimer.current !== undefined) {
        window.clearTimeout(retryTimer.current);
        retryTimer.current = undefined;
      }
    };
    clearRetry();
    fetchController.current?.abort();
    const current = ++version.current;
    setIds(new Set());
    setError('');
    toastRef.current.close(FAVORITES_ERROR_TOAST_ID);

    if (!authenticated) {
      reload.current = () => undefined;
      setStatus('idle');
      return () => {
        clearRetry();
        fetchController.current?.abort();
        reload.current = () => undefined;
        version.current++;
      };
    }

    const load = (attempt: number) => {
      clearRetry();
      fetchController.current?.abort();
      const controller = new AbortController();
      fetchController.current = controller;
      setStatus(attempt > 0 ? 'retrying' : 'loading');
      void getNeteaseFavorites(controller.signal).then(result => {
        if (controller.signal.aborted || version.current !== current) return;
        setIds(previous => new Set([...Array.from(previous), ...result.ids]));
        setStatus('ready');
        setError('');
        toastRef.current.close(FAVORITES_ERROR_TOAST_ID);
      }).catch(err => {
        if (controller.signal.aborted || version.current !== current) return;
        if (err instanceof NeteaseLoginRequiredError) {
          setStatus('idle');
          setError(err.message || '请先登录网易云账号');
          return;
        }
        const message = err instanceof Error && err.message ? err.message : '红心列表加载失败';
        setError(message);
        if (attempt < FAVORITES_RETRY_DELAYS.length) {
          setStatus('retrying');
          retryTimer.current = window.setTimeout(() => {
            if (version.current === current) load(attempt + 1);
          }, FAVORITES_RETRY_DELAYS[attempt]);
          return;
        }
        setStatus('error');
        if (!toastRef.current.isActive(FAVORITES_ERROR_TOAST_ID)) {
          toastRef.current({
            id: FAVORITES_ERROR_TOAST_ID,
            title: '网易云红心列表加载失败',
            description: message,
            status: 'warning',
            duration: 6000,
            isClosable: true,
          });
        }
      });
    };

    reload.current = () => load(0);
    load(0);
    return () => {
      clearRetry();
      fetchController.current?.abort();
      reload.current = () => undefined;
      version.current++;
    };
  }, [authenticated]);

  const retry = () => {
    if (!authenticated || statusRef.current === 'loading') return;
    reload.current();
  };

  const add = async (id: string) => {
    if (!authenticated) { onLogin(); return false; }
    if (ids.has(id) || busy.current.has(id)) return false;
    const current = version.current;
    busy.current.add(id); setPending(new Set(busy.current));
    try {
      await likeNeteaseSong(id);
      if (version.current === current) {
        setIds(previous => new Set(previous).add(id));
        return true;
      }
    } catch (err) {
      if (version.current !== current) return false;
      if (err instanceof NeteaseLoginRequiredError) onLogin();
      toast({ title: err instanceof Error ? err.message : '收藏失败，请重试', status: 'error' });
    } finally { busy.current.delete(id); setPending(new Set(busy.current)); }
    return false;
  };
  return <FavoritesContext.Provider value={{ ids, pending, status, error, add, retry }}>{children}</FavoritesContext.Provider>;
}

export function FavoriteSongButton({ id, name, inPlayer, disabled }: { id: string; name: string; inPlayer?: boolean; disabled?: boolean }) {
  const favorites = useSongFavorites();
  const liked = favorites.ids.has(id);
  const [confirmed, setConfirmed] = useState(false);
  const label = liked
    ? '已加入网易云红心'
    : favorites.status === 'loading'
      ? '正在同步网易云红心…'
      : favorites.status === 'retrying'
        ? '红心列表同步失败，正在自动重试…'
        : favorites.status === 'error'
          ? `红心列表同步失败：${favorites.error || '请稍后重试'}（点击重试）`
          : '加入网易云红心';
  const add = async () => {
    if (favorites.status === 'error') { favorites.retry(); return; }
    if (await favorites.add(id) && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) setConfirmed(true);
  };
  return <Tooltip label={label}>
    <IconButton size="sm" variant="ghost" className={`favorite-button${inPlayer ? ' reaction-icon' : ''}`} flexShrink={0}
      aria-label={inPlayer ? label : `${liked ? '已红心' : '红心'} ${name}${!liked && favorites.status === 'error' ? '（红心列表同步失败）' : ''}`}
      aria-pressed={liked} isDisabled={liked || disabled}
      color={inPlayer ? undefined : liked ? 'red.500' : favorites.status === 'error' ? 'orange.500' : 'gray.500'}
      _disabled={liked ? { opacity: 1, cursor: 'default' } : undefined}
      icon={<span className="favorite-glyph" data-confirmed={liked && confirmed} aria-hidden="true"
        onAnimationEnd={event => { if (event.animationName === 'heart-confirm-halo') setConfirmed(false); }}>
        <Heart filled={liked} />
      </span>} isLoading={favorites.pending.has(id)} onClick={() => void add()} />
  </Tooltip>;
}
