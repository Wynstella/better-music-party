import { ReactNode, useEffect, useRef, useState } from 'react';
import type { LyricLine, LyricLineMouseEvent, DomLyricPlayer } from '@applemusic-like-lyrics/core';

export function LyricStage({lines, time, playing, seek, children}: {lines: LyricLine[]; time: number; playing: boolean; seek: (t:number) => void; children: ReactNode}) {
  const mount = useRef<HTMLDivElement>(null);
  const player = useRef<DomLyricPlayer>();
  const current = useRef({ time, playing, seek });
  current.current = { time, playing, seek };
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const host = mount.current;
    if (!host || !lines.length) return;
    let disposed = false, frame = 0;
    const click = (event: Event) => current.current.seek((event as LyricLineMouseEvent).line.getLine().startTime / 1000);
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    function configure() {
      player.current?.setEnableSpring(!motion.matches);
      player.current?.setEnableScale(!motion.matches);
      player.current?.setEnableBlur(false);
    }
    void import('@applemusic-like-lyrics/core').then(({DomLyricPlayer}) => {
      if (disposed) return;
      const lp = player.current = new DomLyricPlayer();
      host.appendChild(lp.getElement()); configure(); lp.setAlignPosition(.42);
      lp.setLyricLines(lines, Math.round(current.current.time * 1000));
      if (!current.current.playing) lp.pause();
      lp.addEventListener('line-click', click);
      let last = performance.now();
      function tick(now: number) { lp.update(Math.min(64, now-last)); last = now; frame = requestAnimationFrame(tick); }
      frame = requestAnimationFrame(tick); setReady(true);
    }).catch(() => setReady(false));
    motion.addEventListener('change', configure);
    return () => { disposed = true; cancelAnimationFrame(frame); motion.removeEventListener('change', configure); player.current?.removeEventListener('line-click', click); player.current?.dispose(); player.current = undefined; host.replaceChildren(); setReady(false); };
  }, [lines]);
  useEffect(() => { player.current?.setCurrentTime(Math.round(time * 1000)); }, [time]);
  useEffect(() => { if (playing) player.current?.resume(); else player.current?.pause(); }, [playing]);
  return <div className="lyric-stage" aria-label="同步歌词"><div className="lyric-engine" ref={mount} />{!ready && children}</div>;
}
