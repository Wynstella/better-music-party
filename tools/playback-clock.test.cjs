const assert = require('node:assert/strict');
const test = require('node:test');
const { planClockUpdate } = require('../music-party/src/utils/playbackclock.ts');

const sample = (fields) => planClockUpdate({
  reason: 'heartbeat', position: 10, now: 1000, localPause: false, roomPause: false, ...fields,
});

test('single, duplicate and conflicting samples never seek', () => {
  const first = sample({ live: 13 });
  assert.equal(first.sync, undefined);
  assert.equal(first.recheck, true);
  assert.equal(sample({ live: 13, previous: first.sample, now: 1100 }).sample.count, 1);
  assert.equal(sample({ live: 7, previous: first.sample, now: 2200 }).sample.count, 1);
  assert.equal(sample({ live: 13, previous: first.sample, now: 42000 }).sample.count, 1);
  assert.deepEqual(sample({ live: 10.12 }), { clockPosition: 10.12 });
});

test('all outputs keep their native rate and media clock for small errors', () => {
  for (const live of [8.1, 9.2, 9.8, 10.2, 10.7, 11.9]) {
    assert.deepEqual(sample({ live }), { clockPosition: live });
  }
});

test('moderate offsets require three readings, large offsets two, pauses never correct', () => {
  for (const live of [4, 5, 8, 12, 15, 16]) {
    let result = sample({ live });
    const count = Math.abs(live - 10) > 5 ? 2 : 3;
    for (let n = 1; n < count; n++) {
      assert.equal(result.sync, undefined);
      result = sample({ live, previous: result.sample, now: 1000 + n * 1250 });
    }
    assert.equal(result.sync, 'correct');
    assert.equal(result.visiblePosition, undefined);
    assert.equal(sample({ live, localPause: true }).sync, undefined);
    assert.equal(sample({ live, roomPause: true }).sync, undefined);
  }
});

test('new tracks respect preparation time, while seeks position the active outputs', () => {
  assert.deepEqual(sample({ reason: 'track', position: -4 }), {
    clockPosition: -4, prepareUntil: 5000, visiblePosition: 0, sync: 'normal',
  });
  assert.equal(sample({ reason: 'seek' }).sync, 'force');
  assert.equal(sample({ reason: 'seek', localPause: true }).sync, undefined);
});

test('a scheduled heartbeat holds the full preparation window', () => {
  assert.deepEqual(sample({ position: -0.012, live: 0.1 }), { clockPosition: -0.012, prepareUntil: 1012 });
  assert.deepEqual(sample({ position: -2, live: 0.1 }), { clockPosition: -2, prepareUntil: 3000 });
});

test('room pause is not overridden and small resume drift is ignored', () => {
  assert.equal(sample({ reason: 'state', roomPause: true, live: 7 }).sync, undefined);
  assert.equal(sample({ reason: 'state', live: 10.2 }).sync, undefined);
  assert.equal(sample({ reason: 'state', live: 9 }).sync, 'force');
});
