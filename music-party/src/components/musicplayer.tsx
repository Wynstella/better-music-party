import {PrecisionSettings,useDelayProfile,useRoomPrecision} from './syncprecision';
import type {Sampler} from '../utils/precision';
import {DesktopTools} from './desktop';
import {TaskbarSettings, useTaskbarPlayer} from './taskbar';
import {useAudioLeader,useRules,openSong} from './studio';
import { reportBeat } from './trackfx';
import { schedulePlayback, tracePlayback } from '../utils/playbackscheduler';
import { createPortal } from 'react-dom';
import { Wave } from './Wave';
import { MotionCover, useVisual } from './trackfx';
import { LyricStage } from './lyricstage';
import { stageLines } from '../utils/stagelyrics';
import { ArrowRightIcon } from '@chakra-ui/icons';
import { Box, Button, Flex, Heading, Icon, IconButton, Image, Slider, SliderThumb, SliderTrack, Stack, Text, Tooltip, VisuallyHidden, usePrefersReducedMotion, useToast } from '@chakra-ui/react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDisplayPrefs } from './displayprefs';
import type { AudioQuality } from '../api/api';
import type { Music, PreparedPlayback } from '../api/musichub';
import { OpenCatalog, SongMetadata } from './songrows';
import { PlaybackGlyph, ThumbUp } from './reactionicons';
import { MpvOutputSettings, useMpvOutput } from './mpvoutput';
import { useCoverPalette } from './usecoverpalette';
import { useArtworkAtmosphere, SceneCovered } from './atmosphere';
import { FavoriteSongButton, useSongFavorites } from './songfavorites';
import { correctBrowserClock, useAudioDeck, usePlaybackLayoutEffect, useRoomAudioSource, type ResolvedAudioSource } from './roomaudio';
import { planClockUpdate, type DriftSample, type SyncReason } from '../utils/playbackclock';
import { bilingualLyrics, formatTime, type LyricLine } from '../utils/playbacklyrics';
import { RoomTrackNotice, type OrderNotice } from './roomtracknotice';
import type { CoverPalette } from '../utils/covercolor';


type SeekDraft = { playbackId: string; position: number };
const seekKeys = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);
const nextTrackLeadSeconds = 5;
const coverTransitionMs = 640;
const trackTransitionMs = coverTransitionMs + 180;
const textTransitionMs = coverTransitionMs - 40;
const paletteDeadlineMs = 420;
const idleArtworkKey = 'idle';
function Lyrics({ lines, time, seek, plain }: { lines: LyricLine[]; time: number; seek: (time: number) => void; plain?: string }) {
  const viewport = useRef<HTMLDivElement>(null);
  const active = useRef<HTMLButtonElement>(null);
  const manualUntil = useRef(0);
  const activeIndex = lines.reduce((last, line, index) => line.time <= time ? index : last, -1);
  useEffect(() => {
    if (Date.now() < manualUntil.current || !viewport.current || !active.current) return;
    const container = viewport.current;
    container.scrollTo({ top: active.current.offsetTop - container.clientHeight / 2 + active.current.offsetHeight / 2, behavior: 'smooth' });
  }, [activeIndex, time]);
  return <Box className="lyrics-window soft-scroll" ref={viewport} aria-label="实时歌词"
    onWheel={() => { manualUntil.current = Date.now() + 3000; }} onTouchMove={() => { manualUntil.current = Date.now() + 3000; }}>
    {lines.length ? <Box py="72px">{lines.map((line, index) => <button key={`${line.time}-${index}`} ref={index === activeIndex ? active : undefined}
      className={`lyric-line ${index === activeIndex ? 'lyric-active' : ''}`} onClick={() => { manualUntil.current = 0; seek(line.time); }}
      title={`全房间跳到 ${formatTime(line.time)}`}>{line.text || '♪'}{line.translation && <small style={{ display: 'block', fontSize: '0.77em', fontWeight: 400 }}>{line.translation}</small>}</button>)}</Box>
      : plain ? <Text px={4} py={6} whiteSpace="pre-wrap" overflowWrap="anywhere" fontSize="lg">{plain}</Text>
      : <Flex h="full" align="center" justify="center" direction="column"><Text fontSize="24px" color="var(--player-color)">让旋律慢慢流淌</Text><Text fontSize="sm" color="gray.500" mt={3}>{time > 0 ? '这首歌暂时没有歌词' : '选一首歌，开启今天的派对'}</Text></Flex>}
  </Box>;
}

function LikeCount({ count }: { count: number }) {
  const [display, setDisplay] = useState<{ value: number; previous?: number }>({ value: count });
  if (display.value !== count) setDisplay({ value: count, previous: display.value });
  const previous = display.previous;
  return <Text key={count} as="span" fontSize="xs" className="reaction-count" aria-hidden="true"
    data-direction={previous === undefined ? undefined : count > previous ? 'up' : 'down'}>
    {previous !== undefined && <span className="reaction-count-outgoing">{previous}</span>}
    <span className="reaction-count-current">{count}</span>
  </Text>;
}

function RoomLikeButton({ count, liked, disabled, onLike }: {
  count: number; liked: boolean; disabled: boolean; onLike: () => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [failed, setFailed] = useState(false);
  const label = `${liked ? '已点赞' : '点赞'}，${count} 次`;
  const error = '点赞失败，请重试';
  const like = async () => {
    if (disabled || liked || pending) return;
    setPending(true);
    setAttempted(true);
    setFailed(false);
    try { await onLike(); }
    catch { setAttempted(false); setFailed(true); }
    finally { setPending(false); }
  };
  return <>
    <Tooltip label={failed ? error : label}>
      <IconButton size="sm" className={liked ? 'liked-button reaction-icon' : 'reaction-icon'} variant="soft" colorScheme="teal"
        icon={<Flex align="center" gap={1}>
          <span className="like-glyph" data-confirmed={liked && attempted} data-failed={failed}
            onAnimationEnd={event => { if (event.animationName === 'thumb-confirm') setAttempted(false); }}>
            <ThumbUp filled={liked} />
          </span>
          <LikeCount count={count} />
        </Flex>}
        isDisabled={disabled || liked || pending} aria-busy={pending} onClick={() => void like()}
        aria-label={failed ? `${label}。${error}` : label} aria-pressed={liked} />
    </Tooltip>
    <VisuallyHidden role="status">{failed ? error : ''}</VisuallyHidden>
  </>;
}

const TrackHeading = React.memo(function TrackHeading({ music, enqueuer, onOpen }: {
  music?: Music; enqueuer?: string; onOpen?: OpenCatalog;
}) {
  const linkedId = music?.matchedNeteaseId || (music?.serviceName === 'NeteaseCloudMusic' ? music.id : undefined);
  return <div className="open-room-song-meta">
    <Heading as="h1" className="open-room-song-title">{linkedId?<button className="mp-song" onClick={e=>openSong(linkedId,music,e.currentTarget)}>{music?.name}</button>:music?.name ?? '等待播放'}</Heading>
    {music && <div className="open-room-song-credits">{onOpen
      ? <SongMetadata music={music} onOpen={onOpen} />
      : [music.artists.join(' / '), music.album].filter(Boolean).join(' · ')}</div>}
    {enqueuer && <Text className="open-room-enqueuer">由 {enqueuer} 点播</Text>}
    {!music && <Text className="open-room-enqueuer">点击左下角点歌</Text>}
  </div>;
});

type Artwork = { key: string; name?: string; coverUrl?: string; entering?: boolean };

function CoverImage({ artwork }: { artwork: Artwork }) {
  return <Image src={artwork.coverUrl || undefined}
    fallback={<Box className="album-empty"><Text fontSize={{ base: '48px', md: '76px' }} aria-hidden="true">♫</Text></Box>}
    alt={artwork.name ? `${artwork.name} 专辑封面` : ''} w="full" h="full" objectFit="cover" />;
}

const TrackArtwork = React.memo(function TrackArtwork({ trackKey, name, coverUrl, decoding, reducedMotion, clip, playing }: {
  clip?:string; playing:boolean;
  trackKey: string; name?: string; coverUrl?: string; decoding: boolean; reducedMotion: boolean;
}) {
  const lastCover = useRef<Artwork>({ key: trackKey, name, coverUrl });
  const [artwork, setArtwork] = useState<{ key: string; entering: boolean; previous: Artwork[]; waiting: boolean }>({
    key: trackKey, entering: false, previous: [], waiting: false,
  });
  if (artwork.key !== trackKey) {
    const visible = artwork.waiting ? artwork.previous : [...artwork.previous, lastCover.current];
    const previous = reducedMotion ? [] : visible.filter(layer => layer.key !== trackKey).slice(-2);
    setArtwork({ key: trackKey, entering: previous.length > 0, previous, waiting: decoding && previous.length > 0 });
  }
  if (artwork.key === trackKey && artwork.waiting && !decoding) setArtwork({ ...artwork, waiting: false });
  const waiting = artwork.waiting && !reducedMotion;
  const current = { key: trackKey, name, coverUrl, entering: artwork.entering && !reducedMotion };
  usePlaybackLayoutEffect(() => { lastCover.current = current; });
  useEffect(() => {
    if (!artwork.entering) return;
    // Reserve a frame for the browser to start the dissolve after decoding.
    if (waiting) {
      const timeout = window.setTimeout(() => setArtwork(value => value.key === artwork.key
        ? { ...value, waiting: false } : value), 110);
      return () => window.clearTimeout(timeout);
    }
    const timer = window.setTimeout(() => setArtwork(value => value.key === artwork.key
      ? { ...value, entering: false, previous: [], waiting: false } : value), coverTransitionMs);
    return () => window.clearTimeout(timer);
  }, [artwork.key, artwork.entering, waiting]);
  return <div className="open-room-art" style={{ '--cover-duration': `${coverTransitionMs}ms` } as React.CSSProperties}>
    {[...(!reducedMotion ? artwork.previous : []), current].map(layer =>
      <div key={layer.key} className="room-track-art-layer" data-track-enter={layer.entering || undefined}
        data-decoding={layer.key === trackKey && waiting || undefined}
        data-track-idle={layer.key === idleArtworkKey || undefined}
        aria-hidden={layer.key !== trackKey || undefined}>
        <CoverImage artwork={layer} />
        {layer.key===trackKey && clip && <MotionCover key={clip} url={clip} playing={playing}/>}
      </div>,
    )}
  </div>;
});

type TrackView = { key: string; music?: Music; enqueuer?: string; time: number };

const TrackLyrics = React.memo(function TrackLyrics({ view, playing, seek }: {
  view: TrackView; playing: boolean; seek: (seconds: number) => Promise<void>;
}) {
  const { music, time } = view;
  const prefs = useDisplayPrefs();
  const romanLyrics = music?.romanLyrics ?? '';
  const lyrics = useMemo(
    () => bilingualLyrics(music?.lyrics ?? '', music?.translatedLyrics ?? '', romanLyrics),
    [music?.lyrics, music?.translatedLyrics, romanLyrics],
  );
  const lines = useMemo(
    () => stageLines(lyrics, music?.wordLyrics ?? '', music?.length ?? 0),
    [lyrics, music?.wordLyrics, music?.length],
  );
  const offsetTime = time + prefs.lyricOffset;
  const seekWithOffset = useCallback(
    (seconds: number) => seek(Math.max(0, seconds - prefs.lyricOffset)),
    [seek, prefs.lyricOffset],
  );
  const fallbackLyrics = useMemo(() => {
    if (prefs.showOriginal && prefs.showTranslation && !prefs.showRoman) return lyrics;
    return lyrics.map(line => {
      const secondary = [
        prefs.showTranslation ? line.translation : '',
        prefs.showRoman ? line.roman : '',
      ].filter(Boolean).join(' · ');
      return {
        time: line.time,
        text: prefs.showOriginal ? line.text : secondary,
        translation: prefs.showOriginal ? (secondary || undefined) : undefined,
      };
    });
  }, [lyrics, prefs.showOriginal, prefs.showTranslation, prefs.showRoman]);
  if (!music) return <div className="lyric-stage" aria-hidden="true" />;
  return <LyricStage
    lines={lines}
    time={offsetTime}
    playing={playing}
    seek={seekWithOffset}
    lyricSize={prefs.lyricSize}
    showOriginal={prefs.showOriginal}
    showTranslation={prefs.showTranslation}
    showRoman={prefs.showRoman}
  >
    <Lyrics
      lines={fallbackLyrics}
      plain={music.serviceName === 'LocalAudio' && prefs.showOriginal ? music.lyrics : undefined}
      time={fallbackLyrics.length ? offsetTime : time}
      seek={seconds => void seekWithOffset(seconds)}
    />
  </LyricStage>;
});

export const MusicPlayer = (props: {
  src: string; playtime: number; syncVersion: number; syncReason?: SyncReason; music?: Music; nextMusic?: Music; enqueuer?: string;
  displayMusic?: Music; displayEnqueuer?: string;
  nextClick: () => void; reset: () => void; seek: (seconds: number) => Promise<void>;
  likeCount: number; hasLiked: boolean; onLike: () => Promise<void>;
  onOpen: OpenCatalog;
  preparedForOverlap?: (id:string|null)=>void;
  sampleClock: Sampler;
  reportListening: (playbackId: string | null, position: number) => void;
  quality: AudioQuality;
  isRoomOwner: boolean; roomPaused: boolean; toggleRoomPlayback: () => Promise<void>;
  discoveryControl: React.ReactNode;
  orderNotices: OrderNotice[];
  queueControl: React.ReactNode;
  settingsHost: HTMLElement | null;
  queueOpen: boolean;
  overlayOpen: boolean;
  preparedNext?: PreparedPlayback | null;
}) => {
  const deck = useAudioDeck();
  const audio = deck.current;
  const clock = useRef({ position: 0, receivedAt: 0, paused: false });
  const locallyPaused = useRef(false);
  const [time, setTime] = useState(0);
  const [length, setLength] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [needsGesture, setNeedsGesture] = useState(false);
  const [resolvedSource, setResolvedSource] = useState<ResolvedAudioSource>();
  const [preparedOutput, setPreparedOutput] = useState<ResolvedAudioSource>();
  const [bufferingIntro, setBufferingIntro] = useState(false);
  const introPlaybackId = useRef('');
  const output=useAudioLeader();
  const {options:rules}=useRules();
  const [manualPause, setLocalPause] = useState(false);
  const localPause=manualPause||!output.leader;
  locallyPaused.current=localPause;
  const [prepUntilPerf, setPrepUntilPerf] = useState(0);
  const [, setScheduleTick] = useState(0);
  const [dragPosition, setDragPosition] = useState<SeekDraft | null>(null);
  const pendingSeek = useRef<SeekDraft | null>(null);
  const uiClock = useRef({ playbackId: '', position: 0, updatedAt: 0, rate: 1 });
  const capsuleRef = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState(false);
  const [keyboardFocus, setKeyboardFocus] = useState(false);
  const [touchExpanded, setTouchExpanded] = useState(false);
  const capsuleExpanded = props.queueOpen || hovered || keyboardFocus || touchExpanded || dragPosition !== null;

  useEffect(() => {
    if (!touchExpanded) return;
    const dismiss = (event: PointerEvent) => {
      if (!capsuleRef.current?.contains(event.target as Node)) setTouchExpanded(false);
    };
    document.addEventListener('pointerdown', dismiss, true);
    return () => document.removeEventListener('pointerdown', dismiss, true);
  }, [touchExpanded]);

  const syncedPlaybackId = useRef('');
  const drift = useRef<DriftSample>();
  const retries = useRef(0);
  const cancelCorrection = useRef<() => void>();
  const setArtworkAtmosphere = useArtworkAtmosphere();
  const setCovered = React.useContext(SceneCovered);
  useEffect(() => {
    setCovered(props.overlayOpen);
    return () => setCovered(false);
  }, [props.overlayOpen, setCovered]);
  const toast = useToast();
  const songId = props.music?.id ?? '';
  const playbackId = props.music?.playbackId ?? songId;
  const service = props.music?.serviceName ?? '';
  const startAt = props.music?.startAt ? Date.parse(props.music.startAt) : 0;
  const clockPositionAt = (now = performance.now()) => {
    const current = clock.current;
    return current.position + (current.paused ? 0 : (now - current.receivedAt) / 1000);
  };
  const delaySeconds = useRef(0);
  const targetPosition = (now = performance.now()) => {
    const room = clockPositionAt(now);
    return Math.max(0, room + (room > 0 ? delaySeconds.current : 0));
  };
  const prepRemainingMs = (now = performance.now()) => Math.max(0, -clockPositionAt(now) * 1000);
  const waitingForStart = prepUntilPerf > performance.now() || (syncedPlaybackId.current !== playbackId && (props.playtime < 0 || startAt > Date.now()));
  const reducedMotion = usePrefersReducedMotion();
  const lastView = useRef<TrackView>();
  const holdingView = Boolean(lastView.current && (props.music ? waitingForStart : props.displayMusic));
  const displayed = props.music ?? props.displayMusic;
  const key = displayed?.playbackId ?? displayed?.id ?? '';
  const view = holdingView && lastView.current ? lastView.current : {
    key, music: displayed, enqueuer: props.music ? props.enqueuer : props.displayEnqueuer,
    time: lastView.current?.key === key ? Math.max(0,time - (time>0?delaySeconds.current:0)) : Math.max(0, props.playtime),
  };
  const [cut, setCut] = useState<{ key: string; at: number; previous?: TrackView }>({ key: view.key, at: 0 });
  if (cut.key !== view.key) setCut({
    key: view.key, at: performance.now(),
    previous: !reducedMotion ? lastView.current : undefined,
  });
  useEffect(() => {
    if (!cut.previous) return;
    const timer = window.setTimeout(() => setCut(value => value.at === cut.at
      ? { ...value, previous: undefined } : value), textTransitionMs);
    return () => window.clearTimeout(timer);
  }, [cut.at, cut.previous]);
  const { palette, coverReady } = useCoverPalette(view.music?.coverUrl,
    holdingView && key !== view.key ? displayed?.coverUrl : props.nextMusic?.coverUrl);
  const [colorTarget, setColorTarget] = useState<{ palette?: CoverPalette; duration: number }>();
  const appliedColor = useRef<CoverPalette>();
  const resolvedUrl = [resolvedSource, preparedOutput].find(source =>
    source?.playbackId === playbackId && source.roomUrl === props.src && source.quality === props.quality)?.url ?? '';
  const nextOutput = props.preparedNext && preparedOutput?.playbackId === props.preparedNext.playbackId
    && preparedOutput.roomUrl === props.preparedNext.url && preparedOutput.quality === props.quality ? preparedOutput : undefined;
  const mpv = useMpvOutput({
    leader:output.leader,
    url: resolvedUrl,
    playbackId, position: targetPosition, paused: localPause || props.roomPaused || waitingForStart,
    preserveIntro: () => introPlaybackId.current === playbackId,
    next: nextOutput,
  });
  const mpvStateRef = useRef(mpv.state);
  mpvStateRef.current = mpv.state;
  const delay = useDelayProfile(output.leader,mpv.enabled,mpv.preferences.device,mpv.preferences.exclusive);
  delaySeconds.current = delay.ms/1000;
  const livePlayerPosition = (now = performance.now()) => {
    if (mpv.enabled) {
      const sample = mpv.state;
      if (sample.playbackId !== playbackId || !sample.active || sample.paused) return undefined;
      const maxDuration = sample.duration || (props.music?.length ?? 0) / 1000;
      const estimated = sample.position + Math.max(0, (now - sample.receivedAt) / 1000);
      return maxDuration > 0 ? Math.min(estimated, maxDuration) : estimated;
    }
    const player = browserAudio.activeMedia();
    return player && player.readyState >= 1 && !player.paused ? player.currentTime : undefined;
  };
  const snapUiTime = (nextPos: number, now = performance.now()) => {
    const clamped = Math.max(0, nextPos);
    uiClock.current = { playbackId, position: clamped, updatedAt: now, rate: 1 };
    setTime(clamped);
  };
  const positionPlayer = (force = false) => {
    const player = browserAudio.activeMedia();
    if (!player || player.readyState < 1 || player.currentSrc !== player.src) return;
    if (introPlaybackId.current === playbackId && player.currentTime < 2) return;
    const target = targetPosition();
    const max = Number.isFinite(player.duration) ? Math.max(0, player.duration - 0.1) : target;
    const desired = Math.min(target, max);
    const threshold = force ? 0.15 : 1.5;
    if (Math.abs(player.currentTime - desired) > threshold) player.currentTime = desired;
  };

  useEffect(() => {
    const now = performance.now();
    if (prepUntilPerf <= now) return;
    return schedulePlayback(() => setScheduleTick(value => value + 1), prepUntilPerf - now);
  }, [playbackId, prepUntilPerf]);

  usePlaybackLayoutEffect(() => {
    const resetSamples = () => {
      cancelCorrection.current?.();
      drift.current = undefined;
      retries.current = 0;
    };
    resetSamples();
    document.addEventListener('visibilitychange', resetSamples);
    return () => document.removeEventListener('visibilitychange', resetSamples);
  }, [playbackId, localPause, props.roomPaused, mpv.enabled, props.quality, props.src]);

  usePlaybackLayoutEffect(() => {
    const now = performance.now();
    const samePlayback = syncedPlaybackId.current === playbackId;
    const reason = !samePlayback ? 'track' : (props.syncReason ?? 'heartbeat');
    const incomingPos = reason === 'track' && props.playtime >= 0 && startAt > Date.now()
      ? -(startAt - Date.now()) / 1000 : props.playtime;
    if (reason === 'track') introPlaybackId.current = incomingPos <= .05 ? playbackId : '';
    if (reason === 'seek') introPlaybackId.current = '';
    const rawPosition=livePlayerPosition(now);
    const update = planClockUpdate({
      reason,
      position: incomingPos,
      now,
      live: rawPosition===undefined ? undefined : Math.max(0,rawPosition-delaySeconds.current),
      localPause: locallyPaused.current,
      roomPause: props.roomPaused,
      previous: drift.current,
    });
    drift.current = update.sample;
    let retry: (() => void) | undefined;
    if (!update.recheck) retries.current = 0;
    else if (retries.current++ < 3) retry = schedulePlayback(props.reset, 1250);
    else retries.current = 0;
    clock.current = { position: update.clockPosition, receivedAt: now, paused: props.roomPaused };
    if (update.prepareUntil !== undefined) setPrepUntilPerf(update.prepareUntil);
    if (update.visiblePosition !== undefined) snapUiTime(update.visiblePosition, now);
    let cancel: (() => void) | undefined;
    if (update.sync === 'correct') {
      tracePlayback('confirmed-drift', playbackId, { position: livePlayerPosition(now), roomPosition: incomingPos });
      if (mpv.enabled) {
        if ((livePlayerPosition(now) ?? 0) >= 2) mpv.sync(true);
      } else {
        const media = browserAudio.activeMedia();
        if (media && media.currentTime >= 2) cancel = correctBrowserClock(media, targetPosition);
      }
    } else if (update.sync) {
      if (update.sync === 'force') { positionPlayer(true); mpv.sync(introPlaybackId.current !== playbackId); }
      else { positionPlayer(); mpv.sync(); }
    }
    syncedPlaybackId.current = playbackId;
    cancelCorrection.current = () => { retry?.(); cancel?.(); };
    return () => { cancelCorrection.current?.(); cancelCorrection.current = undefined; };
  }, [props.playtime, props.syncVersion, playbackId]);
  useEffect(() => { setDragPosition(null); }, [playbackId]);

  const browserAudio = useRoomAudioSource({
    overlap: props.music?.overlapSeconds, notifyReady: props.preparedForOverlap,
    deck,
    localMatch:props.isRoomOwner&&rules.local,
    source: { url: output.leader?props.src:"", playbackId },
    preparedNext: output.leader?props.preparedNext:null,
    id: songId,
    service,
    quality: props.quality,
    externalAudio: mpv.enabled,
    roomPaused: props.roomPaused,
    localPause,
    syncVersion: props.syncVersion,
    canPlay: () => !locallyPaused.current && !props.roomPaused,
    preparationDelay: prepRemainingMs,
    positionPlayer: () => positionPlayer(true),
    preserveIntro: () => introPlaybackId.current === playbackId,
    onSource: setResolvedSource,
    onPreparedSource: setPreparedOutput,
    onBufferingIntro: setBufferingIntro,
    onTransition: () => {
      setLength((props.music?.length ?? 0) / 1000);
      setBuffered(0);
      setNeedsGesture(false);
      setPlaying(false);
    },
    onEmpty: () => { setTime(0); setLength(0); setBuffered(0); setNeedsGesture(false); setPlaying(false); },
    onLoad: player => {
      const duration = player.duration;
      setLength(Number.isFinite(duration) && duration > 0 ? duration : (props.music?.length ?? 0) / 1000);
      const ranges = player.buffered;
      setBuffered(ranges.length ? ranges.end(ranges.length - 1) : 0);
    },
    onQualityFallback: () => toast({ title: '所选音质暂时不可用，继续使用房间音源', status: 'info', duration: 3500 }),
    onPlayResult: (error, gesture) => {
      if (!error) setNeedsGesture(false);
      else if (error.name === 'NotAllowedError') setNeedsGesture(true);
      else if (gesture) toast({ title: '暂时无法播放，请稍后再试或切换音质', status: 'error' });
    },
  });

  const precision = useRoomPrecision({
    id: playbackId, active: playing && !localPause && !props.roomPaused && !waitingForStart,
    duration:length,delay,mpv:mpv.enabled,sample:props.sampleClock,
    live:now=>mpv.enabled && now-mpv.state.receivedAt>4700 ? undefined : livePlayerPosition(now),
    media:browserAudio.activeMedia,
    align:(position,receivedAt)=>{clock.current={position,receivedAt,paused:false};},
    seekMpv:()=>mpv.sync(true),
  });
  const listening = useRef({ playbackId, waitingForStart, mpv, browserAudio, report: props.reportListening });
  listening.current = { playbackId, waitingForStart, mpv, browserAudio, report: props.reportListening };
  // Recover a missed track broadcast even if this is the only tab in the room.
  // Only the server advances the queue. EOF can precede its transition slightly.
  const externalEnded = mpv.enabled && mpv.state.playbackId === playbackId &&
    !mpv.state.active && mpv.state.paused && mpv.state.position > 0 && !mpv.error;
  const requestSnapshot = useRef(props.reset);
  requestSnapshot.current = props.reset;
  useEffect(() => {
    if (!playbackId || localPause || props.roomPaused || waitingForStart) return;
    const player = mpv.enabled ? null : audio.current;
    let cancel: (() => void) | undefined;
    let recovering = false;
    const clear = () => { cancel?.(); recovering = false; };
    const recover = () => {
      if (recovering) return;
      cancel?.();
      recovering = true;
      tracePlayback(player ? 'ended' : 'mpv-ended', playbackId, {
        position: player?.currentTime ?? listening.current.mpv.state.position,
        duration: player?.duration ?? listening.current.mpv.state.duration,
        roomPosition: targetPosition(),
      });
      // Re-arm after each query so a thawed page never drains a backlog of probes.
      const delays = [350, 700, 1200, 2000, 3000, 4000, 5000];
      let attempt = 0;
      const query = () => {
        if (listening.current.playbackId !== playbackId || locallyPaused.current) return;
        if (player && (player !== listening.current.browserAudio.activeMedia() || !player.ended)) return;
        tracePlayback('end-query', playbackId);
        requestSnapshot.current();
        if (attempt < delays.length) cancel = schedulePlayback(query, delays[attempt++]);
      };
      query();
    };
    // A media event may be delivered late in a background tab. Check the
    // actual decoder at its predicted end, never advance based on a timer.
    const watchEnd = () => {
      if (!player || recovering) return;
      cancel?.();
      if (player.ended) { recover(); return; }
      if (player.paused || !Number.isFinite(player.duration)) return;
      cancel = schedulePlayback(watchEnd, Math.max(350, (player.duration - player.currentTime) * 1000 + 80));
    };
    const onPlaying = () => { clear(); watchEnd(); };
    player?.addEventListener('playing', onPlaying);
    player?.addEventListener('durationchange', watchEnd);
    player?.addEventListener('seeked', onPlaying);
    player?.addEventListener('ended', recover);
    if (externalEnded || player?.ended) recover();
    else watchEnd();
    return () => {
      clear();
      player?.removeEventListener('ended', recover);
      player?.removeEventListener('playing', onPlaying);
      player?.removeEventListener('durationchange', watchEnd);
      player?.removeEventListener('seeked', onPlaying);
    };
  }, [playbackId, deck.active, mpv.enabled, externalEnded, localPause, props.roomPaused, waitingForStart]);
  useEffect(() => {
    const player = audio.current;
    let reported: string | null = null;
    let lastMpvPosition: number | undefined;
    let sentAt = 0;
    const stop = () => {
      if (reported === null) return;
      reported = null;
      lastMpvPosition = undefined;
      listening.current.report(null, 0);
    };
    const sample = () => {
      const { playbackId: id, waitingForStart: waiting, mpv: output, browserAudio: browser, report } = listening.current;
      const position = output.enabled
        ? (output.preferences.volume > 0 && output.state.playbackId === id && output.state.active && !output.state.paused ? output.state.position : undefined)
        : (player && player === browser.activeMedia() && !player.muted && player.volume > 0 && !player.paused && !player.ended && !player.seeking && player.readyState >= 2
          ? player.currentTime : undefined);
      if (!id || waiting || position === undefined) { stop(); return; }
      const now = performance.now();
      if (reported === id && (output.enabled ? lastMpvPosition === position : now - sentAt < 1000)) return;
      if (output.enabled) lastMpvPosition = position;
      reported = id;
      sentAt = now;
      report(id, position);
    };
    const settlingEvents = ['pause', 'seeking', 'waiting', 'ended', 'emptied', 'error'];
    for (const event of settlingEvents) player?.addEventListener(event, stop);
    player?.addEventListener('timeupdate', sample);
    player?.addEventListener('volumechange', sample);
    player?.addEventListener('playing', sample);
    const timer = window.setInterval(sample, 1000);
    return () => {
      window.clearInterval(timer);
      for (const event of settlingEvents) player?.removeEventListener(event, stop);
      player?.removeEventListener('timeupdate', sample);
      player?.removeEventListener('volumechange', sample);
      player?.removeEventListener('playing', sample);
      stop();
    };
  }, [playbackId, mpv.enabled, deck.active]);

  useEffect(() => {
    if (!mpv.enabled) return;
    audio.current?.pause();
    const now = performance.now();
    const sample = mpv.state;
    if (sample.playbackId !== playbackId) { setPlaying(false); return; }
    const maxDuration = sample.duration || (props.music?.length ?? 0) / 1000;
    const isPlaying = sample.playbackId === playbackId && sample.active && !sample.paused;
    setPlaying(isPlaying);
    setLength(maxDuration);

    if (sample.playbackId !== playbackId || !sample.active) {
      snapUiTime(externalEnded ? sample.position : 0, now);
      return;
    }
    if (sample.paused) {
      snapUiTime(sample.position, now);
      return;
    }

    const estMpv = sample.position + Math.max(0, (now - sample.receivedAt) / 1000);
    const clampedMpv = maxDuration > 0 ? Math.min(estMpv, maxDuration) : estMpv;
    const clk = uiClock.current;
    const currentUi = clk.playbackId === playbackId
      ? clk.position + Math.max(0, (now - clk.updatedAt) / 1000) * clk.rate
      : clampedMpv;
    const err = clampedMpv - currentUi;

    if (clk.playbackId !== playbackId || Math.abs(err) >= 1.2) {
      snapUiTime(clampedMpv, now);
    } else {
      // Smoothly converge UI time toward mpv without ever stepping backwards.
      const rate = Math.max(0.92, Math.min(1.08, 1 + err * 0.35));
      uiClock.current = {
        playbackId,
        position: maxDuration > 0 ? Math.min(maxDuration, currentUi) : currentUi,
        updatedAt: now,
        rate,
      };
    }

  }, [mpv.enabled, mpv.state, playbackId, props.music?.length]);

  // Keep one UI clock for the lifetime of a playback. The mpv helper reports a
  // fresh sample every few seconds, so tying this timer to the sample object
  // repeatedly tears down and recreates it while a song is playing.
  useEffect(() => {
    if (!mpv.enabled) return;
    const timer = window.setInterval(() => {
      const tickNow = performance.now();
      const cur = uiClock.current;
      if (cur.playbackId !== playbackId) return;
      const sample = mpvStateRef.current;
      const maxDuration = sample.duration || (props.music?.length ?? 0) / 1000;
      const dt = Math.max(0, (tickNow - cur.updatedAt) / 1000);
      const advanced = cur.position + dt * cur.rate;
      const next = maxDuration > 0 ? Math.min(maxDuration, advanced) : advanced;
      cur.position = next;
      cur.updatedAt = tickNow;
      setTime(next);
    }, 120);
    return () => window.clearInterval(timer);
  }, [mpv.enabled, playbackId, props.music?.length]);

  useEffect(() => {
    if (mpv.enabled || !playing) return;
    const syncAudioTime = () => {
      const player = browserAudio.activeMedia();
      if (!player || player.seeking) return;
      const current = player.currentTime;
      if (Number.isFinite(current)) {
        setTime(prev => (current < prev && prev - current < 0.15 ? prev : current));
      }
    };
    syncAudioTime();
    const timer = window.setInterval(syncAudioTime, 120);
    return () => window.clearInterval(timer);
  }, [mpv.enabled, playing, playbackId]);

  usePlaybackLayoutEffect(() => { lastView.current = view; });
  usePlaybackLayoutEffect(() => {
    if ((view.music && !palette) || appliedColor.current === palette) return;
    const now = performance.now();
    const elapsed = cut.at ? now - cut.at : 0;
    // Keep the settled palette if a late image would launch another background transition.
    if (palette && appliedColor.current && elapsed > paletteDeadlineMs) return;
    const crossfade = Boolean(cut.at) && !reducedMotion;
    const duration = crossfade ? Math.max(0, trackTransitionMs - elapsed) : 0;
    appliedColor.current = palette;
    setColorTarget({ palette, duration });
    setArtworkAtmosphere({ colors: palette?.colors, beginsAt: now, endsAt: now + duration });
  }, [cut.at, palette, reducedMotion, setArtworkAtmosphere, view.music]);

  const togglePlayback = () => {
    if(!output.leader){setLocalPause(false);output.take();toast({title:'正在将播放切到本页',duration:1300});return;}
    if (mpv.enabled) {
      const paused = Boolean(resolvedUrl) && !localPause && !props.roomPaused && !waitingForStart;
      locallyPaused.current = paused; setLocalPause(paused);
      if (!paused && resolvedUrl && !props.roomPaused && !waitingForStart) props.reset();
      return;
    }
    const player = browserAudio.activeMedia();
    if (player && !player.paused) {
      locallyPaused.current = true; setLocalPause(true); player.pause();
      return;
    }
    locallyPaused.current = false; setLocalPause(false);
    if (browserAudio.playFromGesture()) props.reset();
  };
  const seek = async (seconds: number) => {
    if (!length || !props.music || !(props.isRoomOwner||rules.guestsSeek)) return;
    try { await props.seek(Math.min(seconds, Math.max(0, length - 1))); }
    catch { toast({ title: '同步进度失败，请重试', status: 'error' }); }
  };
  const playButton = <Tooltip label={playing ? '暂停本机收听' : '跟上房间进度，继续收听'}>
    <IconButton aria-label={playing ? '暂停本机收听' : '开始同步收听'} className="main-play-button"
      isDisabled={!props.music} onClick={togglePlayback} icon={<PlaybackGlyph playing={playing} rounded />} />
  </Tooltip>;
  const nextButton = <Tooltip label="全房间切到下一首">
    <IconButton aria-label="下一首" className="room-glass-button room-next-button" variant="ghost"
      icon={<ArrowRightIcon boxSize={4} />} onClick={props.nextClick} isDisabled={!props.music||!(props.isRoomOwner||rules.guestsSkip)} />
  </Tooltip>;
  const previous = !reducedMotion ? cut.previous : undefined;
  const views = previous ? [previous, view] : [view];
  const colorStyle = {
    '--track-ink': colorTarget?.palette ? `rgb(${colorTarget.palette.ink})` : undefined,
    '--track-glow': colorTarget?.palette ? `rgb(${colorTarget.palette.glow})` : undefined,
    '--track-color-duration': `${colorTarget?.duration ?? 0}ms`,
  } as React.CSSProperties;
  const duration = length || 1;
  const position = Math.min(duration, Math.max(0, dragPosition?.playbackId === playbackId ? dragPosition.position : time));
  const effects=useDisplayPrefs();
  const visualAudio=service==='NeteaseCloudMusic' || service==='LocalAudio';
  const analysis=useVisual(playbackId,'audio',visualAudio &&
    (effects.waveform || (effects.reactive && !reducedMotion) || (effects.leveling && !mpv.enabled)));
  const clip=useVisual(playbackId,'cover',service==='NeteaseCloudMusic' && effects.animatedCover && !reducedMotion);
  const preview=useMemo(()=>bilingualLyrics(view.music?.lyrics??'',view.music?.translatedLyrics??'',view.music?.romanLyrics??''),[view.music]);
  const line = preview.filter(l => l.time <= view.time + effects.lyricOffset).at(-1);
  const miniLyric = (effects.showOriginal && line?.text) || (effects.showTranslation && line?.translation)
    || (effects.showRoman && line?.roman) || '';
  const favorites = useSongFavorites();
  const current = !!props.music && !holdingView && view.key === playbackId;
  const linkedNeteaseId = current ? (props.music?.matchedNeteaseId || (service === 'NeteaseCloudMusic' ? songId : undefined)) : undefined;
  const cloudTrack = Boolean(linkedNeteaseId);
  const taskbar = useTaskbarPlayer({
    hasSong: current && (!mpv.enabled || (mpv.state.active && mpv.state.playbackId === playbackId)), duration: length, position: time, mpv: mpv.enabled, device: mpv.enabled ? mpv.preferences.device : 'auto',
    track: view.key, title: view.music?.name || '音趴', artist: view.music?.artists.join(' / ') || '等待点歌',
    cover: view.music?.coverUrl, lyric: props.roomPaused ? '房间已暂停' : manualPause ? '本机已暂停' : miniLyric,
    playing, canPause: current && !props.roomPaused, canSkip: current && (props.isRoomOwner || rules.guestsSkip),
    canHeart: cloudTrack && favorites.status === 'ready' && !favorites.pending.has(linkedNeteaseId!),
    liked: cloudTrack && favorites.ids.has(linkedNeteaseId!),
  }, output.leader, action => {
    if (!current || !output.leader) return;
    if (action === 'pause' && !props.roomPaused) togglePlayback();
    if (action === 'next' && (props.isRoomOwner || rules.guestsSkip)) props.nextClick();
    if (action === 'heart' && cloudTrack && !favorites.ids.has(songId)) void favorites.add(songId);
  });
  const peaks=effects.waveform?analysis?.peaks:undefined;
  const media = browserAudio.activeMedia();
  const gain=effects.leveling && !mpv.enabled ? analysis?.gain??1 : 1;
  useEffect(()=>{
    if(!media || mpv.enabled) return;
    const start=performance.now();
    const base=media.volume;
    let frame=0;
    const apply=()=>{
      if(media.dataset.mixing) { frame=requestAnimationFrame(apply);return; }
      const t=Math.min(1,(performance.now()-start)/1100);
      media.volume=Math.min(1,Math.max(0,base+(gain-base)*t));
      if(t<1) frame=requestAnimationFrame(apply);
    };
    if(gain!==base || media.dataset.mixing) apply();
    return ()=>cancelAnimationFrame(frame);
  },[media,gain,playbackId,mpv.enabled]);
  const playerRef=useRef<HTMLElement>(null);
  const visualClock=useRef({time,at:0});
  if(time!==visualClock.current.time) visualClock.current={time,at:performance.now()};
  useEffect(()=>{
    const el=playerRef.current, bass=analysis?.bass;
    const available=bass?.some(v=>v>0);
    reportBeat(!effects.reactive ? '已关闭' : reducedMotion ? '系统已开启减少动态效果' :
      !playbackId ? '等待播放' : !visualAudio ? '当前音源不支持分析' :
      !analysis ? '正在分析低频…' : !available ? '本曲暂无低频数据' :
      !playing ? '等待播放' : (mpv.enabled ? 'mpv' : '浏览器')+' · 封面光晕已同步');
    if(!el || !playing || !effects.reactive || !bass || !available || reducedMotion) return;
    let frame=0,prev=0;
    const tick=(now:number)=>{
      const sample=visualClock.current;
      const pos=media && !mpv.enabled?media.currentTime:sample.time+Math.min(.35,(now-sample.at)/1000);
      const energy=bass[Math.floor(pos*20)]??0;
      prev=Math.max(energy,prev*.88);
      el.style.setProperty('--kick',prev.toFixed(3));
      frame=requestAnimationFrame(tick);
    };
    frame=requestAnimationFrame(tick);
    return ()=>{cancelAnimationFrame(frame);el.style.removeProperty('--kick');};
  },[analysis,playing,effects.reactive,media,mpv.enabled,reducedMotion,service,playbackId]);
  const mpvClock = mpv.state;
  let remaining = 0;
  if (mpv.enabled) {
    if (mpvClock.playbackId === playbackId && mpvClock.active && !mpvClock.paused) {
      const trackLength = mpvClock.duration || (props.music?.length ?? 0) / 1000;
      remaining = trackLength - mpvClock.position - (performance.now() - mpvClock.receivedAt) / 1000;
    }
  } else if (media && !media.paused && !media.seeking && media.readyState >= 1 && media.currentSrc === media.src) {
    const trackLength = Number.isFinite(media.duration) && media.duration > 0 ? media.duration : (props.music?.length ?? 0) / 1000;
    remaining = trackLength - media.currentTime;
  }
  const upcoming = playing && props.music && resolvedUrl
    && !props.roomPaused && !localPause && !waitingForStart && dragPosition === null && !props.overlayOpen
    && remaining > 0 && remaining <= nextTrackLeadSeconds ? props.nextMusic : undefined;
  const updateSeek = (value: number) => {
    const draft = { playbackId, position: value };
    pendingSeek.current = draft;
    setDragPosition(draft);
  };
  const finishSeek = () => {
    const draft = pendingSeek.current;
    pendingSeek.current = null;
    setDragPosition(null);
    if (draft?.playbackId === playbackId) void seek(draft.position);
  };
  const status = !output.leader && playbackId?'其他标签页正在收听，点击播放接管':mpv.enabled && mpv.error ? 'mpv 输出未就绪，请查看音频输出设置。'
    : props.roomPaused ? '房间已暂停' : needsGesture ? '点击播放加入收听'
    : bufferingIntro ? '正在准备播放' : '';

  const forActiveMedia = (update: (media: HTMLAudioElement) => void) =>
    (event: React.SyntheticEvent<HTMLAudioElement>) => {
      if (event.currentTarget === browserAudio.activeMedia()) update(event.currentTarget);
    };

  return <>
    {[deck.attachFirst, deck.second].map((ref, slot) => <audio key={slot} ref={ref}
      data-testid={deck.active === slot ? 'room-audio' : undefined} preload="auto" aria-hidden="true"
      onTimeUpdate={forActiveMedia(player => {
        const current = player.currentTime;
        setTime(prev => current < prev && prev - current < 0.15 ? prev : current);
      })}
      onSeeked={forActiveMedia(player => setTime(player.currentTime))}
      onPlay={forActiveMedia(player => setPlaying(!player.paused))}
      onPause={forActiveMedia(player => { if (player.paused) setPlaying(false); })}
      onPlaying={forActiveMedia(player => tracePlayback('playing', playbackId, { position: player.currentTime, duration: player.duration }))}
      onEnded={forActiveMedia(player => {
        if (player.ended) { setPlaying(false); setTime(player.currentTime); }
      })}
      onDurationChange={forActiveMedia(player => {
        const duration = player.duration;
        setLength(duration && Number.isFinite(duration) ? duration : (props.music?.length ?? 0) / 1000);
      })}
      onProgress={forActiveMedia(player => {
        if (player.buffered.length) setBuffered(player.buffered.end(player.buffered.length - 1));
      })}
      onError={forActiveMedia(player => {
        if (player.getAttribute('src')) toast({ title: '音频暂时无法载入，请稍后再试或切换音质', status: 'error', duration: 4000 });
      })} />)}
    <DesktopTools taskbarActive={taskbar.enabled} name={view.music?.name??'等待播放'} artist={view.music?.artists.join(' / ')??''} cover={view.music?.coverUrl}
      lyric={miniLyric} playing={playing} owner={props.isRoomOwner} onAction={action=>{
        if(action==='pause')togglePlayback();
        else if(action==='next'&&props.isRoomOwner)props.nextClick();
        else if(action==='mini')taskbar.shortcut();
        else document.querySelector<HTMLButtonElement>(action==='heart'?'.favorite-button.reaction-icon':action==='discover'?'button[aria-label="点歌"]':'.open-room-header button[title*="全屏"]')?.click();
      }}/>
    <section ref={playerRef} className="open-room-player" aria-label="正在播放" style={colorStyle}>
      <div className="open-room-lyrics">
        <div className="room-track-heading-stack">
          {views.map(track => <div key={track.key} className="room-track-text-layer"
            data-track-text={track === previous ? 'outgoing' : previous ? 'incoming' : undefined}
            aria-hidden={track === previous || undefined}>
            <TrackHeading music={track.music} enqueuer={track.enqueuer} onOpen={track === view && !holdingView ? props.onOpen : undefined} />
          </div>)}
        </div>
        <div className="room-track-lyric-stack">
          {views.map(track => <div key={track.key} className="room-track-text-layer"
            data-track-text={track === previous ? 'outgoing' : previous ? 'incoming' : undefined}
            aria-hidden={track === previous || undefined} {...(track === previous ? { inert: '' } : {})}>
            <TrackLyrics view={track} playing={track === view && !holdingView && playing} seek={seek} />
          </div>)}
        </div>
      </div>
      <TrackArtwork clip={view.music?.id===songId ? clip?.url : undefined} playing={playing} trackKey={view.music ? `cover:${view.music.coverUrl ?? view.music.id}` : idleArtworkKey} name={view.music?.name}
        coverUrl={coverReady ? view.music?.coverUrl : undefined} decoding={Boolean(view.music?.coverUrl && !coverReady)}
        reducedMotion={reducedMotion} />
    </section>
    <footer
      className="open-room-footer"
      aria-label="播放和点歌"
      style={colorStyle}
    >
      <div className="open-room-discovery">
        {props.discoveryControl}
        <div className="open-room-reactions">
          <RoomLikeButton key={`like-${playbackId}`} count={props.likeCount} liked={props.hasLiked} disabled={!props.music} onLike={props.onLike} />
           <FavoriteSongButton key={linkedNeteaseId || songId} id={linkedNeteaseId || ''} name={props.music?.name ?? ''} inPlayer disabled={!linkedNeteaseId} />
        </div>
      </div>
      <RoomTrackNotice ordered={props.orderNotices} upcoming={upcoming} overlayOpen={Boolean(props.overlayOpen)} />
      <div className="open-room-dock-wrap" ref={capsuleRef} role="group" aria-label="播放控制" tabIndex={0}
        onPointerEnter={event => { if (event.pointerType !== 'touch') setHovered(true); }}
        onPointerLeave={() => setHovered(false)}
        onFocusCapture={event => { if (event.target.matches(':focus-visible')) setKeyboardFocus(true); }}
        onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget)) setKeyboardFocus(false); }}
        onPointerDownCapture={() => setKeyboardFocus(false)}
        onKeyDown={event => {
          if (event.key === 'Escape' && !props.queueOpen) {
            setTouchExpanded(false);
            setKeyboardFocus(false);
          } else if (event.key !== 'Escape') setKeyboardFocus(true);
        }}>
        {status && <Text role="status" className="open-room-dock-status">{status}</Text>}
        <div className="open-room-capsule" data-expanded={capsuleExpanded} data-progress-playing={playing && dragPosition === null}>
          {!capsuleExpanded && <button type="button" className="capsule-reveal" tabIndex={-1}
            aria-label="展开播放控制" onClick={() => setTouchExpanded(true)} />}
          <div className="open-room-capsule-controls">
            {playButton}
            {nextButton}
          </div>
          <div className="open-room-capsule-track">
            <Text className="open-room-capsule-title" noOfLines={1} title={view.music?.name}>{view.music?.name ?? '等待点歌'}</Text>
            <div className="open-room-progress">
              <time>{formatTime(position)}</time>
              <Slider aria-label="房间播放进度" getAriaValueText={formatTime} min={0} max={duration} step={1} value={position} isDisabled={!(props.isRoomOwner||rules.guestsSeek)||!length || !props.music}
                onChange={updateSeek} onChangeEnd={finishSeek}
                onKeyUp={event => { if (seekKeys.has(event.key) && pendingSeek.current) finishSeek(); }}
                focusThumbOnChange={false}>
                <Wave peaks={peaks??[]} position={position} duration={duration} lyrics={preview} dragging={dragPosition!==null}/>
                <SliderTrack opacity={peaks?.length ? 0 : 1} h="4px" className="open-room-track">
                  <Box position="absolute" inset={0} w={`${Math.min(100, buffered / duration * 100)}%`} className="open-room-buffer" />
                  <div className="open-room-track-fill" aria-hidden="true" style={{ transform: `scaleX(${position / duration})` }} />
                </SliderTrack>
                <SliderThumb boxSize="9px" className="open-room-track-thumb" />
              </Slider>
              <time className="open-room-duration">{formatTime(length)}</time>
            </div>
          </div>
          <div className="open-room-dock-actions">
            {props.queueControl}
          </div>
        </div>
      </div>
    </footer>
    {props.settingsHost && createPortal(<Stack spacing={0}>
      {props.isRoomOwner && <Flex align="center" justify="space-between"><Text fontSize="sm">房间播放</Text><Button className="room-glass-button room-pause-control" size="sm"
        onClick={() => void props.toggleRoomPlayback()} aria-label={props.roomPaused ? '全房间恢复播放' : '全房间暂停'}
        leftIcon={<PlaybackGlyph playing={!props.roomPaused} small />}>
        {props.roomPaused ? '恢复全房间播放' : '暂停全房间'}
      </Button></Flex>}
      <Flex align="center" justify="space-between"><Text fontSize="sm">音频输出</Text><MpvOutputSettings output={mpv} pauseBrowser={() => { audio.current?.pause(); setNeedsGesture(false); }} />
      </Flex>
    <TaskbarSettings player={taskbar} />
    <PrecisionSettings sync={precision}/>
    </Stack>, props.settingsHost)}
  </>;
};
