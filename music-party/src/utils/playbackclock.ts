export type SyncReason = 'track' | 'seek' | 'state' | 'heartbeat';

export type DriftSample = { error: number; at: number; count: number };

type ClockUpdate = {
  clockPosition: number;
  prepareUntil?: number;
  visiblePosition?: number;
  sync?: 'normal' | 'force' | 'correct';
  sample?: DriftSample;
  recheck?: boolean;
};

export function planClockUpdate({ reason, position, now, live, localPause, roomPause, previous }: {
  reason: SyncReason;
  position: number;
  now: number;
  live?: number;
  localPause: boolean;
  roomPause: boolean;
  previous?: DriftSample;
}): ClockUpdate {
  const prepareUntil = position < 0 ? now - position * 1000 : 0;
  const visiblePosition = Math.max(0, position);
  const update: ClockUpdate = { clockPosition: position, prepareUntil };
  const drift = live === undefined || !Number.isFinite(live) ? Number.POSITIVE_INFINITY : Math.abs(live - visiblePosition);

  switch (reason) {
    case 'track':
    case 'seek':
      return { ...update, visiblePosition, sync: localPause ? undefined : reason === 'seek' ? 'force' : 'normal' };
    case 'state':
      return !roomPause && !localPause && drift > .35 ? { ...update, visiblePosition, sync: 'force' } : update;
    case 'heartbeat':
      if (prepareUntil > now) return update;
      if (localPause || roomPause) return update;
      // An absent or stalled output is not a measurement of drift.
      if (live === undefined || !Number.isFinite(live)) return update;
      if (drift < 2) return { clockPosition: live };
      const error = position - live;
      // Ignore duplicate replies in one burst and discard stale or inconsistent samples.
      const consistent = previous && now - previous.at < 35000 &&
        previous.error * error > 0 && Math.abs(previous.error - error) <= Math.max(.25, drift * .2);
      const sample = consistent && now - previous.at < 700 ? previous :
        { error, at: now, count: consistent ? Math.min(3, previous.count + 1) : 1 };
      const required = drift <= 5 ? 3 : 2;
      if (sample.count < required) return { clockPosition: live, sample, recheck: true };
      return { ...update, sync: 'correct' };
  }
}
