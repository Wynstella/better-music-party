import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

const fmt = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
};

const findLyric = (lyrics: { time: number; text: string }[], t: number) => {
  let best = -Infinity;
  let text = '';
  for (const l of lyrics) if (l.time <= t && l.time >= best) { best = l.time; text = l.text; }
  return text.trim();
};

export function Wave({ peaks, position, duration, lyrics, dragging }: { peaks: number[]; position: number; duration: number; lyrics: { time: number; text: string }[]; dragging: boolean }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const clipId = useId().replace(/:/g, '');
  const [hover, setHover] = useState<{ ratio: number; x: number } | null>(null);

  useEffect(() => {
    const parent = hostRef.current?.parentElement;
    if (!parent) return;
    const onMove = (e: PointerEvent) => {
      const r = parent.getBoundingClientRect();
      if (r.width <= 0) return;
      setHover({ ratio: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), x: e.clientX });
    };
    const onLeave = () => setHover(null);
    parent.addEventListener('pointermove', onMove);
    parent.addEventListener('pointerleave', onLeave);
    parent.addEventListener('pointercancel', onLeave);
    return () => {
      parent.removeEventListener('pointermove', onMove);
      parent.removeEventListener('pointerleave', onLeave);
      parent.removeEventListener('pointercancel', onLeave);
    };
  }, []);

  const progress = duration > 0 ? Math.max(0, Math.min(1, position / duration)) : 0;
  const activeTime = dragging ? Math.max(0, Math.min(duration > 0 ? duration : position, position)) : hover ? hover.ratio * Math.max(0, duration) : 0;
  const showTip = dragging || hover !== null;
  const lyric = showTip ? findLyric(lyrics, activeTime) : '';

  useEffect(() => {
    if (!showTip || !tipRef.current || !hostRef.current?.parentElement) return;
    const tip = tipRef.current;
    const r = hostRef.current.parentElement.getBoundingClientRect();
    const rawX = dragging ? r.left + progress * r.width : (hover?.x ?? r.left);
    const pad = 8;
    const left = Math.max(pad, Math.min(window.innerWidth - tip.offsetWidth - pad, rawX - tip.offsetWidth / 2));
    const above = r.top - tip.offsetHeight - pad;
    const top = above >= pad ? above : Math.min(window.innerHeight - tip.offsetHeight - pad, r.bottom + pad);
    tip.style.left = `${left}px`;
    tip.style.top = `${Math.max(pad, top)}px`;
  }, [showTip, dragging, progress, hover, activeTime, lyric]);

  const { vbW, pathData } = useMemo(() => {
    if (peaks.length === 0) return { vbW: 1, pathData: '' };
    const max = peaks.reduce((m, p) => (Number.isFinite(p) && p > m ? p : m), 1);
    const d = peaks.map((p, i) => {
      const n = Number.isFinite(p) ? Math.max(0, Math.min(1, p / max)) : 0;
      const h = 2 + n * 16;
      return `M${i * 3} ${((20 - h) / 2).toFixed(2)}h1.8v${h.toFixed(2)}h-1.8Z`;
    }).join('');
    return { vbW: peaks.length * 3 - 1.2, pathData: d };
  }, [peaks]);

  return (
    <div ref={hostRef} aria-hidden="true" style={{ position: 'absolute', left: 0, right: 0, top: '50%', transform: 'translateY(-50%)', height: 20, pointerEvents: 'none', background: 'transparent', overflow: 'hidden' }}>
      {peaks.length > 0 && (
        <svg viewBox={`0 0 ${vbW} 20`} width="100%" height="20" preserveAspectRatio="none" style={{ display: 'block', width: '100%', height: '100%', pointerEvents: 'none' }}>
          <defs><clipPath id={clipId}><rect x={0} y={0} width={progress * vbW} height={20} /></clipPath></defs>
          <path d={pathData} fill="currentColor" fillOpacity={0.28} />
          <path d={pathData} fill="var(--accent, #38bdf8)" clipPath={`url(#${clipId})`} />
        </svg>
      )}
      {showTip && typeof document !== 'undefined' && createPortal(
        <div ref={tipRef} style={{ position: 'fixed', left: 0, top: 0, zIndex: 9999, pointerEvents: 'none', maxWidth: 280, padding: '4px 8px', borderRadius: 6, background: 'rgba(15, 23, 42, 0.92)', color: '#f8fafc', fontSize: 12, lineHeight: 1.35, boxShadow: '0 4px 12px rgba(0, 0, 0, 0.25)', display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 600, flexShrink: 0 }}>{fmt(activeTime)}</span>
          {lyric && <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{lyric}</span>}
        </div>,
        document.body
      )}
    </div>
  );
}