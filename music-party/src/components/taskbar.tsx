import { Box, Button, Flex, Switch, Text } from '@chakra-ui/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {useBrowserMedia,useMediaPreference} from './browsermedia';
import {EndpointSettings, useEndpointLink} from './endpointlink';
import { AUDIO_HELPER, helperToken } from '../api/mpv';

const key = 'music-party.mini-place.v1';
type Place = 'taskbar' | 'off' | 'float';
type Status = 'connecting' | 'shown' | 'waiting' | 'offline' | 'unpaired' | 'old' | 'busy' | 'follower';
type Command = 'pause' | 'next' | 'heart' | 'hide' | 'volumeUp' | 'volumeDown';
type Display = {
  duration: number; position: number; mpv: boolean; device: string; hasSong: boolean;
  track: string; title: string; artist: string; lyric: string; cover?: string;
  playing: boolean; canPause: boolean; canSkip: boolean; canHeart: boolean; liked: boolean;
};

function readPlace(): Place {
  try {
    const saved = localStorage.getItem(key);
    if (saved === 'off' || saved === 'taskbar' || saved === 'float') return saved;
    if (location.origin === 'http://127.0.0.1:5000' && helperToken() && /Windows/.test(navigator.userAgent)) return 'taskbar';
  } catch { }
  return 'float';
}

function singleLine(value: string, limit: number) {
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, limit);
}

// Send only the fixed-size BGR pixels. No signed URL or image decoder in the helper.
function thumbnail(url: string, done: (value: string, png: string) => void) {
  const image = new Image();
  image.crossOrigin = 'anonymous';
  image.referrerPolicy = 'no-referrer';
  image.onload = () => {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 48;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const ratio = 48 / Math.min(image.naturalWidth, image.naturalHeight);
      const w = image.naturalWidth * ratio, h = image.naturalHeight * ratio;
      ctx.drawImage(image, (48 - w) / 2, (48 - h) / 2, w, h);
      const raw = ctx.getImageData(0, 0, 48, 48).data;
      let bgr = '';
      for (let i = 0; i < raw.length; i += 4) bgr += String.fromCharCode(raw[i + 2], raw[i + 1], raw[i]);
      done(btoa(bgr), canvas.toDataURL('image/png'));
    } catch { /* A cross-origin image without CORS uses the music glyph. */ }
  };
  image.src = url;
  return () => { image.onload = null; image.removeAttribute('src'); };
}

type Snapshot = Omit<Display, 'cover'|'mpv'|'device'|'hasSong'> & {
  cover?: string; showBar: boolean; systemMedia: boolean; volumeLink: boolean; volumePercent?: number;
};
type Signal = { status?: string; action?: string; track?: string; at?: number };

function connect(initial: Snapshot, onStatus: (status: Status) => void, onCommand: (action: Command) => void,
  onMedia: (ready: boolean) => void, onSession: (session?: string) => void) {
  let current = initial;
  let ended = false;
  let active: AbortController | undefined;
  let retry: number | undefined;
  let delay = 800;
  let publish = () => {};
  const start = async () => {
    if (ended || active) return;
    const token = helperToken();
    if (!token) { onStatus('unpaired'); return; }
    const controller = new AbortController();
    active = controller;
    const session = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
    const post = (path: string, value: Snapshot) => fetch(AUDIO_HELPER + '/taskbar/' + path, {
      method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...value, session }), signal: controller.signal, credentials: 'omit', cache: 'no-store', redirect: 'error',
    });
    let sent = current;
    let sending = false;
    const flush = async () => {
      if (sending || controller.signal.aborted) return;
      sending = true;
      try {
        while (sent !== current && !controller.signal.aborted) {
          const value = current;
          const timeout = window.setTimeout(() => controller.abort(), 5000);
          try {
            const reply = await post('frame', value.cover && sent.cover === value.cover && sent.track === value.track
              ? { ...value, cover: undefined } : value);
            if (!reply.ok) throw new Error('frame');
            sent = value;
          } finally { window.clearTimeout(timeout); }
        }
      } catch { controller.abort(); }
      finally { sending = false; }
    };
    let timeout: number | undefined;
    let again = true;
    const guard = (ms: number) => {
      window.clearTimeout(timeout);
      timeout = window.setTimeout(() => controller.abort(), ms);
    };
    try {
      guard(6000);
      const health = await fetch(AUDIO_HELPER + '/health',{signal:controller.signal, credentials:'omit', cache:'no-store', redirect:'error'});
      if (!health.ok || !((await health.json()).taskbar >= 2)) {
        onStatus('old'); again = false; return;
      }
      const response = await post('connect', sent);
      if (response.status === 404 || response.status === 405 || response.status === 401) {
        onStatus(response.status === 401 ? 'unpaired' : 'old');
        again = false;
        return;
      }
      if (response.status === 409) { onStatus('busy'); return; }
      if (!response.ok || !response.body) throw new Error('stream');
      onSession(session);
      delay = 800;
      publish = () => { void flush(); };
      publish();
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (!ended && !controller.signal.aborted) {
        guard(42000);
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
        if (buffer.length > 16384) throw new Error('overflow');
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (!line || ended || controller.signal.aborted) continue;
          const signal: Signal = JSON.parse(line);
          if (signal.status === 'mediaReady' || signal.status === 'mediaOff') onMedia(signal.status === 'mediaReady');
          if (signal.status === 'shown' || signal.status === 'waiting') onStatus(signal.status);
          if (!signal.action || typeof signal.at !== 'number' || Math.abs(Date.now() - signal.at) > 3000) continue;
          if (signal.action === 'hide') { onCommand('hide'); continue; }
          if (signal.track !== current.track) continue;
          if (current.volumeLink && (signal.action === 'volumeDown' || signal.action === 'volumeUp') &&
            Math.abs(Date.now() - signal.at) < 700) onCommand(signal.action);
          if ((signal.action === 'pause' && current.canPause) || (signal.action === 'next' && current.canSkip) ||
            (signal.action === 'heart' && current.canHeart && !current.liked)) onCommand(signal.action);
        }
      }
      if (!ended) onStatus('offline');
    } catch { if (!ended) onStatus('offline'); }
    finally {
      window.clearTimeout(timeout);
      controller.abort();
      if (!ended) { onSession(); onMedia(false); }
      active = undefined;
      publish = () => {};
      if (!ended && again) {
        retry = window.setTimeout(start, delay);
        delay = Math.min(15000, delay * 2);
      }
    }
  };
  void start();
  return {
    update: (next: Snapshot) => { current = next; publish(); },
    stop: () => { ended = true; window.clearTimeout(retry); active?.abort(); },
  };
}

export function useTaskbarPlayer(data: Display, leader: boolean, action: (value: Command) => void) {
  const [place, setPlace] = useState<Place>('off');
  const [status, setStatus] = useState<Status>('connecting');
  const [generation, retry] = useState(0);
  const enabled = place === 'taskbar';
  const media = useMediaPreference();
  const link = useEndpointLink(data.device, leader);
  const [session, setSession] = useState<string>();
  const [mediaReady, setMedia] = useState(false);
  const systemMedia = leader && data.hasSong && media.enabled && data.mpv;
  const webMedia = leader && data.hasSong && media.enabled && !data.mpv;
  const live = leader && (enabled || systemMedia || link.linked);
  const [art, setArt] = useState<{ url: string; pixels: string; png: string }>();
  const browser = useBrowserMedia(webMedia,data,art && art.url === data.cover ? art.png : undefined, action);
  const showVolume = link.linked ? Math.round(link.endpoint!.percent) : undefined;
  const tick = systemMedia ? Math.floor(data.position / 4) : 0;
  const serial = useRef({ key: '', number: 0 });
  if (serial.current.key !== data.track) serial.current = { key: data.track, number: serial.current.number + 1 };
  const track = String(serial.current.number);
  const pixels = art && art.url === data.cover ? art.pixels : undefined;
  const snapshot: Snapshot = useMemo(() => ({
    track, title: singleLine(data.title, 180), artist: singleLine(data.artist, 160), lyric: singleLine(data.lyric, 240),
    showBar: enabled, systemMedia, volumeLink: link.linked, volumePercent: showVolume,
    position: systemMedia ? Math.min(86400, Math.max(0, data.position || 0)) : 0,
    duration: Math.min(86400, Math.max(0, data.duration || 0)),
    cover: pixels, playing: data.playing, canPause: data.canPause, canSkip: data.canSkip, canHeart: data.canHeart, liked: data.liked,
  }), [track, pixels, enabled, link.linked, showVolume, systemMedia, tick, data.duration, data.title, data.artist, data.lyric, data.playing, data.canPause, data.canSkip, data.canHeart, data.liked]);
  const latest = useRef(snapshot);
  latest.current = snapshot;
  const stream = useRef<ReturnType<typeof connect>>();
  const change = (value: Place) => {
    setPlace(value);
    try { localStorage.setItem(key, value); } catch { }
  };
  const command = useRef(action);
  command.current = value => {
    if (value === 'hide') change('off');
    else if (live && (value === 'volumeUp' || value === 'volumeDown')) link.step(value === 'volumeUp' ? 1 : -1,session);
    else if (live) action(value);
  };
  useEffect(() => {
    const reload = () => { setPlace(readPlace()); retry(n => n + 1); };
    const stored = (e: StorageEvent) => { if (!e.key || e.key === key || e.key === 'music-party.mpv-token') reload(); };
    const restore = (e: PageTransitionEvent) => { if (e.persisted) reload(); };
    const exit = () => {stream.current?.stop(); setSession(undefined); setMedia(false);};
    setPlace(readPlace());
    window.addEventListener('storage', stored);
    window.addEventListener('music-party-local-paired', reload);
    window.addEventListener('online', reload);
    window.addEventListener('pagehide', exit);
    window.addEventListener('pageshow', restore);
    return () => {
      window.removeEventListener('storage', stored);
      window.removeEventListener('music-party-local-paired', reload);
      window.removeEventListener('online', reload);
      window.removeEventListener('pagehide', exit);
      window.removeEventListener('pageshow', restore);
    };
  }, []);
  useEffect(() => {
    setSession(undefined);
    setMedia(false);
    if (!live) return;
    setStatus('connecting');
    const client = connect(latest.current, setStatus, value => command.current(value), setMedia, setSession);
    stream.current = client;
    return () => { client.stop(); stream.current = undefined; };
  }, [live, generation]);
  useEffect(() => { stream.current?.update(snapshot); }, [snapshot]);
  useEffect(() => {
    if (!live && !webMedia || !data.cover) { setArt(undefined); return; }
    const url = data.cover;
    return thumbnail(url, (pixels,png) => setArt({ url, pixels, png }));
  }, [live, webMedia, data.cover]);
  useEffect(() => {
    if (link.linked && (!leader || ['old','busy','unpaired','offline'].includes(status)))
      link.disable('连接已断开，请重新开启联动。');
  }, [leader, status, link.linked]);
  const mediaHint = !leader ? '由正在收听的标签页控制。' : !data.hasSong ? '播放歌曲时可使用媒体键。'
    : data.mpv ? mediaReady ? '已接入 Windows 媒体面板，耳机暂停只影响本机。'
      : status === 'old' || status === 'unpaired' ? '请更新并配对本地助手。' : '正在等待本地助手接入 Windows 媒体面板。'
    : browser ? '浏览器处理媒体键，暂停只影响本机。' : '当前浏览器不支持系统媒体控制。';
  const floating = () => {
    change('float');
    window.dispatchEvent(new Event('mp-mini'));
  };
  return {
    media, mediaHint, link, session, enabled, status: leader ? status : 'follower' as Status, floating,
    toggle: () => change(enabled ? 'off' : 'taskbar'),
    shortcut: () => {
      if (place === 'float' || (enabled && (status === 'old' || status === 'unpaired'))) floating();
      else change(enabled ? 'off' : 'taskbar');
    },
  };
}

const messages: Record<Status, string> = {
  connecting: '正在连接本地音频助手…',
  shown: '移到封面上显示控制键。暂停只影响本机。',
  waiting: '任务栏暂时没有安全空位，空出后会自动显示。',
  offline: '本地音频助手暂不可用，正在自动重连。',
  old: '请更新本地音频助手。当前仍可使用浮窗。',
  unpaired: '请先在上方的音频输出里配对本地助手，无需开启 mpv。',
  busy: '另一个播放页面在使用任务栏，释放后自动接入。',
  follower: '任务栏跟随正在收听的标签页。',
};

export function TaskbarSettings({ player }: { player: ReturnType<typeof useTaskbarPlayer> }) {
  return <Box>
    <Flex align="center" justify="space-between" wrap="wrap" gap={2}>
      <Text as="label" htmlFor="mp-taskbar" fontSize="sm">任务栏迷你播放器</Text>
      <Flex align="center" gap={3}>
        <Button variant="ghost" size="sm" onClick={player.floating}>打开浮窗</Button>
        <Switch id="mp-taskbar" size="sm" isChecked={player.enabled} onChange={player.toggle} />
      </Flex>
    </Flex>
    {player.enabled && <Text role="status" fontSize="sm" mt={1} opacity={.74}>{messages[player.status]}</Text>}
    <Flex align="center" justify="space-between" gap={2} mt={3}>
      <Text as="label" htmlFor="mp-system-media" fontSize="sm">系统媒体控制</Text>
      <Switch id="mp-system-media" size="sm" isChecked={player.media.enabled} onChange={player.media.toggle} />
    </Flex>
    {player.media.enabled && <Text role="status" fontSize="sm" mt={1} opacity={.74}>{player.mediaHint}</Text>}
    <EndpointSettings link={player.link} session={player.session}/>
  </Box>;
}
