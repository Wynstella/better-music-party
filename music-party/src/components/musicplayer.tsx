import { LyricStage } from './lyricstage';
import { stageLines } from '../utils/stagelyrics';
import { ArrowRightIcon, RepeatIcon, ViewIcon } from '@chakra-ui/icons';
import { Box, Button, Flex, Heading, Icon, IconButton, Image, Modal, ModalBody, ModalCloseButton, ModalContent, ModalOverlay, Select, Slider, SliderFilledTrack, SliderThumb, SliderTrack, Text, Tooltip, useDisclosure, useToast } from '@chakra-ui/react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AudioQuality, getPlayableMusic } from '../api/api';
import { Music } from '../api/musichub';
import { ArtistLinks, OpenCatalog, usableId } from './songrows';
import { Heart, ThumbUp } from './reactionicons';
import { MpvOutputSettings, useMpvOutput } from './mpvoutput';
import { coverPalette, CoverPalette } from '../utils/covercolor';
import { useArtworkAtmosphere } from './atmosphere';
import { useSongFavorites } from './songfavorites';

type LyricLine = { time: number; text: string; translation?: string };
const qualities: { value: AudioQuality; label: string }[] = [
  { value: 'standard', label: '标准' }, { value: 'higher', label: '较高' }, { value: 'exhigh', label: '极高' },
  { value: 'lossless', label: '无损' }, { value: 'hires', label: 'Hi-Res' },
];
function parseLyrics(source: string): LyricLine[] {
  const lines: LyricLine[] = [];
  for (const row of source.split(/\r?\n/)) {
    const text = row.replace(/\[\d+:\d+(?:[.:]\d+)?\]/g, '').trim();
    for (const tag of Array.from(row.matchAll(/\[(\d+):(\d+)(?:[.:](\d+))?\]/g))) {
      lines.push({ time: Number(tag[1]) * 60 + Number(tag[2]) + (tag[3] ? Number(`0.${tag[3]}`) : 0), text });
    }
  }
  return lines.sort((a, b) => a.time - b.time);
}
function bilingualLyrics(original: string, translated: string): LyricLine[] {
  const lines = parseLyrics(original);
  const translations = parseLyrics(translated).filter(line => line.text);
  let cursor = 0;
  for (let i = 0; i < lines.length && cursor < translations.length; i++) {
    const line = lines[i];
    if (!line.text) continue;
    while (cursor < translations.length && translations[cursor].time < line.time - 0.12) cursor++;
    const match = translations[cursor];
    if (!match || Math.abs(match.time - line.time) > 0.12) continue;
    const next = lines[i + 1];
    if (next && Math.abs(next.time - match.time) < Math.abs(line.time - match.time)) continue;
    if (match.text !== line.text && /[\u3400-\u9fff]/.test(match.text)) line.translation = match.text;
    cursor++;
  }
  return lines;
}
function formatTime(value: number) {
  const seconds = Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function Lyrics({ lines, time, seek }: { lines: LyricLine[]; time: number; seek: (time: number) => void }) {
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
      title={`全房间跳到 ${formatTime(line.time)}`}>{line.text || '♪'}{line.translation && <small style={{ display: 'block', fontSize: '0.77em', fontWeight: 400 }}>{line.translation}</small>}</button>)}</Box> : <Flex h="full" align="center" justify="center" direction="column"><Text fontSize="24px" color="var(--player-color)">让旋律慢慢流淌</Text><Text fontSize="sm" color="gray.500" mt={3}>{time > 0 ? '这首歌暂时没有歌词' : '选一首歌，开启今天的派对'}</Text></Flex>}
  </Box>;
}

export const MusicPlayer = (props: {
  src: string; playtime: number; syncVersion: number; music?: Music; enqueuer?: string;
  nextClick: () => void; reset: () => void; seek: (seconds: number) => Promise<void>;
  canFavorite: boolean; onLogin: () => void;
  likeCount: number; hasLiked: boolean; onLike: () => Promise<void>;
  onOpen: OpenCatalog;
  reportListening: (playbackId: string | null, position: number) => void;
  isRoomOwner: boolean; roomPaused: boolean; toggleRoomPlayback: () => Promise<void>;
}) => {
  const audio = useRef<HTMLAudioElement>(null);
  const clock = useRef({ position: 0, receivedAt: 0 });
  const locallyPaused = useRef(false);
  const [time, setTime] = useState(0);
  const [length, setLength] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [needsGesture, setNeedsGesture] = useState(false);
  const [quality, setQuality] = useState<AudioQuality>('lossless');
  const [qualityBusy, setQualityBusy] = useState(false);
  const [resolvedSource, setResolvedSource] = useState({ url: '', playbackId: '' });
  const [localPause, setLocalPause] = useState(false);
  const [, setScheduleTick] = useState(0);
  const [likeBusy, setLikeBusy] = useState(false);
  const favorites = useSongFavorites();
  const [dragPosition, setDragPosition] = useState<number | null>(null);
  const [palette, setPalette] = useState<CoverPalette>();
  const setArtworkAtmosphere = useArtworkAtmosphere();
  const accent = palette?.ink ?? 'var(--theme-ink-rgb, 28, 73, 57)';
  const toast = useToast();
  const fullscreen = useDisclosure();
  const songId = props.music?.id ?? '';
  const favorited = favorites.ids.has(songId);
  const favoriteBusy = favorites.pending.has(songId);
  const playbackId = props.music?.playbackId ?? songId;
  const service = props.music?.serviceName ?? '';
  const startAt = props.music?.startAt ? Date.parse(props.music.startAt) : 0;
  const waitingForStart = startAt > Date.now();
  const lyrics = useMemo(() => bilingualLyrics(props.music?.lyrics ?? '', props.music?.translatedLyrics ?? ''), [props.music?.lyrics, props.music?.translatedLyrics]);
  const animatedLines = useMemo(() => stageLines(lyrics, props.music?.wordLyrics ?? '', props.music?.length ?? 0), [lyrics, props.music?.wordLyrics, props.music?.length]);
  const targetPosition = () => Math.max(0, clock.current.position + (performance.now() - clock.current.receivedAt) / 1000 - Math.max(0, (startAt - Date.now()) / 1000));
  const mpv = useMpvOutput({ url: resolvedSource.playbackId === playbackId ? resolvedSource.url : '', playbackId, position: targetPosition, paused: localPause || props.roomPaused || waitingForStart });
  const listening = useRef({ playbackId, waitingForStart, mpv, report: props.reportListening });
  listening.current = { playbackId, waitingForStart, mpv, report: props.reportListening };
  useEffect(() => {
    const player = audio.current;
    let reported: string | null = null;
    let sentAt = 0;
    const stop = () => {
      if (reported === null) return;
      reported = null;
      listening.current.report(null, 0);
    };
    const sample = () => {
      const { playbackId: id, waitingForStart: waiting, mpv: output, report } = listening.current;
      const position = output.enabled
        ? (output.state.active && !output.state.paused ? output.state.position : undefined)
        : (player && !player.paused && !player.ended && !player.seeking && player.readyState >= 2 ? player.currentTime : undefined);
      if (!id || waiting || position === undefined) { stop(); return; }
      const now = performance.now();
      if (reported === id && now - sentAt < 3500) return;
      reported = id;
      sentAt = now;
      report(id, position);
    };
    const settlingEvents = ['pause', 'seeking', 'waiting', 'ended', 'emptied', 'error'];
    for (const event of settlingEvents) player?.addEventListener(event, stop);
    player?.addEventListener('timeupdate', sample);
    player?.addEventListener('playing', sample);
    const timer = window.setInterval(sample, 1000);
    return () => {
      window.clearInterval(timer);
      for (const event of settlingEvents) player?.removeEventListener(event, stop);
      player?.removeEventListener('timeupdate', sample);
      player?.removeEventListener('playing', sample);
      stop();
    };
  }, [playbackId, mpv.enabled]);
  const positionPlayer = () => {
    const player = audio.current;
    if (!player || player.readyState < 1) return;
    const target = targetPosition();
    const max = Number.isFinite(player.duration) ? Math.max(0, player.duration - 0.1) : target;
    if (Math.abs(player.currentTime - target) > 1.5) player.currentTime = Math.min(target, max);
  };

  const wasPlayingAtRoomPause = useRef(false);
  useEffect(() => {
    const player = audio.current;
    if (!player || mpv.enabled) return;
    if (props.roomPaused) {
      wasPlayingAtRoomPause.current = !player.paused;
      if (!player.paused) player.pause();
      return;
    }
    if (wasPlayingAtRoomPause.current && !localPause && props.src) {
      wasPlayingAtRoomPause.current = false;
      positionPlayer();
      void player.play().catch(() => setNeedsGesture(true));
    }
  }, [props.roomPaused, mpv.enabled, localPause, props.src]);

  useEffect(() => {
    if (!startAt || startAt <= Date.now()) return;
    const timer = window.setTimeout(() => setScheduleTick(value => value + 1), startAt - Date.now());
    return () => window.clearTimeout(timer);
  }, [playbackId, startAt]);

  useEffect(() => {
    try { const stored = localStorage.getItem('music-party.audio-quality'); if (qualities.some(item => item.value === stored)) setQuality(stored as AudioQuality); } catch { }
  }, []);
  useEffect(() => {
    clock.current = { position: props.playtime, receivedAt: performance.now() };
    if (!locallyPaused.current) positionPlayer();
    mpv.sync();
  }, [props.playtime, props.syncVersion, playbackId]);
  useEffect(() => { setDragPosition(null); }, [playbackId]);

  useEffect(() => {
    const player = audio.current;
    if (!player) return;
    let cancelled = false;
    let startTimer: number | undefined;
    let metadataListener: (() => void) | undefined;
    setQualityBusy(false);
    if (!props.src) {
      setResolvedSource({ url: '', playbackId });
      player.pause(); player.removeAttribute('src'); player.load();
      setTime(0); setLength(0); setBuffered(0); setNeedsGesture(false);
      return;
    }
    const load = async () => {
      let url = props.src;
      if (service === 'NeteaseCloudMusic' && quality !== 'lossless') {
        setQualityBusy(true);
        try { url = (await getPlayableMusic(songId, service, quality)).url; }
        catch (e) { if (!cancelled) toast({ title: '所选音质暂时不可用，继续使用房间音源', status: 'info', duration: 3500 }); }
      }
      if (cancelled) return;
      setQualityBusy(false);
      setResolvedSource({ url, playbackId });
      if (mpv.enabled) { player.pause(); player.removeAttribute('src'); player.load(); return; }
      player.src = url;
      setBuffered(0);
      metadataListener = () => {
        positionPlayer();
        const play = () => {
          if (cancelled || locallyPaused.current || props.roomPaused) return;
          positionPlayer();
          void player.play().catch((e: DOMException) => {
            if (!cancelled && e.name === 'NotAllowedError') setNeedsGesture(true);
          });
        };
        if (startAt > Date.now()) {
          player.pause();
          startTimer = window.setTimeout(play, startAt - Date.now());
        } else play();
      };
      player.addEventListener('loadedmetadata', metadataListener, { once: true });
      player.load();
    };
    void load();
    return () => { cancelled = true; if (startTimer !== undefined) window.clearTimeout(startTimer); if (metadataListener) player.removeEventListener('loadedmetadata', metadataListener); };
  }, [props.src, songId, playbackId, service, quality, toast, mpv.enabled, startAt, props.roomPaused]);

  useEffect(() => {
    if (!mpv.enabled) return;
    audio.current?.pause();
    setPlaying(mpv.state.active && !mpv.state.paused);
    setTime(mpv.state.position);
    setLength(mpv.state.duration || (props.music?.length ?? 0) / 1000);
    const receivedAt = performance.now();
    const timer = window.setInterval(() => {
      if (mpv.state.active && !mpv.state.paused) setTime(mpv.state.position + (performance.now() - receivedAt) / 1000);
    }, 200);
    return () => window.clearInterval(timer);
  }, [mpv.enabled, mpv.state, props.music?.length]);

  useEffect(() => {
    const cover = props.music?.coverUrl;
    setPalette(undefined);
    if (!cover) return;
    let cancelled = false;
    const img = new window.Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas'); canvas.width = 192; canvas.height = 192;
        const context = canvas.getContext('2d'); if (!context) return;
        context.drawImage(img, 0, 0, canvas.width, canvas.height);
        if (!cancelled) setPalette(coverPalette(canvas));
      } catch { /* Unreadable covers use the theme's tonal mesh instead. */ }
    };
    img.src = cover;
    return () => { cancelled = true; };
  }, [props.music?.coverUrl]);

  useEffect(() => {
    if (palette) document.documentElement.style.setProperty('--cover-rgb', palette.glow);
    else document.documentElement.style.removeProperty('--cover-rgb');
    return () => { document.documentElement.style.removeProperty('--cover-rgb'); };
  }, [palette]);

  useEffect(() => {
    setArtworkAtmosphere({ key: playbackId, colors: palette?.colors });
  }, [playbackId, palette, setArtworkAtmosphere]);

  const togglePlayback = async () => {
    if (mpv.enabled) {
      const paused = !localPause;
      locallyPaused.current = paused; setLocalPause(paused);
      if (!paused) props.reset();
      return;
    }
    const player = audio.current; if (!player || !props.src) return;
    if (!player.paused) { locallyPaused.current = true; setLocalPause(true); player.pause(); return; }
    locallyPaused.current = false; setLocalPause(false); positionPlayer(); props.reset();
    try { await player.play(); setNeedsGesture(false); } catch { toast({ title: '暂时无法播放，请重新同步或切换音质', status: 'error' }); }
  };
  const seek = async (seconds: number) => {
    if (!length || !props.music) return;
    try { await props.seek(Math.min(seconds, Math.max(0, length - 1))); }
    catch { toast({ title: '同步进度失败，请重试', status: 'error' }); }
  };
  const like = async () => {
    if (props.hasLiked || likeBusy || !props.music) return;
    setLikeBusy(true);
    try { await props.onLike(); } catch { toast({ title: '点赞失败，请重试', status: 'error' }); }
    finally { setLikeBusy(false); }
  };
  const transport = <Flex justify="center" align="center" gap={5} mb={5}>
            <Tooltip label="重新对齐房间进度"><IconButton aria-label="同步进度" variant="ghost" icon={<RepeatIcon boxSize={5} />} onClick={props.reset} isDisabled={!props.music} /></Tooltip>
            <Tooltip label={playing ? '暂停本机收听' : '跟上房间进度，继续收听'}><IconButton aria-label={playing ? '暂停本机收听' : '开始同步收听'} className="main-play-button" isDisabled={!props.music} onClick={() => void togglePlayback()}
              icon={<Icon viewBox="0 0 24 24" boxSize={6}>{playing ? <path fill="currentColor" d="M6 4h4v16H6zm8 0h4v16h-4z" /> : <path fill="currentColor" d="M7 3v18l15-9z" />}</Icon>} /></Tooltip>
            <Tooltip label="全房间切到下一首"><IconButton aria-label="下一首" variant="ghost" icon={<ArrowRightIcon boxSize={5} />} onClick={props.nextClick} isDisabled={!props.music} /></Tooltip>
          </Flex>;
  const stage = <LyricStage lines={animatedLines} time={time} playing={playing} seek={seek}><Lyrics lines={lyrics} time={time} seek={seconds => void seek(seconds)} /></LyricStage>;
  const cover = <Image src={props.music?.coverUrl || undefined} fallback={<Box className="album-empty"><Text fontSize="88px">♫</Text><Text fontSize="11px" letterSpacing=".25em">YOUR NEXT FAVORITE</Text></Box>} alt={props.music ? `${props.music.name} 专辑封面` : '等待播放'} w="full" h="full" objectFit="cover" />;

  return <>
    <audio ref={audio} data-testid="room-audio" preload="auto" onTimeUpdate={() => { if (!mpv.enabled) setTime(audio.current?.currentTime ?? 0); }} onPlay={() => { if (!mpv.enabled) setPlaying(true); }} onPause={() => { if (!mpv.enabled) setPlaying(false); }}
      onDurationChange={() => { if (mpv.enabled) return; const duration = audio.current?.duration; setLength(duration && Number.isFinite(duration) ? duration : (props.music?.length ?? 0) / 1000); }}
      onProgress={() => { const ranges = audio.current?.buffered; if (ranges?.length) setBuffered(ranges.end(ranges.length - 1)); }}
      onError={() => { if (audio.current?.getAttribute('src')) toast({ title: '音频暂时无法载入，请切换音质或重新同步', status: 'error', duration: 4000 }); }} />
    <section className={`immersive-player glass ${playing ? 'is-playing' : ''}`} style={{ '--cover-ink': `rgb(${accent})`, '--player-tint': `rgba(${accent}, .2)`, '--player-glow': palette?.glow ?? 'var(--theme-rgb)' } as React.CSSProperties}>
      {props.music?.coverUrl && <img className="album-backdrop" src={props.music.coverUrl} alt="" aria-hidden="true" />}
      <div className="player-scrim" />
      <Box position="relative" zIndex={1}>
        <Flex align="center" justify="space-between" mb={5}><Flex gap={2} align="center" className="now-playing-badge"><Box className={playing ? 'equalizer' : 'equalizer idle'} aria-hidden="true"><i /><i /><i /></Box><Text>{playing ? '正在一起听' : props.music ? '准备好就开始' : '等待下一首好歌'}</Text></Flex><IconButton variant="ghost" size="sm" aria-label="沉浸播放视图" icon={<ViewIcon />} onClick={fullscreen.onOpen} /></Flex>
        <div className="player-stage">
          <Box className="album-column"><button className="album-art" onClick={fullscreen.onOpen} aria-label="放大封面与歌词">{cover}</button>
            <Heading fontSize={{ base: '24px', md: '32px' }} lineHeight="1.25" mt={5} noOfLines={2}>{props.music?.name ?? '等一首，心动的歌'}</Heading>
            <Box fontSize="18px" color="gray.600" mt={2} overflowWrap="anywhere">{props.music ? <>
              <ArtistLinks artists={props.music.artistRefs} names={props.music.artists} onOpen={props.onOpen} />
              {props.music.album && <><span aria-hidden="true"> · </span>{usableId(props.music.albumId) ?
                <button type="button" className="music-text-link" aria-label={`查看专辑 ${props.music.album}`} title={`查看专辑 ${props.music.album}`}
                  onClick={() => props.onOpen({ kind: 'album', id: props.music!.albumId!, name: props.music!.album! })}>{props.music.album}</button> : <span>{props.music.album}</span>}</>}
            </> : '和朋友，在同一段旋律里相遇'}</Box>
            {props.enqueuer && <Text className="enqueuer-tag">由 {props.enqueuer} 点播</Text>}
          </Box>
          {!fullscreen.isOpen && stage}
        </div>
        <Box className="player-controls">
          {transport}
          {needsGesture && <Text textAlign="center" fontSize="sm" mb={3} color="var(--player-color)">点击播放按钮，加入同步收听</Text>}
          <Slider aria-label="房间播放进度" min={0} max={length || 1} step={1} value={dragPosition ?? time} isDisabled={!length || !props.music}
            onChange={setDragPosition} onChangeEnd={value => { setDragPosition(null); void seek(value); }}
            onKeyUp={event => {
              if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key) && dragPosition !== null) {
                const value = dragPosition; setDragPosition(null); void seek(value);
              }
            }} title="拖动后，全房间同步到所选位置" focusThumbOnChange={false}>
            <SliderTrack h="5px" bg="blackAlpha.100"><Box position="absolute" inset={0} w={`${Math.min(100, buffered / (length || 1) * 100)}%`} bg="var(--player-tint)" /><SliderFilledTrack bg="var(--player-color)" /></SliderTrack><SliderThumb boxSize="13px" bg="var(--player-color)" /></Slider>
          <Flex justify="space-between" fontSize="xs" color="gray.500" mt={1}><Text>{formatTime(dragPosition ?? time)}</Text><Text>{formatTime(length)}</Text></Flex>
          <Flex className="player-actions" justify="center" align="center" gap={2} mt={5} wrap="wrap">
            {props.isRoomOwner && <Button size="sm" colorScheme={props.roomPaused ? 'green' : 'orange'} onClick={() => void props.toggleRoomPlayback()} aria-label={props.roomPaused ? '全房间恢复播放' : '全房间暂停'}>
              {props.roomPaused ? '全房间继续' : '全房间暂停'}</Button>}
            <MpvOutputSettings output={mpv} pauseBrowser={() => { audio.current?.pause(); setNeedsGesture(false); }} />
            <Select aria-label="个人音质" size="sm" w="110px" value={quality} isDisabled={qualityBusy || (Boolean(props.music) && service !== 'NeteaseCloudMusic')}
              onChange={e => { const value = e.target.value as AudioQuality; setQuality(value); try { localStorage.setItem('music-party.audio-quality', value); } catch { } }} title="仅影响你的音质；实际音质取决于音源与账号权限">
              {qualities.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </Select>
            <Button size="sm" className={props.hasLiked ? 'liked-button' : ''} variant="soft" colorScheme="teal" leftIcon={<ThumbUp filled={props.hasLiked} />}
              isDisabled={!props.music || props.hasLiked} isLoading={likeBusy} onClick={() => void like()} aria-label={`房间点赞 ${props.likeCount}`} aria-pressed={props.hasLiked}>{props.hasLiked ? '已赞' : '点赞'} · {props.likeCount}</Button>
            <Tooltip label="收藏到自己的网易云账号"><Button size="sm" className="favorite-button" variant="ghost" leftIcon={<Heart filled={favorited} />}
              aria-label={favorited ? '已加入网易云红心' : '加入网易云红心'} aria-pressed={favorited} isDisabled={!props.music || service !== 'NeteaseCloudMusic' || favorited}
              isLoading={favoriteBusy} onClick={() => void favorites.add(songId)}>{favorited ? '已加红心' : '加红心'}</Button></Tooltip>
          </Flex>
          {mpv.enabled && mpv.error && <Text role="status" fontSize="sm" color="red.600" textAlign="center" mt={3}>mpv 输出未就绪，请打开“音频输出”查看原因。</Text>}
        </Box>
      </Box>
    </section>
    <Modal isOpen={fullscreen.isOpen} onClose={fullscreen.onClose} size="full" scrollBehavior="inside"><ModalOverlay /><ModalContent className="concert" style={{ '--stage-glow': palette?.glow ?? '68, 110, 105' } as React.CSSProperties}><ModalCloseButton zIndex={3} aria-label="关闭沉浸视图" /><ModalBody className="concert-grid">
      <Box className="concert-info"><Box className="concert-art">{cover}</Box><Box className="concert-title"><Heading size="lg" noOfLines={2}>{props.music?.name ?? '等待点歌'}</Heading><Box mt={2}><ArtistLinks artists={props.music?.artistRefs} names={props.music?.artists} onOpen={target => { fullscreen.onClose(); props.onOpen(target); }} />
        {props.music?.album && <><span aria-hidden="true"> · </span>{usableId(props.music.albumId) ?
          <button type="button" className="music-text-link" aria-label={`查看专辑 ${props.music.album}`} title={`查看专辑 ${props.music.album}`}
            onClick={() => { fullscreen.onClose(); props.onOpen({ kind: 'album', id: props.music!.albumId!, name: props.music!.album! }); }}>{props.music.album}</button> : <span>{props.music.album}</span>}</>}
      </Box></Box><Box className="concert-transport">{transport}<Flex justify="space-between" fontSize="xs"><Text>{formatTime(time)}</Text><Text>{formatTime(length)}</Text></Flex><progress aria-label="当前播放进度" value={time} max={length || 1} /></Box></Box>
      {stage}</ModalBody></ModalContent></Modal>
  </>;
};
