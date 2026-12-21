type Alarm = { due: number; run: () => void; fallback?: number };
const pending = new Map<number, Alarm>();
let worker: Worker | undefined;
let unavailable = false;
let serial = 0;

type EventData = { position?: number; duration?: number; serverStartMs?: number; roomPosition?: number; delayMs?: number };
const history: Array<EventData & { at: number; event: string; track: string; hidden: boolean }> = [];
declare global {
  interface Window { musicPartyTiming?: () => typeof history }
}

// Local bounded diagnostic ring. Never retain song URLs, titles or account data.
export function tracePlayback(event: string, track: string, data: EventData = {}) {
  if (typeof window === 'undefined') return;
  window.musicPartyTiming ??= () => history.map(row => ({ ...row }));
  history.push({ at: Date.now(), event, track, hidden: document.hidden, ...data });
  if (history.length > 100) history.shift();
}

function fire(id: number) {
  const alarm = pending.get(id);
  if (!alarm) return;
  pending.delete(id);
  const delayMs = Math.round(performance.now() - alarm.due);
  if (delayMs > 500) tracePlayback('timer-late', '', { delayMs });
  alarm.run();
}

function fallback(id: number, alarm: Alarm) {
  alarm.fallback = window.setTimeout(() => fire(id), Math.max(0, alarm.due - performance.now()));
}

function useFallback() {
  worker?.terminate();
  worker = undefined;
  unavailable = true;
  tracePlayback('timer-fallback', '');
  pending.forEach((alarm, id) => fallback(id, alarm));
}

export function schedulePlayback(run: () => void, ms: number, repeat = false) {
  if (!worker && !unavailable) {
    try {
      worker = new Worker('/playback-timer-v1.js', { name: 'room-playback' });
      worker.onmessage = e => fire(e.data);
      worker.onerror = useFallback;
    } catch { useFallback(); }
  }
  let id: number;
  let cancelled = false;
  const arm = () => {
    id = ++serial;
    const alarm = {
      due: performance.now() + ms,
      run: () => {
        if (repeat && !cancelled) arm();
        run();
      },
    };
    pending.set(id, alarm);
    if (worker) worker.postMessage({ id, deadline: performance.timeOrigin + alarm.due });
    else fallback(id, alarm);
  };
  arm();
  return () => {
    cancelled = true;
    const alarm = pending.get(id);
    if (!alarm) return;
    pending.delete(id);
    window.clearTimeout(alarm.fallback);
    worker?.postMessage({ id });
  };
}
