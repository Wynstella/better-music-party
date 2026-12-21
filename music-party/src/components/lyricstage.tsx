import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { LyricLine, LyricWord } from '@applemusic-like-lyrics/core';

export interface LyricStageProps {
  lines: LyricLine[];
  time: number;
  playing: boolean;
  seek: (t: number) => void;
  lyricSize?: number;
  showOriginal?: boolean;
  showTranslation?: boolean;
  showRoman?: boolean;
  children?: ReactNode;
}

const useSafeLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

const ALIGN_RATIO = 0.42;
const SPRING_STIFFNESS = 142;
const SPRING_DAMPING = 28;
const GLOW_TAIL_MS = 380;
const EXTRAPOLATE_CAP_MS = 320;
const SCRUB_THRESHOLD_MS = 350;

function findActiveLineIndex(lines: LyricLine[], timeMs: number): number {
  if (!lines.length || timeMs < lines[0].startTime) return -1;

  let lo = 0;
  let hi = lines.length - 1;
  let match = 0;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].startTime <= timeMs) {
      match = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  return match;
}

function computeWordMetrics(
  word: LyricWord,
  timeMs: number,
  reducedMotion: boolean,
): { progress: number; glow: number } {
  const start = word.startTime;
  const end = Math.max(start + 1, word.endTime);

  if (timeMs <= start) {
    return { progress: 0, glow: 0 };
  }

  if (timeMs >= end) {
    if (reducedMotion) return { progress: 1, glow: 0 };
    const tail = timeMs - end;
    if (tail >= GLOW_TAIL_MS) return { progress: 1, glow: 0 };
    const fade = 1 - tail / GLOW_TAIL_MS;
    return { progress: 1, glow: fade * fade };
  }

  const progress = (timeMs - start) / (end - start);
  if (reducedMotion) return { progress, glow: 0 };
  const ramp = Math.min(1, progress * 3.5);
  return { progress, glow: ramp };
}

function computeRowVisuals(
  distance: number,
  isPreIntro: boolean,
  reducedMotion: boolean,
): { opacity: number; scale: number; blur: number } {
  if (!isPreIntro && distance === 0) {
    return { opacity: 1, scale: 1, blur: 0 };
  }

  const abs = Math.abs(distance);
  if (isPreIntro && abs === 0) {
    return {
      opacity: 0.74,
      scale: reducedMotion ? 1 : 0.985,
      blur: 0,
    };
  }

  const passed = distance < 0;
  const baseOpacity = passed
    ? 0.52 * Math.pow(0.68, abs - 1)
    : 0.64 * Math.pow(0.72, abs - 1);
  const opacity = Math.max(passed ? 0.14 : 0.18, baseOpacity);
  const scale = reducedMotion ? 1 : Math.max(0.86, 1 - abs * 0.032);
  const blur = reducedMotion ? 0 : Math.min(3.2, abs * 0.72);

  return { opacity, scale, blur };
}

function measureTargetY(
  stage: HTMLElement | null,
  row: HTMLElement | null,
): number | null {
  if (!stage || !row) return null;
  const stageHeight = stage.clientHeight;
  if (stageHeight <= 0) return null;
  const rowCenter = row.offsetTop + row.offsetHeight * 0.5;
  return stageHeight * ALIGN_RATIO - rowCenter;
}

export function LyricStage({
  lines,
  time,
  playing,
  seek,
  lyricSize = 1,
  showOriginal = true,
  showTranslation = true,
  showRoman = true,
  children,
}: LyricStageProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const wordRefs = useRef<(HTMLSpanElement | null)[][]>([]);
  const wordPaint = useRef(new WeakMap<HTMLSpanElement, { progress: number; glow: number }>());
  const [browsing, setBrowsing] = useState(false);
  const browsingRef = useRef(false);
  const manualTimerRef = useRef<number | undefined>(undefined);
  const reducedMotionRef = useRef(false);

  const seekRef = useRef(seek);
  seekRef.current = seek;

  const [reducedMotion, setReducedMotion] = useState<boolean>(() =>
    typeof window !== 'undefined'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false,
  );
  reducedMotionRef.current = reducedMotion;

  const initialMs = Math.round(time * 1000);
  const [activeIndex, setActiveIndex] = useState<number>(() =>
    findActiveLineIndex(lines, initialMs),
  );

  const clockRef = useRef({
    baseTimeMs: initialMs,
    basePerfMs: typeof performance !== 'undefined' ? performance.now() : 0,
    currentMs: initialMs,
    lines,
  });

  const springRef = useRef({
    y: 0,
    v: 0,
    targetY: 0,
    initialized: false,
    frame: 0,
    lastPerf: 0,
  });

  const prevLinesRef = useRef<LyricLine[]>(lines);
  const prevActiveRef = useRef(activeIndex);
  const liveIndex = useRef(activeIndex);
  const syncIndex = (index: number) => {
    if (liveIndex.current === index) return;
    liveIndex.current = index;
    setActiveIndex(index);
  };

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setReducedMotion(mq.matches);
    setReducedMotion(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const applyWordsForLine = (lineIdx: number, timeMs: number) => {
    if (lineIdx < 0 || lineIdx >= lines.length) return;
    const line = lines[lineIdx];
    const spans = wordRefs.current[lineIdx];
    if (!spans) return;

    for (let w = 0; w < line.words.length; w++) {
      const span = spans[w];
      if (!span) continue;
      const { progress, glow } = computeWordMetrics(
        line.words[w],
        timeMs,
        reducedMotion,
      );
      const prev = wordPaint.current.get(span);
      if (prev?.progress === progress && prev.glow === glow) continue;
      wordPaint.current.set(span, { progress, glow });
      const fill = progress === 0 ? '0.0000' : progress === 1 ? '1.0000' : progress.toFixed(4);
      const light = glow === 0 ? '0.0000' : glow === 1 ? '1.0000' : glow.toFixed(4);
      if (prev?.progress !== progress) span.style.setProperty('--word-progress', fill);
      if (prev?.glow !== glow) span.style.setProperty('--word-glow', light);
    }
  };

  const resetWordsForLine = (lineIdx: number) => {
    if (lineIdx < 0) return;
    const spans = wordRefs.current[lineIdx];
    if (!spans) return;
    for (let w = 0; w < spans.length; w++) {
      const span = spans[w];
      if (!span) continue;
      wordPaint.current.delete(span);
      span.style.removeProperty('--word-progress');
      span.style.removeProperty('--word-glow');
    }
  };

  const startSpring = () => {
    const sp = springRef.current;
    if (sp.frame) return;
    sp.lastPerf = performance.now();

    const step = (now: number) => {
      const rail = railRef.current;
      if (!rail) {
        sp.frame = 0;
        return;
      }

      const rawDt = Math.min(0.05, Math.max(0.001, (now - sp.lastPerf) / 1000));
      sp.lastPerf = now;

      const subSteps = Math.max(1, Math.ceil(rawDt / 0.008));
      const dt = rawDt / subSteps;

      for (let i = 0; i < subSteps; i++) {
        const force = (sp.targetY - sp.y) * SPRING_STIFFNESS;
        const accel = force - sp.v * SPRING_DAMPING;
        sp.v += accel * dt;
        sp.y += sp.v * dt;
      }

      if (Math.abs(sp.targetY - sp.y) < 0.25 && Math.abs(sp.v) < 0.6) {
        sp.y = sp.targetY;
        sp.v = 0;
        rail.style.transform = `translate3d(0, ${sp.y.toFixed(2)}px, 0)`;
        sp.frame = 0;
        return;
      }

      rail.style.transform = `translate3d(0, ${sp.y.toFixed(2)}px, 0)`;
      sp.frame = requestAnimationFrame(step);
    };

    sp.frame = requestAnimationFrame(step);
  };

  // Sync external `time`, `lines`, and `playing` state cleanly
  useEffect(() => {
    const propMs = Math.round(time * 1000);
    const now = performance.now();
    const clk = clockRef.current;
    const linesChanged = clk.lines !== lines;
    clk.lines = lines;
    const delta = propMs - clk.currentMs;
    const isScrub =
      linesChanged ||
      !playing ||
      delta < -80 ||
      Math.abs(delta) > SCRUB_THRESHOLD_MS;

    if (isScrub) {
      clk.baseTimeMs = propMs;
      clk.basePerfMs = now;
      clk.currentMs = propMs;
    } else {
      clk.baseTimeMs = propMs;
      clk.basePerfMs = now;
      if (propMs > clk.currentMs) {
        clk.currentMs = propMs;
      }
    }

    const nextActive = findActiveLineIndex(lines, clk.currentMs);
    syncIndex(nextActive);
    applyWordsForLine(nextActive, clk.currentMs);
  }, [lines, time, playing, reducedMotion]);

  // Smooth per-frame word progress & glow when playing; frozen when paused
  useEffect(() => {
    if (!lines.length || !playing || reducedMotion) return;

    let frame = 0;
    let timer = 0;
    let deadline = 0;
    const tick = (now: number) => {
      if (document.hidden) return;
      const clk = clockRef.current;
      const elapsed = Math.min(
        EXTRAPOLATE_CAP_MS,
        Math.max(0, now - clk.basePerfMs),
      );
      const nextMs = Math.max(clk.currentMs, clk.baseTimeMs + elapsed);
      clk.currentMs = nextMs;

      const idx = findActiveLineIndex(lines, nextMs);
      syncIndex(idx);
      applyWordsForLine(idx, nextMs);
      // Sleep between paints on high-refresh screens. Keep using the audio
      // clock, including after a seek, focus change or delayed timer.
      const interval = 1000 / (document.hasFocus() ? 60 : 30);
      let wakeAt = lines[idx + 1]?.startTime ?? Infinity;
      if (showOriginal && idx >= 0) {
        for (const word of lines[idx].words) {
          if (nextMs < Math.max(word.startTime + 1, word.endTime) + GLOW_TAIL_MS)
            wakeAt = Math.min(wakeAt, word.startTime);
        }
      }
      const gap = Math.min(65, Math.max(interval, wakeAt - nextMs));
      deadline = Math.max(now + gap * 0.75, Math.min(now, deadline || now) + gap);
      timer = window.setTimeout(() => {
        frame = requestAnimationFrame(tick);
      }, Math.max(0, deadline - performance.now() - 3));
    };

    const stop = () => {
      window.clearTimeout(timer);
      cancelAnimationFrame(frame);
    };
    const resume = () => {
      stop();
      deadline = 0;
      if (!document.hidden) frame = requestAnimationFrame(tick);
    };
    document.addEventListener('visibilitychange', resume);
    resume();
    return () => {
      stop();
      document.removeEventListener('visibilitychange', resume);
    };
  }, [lines, playing, reducedMotion, showOriginal]);

  // Clean up previous active line word inline properties on line switch
  useEffect(() => {
    const prev = prevActiveRef.current;
    if (prev !== activeIndex) {
      resetWordsForLine(prev);
      prevActiveRef.current = activeIndex;
    }
    if (showOriginal) {
      applyWordsForLine(activeIndex, clockRef.current.currentMs);
    }
  }, [activeIndex, lines, reducedMotion, showOriginal]);

  const hasLines = lines.length > 0;
  const hasVisibleLines = useMemo(
    () =>
      hasLines &&
      lines.some(
        (line) =>
          (showOriginal && line.words.some((w) => w.word.length > 0)) ||
          (showTranslation && Boolean(line.translatedLyric?.trim())) ||
          (showRoman && Boolean(line.romanLyric?.trim())),
      ),
    [hasLines, lines, showOriginal, showTranslation, showRoman],
  );

  // Position & spring scroll on line changes, song changes, or container resize
  useSafeLayoutEffect(() => {
    const stage = stageRef.current;
    const rail = railRef.current;
    const sp = springRef.current;
    const linesChanged = prevLinesRef.current !== lines;

    if (linesChanged) {
      prevLinesRef.current = lines;
      sp.initialized = false;
      browsingRef.current = false;
      setBrowsing(false);
      if (manualTimerRef.current !== undefined) {
        window.clearTimeout(manualTimerRef.current);
        manualTimerRef.current = undefined;
      }
      if (sp.frame) {
        cancelAnimationFrame(sp.frame);
        sp.frame = 0;
      }
    }

    if (!lines.length || !hasVisibleLines || !stage || !rail) {
      sp.initialized = false;
      return;
    }
    if (!linesChanged && browsingRef.current) return;

    const anchorIdx = activeIndex >= 0 ? activeIndex : 0;
    const target = measureTargetY(stage, rowRefs.current[anchorIdx] ?? null);
    if (target === null) return;

    sp.targetY = target;

    if (!sp.initialized || reducedMotion) {
      if (sp.frame) {
        cancelAnimationFrame(sp.frame);
        sp.frame = 0;
      }
      sp.y = target;
      sp.v = 0;
      sp.initialized = true;
      rail.style.transform = `translate3d(0, ${target.toFixed(2)}px, 0)`;
      return;
    }

    const jumpDistance = Math.abs(target - sp.y);
    const stageHeight = stage.clientHeight || 1;
    if (jumpDistance > stageHeight * 1.8) {
      sp.y = target + Math.sign(sp.y - target) * stageHeight;
      sp.v = 0;
    }

    startSpring();
  }, [lines, activeIndex, reducedMotion, browsing, lyricSize, showOriginal, showTranslation, showRoman]);

  // Keep active row anchored at 42% when viewport resizes or wrapping changes
  useEffect(() => {
    const stage = stageRef.current;
    const rail = railRef.current;
    if (!lines.length || !hasVisibleLines || !stage || !rail || typeof ResizeObserver === 'undefined') {
      return;
    }

    const observer = new ResizeObserver(() => {
      if (browsingRef.current) return;
      const anchorIdx = prevActiveRef.current >= 0 ? prevActiveRef.current : 0;
      const target = measureTargetY(stage, rowRefs.current[anchorIdx] ?? null);
      if (target === null) return;

      const sp = springRef.current;
      sp.targetY = target;
      if (!sp.initialized || reducedMotion || Math.abs(target - sp.y) > 1) {
        if (sp.frame) {
          cancelAnimationFrame(sp.frame);
          sp.frame = 0;
        }
        sp.y = target;
        sp.v = 0;
        sp.initialized = true;
        rail.style.transform = `translate3d(0, ${target.toFixed(2)}px, 0)`;
      }
    });

    observer.observe(stage);
    observer.observe(rail);
    return () => observer.disconnect();
  }, [lines, hasVisibleLines, reducedMotion]);

  // Allow wheel and touch vertical scrolling to browse lyrics, returning to auto-follow after idle
  useEffect(() => {
    const viewport = viewportRef.current;
    const stage = stageRef.current;
    const rail = railRef.current;
    if (!lines.length || !hasVisibleLines || !viewport || !stage || !rail) return;

    const scrollBounds = () => {
      const stageHeight = stage.clientHeight;
      const railHeight = rail.scrollHeight;
      const maxY = stageHeight * ALIGN_RATIO - 12;
      const minY = Math.min(maxY, stageHeight * (1 - ALIGN_RATIO) - railHeight);
      return { minY, maxY };
    };

    const clampY = (y: number) => {
      const { minY, maxY } = scrollBounds();
      return Math.max(minY, Math.min(maxY, y));
    };

    const enterBrowse = () => {
      if (!browsingRef.current) {
        browsingRef.current = true;
        setBrowsing(true);
      }
      if (manualTimerRef.current !== undefined) window.clearTimeout(manualTimerRef.current);
      manualTimerRef.current = window.setTimeout(() => {
        manualTimerRef.current = undefined;
        browsingRef.current = false;
        setBrowsing(false);
      }, 3500);
    };

    const onWheel = (event: WheelEvent) => {
      if (Math.abs(event.deltaY) < Math.abs(event.deltaX) * 0.8) return;
      event.preventDefault();
      const scale = event.deltaMode === 1 ? 32 : event.deltaMode === 2 ? stage.clientHeight : 1;
      const delta = event.deltaY * scale;
      const sp = springRef.current;
      const base = sp.frame ? sp.targetY : sp.y;
      const next = clampY(base - delta);
      sp.targetY = next;
      sp.initialized = true;
      enterBrowse();
      if (reducedMotionRef.current) {
        if (sp.frame) {
          cancelAnimationFrame(sp.frame);
          sp.frame = 0;
        }
        sp.y = next;
        sp.v = 0;
        rail.style.transform = `translate3d(0, ${next.toFixed(2)}px, 0)`;
      } else {
        startSpring();
      }
    };

    let touchStartY = 0;
    let touchStartRailY = 0;
    let dragging = false;

    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) return;
      touchStartY = event.touches[0].clientY;
      touchStartRailY = springRef.current.y;
      dragging = false;
    };

    const onTouchMove = (event: TouchEvent) => {
      if (event.touches.length !== 1) return;
      const dy = event.touches[0].clientY - touchStartY;
      if (!dragging && Math.abs(dy) < 5) return;
      dragging = true;
      event.preventDefault();
      const sp = springRef.current;
      if (sp.frame) {
        cancelAnimationFrame(sp.frame);
        sp.frame = 0;
      }
      const next = clampY(touchStartRailY + dy);
      sp.y = next;
      sp.targetY = next;
      sp.v = 0;
      sp.initialized = true;
      rail.style.transform = `translate3d(0, ${next.toFixed(2)}px, 0)`;
      enterBrowse();
    };

    viewport.addEventListener('wheel', onWheel, { passive: false });
    viewport.addEventListener('touchstart', onTouchStart, { passive: true });
    viewport.addEventListener('touchmove', onTouchMove, { passive: false });
    return () => {
      viewport.removeEventListener('wheel', onWheel);
      viewport.removeEventListener('touchstart', onTouchStart);
      viewport.removeEventListener('touchmove', onTouchMove);
    };
  }, [lines, hasVisibleLines]);

  // Cancel any pending spring frame and manual timer on unmount
  useEffect(() => {
    return () => {
      if (manualTimerRef.current !== undefined) window.clearTimeout(manualTimerRef.current);
      if (springRef.current.frame) {
        cancelAnimationFrame(springRef.current.frame);
        springRef.current.frame = 0;
      }
    };
  }, []);

  const anchorIndex = activeIndex >= 0 ? activeIndex : 0;
  const isPreIntro = activeIndex < 0;

  const rowStates = useMemo(
    () =>
      lines.map((_, idx) => {
        const distance = idx - anchorIndex;
        const state =
          !isPreIntro && idx === activeIndex
            ? 'active'
            : !isPreIntro && idx < activeIndex
              ? 'passed'
              : 'upcoming';
        const visuals = computeRowVisuals(distance, isPreIntro, reducedMotion);
        return { distance, state, visuals };
      }),
    [lines, activeIndex, anchorIndex, isPreIntro, reducedMotion],
  );

  // Avoid rebuilding every word on clock ticks between lyric changes.
  const breakIndex = !browsing && showOriginal ? lines.findIndex((line,i) => {
    const end = i === 0 ? 0 : lines[i-1].endTime;
    return line.startTime-end >= 5400 && time*1000 >= end+300 && time*1000 < line.startTime-300;
  }) : -1;
  const rows = useMemo(() => lines.map((line, lineIdx) => {
    const { distance, state, visuals } = rowStates[lineIdx];
    const isActive = state === 'active';
    const isSingleSegment = line.words.length <= 1;
    const translation = showTranslation ? line.translatedLyric?.trim() : '';
    const roman = showRoman ? line.romanLyric?.trim() : '';
    const hasOriginal = showOriginal && line.words.some(w => w.word.length > 0);
    const isEmptyRow = !hasOriginal && !translation && !roman;
    const rowStyle = {
      '--lyric-distance': distance,
      '--lyric-abs-distance': Math.abs(distance),
      '--lyric-row-opacity': visuals.opacity.toFixed(3),
      '--lyric-row-scale': visuals.scale.toFixed(4),
      '--lyric-row-blur': `${visuals.blur.toFixed(2)}px`,
    } as CSSProperties;

    return (
      <button
        key={`${line.startTime}-${lineIdx}`}
        type="button"
        ref={(el) => {
          rowRefs.current[lineIdx] = el;
        }}
        className="lyric-row"
        data-after-gap={lineIdx>0 && line.startTime-lines[lineIdx-1].endTime>=5400 || undefined}
        style={rowStyle}
        data-state={state}
        data-duet={line.isDuet ? 'true' : undefined}
        data-bg={line.isBG ? 'true' : undefined}
        data-word-timed={isSingleSegment ? 'false' : 'true'}
        data-empty-row={isEmptyRow ? 'true' : undefined}
        aria-current={isActive ? 'true' : undefined}
        aria-hidden={isEmptyRow ? 'true' : undefined}
        tabIndex={!isEmptyRow && Math.abs(distance) <= 2 ? 0 : -1}
        onClick={() => {
          if (isEmptyRow) return;
          if (manualTimerRef.current !== undefined) {
            window.clearTimeout(manualTimerRef.current);
            manualTimerRef.current = undefined;
          }
          browsingRef.current = false;
          setBrowsing(false);
          seekRef.current(line.startTime / 1000);
        }}
      >
        {lineIdx === breakIndex && <span className="lyric-break" aria-hidden="true"><i/><i/><i/></span>}
        {showOriginal ? (
          <span className="lyric-main">
            {line.words.map((w, wordIdx) => (
              <span
                key={`${w.startTime}-${wordIdx}`}
                ref={(el) => {
                  if (!wordRefs.current[lineIdx]) {
                    wordRefs.current[lineIdx] = [];
                  }
                  wordRefs.current[lineIdx][wordIdx] = el;
                }}
                data-sustain={w.endTime-w.startTime>=650 && !isSingleSegment || undefined}
                className="lyric-word"
              >
                {w.word}
              </span>
            ))}
          </span>
        ) : null}
        {translation ? (
          <span className="lyric-translation">
            {translation}
          </span>
        ) : null}
        {roman ? (
          <span className="lyric-roman">
            {roman}
          </span>
        ) : null}
      </button>
    );
  }), [lines, rowStates, showOriginal, showTranslation, showRoman, breakIndex]);

  const stageStyle = lyricSize !== 1
    ? ({ '--lyric-font-scale': String(lyricSize) } as CSSProperties)
    : undefined;

  return (
    <div
      className="lyric-stage"
      aria-label="同步歌词"
      style={stageStyle}
      data-playing={playing ? 'true' : 'false'}
      data-browsing={browsing ? 'true' : 'false'}
      data-reduced-motion={reducedMotion ? 'true' : 'false'}
      data-empty={hasLines && hasVisibleLines ? 'false' : 'true'}
      data-lyric-scaled={lyricSize !== 1 ? 'true' : undefined}
      data-hide-original={!showOriginal ? 'true' : undefined}
      ref={stageRef}
    >
      {hasLines ? (
        hasVisibleLines ? (
          <div className="lyric-viewport" ref={viewportRef}>
            <div className="lyric-rail" ref={railRef}>
              {rows}
            </div>
          </div>
        ) : (
          <div className="lyric-stage-empty">
            {!showOriginal && !showTranslation && !showRoman
              ? '已关闭全部歌词显示'
              : '当前曲目暂无可显示的翻译或音译'}
          </div>
        )
      ) : (
        children
      )}
    </div>
  );
}
