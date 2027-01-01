import dynamic from 'next/dynamic';
import {StudioContext,useStudio,Rules,Affinity,Missing} from '../src/components/studio';
import {DataSettings,YearBook} from '../src/components/yearbook'
import {queueFlight} from '../src/components/flight'
import {ShortcutSettings} from '../src/components/desktop';
const Library=dynamic(()=>import('../src/components/library').then(m=>m.Library));
const Calendar=dynamic(()=>import('../src/components/calendar').then(m=>m.Calendar));
const SongDetail=dynamic(()=>import('../src/components/songdetail').then(m=>m.SongDetail));
import { PersonalSync } from '../src/components/personalsync';
import { AutoPlay, DownloadCenter, ListeningReport, Section, SettingsWindow } from '../src/components/roomsettings';
import { BackgroundSettings, LyricSettings, SoundExtras } from '../src/components/displayprefs';
import { schedulePlayback, tracePlayback } from '../src/utils/playbackscheduler';
import type { SyncReason } from '../src/utils/playbackclock';
import { DrawerContent, WindowOverlay } from '../src/components/windowmotion';
import { MovingTabList } from '../src/components/movingtablist';
import Head from 'next/head';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Avatar, Box, Button, Drawer, DrawerBody, DrawerCloseButton, DrawerHeader, Flex, Icon, IconButton, Input, Select, Stack, TabPanel, TabPanels, Tabs, Text, useMediaQuery, useToast } from '@chakra-ui/react';
import { AddIcon, ChatIcon, SettingsIcon } from '@chakra-ui/icons';
import { Connection, Music, MusicOrderAction, PlayedSong, PreparedPlayback, RoomMember } from '../src/api/musichub';
import { AudioQuality } from '../src/api/api';
import { MusicPlayer } from '../src/components/musicplayer';
import { getBindInfo, getMusicApis, getNeteaseVisitorLoginStatus, getProfile } from '../src/api/api';
import { SongFavoritesProvider } from '../src/components/songfavorites';
import { NeteaseBinder } from '../src/components/neteasebinder';
import { ListeningSync } from '../src/components/listeningsync';
import { QQMusicBinder } from '../src/components/qqmusicbinder';
import { BilibiliBinder } from '../src/components/bilibilibinder';
import { MyPlaylist } from '../src/components/myplaylist';
import { MusicSelector } from '../src/components/musicselector';
import { LocalTrackDrop } from '../src/components/localtrackdrop';
import { ChatMessage, listeningDuration, RoomChat, RoomPlaybackLists } from '../src/components/roompanels';
import { RoomPresence } from '../src/components/roompresence';
import { CatalogBrowser } from '../src/components/catalogbrowser';
import { CatalogTarget } from '../src/components/songrows';
import { ThemeSettings } from '../src/theme';
import { DownloadAccessProvider } from '../src/components/downloadaccess';
import { DockPopover, DockPopoverState } from '../src/components/dockpopover';
import type { OrderNotice } from '../src/components/roomtracknotice';

type RoomDrawer = 'settings' | 'chat';
type DockPanel = 'discovery' | 'queue';

export default function Home() {
  const [src, setSrc] = useState('');
  const [roomStart, setRoomStart] = useState<number>();
  const [playtime, setPlaytime] = useState(0);
  const [syncVersion, setSyncVersion] = useState(0);
  const [syncReason, setSyncReason] = useState<SyncReason>('track');
  const [nowPlaying, setNowPlaying] = useState<{ music: Music; enqueuer: string }>();
  const [preparedPlayback, setPreparedPlayback] = useState<PreparedPlayback | null>(null);
  const [queue, setQueue] = useState<MusicOrderAction[]>([]);
  const [book,setBook]=useState<number|null>(null)
  const [orderNotices, setOrderNotices] = useState<OrderNotice[]>([]);
  useEffect(() => {
    const first = orderNotices[0];
    if (!first) return;
    const timer = window.setTimeout(() => {
      const now = Date.now();
      setOrderNotices(notices => notices.filter(notice => notice.expiresAt > now));
    }, Math.max(0, first.expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [orderNotices]);
  const [history, setHistory] = useState<PlayedSong[]>([]);
  const [user, setUser] = useState({ id: '', name: '' });
  const [newName, setNewName] = useState('');
  const [onlineUsers, setOnlineUsers] = useState<RoomMember[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [chatFadeMs, setChatFadeMs] = useState(60000);
  useEffect(() => {
    try {
      const saved = localStorage.getItem('music-party.chat-fade-ms');
      if (saved !== null && ['0','30000','60000','180000'].includes(saved)) setChatFadeMs(Number(saved));
    } catch {}
  }, []);
  const [sending, setSending] = useState(false);
  const [apis, setApis] = useState<string[]>([]);
  const [boundApis, setBoundApis] = useState<string[]>([]);
  const [platformError, setPlatformError] = useState(false);
  const [playlistApi, setPlaylistApi] = useState<string>();
  const [hasNeteaseLogin, setHasNeteaseLogin] = useState(false);
  const [likeCount, setLikeCount] = useState(0);
  const [hasLiked, setHasLiked] = useState(false);
  const [connected, setConnected] = useState(false);
  const [isRoomOwner, setIsRoomOwner] = useState(false);
  const [roomPaused, setRoomPaused] = useState(false);
  const [quality, setQuality] = useState<AudioQuality>('lossless');
  const [panel, setPanel] = useState<RoomDrawer | null>(null);
  const [drawerOrigin, setDrawerOrigin] = useState<DOMRect>();
  const [dockPanel, setDockPanel] = useState<DockPanel | null>(null);
  const [settingsHost, setSettingsHost] = useState<HTMLDivElement | null>(null);
  const [compactRoom] = useMediaQuery('(max-width: 859px)');
  const [catalog, setCatalog] = useState<CatalogTarget>();
  const toast = useToast();
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    const syncFullscreen = () => setFullscreen(Boolean(document.fullscreenElement));
    syncFullscreen();
    document.addEventListener('fullscreenchange', syncFullscreen);
    return () => document.removeEventListener('fullscreenchange', syncFullscreen);
  }, []);
  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      toast({ title: '浏览器暂时无法切换全屏', status: 'info' });
    }
  };
  const conn = useRef<Connection>();
  const currentSongId = useRef('');
  const currentPlaybackId = useRef('');
  const userIdRef = useRef('');
  const queueRef = useRef<MusicOrderAction[]>([]);
  const [transitionTrack, setTransitionTrack] = useState<typeof nowPlaying>();
  const connectionToast = useRef(toast);
  connectionToast.current = toast;

  useEffect(() => {
    let active = true;
    const seenOrders = new Set<string>();
    let lastPlayback: typeof nowPlaying;
    let transitionTimer: ReturnType<typeof setTimeout> | undefined;
    const clearPlayback = (playbackId?: string) => {
      if (!active || (playbackId && playbackId !== currentPlaybackId.current)) return;
      if (lastPlayback && queueRef.current.length > 0) {
        clearTimeout(transitionTimer);
        setTransitionTrack(lastPlayback);
        transitionTimer = setTimeout(() => setTransitionTrack(undefined), 10_000);
      }
      lastPlayback = undefined;
      currentSongId.current = ''; currentPlaybackId.current = '';
      setSrc(''); setNowPlaying(undefined); setPlaytime(0); setLikeCount(0); setHasLiked(false);
    };
    const applyPlaybackPosition = (playbackId: string, seconds: number, reason: SyncReason, startAt?: string) => {
      if (!active || playbackId !== currentPlaybackId.current) return;
      if (startAt) setNowPlaying(current => current
        && current.music.playbackId === playbackId && current.music.startAt !== startAt
        ? { ...current, music: { ...current.music, startAt } } : current);
      setSyncReason(reason);
      setRoomStart(Date.now() - seconds*1000);
      setPlaytime(seconds);
      setSyncVersion(value => value + 1);
    };
    const connection = new Connection(
      `${window.location.origin}/music`,
      (music, enqueuer, seconds, likes, liked, paused) => {
        if (!active) return;
        clearTimeout(transitionTimer);
        setTransitionTrack(undefined);
        lastPlayback = { music, enqueuer };
        if (paused !== undefined) setRoomPaused(paused);
        setHasLiked(Boolean(liked));
        const nextPlaybackId = music.playbackId ?? music.id;
        if (currentPlaybackId.current !== nextPlaybackId) {
          tracePlayback('room-track', nextPlaybackId, {
            serverStartMs: music.startAt ? Date.parse(music.startAt) : undefined,
            roomPosition: seconds, duration: music.length ? music.length / 1000 : undefined,
          });
        }
        setSyncReason(currentPlaybackId.current === nextPlaybackId ? 'heartbeat' : 'track');
        currentPlaybackId.current = nextPlaybackId;
        currentSongId.current = music.id;
        setSrc(music.url);
        setNowPlaying(current => {
          const previous = current?.music;
          if (!current || !previous) return { music, enqueuer };
          const sameTrack = current
            && previous.playbackId === nextPlaybackId
            && previous.id === music.id
            && previous.url === music.url
            && previous.startAt === music.startAt
            && previous.name === music.name
            && previous.album === music.album
            && previous.coverUrl === music.coverUrl
            && previous.length === music.length
            && previous.serviceName === music.serviceName
            && previous.artists.join('\0') === music.artists.join('\0')
            && previous.lyrics === music.lyrics
            && previous.translatedLyrics === music.translatedLyrics
            && previous.romanLyrics === music.romanLyrics
            && previous.wordLyrics === music.wordLyrics
            && previous.overlapSeconds === music.overlapSeconds
            && current.enqueuer === enqueuer;
          return sameTrack ? current : { music, enqueuer };
        });
        setRoomStart(Date.now() - seconds*1000);
        setPlaytime(seconds);
        setSyncVersion(value => value + 1);
        setLikeCount(likes ?? 0);
      },
      (_, music) => clearPlayback(music.playbackId),
      () => { void conn.current?.getOnlineUsers().then(members => { if (active) setOnlineUsers(members); }); },
      () => { void conn.current?.getOnlineUsers().then(members => { if (active) setOnlineUsers(members); }); },
      () => { void conn.current?.getOnlineUsers().then(members => { if (active) setOnlineUsers(members); }); },
      (events, live) => {
        if (!active) return;
        const now = Date.now();
        const notices: OrderNotice[] = [];
        const chatEvents = events.filter(event => {
          if (event.kind !== 'order') return true;
          if (!live || seenOrders.has(event.id)) return false;
          seenOrders.add(event.id);
          if (seenOrders.size > 128) seenOrders.delete(seenOrders.values().next().value!);
          notices.push({ id: event.id, by: event.name, name: event.songName ?? '歌曲',
            artists: event.songArtists ?? [], coverUrl: event.songCoverUrl, expiresAt: now + 4800 });
          return false;
        });
        if (notices.length) setOrderNotices(current => [...current.filter(notice => notice.expiresAt > now), ...notices].slice(-4));
        if (chatEvents.length) setMessages(current => {
          const entries = new Map(current.map(entry => [entry.id, entry]));
          let changed = false;
          chatEvents.forEach(entry => {
            const previous = entries.get(entry.id);
            if (!previous || previous !== entry) changed = true;
            entries.set(entry.id, entry);
          });
          if (!changed) return current;
          return Array.from(entries.values()).sort((a, b) => a.sentAt.localeCompare(b.sentAt) || a.sequence - b.sequence).slice(-100);
        });
      },
      content => { if (active) connectionToast.current({ title: content, status: 'info' }); },
      message => { if (active) connectionToast.current({ title: message, status: 'error' }); },
      (songId, count, playbackId, userId) => {
        if (playbackId === currentPlaybackId.current && songId === currentSongId.current) {
          setLikeCount(current => Math.max(current, count)); if (userId === userIdRef.current) setHasLiked(true);
        }
      },
      (playbackId, seconds, startAt) => applyPlaybackPosition(playbackId, seconds, 'seek', startAt),
      connected => { if (active) setConnected(connected); },
      clearPlayback,
      next => { if (active) { queueRef.current = next; setQueue(next); } },
      setHistory,
      (paused, position, playbackId, startAt) => {
        if (!active) return;
        if (playbackId && playbackId !== currentPlaybackId.current && currentPlaybackId.current) return;
        setRoomPaused(paused);
        if (playbackId) applyPlaybackPosition(playbackId, position, 'state', startAt);
      },
      setIsRoomOwner,
      setPreparedPlayback
    );
    conn.current = connection;
    let releaseRetry: (()=>void) | undefined;
    const bootstrap = async () => {
      let attempts = 0;
      while (active) {
        try { return await getProfile(); }
        catch {
          if (!active) break;
          if (!attempts) connectionToast.current({title:'暂时无法连接房间，正在自动重试',status:'info'});
          await new Promise<void>(resolve => {
            const done = () => {
              window.clearTimeout(timer);
              window.removeEventListener('online',done);
              releaseRetry = undefined;
              resolve();
            };
            const timer = window.setTimeout(done, Math.min(30000,1000 * 2 ** Math.min(5,attempts++)));
            releaseRetry = done;
            window.addEventListener('online',done);
          });
        }
      }
      throw new Error('Room closed');
    };
    const session = bootstrap().then(profile => {
      if (active) { userIdRef.current = profile.id; setUser(profile); }
      return profile;
    });
    void session.catch(() => { if (active) connectionToast.current({ title: '访客信息加载失败', status: 'error' }); });
    void session.then(async () => {
      if (!active) return;
      await connection.start();
      if (!active) return;
      setConnected(true);
      await connection.syncQueue();
      await connection.syncRoomEvents();
      await connection.syncPlaybackHistory();
      void connection.syncPreparedPlayback().catch(() => undefined);
    }, () => undefined).catch(() => { if (active) connectionToast.current({ title: '连接房间失败，请刷新重试', status: 'error' }); });
    session.then(() => getMusicApis()).then(apis => { if (active) setApis(apis); }).catch(() => { if (active) setApis([]); });
    session.then(() => getBindInfo()).then((info: { key: string; value: string }[]) => {
      if (!active) return;
      const available = info.map(item => item.key);
      setBoundApis(available);
      let preferred = '';
      try { preferred = localStorage.getItem('music-party.playlist-platform') ?? ''; } catch { }
      setPlaylistApi(available.includes(preferred) ? preferred : available[0] ?? '');
    }).catch(() => { if (active) setPlatformError(true); });
    session.then(() => getNeteaseVisitorLoginStatus()).then(result => { if (active) setHasNeteaseLogin(result.authenticated); })
      .catch(() => { if (active) setHasNeteaseLogin(false); });
    return () => {
      active = false;
      releaseRetry?.();
      clearTimeout(transitionTimer);
      conn.current = undefined;
      void connection.stop().catch(() => undefined);
    };
  }, []);

  useEffect(() => {
    if (!connected) return;
    let cancelled = false;
    let pending = false;
    const refresh = async () => {
      if (pending || !conn.current || document.hidden) return;
      pending = true;
      try {
        const members = await conn.current.getOnlineUsers();
        if (!cancelled) setOnlineUsers(current => {
          if (current.length === members.length && current.every((member, index) => {
            const next = members[index];
            return next && member.id === next.id && member.name === next.name
              && member.listeningSeconds === next.listeningSeconds
              && JSON.stringify(member.sessionIds) === JSON.stringify(next.sessionIds);
          })) return current;
          return members;
        });
        await conn.current.refreshRoomPermissions();
      } catch { /* Keep the last roster during a reconnect. */ }
      finally { pending = false; }
    };
    void refresh();
    const timer = window.setInterval(refresh, 60000);
    document.addEventListener('visibilitychange', refresh);
    return () => { cancelled = true; window.clearInterval(timer); document.removeEventListener('visibilitychange', refresh); };
  }, [connected]);

  useEffect(() => {
    if (connected) void conn.current?.refreshRoomPermissions().catch(() => setIsRoomOwner(false));
  }, [connected, hasNeteaseLogin]);

  useEffect(() => {
    if (!compactRoom) setPanel(current => current === 'chat' ? null : current);
  }, [compactRoom]);

  useEffect(() => {
    try { const stored = localStorage.getItem('music-party.audio-quality'); if (['standard', 'higher', 'exhigh', 'lossless', 'hires'].includes(stored ?? '')) setQuality(stored as AudioQuality); } catch { }
  }, []);

  useEffect(() => {
    const sync = () => { void conn.current?.requestSetNowPlaying().catch(() => undefined); };
    const cancel = schedulePlayback(sync, 15000, true);
    const visibility = () => {
      tracePlayback(document.hidden ? 'hidden' : 'visible', currentPlaybackId.current);
      if (!document.hidden) sync();
    };
    document.addEventListener('visibilitychange', visibility);
    return () => { cancel(); document.removeEventListener('visibilitychange', visibility); };
  }, []);

  const invite = async () => {
    try { await navigator.clipboard.writeText(window.location.href); toast({ title: '房间链接已复制，发给朋友一起听', status: 'success' }); }
    catch { window.prompt('复制这个房间链接，发送给朋友', window.location.href); }
  };
  const [removed,setRemoved]=useState(false);
  const studio=useStudio(connected,isRoomOwner);
  const canBrowseLibrary=isRoomOwner || (connected && studio.options.shareLibrary && !removed);
  const [discoveryTab,setDiscoveryTab]=useState(1);
  useEffect(()=>{if(!canBrowseLibrary && discoveryTab===2)setDiscoveryTab(1);},[canBrowseLibrary,discoveryTab]);
  useEffect(()=>{window.dispatchEvent(new Event('mp-options'))},[nowPlaying?.music.playbackId]);
  const [detail,showDetail]=useState<{id:string;preview?:import('../src/api/api').Music;cover?:import('../src/components/catalogmotion').CatalogOrigin}>();

  useEffect(()=>{
    function open(event:Event){showDetail((event as CustomEvent<NonNullable<typeof detail>>).detail)}
    function openCatalogWindow(event:Event){setCatalog((event as CustomEvent<CatalogTarget>).detail)}
    function removed(){setRemoved(true)}
    function share(e:Event){
      void conn.current?.chatSay((e as CustomEvent<string>).detail).then(()=>toast({title:'已分享到聊天',duration:1500})).catch(()=>toast({title:'分享失败',status:'error'}));
    }
    function react(e:Event){void conn.current?.react((e as CustomEvent<string>).detail).catch(()=>{})}
    window.addEventListener('mp-detail',open);window.addEventListener('mp-catalog',openCatalogWindow);window.addEventListener('mp-removed',removed);window.addEventListener('mp-share',share);window.addEventListener('mp-react',react);
    return ()=>{window.removeEventListener('mp-detail',open);window.removeEventListener('mp-catalog',openCatalogWindow);window.removeEventListener('mp-removed',removed);window.removeEventListener('mp-share',share);window.removeEventListener('mp-react',react)};
  },[toast]);
  const playId=(id:string)=>void enqueue(id,'NeteaseCloudMusic').then(()=>toast({title:'已加入待播',duration:1500})).catch(()=>toast({title:'未能加入待播',status:'warning'}));
  const enqueue = async (id: string, apiName: string) => {
    if (!conn.current || !connected) throw new Error('尚未连接房间');
    if(queueRef.current.some(x=>x.music.id===id)&&!window.confirm('这首歌已在待播列表中，仍要再点一次吗？')) throw new Error('已取消重复点歌');
    const fly=queueFlight()
    await conn.current.enqueueMusic(id, apiName);
    fly()
  };
  const send = async () => {
    if (!draft.trim() || sending || !conn.current) return;
    const content = draft.trim();
    setSending(true);
    try { await conn.current.chatSay(content); setDraft(''); }
    catch { toast({ title: '消息发送失败，请重试', status: 'error' }); }
    finally { setSending(false); }
  };
  const top = useCallback((id: string) => {
    void conn.current?.topSong(id).catch(() => connectionToast.current({ title: '调整队列失败，请重试', status: 'error' }));
  }, []);
  const move = useCallback((id: string, targetId: string, after: boolean) => {
    const connection = conn.current;
    if (!connection) return;
    void connection.moveQueuedSong(id, targetId, after).then(moved => {
      if (!moved) connectionToast.current({ title: '待播队列已经变化，请重新拖动', status: 'info' });
    }).catch(() => connectionToast.current({ title: '调整队列失败，请重试', status: 'error' }));
  }, []);
  const remove = useCallback(async (id: string) => {
    if (!conn.current || !connected) throw new Error('尚未连接房间');
    return await conn.current.removeQueuedSong(id);
  }, [connected]);
  const showDrawer = (next: RoomDrawer, trigger = document.activeElement) => {
    setDrawerOrigin(trigger?.getBoundingClientRect());
    setCatalog(undefined);
    setDockPanel(null);
    setPanel(next);
  };
  const openCatalog = useCallback((target: CatalogTarget) => {
    setCatalog(target);
  }, []);
  const dockState = (next: DockPanel): DockPopoverState => ({
    isOpen: dockPanel === next,
    onOpen: () => {
      if (next === 'discovery') setDiscoveryTab(1);
      setDockPanel(next);
    },
    onClose: () => setDockPanel(open => open === next ? null : open),
  });
  const chat = <RoomChat openCatalog={openCatalog} play={playId} users={onlineUsers} song={nowPlaying?.music}  fadeAfterMs={chatFadeMs} messages={messages} userId={user.id} draft={draft} onDraft={setDraft} send={() => void send()} sending={sending} />;
  const discovery = <DockPopover
    state={dockState('discovery')} title="点歌" cover={nowPlaying?.music.coverUrl} centered persistent width="940px"
    trigger={<Button className="room-glass-button room-discover-button" variant="ghost" leftIcon={<AddIcon boxSize={3} />}
      aria-label="点歌" aria-describedby="room-discovery-count-description">
      点歌
      <span className="room-discovery-count" aria-hidden="true">{queue.length}</span>
      <span id="room-discovery-count-description" className="room-sr-only">待播 {queue.length} 首</span>
    </Button>}
  >
    <LocalTrackDrop connected={connected}>
      <Tabs index={!canBrowseLibrary && discoveryTab===2?1:discoveryTab} onChange={setDiscoveryTab} className="room-discovery-tabs" variant="soft-rounded" colorScheme="teal" isLazy lazyBehavior="keepMounted">
        <MovingTabList labels={canBrowseLibrary?['搜索歌曲','我的歌单',isRoomOwner?'本地音乐库':'共享曲库']:['搜索歌曲','我的歌单']} />
        <TabPanels>
          <TabPanel p={0}>
            <MusicSelector recent={history} enabled={apis.includes('NeteaseCloudMusic')} enqueue={id => enqueue(id, 'NeteaseCloudMusic')} onOpen={openCatalog} />
          </TabPanel>
          <TabPanel p={0}>
            <MyPlaylist enabledApis={apis} platformError={platformError} apiName={playlistApi} onOpen={openCatalog} enqueue={enqueue} onLogin={() => showDrawer('settings')} />
          </TabPanel>
          {canBrowseLibrary&&<TabPanel p={0}><Library key={isRoomOwner?"owner":"guest"} shared={!isRoomOwner}/></TabPanel>}
        </TabPanels>
      </Tabs>
    </LocalTrackDrop>
  </DockPopover>;
  const playbackLists = <DockPopover
    state={dockState('queue')} title="播放列表" cover={nowPlaying?.music.coverUrl} centered persistent width="810px"
    trigger={<IconButton className="room-queue-button" title={`播放列表 · ${queue.length} 首待播`} aria-label="打开播放列表" variant="ghost"
      icon={<Icon viewBox="0 0 24 24" boxSize={4} fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
        <path d="M4 6h13M4 11h13M4 16h8m5-2 4 3-4 3z" strokeLinecap="round" strokeLinejoin="round" />
      </Icon>} />}
  >
    <RoomPlaybackLists discover={dockState('discovery').onOpen} seconds={playtime} replay={(id, service) => enqueue(id,service)} start={roomStart} paused={roomPaused} queue={queue} history={history} current={nowPlaying?.music} top={top} move={move} remove={remove} onOpen={openCatalog} />
  </DockPopover>;

  if(removed)return <Box p={12}>已被房主移出，请在 10 分钟后重新进入。</Box>;
  return <StudioContext.Provider value={{user:user.id,owner:isRoomOwner,options:studio.options}}><SongFavoritesProvider authenticated={hasNeteaseLogin} onLogin={() => showDrawer('settings')}><DownloadAccessProvider owner={isRoomOwner}><Box className="party-app open-room">
    <Head><title>Better Music Party · 更好的一起听</title><meta name="description" content="Better Music Party 更好的一起听：搜索网易云歌曲，与朋友同步听歌、聊天和分享好音乐。" /><meta name="referrer" content="no-referrer" /><link rel="icon" href="/favicon.ico" /></Head>
    <header className="open-room-header">
      <Button size="sm" variant="ghost" className="room-glass-button room-identity-button" aria-pressed={fullscreen}
        title={fullscreen ? '退出网页全屏' : '网页全屏'} onClick={() => void toggleFullscreen()}>音趴</Button>
      <Flex align="center" gap={2}>
        <button className="bk-avatar" aria-label="我的音乐档案" onClick={()=>setBook(0)}><Avatar size="sm" name={user.name} bg="#dfeee9" color="teal.800"/></button>
        <RoomPresence users={onlineUsers} current={nowPlaying?.music} connected={connected} />
        <IconButton variant="ghost" className="room-glass-button room-settings-button" aria-label="账号与设置" icon={<SettingsIcon />} onClick={event => showDrawer('settings', event.currentTarget)} />
      </Flex>
    </header>
    <main className="open-room-grid">
      <MusicPlayer src={src} playtime={playtime} syncVersion={syncVersion} syncReason={syncReason} music={nowPlaying?.music} nextMusic={queue[0]?.music} enqueuer={nowPlaying?.enqueuer}
          displayMusic={transitionTrack?.music} displayEnqueuer={transitionTrack?.enqueuer}
          preparedNext={preparedPlayback?.actionId === queue[0]?.actionId
            && preparedPlayback?.currentPlaybackId === (nowPlaying?.music.playbackId ?? nowPlaying?.music.id) ? preparedPlayback : null}
          discoveryControl={discovery} orderNotices={orderNotices} queueControl={playbackLists} settingsHost={settingsHost} queueOpen={dockPanel === 'queue'}
          overlayOpen={Boolean(dockPanel || panel || catalog || book!==null)}
          preparedForOverlap={id=>conn.current?.preparedForOverlap(id)}
          reportListening={(id, position) => { void conn.current?.reportListening(id, position).catch(() => undefined); }} quality={quality}
          sampleClock={(id,offset,rtt,peers) => conn.current?.samplePlayback(id,offset,rtt,peers) ?? Promise.resolve(null)}
          isRoomOwner={isRoomOwner} roomPaused={roomPaused}
          toggleRoomPlayback={async () => {
            if (!conn.current || !isRoomOwner) return;
            try { await conn.current.toggleRoomPlayback(); }
            catch { toast({ title: '全房间播放控制失败', status: 'error' }); }
          }}
          onOpen={openCatalog}
          likeCount={likeCount} hasLiked={hasLiked} onLike={async () => {
            if (!conn.current || !nowPlaying) throw new Error('房间尚未连接');
            const playbackId = nowPlaying.music.playbackId ?? nowPlaying.music.id;
            const count = await conn.current.likeCurrentSong(playbackId);
            if (currentPlaybackId.current === playbackId) {
              setLikeCount(current => Math.max(current, count));
              setHasLiked(true);
            }
          }}
          nextClick={() => { void conn.current?.nextSong().catch(() => toast({ title: '切歌失败，请重试', status: 'error' })); }}
          seek={seconds => nowPlaying?.music.playbackId && conn.current
            ? conn.current.seekTo(nowPlaying.music.playbackId, seconds) : Promise.resolve()}
          reset={() => { void conn.current?.requestSetNowPlaying().catch(() => undefined); }} />
      {!compactRoom && <aside className="open-room-side" aria-label="房间成员和聊天">
        {chat}
      </aside>}
    </main>
    <Button variant="ghost" className="room-glass-button room-mobile-chat" leftIcon={<ChatIcon />} onClick={event => showDrawer('chat', event.currentTarget)} aria-label="打开房间聊天">聊天</Button>
    <Drawer isOpen={panel === 'chat'} placement="right" onClose={() => setPanel(null)} size="sm">
      <WindowOverlay backdropFilter="blur(5px)" /><DrawerContent origin={drawerOrigin}><DrawerCloseButton /><DrawerHeader>房间聊天</DrawerHeader>
        <DrawerBody pb={4} className="open-room-chat-drawer">{chat}</DrawerBody>
      </DrawerContent>
    </Drawer>
    <SettingsWindow origin={drawerOrigin} isOpen={panel === 'settings'} onClose={() => setPanel(null)} profile={
            <Flex align="center" gap={3}><Avatar name={user.name} bg="#dfeee9" color="teal.800" /><Box><Text fontWeight="700">{user.name || '访客'}</Text><Text color="gray.500" fontSize="sm">累计听歌 {listeningDuration(onlineUsers.find(member => member.id === user.id || member.sessionIds?.includes(user.id))?.listeningSeconds)}</Text></Box></Flex>
    }>
            <Section title="播放与音频">
            <div className="play-tools"><div ref={setSettingsHost} />
            <details><summary>键盘快捷键</summary><ShortcutSettings/></details></div>
            {studio.reason&&<Text fontSize="sm">{studio.reason}</Text>}
            <Box className="settings-section"><Text fontWeight="600" mb={2}>播放音质</Text><Text fontSize="sm" color="gray.500" mb={3}>只影响你的播放设备，房间里的其他人可以独立选择。</Text><Select value={quality} aria-label="个人音质" onChange={e => { const value = e.target.value as AudioQuality; setQuality(value); try { localStorage.setItem('music-party.audio-quality', value); } catch { } }}><option value="standard">标准</option><option value="higher">较高</option><option value="exhigh">极高</option><option value="lossless">无损</option><option value="hires">Hi-Res</option></Select></Box>
              <SoundExtras />
              {isRoomOwner && <AutoPlay />}
            </Section>
            <Section title="歌词"><LyricSettings /></Section>
            <Section title="外观与背景">
            <ThemeSettings />
              <BackgroundSettings />
            </Section>
            <Section title="一起听报告"><Button onClick={()=>setBook(1)}>打开个人听歌报告 ↗</Button><Calendar play={playId} total={listeningDuration(onlineUsers.find(member => member.id === user.id || member.sessionIds?.includes(user.id))?.listeningSeconds)}/><ListeningReport /><Affinity/></Section>
            {isRoomOwner&&<Section title="房间管理"><Rules members={onlineUsers}/></Section>}
            {isRoomOwner && <Section title="下载与曲库"><PersonalSync/><DownloadCenter /><Missing/></Section>}
            <Section title="账号与歌单" initial={!hasNeteaseLogin}>
            <Stack spacing={3}><Text fontWeight="600">音乐账号</Text><Text fontSize="sm" color="gray.500">绑定歌单，或登录自己的账号关注歌手、收藏歌曲。</Text>
              {apis.includes('NeteaseCloudMusic') && <NeteaseBinder />}{apis.includes('QQMusic') && <QQMusicBinder />}{apis.includes('Bilibili') && <BilibiliBinder />}
            </Stack>
            {apis.includes('NeteaseCloudMusic') && <ListeningSync />}
            <Box className="settings-section">
              <Text as="label" htmlFor="playlist-platform" fontWeight="600">歌单平台</Text>
              <Select mt={2} id="playlist-platform" value={playlistApi ?? ''} isDisabled={!boundApis.length} onChange={e => {
                setPlaylistApi(e.target.value);
                try { localStorage.setItem('music-party.playlist-platform', e.target.value); } catch { }
              }}>
                {!boundApis.length && <option value="">{platformError ? '平台列表加载失败，请刷新重试' : playlistApi === undefined ? '正在读取平台…' : '请先绑定音乐平台'}</option>}
                {boundApis.map(name => <option key={name} value={name}>{name}</option>)}
              </Select>
            </Box>
            <Box><Text fontWeight="600" mb={3}>修改昵称</Text><form onSubmit={async e => {
              e.preventDefault(); if (!newName.trim() || !conn.current) return;
              try { await conn.current.rename(newName.trim()); setUser(await getProfile()); setNewName(''); toast({ title: '昵称已更新', status: 'success' }); }
              catch { toast({ title: '修改失败，请重试', status: 'error' }); }
            }}><Flex gap={2}><Input aria-label="新昵称" placeholder="让朋友认出你" value={newName} maxLength={30} onChange={e => setNewName(e.target.value)} /><Button type="submit" colorScheme="teal">保存</Button></Flex></form></Box>
            </Section>
            <Section title="隐私与数据"><DataSettings/></Section>
            <Section title="聊天与邀请">
            <Box className="settings-section">
              <Text as="label" htmlFor="chat-fade">聊天消息淡出时间</Text>
              <Select id="chat-fade" mt={2} value={chatFadeMs} onChange={event => {
                setChatFadeMs(Number(event.target.value));
                try { localStorage.setItem('music-party.chat-fade-ms', event.target.value); } catch {}
              }}>
                <option value={30000}>30 秒</option><option value={60000}>1 分钟</option>
                <option value={180000}>3 分钟</option><option value={0}>永不淡出</option>
              </Select>
            </Box>
            <Button variant="outline" onClick={() => void invite()}>复制房间链接</Button>
            </Section>
    </SettingsWindow>
    <YearBook initial={book} close={()=>setBook(null)} play={playId} name={user.name} total={listeningDuration(onlineUsers.find(member=>member.id===user.id || member.sessionIds?.includes(user.id))?.listeningSeconds)}/>
    <CatalogBrowser target={catalog} onClose={() => setCatalog(undefined)} enqueue={(id, apiName = 'NeteaseCloudMusic') => enqueue(id, apiName)}
      authenticated={hasNeteaseLogin} onLogin={() => showDrawer('settings')} />
    {detail&&<SongDetail cover={detail.cover} id={detail.id} preview={detail.preview} close={()=>showDetail(undefined)} play={playId} owner={isRoomOwner}/>}
  </Box></DownloadAccessProvider></SongFavoritesProvider></StudioContext.Provider>;
}
