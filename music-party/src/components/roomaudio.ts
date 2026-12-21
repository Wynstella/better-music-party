import { schedulePlayback } from '../utils/playbackscheduler';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AudioQuality, getPlayableMusic } from '../api/api';
import type { PreparedPlayback } from '../api/musichub';

export const usePlaybackLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

// Keep the original decoder and output path. No Web Audio capture or resampling
// graph. Every correction owns its cleanup, including when a deck gets reused.
export function correctBrowserClock(media: HTMLAudioElement, target: () => number, threshold = 1.5) {
  if (media.paused || media.seeking || media.readyState < 3 || media.ended) return;
  const originalVolume = media.volume;
  let timer: number;
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    window.clearTimeout(timer);
    document.removeEventListener('visibilitychange', finish);
    media.removeEventListener('pause', finish);
    media.removeEventListener('waiting', finish);
    media.removeEventListener('seeked', fadeIn);
    media.volume = originalVolume;
  };
  const fade = (from: number, to: number, duration: number, done: () => void) => {
    const start = performance.now();
    const step = () => {
      if (finished) return;
      const t = Math.min(1, (performance.now() - start) / duration);
      media.volume = from + (to - from) * t;
      if (t === 1) done();
      else timer = window.setTimeout(step, 12);
    };
    step();
  };
  function fadeIn() {
    window.clearTimeout(timer);
    media.removeEventListener('seeked', fadeIn);
    fade(0, originalVolume, 105, finish);
  }
  // Some streams expose only [0,0]. Seeking outside the available range
  // can send Chromium back to the beginning instead of the room position.
  const canSeek = (time: number) => {
    const ranges = media.seekable;
    for (let i = 0; i < ranges.length; i++) {
      if (ranges.start(i) <= time && time < ranges.end(i)) return true;
    }
    return false;
  };
  if (!canSeek(target())) return;
  // Throttled background timers must never leave a hidden player muted.
  const seek = () => {
    const next = Math.min(target(), Number.isFinite(media.duration) ? Math.max(0, media.duration - .1) : Infinity);
    if (!canSeek(next) || Math.abs(next - media.currentTime) < threshold) { finish(); return; }
    media.currentTime = next;
  };
  if (document.hidden) { seek(); return; }
  document.addEventListener('visibilitychange', finish);
  fade(originalVolume, 0, 75, () => {
    media.addEventListener('seeked', fadeIn);
    timer = window.setTimeout(fadeIn, 450);
    seek();
  });
  media.addEventListener('pause', finish);
  return finish;
}

type Source = { playbackId: string; url: string };
export type ResolvedAudioSource = Source & { roomUrl: string; quality: AudioQuality };
type OwnedMedia = ResolvedAudioSource & { media: HTMLAudioElement; started: boolean };
type Preparation = {
  cue: PreparedPlayback;
  quality: AudioQuality;
  media?: HTMLAudioElement;
  controller: AbortController;
  url?: string;
};

function emptyMedia(media: HTMLAudioElement) {
  media.pause();
  if (!media.hasAttribute('src')) return;
  media.removeAttribute('src');
  media.load();
}

function hasIntroBuffer(media: HTMLAudioElement) {
  if (media.readyState < 3 || media.seeking) return false;
  const position = media.currentTime;
  const required = Number.isFinite(media.duration) ? Math.min(media.duration, position + 1.5) : position + 1.5;
  const buffered = media.buffered;
  for (let index = 0; index < buffered.length; index++) {
    if (buffered.start(index) <= position + .05 && buffered.end(index) >= required - .02) return true;
  }
  return false;
}

export function useAudioDeck() {
  const first = useRef<HTMLAudioElement | null>(null);
  const second = useRef<HTMLAudioElement | null>(null);
  const current = useRef<HTMLAudioElement | null>(null);
  const [active, setActive] = useState(0);
  const attachFirst = useCallback((media: HTMLAudioElement | null) => {
    if (current.current === first.current) current.current = media;
    first.current = media;
  }, []);
  useEffect(() => {
    const slots = [first.current, second.current];
    return () => { for (const slot of slots) if (slot) emptyMedia(slot); };
  }, []);
  return {
    current, active, attachFirst, second,
    standby: () => current.current === first.current ? second.current : first.current,
    adopt(media: HTMLAudioElement, keep = false) {
      const old = current.current;
      current.current = media;
      setActive(media === second.current ? 1 : 0);
      if (!keep && old && old !== media) emptyMedia(old);
    },
  };
}

async function matchedSource(playback:string,signal:AbortSignal){
  try{
    const r=await fetch('/api/studio/match/'+encodeURIComponent(playback),{signal,cache:'no-store'});
    if(r.status===200)return (await r.json()).url as string;
  }catch{}
  return '';
}
type SourceOptions = {
  localMatch?:boolean;
  overlap?: number; notifyReady?: (id:string|null)=>void;
  deck: ReturnType<typeof useAudioDeck>;
  source: Source;
  preparedNext?: PreparedPlayback | null;
  id: string;
  service: string;
  quality: AudioQuality;
  externalAudio: boolean;
  roomPaused: boolean;
  localPause: boolean;
  syncVersion: number;
  canPlay: () => boolean;
  preparationDelay: () => number;
  positionPlayer: () => void;
  preserveIntro: () => boolean;
  onSource: (source: ResolvedAudioSource) => void;
  onPreparedSource: (source: ResolvedAudioSource) => void;
  onBufferingIntro: (buffering: boolean) => void;
  onTransition: () => void;
  onEmpty: () => void;
  onLoad: (media: HTMLAudioElement) => void;
  onQualityFallback: () => void;
  onPlayResult: (error: DOMException | undefined, gesture: boolean) => void;
};

export function useRoomAudioSource(options: SourceOptions) {
  const latest = useRef(options);
  latest.current = options;
  const standby = useRef<Preparation>();
  const fade = useRef<()=>void>();
  useEffect(()=>{ if(options.roomPaused || options.localPause || options.externalAudio) fade.current?.(); },
    [options.roomPaused, options.localPause, options.externalAudio]);
  useEffect(()=>()=>fade.current?.(),[]);
  const owned = useRef<OwnedMedia>();
  const startTimer = useRef<() => void>();
  const {
    source: { playbackId, url: roomUrl }, id, service, quality, externalAudio, preparedNext,
    roomPaused, localPause, syncVersion,
  } = options;
  const cueId = preparedNext?.playbackId;
  const cueUrl = preparedNext?.url;

  const activeSource = useCallback(() => {
    const entry = owned.current;
    const { deck, source, quality, externalAudio } = latest.current;
    if (entry && !externalAudio && entry.media === deck.current.current && entry.playbackId === source.playbackId
      && entry.roomUrl === source.url && entry.quality === quality) return entry;
  }, []);

  const tryStart = useCallback((gesture: boolean) => {
    const entry = activeSource();
    if (!entry || !latest.current.canPlay() || latest.current.preparationDelay() > 0) return;
    const { media } = entry;
    if (!media.paused || media.ended) return;
    const protect = !entry.started && latest.current.preserveIntro();
    if (!gesture && (protect ? !hasIntroBuffer(media) : media.readyState < 1 || media.seeking)) {
      if (protect) latest.current.onBufferingIntro(true);
      return;
    }
    if (gesture && !protect) latest.current.positionPlayer();
    latest.current.onBufferingIntro(false);
    // A click must reach play() in the same event stack to retain browser activation.
    void media.play().then(
      () => {
        if (activeSource() !== entry) return;
        entry.started = true;
        latest.current.onPlayResult(undefined, gesture);
      },
      (error: DOMException) => {
        if (activeSource() === entry && latest.current.canPlay() && error.name !== 'AbortError') {
          latest.current.onPlayResult(error, gesture);
        }
      },
    );
    return true;
  }, [activeSource]);

  const reconcilePlayback = useCallback(function reconcile() {
    startTimer.current?.();
    const entry = activeSource();
    if (!entry) return;
    const delay = latest.current.preparationDelay();
    if (!latest.current.canPlay() || delay > 0) {
      if (!entry.media.paused) entry.media.pause();
      latest.current.onBufferingIntro(false);
      if (latest.current.canPlay()) startTimer.current = schedulePlayback(reconcile, Math.ceil(delay));
      return;
    }
    tryStart(false);
  }, [activeSource, tryStart]);

  usePlaybackLayoutEffect(() => {
    const { deck } = latest.current;
    fade.current?.();
    const previousPlayer = deck.current.current;
    if (!previousPlayer) return;
    let player = previousPlayer;
    const controller = new AbortController();
    let metadataListener: (() => void) | undefined;
    owned.current = undefined;
    latest.current.onBufferingIntro(false);
    latest.current.onTransition();
    if (!roomUrl) {
      emptyMedia(player);
      latest.current.onSource({ url: '', playbackId, roomUrl, quality });
      latest.current.onEmpty();
      return;
    }

    const load = async () => {
      const prepared = standby.current;
      const takePrepared = prepared?.cue.playbackId === playbackId && prepared.cue.url === roomUrl
        && prepared.quality === quality && prepared.url && !prepared.media?.error && Boolean(prepared.media) !== externalAudio;
      let url = roomUrl;
      if (takePrepared && prepared?.url) {
        url = prepared.url;
        standby.current = undefined;
        if (prepared.media) {
          player = prepared.media;
          const seconds=latest.current.overlap??0;
          const mix=seconds>0 && !previousPlayer.paused && latest.current.canPlay() && player.readyState>=3;
          deck.adopt(player,mix);
          if(mix){
            const next=player, old=previousPlayer, base=old.volume;
            const start=performance.now();
            next.dataset.mixing='yes';
            next.volume=0;
            const done=()=>{
              clearInterval(timer);
              emptyMedia(old); old.volume=1; next.volume=1;delete next.dataset.mixing;
              fade.current=undefined;
            };
            const timer=window.setInterval(()=>{
              const t=Math.min(1,(performance.now()-start)/(seconds*1000));
              if(t>=1 || old.ended || next.error) { done();return; }
              old.volume=base*Math.cos(t*Math.PI/2);
              next.volume=Math.sin(t*Math.PI/2);
            },24);
            fade.current=done;
          }
        }
      } else {
        // Revoke the previous playback before awaiting an alternate quality URL.
        // Leave its position intact until the media resource is unloaded.
        emptyMedia(previousPlayer);
        if (prepared?.cue.playbackId === playbackId) {
          standby.current = undefined;
          if (prepared.media) emptyMedia(prepared.media);
        }
        const local=latest.current.localMatch && service==='NeteaseCloudMusic'?await matchedSource(playbackId,controller.signal):'';
        if(local)url=local;
        else if (service === 'NeteaseCloudMusic' && quality !== 'lossless') {
          try { url = (await getPlayableMusic(id, service, quality, controller.signal)).url || roomUrl; }
          catch { if (!controller.signal.aborted) latest.current.onQualityFallback(); }
        }
      }
      if (controller.signal.aborted) return;
      const source = { url, playbackId, roomUrl, quality };
      latest.current.onSource(source);
      if (externalAudio) return;
      if (!takePrepared) { player.volume=1;player.src = url; }
      const entry: OwnedMedia = { ...source, media: player, started: false };
      owned.current = entry;
      latest.current.onLoad(player);
      metadataListener = () => {
        if (activeSource() !== entry) return;
        latest.current.positionPlayer();
        reconcilePlayback();
      };
      if (takePrepared && player.readyState >= 1) metadataListener();
      else player.addEventListener('loadedmetadata', metadataListener, { once: true });
      for (const event of ['progress', 'canplay', 'canplaythrough', 'seeked']) player.addEventListener(event, reconcilePlayback);
      if (!takePrepared) player.load();
    };
    void load();
    return () => {
      owned.current = undefined;
      controller.abort();
      startTimer.current?.();
      if (metadataListener) player.removeEventListener('loadedmetadata', metadataListener);
      for (const event of ['progress', 'canplay', 'canplaythrough', 'seeked']) player.removeEventListener(event, reconcilePlayback);
    };
  }, [id, service, playbackId, roomUrl, quality, externalAudio, activeSource, reconcilePlayback]);

  usePlaybackLayoutEffect(reconcilePlayback, [reconcilePlayback, roomPaused, localPause, syncVersion]);

  useEffect(() => {
    const cue = latest.current.preparedNext;
    const media = externalAudio ? undefined : latest.current.deck.standby() ?? undefined;
    if (!cue || !cue.url || (!media && !externalAudio) || cue.playbackId === playbackId) return;
    const controller = new AbortController();
    const entry: Preparation = { cue, quality, media, controller };
    standby.current = entry;
    const prepare = async () => {
      let url = cue.url;
      const local=latest.current.localMatch&&cue.serviceName==='NeteaseCloudMusic'?await matchedSource(cue.playbackId,controller.signal):'';
      if(local)url=local;
      else if (cue.serviceName === 'NeteaseCloudMusic' && quality !== 'lossless') {
        try { url = (await getPlayableMusic(cue.id, cue.serviceName, quality, controller.signal)).url || cue.url; }
        catch { /* Direct playback can still use the original room source. */ }
      }
      if (controller.signal.aborted) return;
      entry.url = url;
      if (media) {
        const notify=()=>latest.current.notifyReady?.(media.readyState>=3 && !media.error ? cue.playbackId:null);
        for(const event of ['canplay','error','waiting']) media.addEventListener(event,notify,{signal:controller.signal});
        const heartbeat=window.setInterval(notify,5000);
        controller.signal.addEventListener('abort',()=>{clearInterval(heartbeat);latest.current.notifyReady?.(null);},{once:true});
        media.src = url;
        media.load();
      } else latest.current.onPreparedSource({ playbackId: cue.playbackId, url, roomUrl: cue.url, quality });
    };
    void prepare();
    return () => {
      controller.abort();
      // React cleans up the old effect before the new track's effect can adopt its buffer.
      if (latest.current.source.playbackId === cue.playbackId && entry.url
        && latest.current.quality === entry.quality && latest.current.externalAudio === externalAudio) return;
      if (standby.current === entry) standby.current = undefined;
      if (media && latest.current.deck.current.current !== media) emptyMedia(media);
    };
  }, [cueId, cueUrl, playbackId, quality, externalAudio]);

  useEffect(() => () => {
    standby.current?.controller.abort();
    standby.current = undefined;
  }, []);

  return { activeMedia: () => activeSource()?.media, playFromGesture: () => tryStart(true) };
}
