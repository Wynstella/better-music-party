const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { chromium } = require(process.env.MUSICPARTY_PLAYWRIGHT || 'playwright');

const origin = process.env.MUSICPARTY_TEST_ORIGIN || 'http://127.0.0.1:3737';
const frontend = path.resolve(__dirname, '../music-party');
const wireEnd = '\x1e';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const makeSong = playbackId => ({
  id: '42', name: `测试歌曲 ${playbackId}`, artists: ['测试歌手'], serviceName: 'NeteaseCloudMusic',
  playbackId, url: `${origin}/fixture-${playbackId}.wav`, length: 4000,
});
const first = makeSong('first');
const discarded = makeSong('discarded');
const next = makeSong('next');
const third = makeSong('third');
const fixtures = [first, discarded, next, third];

// Real PCM media lets Chromium exercise loading, seeking and playback events.
const pcm = Buffer.alloc(44 + 4 * 8000 * 2);
pcm.write('RIFF', 0); pcm.writeUInt32LE(pcm.length - 8, 4); pcm.write('WAVEfmt ', 8);
pcm.writeUInt32LE(16, 16); pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(1, 22);
pcm.writeUInt32LE(8000, 24); pcm.writeUInt32LE(16000, 28); pcm.writeUInt16LE(2, 32);
pcm.writeUInt16LE(16, 34); pcm.write('data', 36); pcm.writeUInt32LE(pcm.length - 44, 40);
for (let i = 44; i < pcm.length; i += 2) pcm.writeInt16LE(Math.round(80 * Math.sin(i * .17)), i);

async function mockRoom(page, owner = false, clock, audioBytes = pcm) {
  // A slow stylesheet/image can keep goto() waiting past the entire four-second
  // track. Publish only after both navigation and the SignalR handshake, in either order.
  let loaded = false;
  let connected = false;
  function startPlayback() {
    if (loaded && connected) event('SetNowPlaying', first, '测试访客', 0, 0, false);
  }
  page.once('load', () => {
    loaded = true;
    startPlayback();
  });
  const pending = [];
  const today = new Set();
  const event = (target, ...args) => pending.push({ type: 1, target, arguments: args });
  const entry = song => ({ actionId: song.playbackId, music: song, enqueuerName: '测试访客' });
  let prepared = null;
  const cue = song => {
    prepared = {
      actionId: song.playbackId, currentPlaybackId: first.playbackId, playbackId: song.playbackId,
      id: song.id, serviceName: song.serviceName, url: song.url,
    };
    event('PrepareNextPlayback', prepared);
  };
  let queue = { revision: 1, entries: [entry(discarded)] };
  const setQueue = (...songs) => {
    queue = { revision: queue.revision + 1, entries: songs.map(entry) };
    if (prepared?.actionId !== queue.entries[0]?.actionId) prepared = null;
    event('QueueChanged', queue);
  };
  await page.route('**/fixture-*.wav', route => {
    const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range || '');
    if (!range) return route.fulfill({ contentType: 'audio/wav', body: audioBytes });
    const start = Number(range[1]);
    const end = range[2] ? Math.min(Number(range[2]), audioBytes.length - 1) : audioBytes.length - 1;
    return route.fulfill({ status: 206, contentType: 'audio/wav', body: audioBytes.subarray(start, end + 1), headers: {
      'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${audioBytes.length}`,
    } });
  });
  await page.route('**/music/negotiate?*', route => route.fulfill({ json: {
    negotiateVersion: 1, connectionId: 'playback-fixture', connectionToken: 'playback-fixture',
    availableTransports: [{ transport: 'LongPolling', transferFormats: ['Text'] }],
  } }));
  await page.route('**/music?*', async route => {
    const request = route.request();
    if (request.method() === 'DELETE') return route.fulfill({ status: 202 });
    if (request.method() === 'GET') {
      if (!pending.length) await sleep(24);
      const body = pending.splice(0).map(frame => JSON.stringify(frame) + wireEnd).join('');
      return route.fulfill({ body });
    }
    for (const part of (request.postData() || '').split(wireEnd).filter(Boolean)) {
      const frame = JSON.parse(part);
      if (frame.protocol) {
        pending.push({});
        event('RoomPlaybackState', false, 0);
        connected = true;
        startPlayback();
      }
      if (frame.invocationId === undefined) continue;
      if (clock && frame.target === 'RequestSetNowPlaying') {
        const position = await clock();
        if (position !== undefined) event('SetNowPlaying', first, '测试访客', position, 0, false);
      }
      if (frame.target === 'EnqueueMusic') {
        const [id, service] = frame.arguments;
        today.add(service + '/' + id);
        event('TodayOrders', { day: new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10), keys: [...today] });
      }
      const values = { GetQueueState: queue, GetRoomEvents: [], GetOnlineUsers: [], GetRoomPermissions: owner,
        GetPlaybackHistory: { revision: 0, entries: [] }, GetPreparedPlayback: prepared };
      pending.push({ type: 3, invocationId: frame.invocationId, result: values[frame.target] ?? null });
    }
    return route.fulfill({ status: 200, body: '' });
  });
  await page.route('**/api/**', route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/api/profile') return route.fulfill({ json: { id: 'fixture', name: '测试访客' } });
    if (pathname.endsWith('/visitor')) return route.fulfill({ json: { authenticated: false } });
    return route.fulfill({ json: [] });
  });
  return { cue, setQueue, event };
}

async function observeMedia(page, quality = 'lossless', requireGesture = false) {
  await page.addInitScript(({ quality, requireGesture }) => {
    localStorage.setItem('music-party.audio-quality', quality);
    window.mediaEvents = [];
    window.playAttempts = [];
    let clicked = false;
    document.addEventListener('click', event => { if (event.isTrusted) clicked = true; }, true);
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      const activated = navigator.userActivation.isActive;
      const viaClick = activated && window.event?.type === 'click' && window.event.isTrusted;
      window.playAttempts.push({ viaClick, url: this.currentSrc || this.src });
      if (requireGesture && !clicked) return Promise.reject(new DOMException('Autoplay blocked', 'NotAllowedError'));
      return play.call(this);
    };
    for (const kind of ['ended', 'playing', 'seeking']) {
      document.addEventListener(kind, event => {
        if (event.target instanceof HTMLAudioElement) {
          window.mediaEvents.push({ kind, url: event.target.currentSrc, time: performance.now(), wallTime: Date.now(),
            position: event.target.currentTime });
        }
      }, true);
    }
  }, { quality, requireGesture });
}

async function checkFontTransfer(page) {
  await page.evaluate(() => document.fonts.ready);
  const loaded = await page.evaluate(() => performance.getEntriesByType('resource')
    .filter(resource => new URL(resource.name).pathname.startsWith('/fonts/'))
    .map(resource => ({ path: new URL(resource.name).pathname, bytes: resource.decodedBodySize })));
  const total = loaded.reduce((sum, resource) => sum + resource.bytes, 0);
  assert.ok(loaded.length && loaded.every(resource => resource.path.endsWith('.woff2')), JSON.stringify(loaded));
  assert.ok(total > 0 && total < 2 * 1024 * 1024, `Initial fixture fonts transferred ${total} bytes`);
  console.log(`Initial fixture fonts transferred ${total} bytes across ${loaded.length} WOFF2 files`);
}

async function checkHandoff(page) {
  await observeMedia(page);
  const mock = await mockRoom(page);
  await page.goto(origin);
  await page.getByRole('heading', { name: first.name }).waitFor();
  const active = page.getByTestId('room-audio');
  await page.waitForFunction(() => document.querySelector('[data-testid="room-audio"]')?.paused === false);
  await checkFontTransfer(page);
  const waitForStandby = async url => {
    try {
      await page.waitForFunction(source => Array.from(document.querySelectorAll('audio'))
        .some(audio => audio.currentSrc === source && audio.readyState >= 3 && audio.paused), url, { timeout: 9000 });
    } catch (error) {
      const media = await page.locator('audio').evaluateAll(players => players.map(player => ({
        url: player.currentSrc, source: player.getAttribute('src'), ready: player.readyState, error: player.error?.code,
      })));
      throw new Error(`Standby ${new URL(url).pathname} was not buffered: ${JSON.stringify(media)}`, { cause: error });
    }
  };

  mock.cue(discarded);
  await waitForStandby(discarded.url);
  mock.setQueue(next);
  mock.cue(next);
  await waitForStandby(next.url);
  await page.locator('audio:not([data-testid])').evaluate(audio => { audio.dataset.fixtureBuffered = 'yes'; });
  assert.equal(await active.evaluate(audio => audio.currentSrc), first.url);
  await active.evaluate(audio => { audio.currentTime = 3.7; });
  await page.waitForFunction(url => window.mediaEvents.some(event => event.kind === 'ended' && event.url === url), first.url);
  mock.event('SetNowPlaying', next, '测试访客', 0, 0, false);
  mock.setQueue();
  await page.waitForFunction(url => window.mediaEvents.some(event => event.kind === 'playing' && event.url === url), next.url);
  assert.equal(await active.getAttribute('data-fixture-buffered'), 'yes');
  assert.equal(await page.locator('audio:not([data-testid])').getAttribute('src'), null);
  const gap = await page.evaluate(([before, after]) =>
    window.mediaEvents.find(event => event.kind === 'playing' && event.url === after).time
    - window.mediaEvents.find(event => event.kind === 'ended' && event.url === before).time, [first.url, next.url]);
  assert.ok(gap >= 0 && gap < 700, `Buffered handoff took ${gap.toFixed(1)} ms`);
  console.log(`Buffered natural handoff in ${gap.toFixed(1)} ms (media events, simulated room)`);

  mock.event('SetNowPlaying', third, '测试访客', 0, 0, false);
  await page.waitForFunction(url => window.mediaEvents.some(event => event.kind === 'playing' && event.url === url), third.url);
  assert.equal(await active.evaluate(audio => audio.currentSrc), third.url);
  console.log('A queue replacement invalidates the old buffer, a same-song repeat keeps its own play ID, and cold audio still starts');
  assert.ok(fixtures.every(song => song.id === first.id));

  await page.mouse.move(20, 180);
  const capsule = page.locator('.open-room-capsule');
  await page.waitForFunction(() => document.querySelector('.open-room-capsule')?.dataset.expanded === 'false');
  const centered = await capsule.evaluate(el => {
    const shell = el.getBoundingClientRect();
    const track = el.querySelector('.open-room-track').getBoundingClientRect();
    return Math.abs(shell.x + shell.width / 2 - track.x - track.width / 2) < 2;
  });
  assert.ok(centered, 'Compact capsule keeps the progress centered');
  await capsule.hover();
  await page.getByRole('button', { name: '打开播放列表' }).click();
  const list = page.getByRole('dialog', { name: '播放列表' });
  await list.getByRole('tab', { name: /已播/ }).click();
  await list.getByRole('button', { name: '关闭播放列表' }).click();

  const start = Date.now() - 10000;
  const message = (sequence, kind) => ({
    sequence, kind, id: `event-${sequence}`, content: `消息 ${sequence}`, userId: 'listener', name: '测试访客',
    sentAt: new Date(start + sequence * 1000).toISOString(),
  });
  mock.event('RoomEvents', [message(0, 'chat'), ...[1, 2, 3, 4].map(n => message(n, 'join')), message(5, 'chat')]);
  const log = page.getByRole('log', { name: '房间聊天' });
  await log.getByRole('button', { name: '显示更早的 1 条动态' }).click();
  assert.equal(await log.locator('[data-event-id="event-1"]').count(), 1);
  await log.getByRole('button', { name: '收起动态' }).click();
  assert.equal(await log.locator('[data-event-id="event-1"]').count(), 0);
  console.log('Compact progress, playback history tab and in-place activity folding verified');

  const chats = Array.from({ length: 12 }, (_, i) => ({
    ...message(i + 6, 'chat'), songId: first.id, songName: first.name,
  }));
  chats[2].userId = 'another-listener'; // Same display name.
  chats[4].songId = '43';
  mock.event('RoomEvents', chats);
  const latest = log.locator('[data-chat-id="event-17"]');
  await latest.waitFor();
  const grouped = await log.locator('[data-continuation]').evaluateAll(rows => rows.map(row => row.dataset.chatId));
  assert.deepEqual(grouped, ['event-7', 'event-12', 'event-13', 'event-14', 'event-15', 'event-16', 'event-17']);
  const height = await latest.evaluate(row => row.offsetHeight);
  assert.ok(height <= 32, 'A short follow-up fits on one line');
  await latest.hover();
  await page.getByRole('tooltip').filter({ hasText: first.name }).waitFor();
  assert.equal(await latest.evaluate(row => row.offsetHeight), height, 'Actions do not move the text');
  // Sample the exit frames too. Once the portal unmounts, even a broken page fits again.
  await log.evaluate(el => {
    const root = document.documentElement;
    const width = root.clientWidth;
    el.addEventListener('scroll', () => {
      const start = performance.now();
      let overflow = 0;
      function sample() {
        overflow = Math.max(overflow, root.scrollHeight - root.clientHeight, width - root.clientWidth);
        if (performance.now() - start < 350) requestAnimationFrame(sample);
        else el.dataset.pageOverflow = String(overflow);
      }
      requestAnimationFrame(sample);
    }, { once: true });
  });
  await page.mouse.wheel(0, -640);
  await page.waitForSelector('[role=log][data-page-overflow]', { timeout: 5000 });
  assert.equal(await log.getAttribute('data-page-overflow'), '0', 'Chat tooltip must not enlarge the page');
  assert.ok(await log.evaluate(el => el.scrollTop + el.clientHeight < el.scrollHeight));
  console.log('Chat scroll stays inside the log while a song tooltip exits');
  await latest.hover();
  await latest.getByRole('button', { name: '引用' }).click();
  assert.equal(await page.getByRole('combobox', { name: '聊天消息' }).inputValue(), '@测试访客 「消息 17」 ');
  console.log('Compact chat groups only adjacent messages by sender and song, retaining individual replies');
}

async function checkBufferedIntro(page) {
  await observeMedia(page);
  await page.addInitScript(source => {
    const buffered = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'buffered');
    Object.defineProperty(HTMLMediaElement.prototype, 'buffered', {
      ...buffered,
      get() {
        if (!window.fixtureReleaseIntro && this.currentSrc === source)
          return { length: 1, start: () => 0, end: () => .25 };
        return buffered.get.call(this);
      },
    });
  }, next.url);
  const mock = await mockRoom(page);
  await page.goto(origin);
  await page.waitForFunction(() => document.querySelector('[data-testid="room-audio"]')?.paused === false);
  mock.setQueue(next);
  mock.cue(next);
  await page.waitForFunction(source => [...document.querySelectorAll('audio')].some(audio =>
    audio.currentSrc === source && audio.readyState >= 3), next.url);
  mock.event('SetNowPlaying', next, '测试访客', 0, 0, false);
  await page.getByText('正在准备播放', { exact: true }).waitFor();
  await sleep(450);
  assert.equal(await page.evaluate(source => window.playAttempts.some(attempt => attempt.url === source), next.url), false);
  await page.getByTestId('room-audio').evaluate(audio => {
    window.fixtureReleaseIntro = true;
    audio.dispatchEvent(new Event('progress'));
  });
  await page.waitForFunction(source => window.mediaEvents.some(event => event.kind === 'playing' && event.url === source), next.url);
  const events = await page.evaluate(source => window.mediaEvents.filter(event => event.url === source), next.url);
  assert.equal(events[0].kind, 'playing');
  assert.ok(events[0].position < .1, `The first frame started at ${events[0].position}s`);
  console.log('Incomplete intro buffers delay the handoff, and the first playing frame stays at zero');
}

async function checkNoticeStack(page) {
  const mock = await mockRoom(page);
  await page.goto(origin);
  await page.getByRole('heading', { name: first.name }).waitFor();
  const notice = (id, name) => ({
    id, sequence: Date.now(), kind: 'order', userId: 'listener', name: '测试访客',
    sentAt: new Date().toISOString(), songName: name, songArtists: ['测试歌手'],
  });
  const card = id => page.locator(`[data-track-notice-id="${id}"]`);
  mock.event('RoomEvents', [notice('past-order', '旧点歌')]);
  mock.event('RoomEvent', notice('first-order', '第一首'));
  await card('first-order').waitFor();
  assert.equal(await card('past-order').count(), 0);
  await sleep(1000);
  mock.event('RoomEvent', notice('second-order', '第二首'));
  await card('second-order').waitFor();
  await page.waitForFunction(() => +getComputedStyle(document.querySelector('[data-track-notice-id="second-order"]')).opacity >= .99);
  const firstBox = await card('first-order').boundingBox();
  const secondBox = await card('second-order').boundingBox();
  assert.ok(secondBox.y + secondBox.height < firstBox.y, 'New notices stack above earlier ones');
  assert.equal(await page.getByRole('log', { name: '房间聊天' }).getByText(/点了/).count(), 0);
  await page.waitForFunction(y => {
    const card = document.querySelector('[data-track-notice-id="second-order"]');
    const current = card?.getBoundingClientRect().y;
    return current > y + 2 && current < y + 70;
  }, secondBox.y, { polling: 'raf', timeout: 6500 });
  await card('first-order').waitFor({ state: 'detached' });
  await page.waitForFunction(y =>
    Math.abs(document.querySelector('[data-track-notice-id="second-order"]')?.getBoundingClientRect().y - y) < 1,
  firstBox.y, { timeout: 1500 });
  console.log('Live order notices stack upwards, slide down to fill gaps, and exclude history and chat.');
}

async function checkRoomPauseAndSchedule(page) {
  await observeMedia(page, 'lossless', true);
  const mock = await mockRoom(page);
  await page.goto(origin);
  await page.getByRole('heading', { name: first.name }).waitFor();
  await page.getByText('点击播放加入收听', { exact: true }).waitFor();
  const active = page.getByTestId('room-audio');
  const play = page.getByRole('button', { name: '开始同步收听' });
  const attempts = () => page.evaluate(() => window.playAttempts.length);
  await page.locator('.open-room-capsule').hover();
  await play.click();
  await page.waitForFunction(url => window.mediaEvents.some(event => event.kind === 'playing' && event.url === url), first.url);
  assert.ok(await page.evaluate(() => window.playAttempts.at(-1).viaClick), 'Manual start retains transient activation');

  mock.event('RoomPlaybackState', true, 0.3, first.playbackId);
  await page.getByText('房间已暂停', { exact: true }).waitFor();
  const beforeRoomClick = await attempts();
  await play.click();
  assert.equal(await attempts(), beforeRoomClick, 'A user gesture cannot override the room pause');
  assert.equal(await active.evaluate(audio => audio.paused), true);
  mock.event('RoomPlaybackState', false, 0.3, first.playbackId);
  await page.waitForFunction(() => document.querySelector('[data-testid="room-audio"]')?.paused === false);

  const startAt = Date.now() + 2000;
  mock.event('SetNowPlaying', { ...next, startAt: new Date(startAt).toISOString() }, '测试访客', -2, 0, false);
  await page.waitForFunction(url => {
    const audio = document.querySelector('[data-testid="room-audio"]');
    return audio.currentSrc === url && audio.readyState >= 1;
  }, next.url);
  assert.equal(await page.getByRole('heading', { name: first.name }).count(), 1, 'The outgoing presentation stays visible during preparation');
  const beforeScheduleClick = await attempts();
  await play.click();
  assert.ok(Date.now() < startAt, 'Gesture exercised the preparation window');
  assert.equal(await attempts(), beforeScheduleClick, 'A user gesture cannot start a scheduled source early');
  assert.equal(await active.evaluate(audio => audio.paused), true);
  await page.waitForFunction(url => window.mediaEvents.some(event => event.kind === 'playing' && event.url === url), next.url);
  await page.getByRole('heading', { name: next.name }).waitFor();
  const scheduledPlaying = await page.evaluate(url => window.mediaEvents.find(event => event.kind === 'playing' && event.url === url), next.url);
  assert.ok(scheduledPlaying.wallTime >= startAt, 'The scheduled start respects the authoritative clock');

  await page.getByRole('button', { name: '暂停本机收听' }).click();
  mock.event('RoomPlaybackState', true, 0.5, next.playbackId);
  await page.getByText('房间已暂停', { exact: true }).waitFor();
  mock.event('RoomPlaybackState', false, 0.5, next.playbackId);
  await page.getByText('房间已暂停', { exact: true }).waitFor({ state: 'hidden' });
  assert.equal(await active.evaluate(audio => audio.paused), true, 'Local pause survives changes to room pause');
  await play.click();
  await page.waitForFunction(() => document.querySelector('[data-testid="room-audio"]')?.paused === false);

  const interruptedStart = Date.now() + 1200;
  mock.event('SetNowPlaying', { ...third, startAt: new Date(interruptedStart).toISOString() }, '测试访客', -1.2, 0, false);
  await page.waitForFunction(url => document.querySelector('[data-testid="room-audio"]')?.src === url, third.url);
  mock.event('RoomPlaybackState', true, 0, third.playbackId);
  await page.getByText('房间已暂停', { exact: true }).waitFor();
  await sleep(Math.max(0, interruptedStart - Date.now()) + 120);
  assert.ok(await page.evaluate(url => !window.playAttempts.some(event => event.url === url), third.url));
  mock.event('RoomPlaybackState', false, 0, third.playbackId);
  await page.waitForFunction(url => window.mediaEvents.some(event => event.kind === 'playing' && event.url === url), third.url);
  await page.getByRole('heading', { name: third.name }).waitFor();

  const seekableStart = Date.now() + 5000;
  mock.event('SetNowPlaying', { ...discarded, startAt: new Date(seekableStart).toISOString() }, '测试访客', -5, 0, false);
  await page.waitForFunction(url => document.querySelector('[data-testid="room-audio"]')?.src === url, discarded.url);
  mock.event('PlaybackPosition', discarded.playbackId, 0.7, new Date(Date.now() - 700).toISOString());
  await page.waitForFunction(url => window.mediaEvents.some(event => event.kind === 'playing' && event.url === url), discarded.url);
  await page.getByRole('heading', { name: discarded.name }).waitFor();
  assert.ok(Date.now() < seekableStart, 'An authoritative seek cancels the outstanding preparation timer');
  assert.ok(await active.evaluate(audio => audio.currentTime >= 0.6), 'Media starts at the seek position after preparation');
  console.log('Room pause, scheduled start, local pause and transient activation gate verified');
}

async function checkDelayedSource(page) {
  await observeMedia(page, 'standard');
  const mock = await mockRoom(page);
  let requested = first;
  let releaseNext;
  let notifyNext;
  const sourceDelay = new Promise(resolve => { releaseNext = resolve; });
  const nextRequested = new Promise(resolve => { notifyNext = resolve; });
  await page.route(url => url.pathname.endsWith('/playable/42'), async route => {
    const song = requested;
    if (song === next) {
      notifyNext();
      if (!await sourceDelay) return route.abort().catch(() => undefined);
    }
    return route.fulfill({ json: { url: song.url, quality: 'standard' } }).catch(() => undefined);
  });
  try {
    await page.goto(origin);
    const active = page.getByTestId('room-audio');
    await page.waitForFunction(url => window.mediaEvents.some(event => event.kind === 'playing' && event.url === url), first.url);
    await active.evaluate(audio => { audio.currentTime = 2.6; });
    await page.waitForFunction(() => {
      const audio = document.querySelector('[data-testid="room-audio"]');
      return audio.currentTime >= 2.6 && !audio.seeking;
    });
    const mark = await page.evaluate(() => window.mediaEvents.length);
    const previousAttempts = await page.evaluate(() => window.playAttempts.length);
    requested = next;
    const expectedRequest = page.waitForRequest(request => new URL(request.url()).pathname.endsWith('/playable/42'));
    mock.event('SetNowPlaying', next, '测试访客', 0, 0, false);
    await page.getByRole('heading', { name: next.name }).waitFor();
    await Promise.all([expectedRequest, nextRequested]);
    assert.deepEqual(await active.evaluate(audio => ({ paused: audio.paused, source: audio.getAttribute('src') })),
      { paused: true, source: null });
    await page.locator('.open-room-capsule').hover();
    await page.getByRole('button', { name: '开始同步收听' }).click();
    assert.equal(await page.evaluate(() => window.playAttempts.length), previousAttempts);
    assert.deepEqual(await page.evaluate(({ mark, url }) => window.mediaEvents.slice(mark).filter(event => event.url === url),
      { mark, url: first.url }), []);

    requested = third;
    mock.event('SetNowPlaying', third, '测试访客', 0, 0, false);
    await page.waitForFunction(url => window.mediaEvents.some(event => event.kind === 'playing' && event.url === url), third.url);
    releaseNext(true);
    await sleep(150);
    assert.equal(await active.evaluate(audio => audio.currentSrc), third.url);
    assert.ok(await page.evaluate(url => !window.playAttempts.some(event => event.url === url), next.url));
    mock.event('PlaybackStopped', third.playbackId);
    await page.waitForFunction(() => !document.querySelector('[data-testid="room-audio"]')?.hasAttribute('src'));
    assert.equal(await page.getByRole('heading', { name: third.name }).count(), 1, 'Queued fallback keeps the previous title temporarily');
    assert.ok(await page.getByRole('button', { name: '开始同步收听' }).isDisabled());
    console.log('Delayed alternate quality stops the old source without seeking it and discards superseded URLs');
  } finally {
    releaseNext(false);
  }
}

async function checkMpvPendingStop(page) {
  await observeMedia(page, 'standard');
  await page.addInitScript(() => {
    localStorage.setItem('music-party.mpv-enabled', 'true');
    localStorage.setItem('music-party.mpv-token', 'fixture-only');
  });
  const mock = await mockRoom(page);
  let requested = first;
  let releaseQuality;
  let releaseStop;
  const pendingQuality = new Promise(resolve => { releaseQuality = resolve; });
  const pendingStop = new Promise(resolve => { releaseStop = resolve; });
  await page.route(url => url.pathname.endsWith('/playable/42'), async route => {
    const song = requested;
    if (song === next) await pendingQuality;
    return route.fulfill({ json: { url: song.url, quality: 'standard' } }).catch(() => undefined);
  });
  const helperSyncs = [];
  await page.route('http://127.0.0.1:47836/v1/**', async route => {
    const request = route.request();
    const headers = {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Allow-Private-Network': 'true',
    };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const pathname = new URL(request.url()).pathname;
    if (pathname === '/v1/status') return route.fulfill({ json: { installed: true }, headers });
    if (pathname !== '/v1/sync') return route.fulfill({ json: {}, headers });
    const body = request.postDataJSON();
    helperSyncs.push(body);
    if (body.playbackId === next.playbackId && !body.url) await pendingStop;
    return route.fulfill({ headers, json: { position: body.position, duration: 4, paused: body.paused || !body.url, active: Boolean(body.url) } });
  });
  const helperRequestFor = (playbackId, url) => request =>
    request.method() === 'POST' && request.url() === 'http://127.0.0.1:47836/v1/sync'
      && request.postDataJSON().playbackId === playbackId && request.postDataJSON().url === url;
  try {
    const firstOutput = page.waitForResponse(response => helperRequestFor(first.playbackId, first.url)(response.request()));
    await page.goto(origin);
    await firstOutput;
    const stop = page.waitForRequest(helperRequestFor(next.playbackId, null));
    requested = next;
    mock.event('SetNowPlaying', next, '测试访客', 0, 0, false);
    await stop;
    const thirdQuality = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/playable/42'));
    const thirdOutput = page.waitForResponse(response => helperRequestFor(third.playbackId, third.url)(response.request()));
    requested = third;
    mock.event('SetNowPlaying', third, '测试访客', 0, 0, false);
    await thirdQuality;
    assert.ok(!helperSyncs.some(body => body.playbackId === third.playbackId));
    releaseStop();
    await thirdOutput;
    releaseQuality();
    assert.ok(!helperSyncs.some(body => body.url === next.url));
    assert.ok(helperSyncs.findIndex(body => body.playbackId === next.playbackId && !body.url)
      < helperSyncs.findIndex(body => body.url === third.url));
    console.log('mpv stop and replacement sync requests stay ordered across unresolved quality changes');
  } finally {
    releaseStop();
    releaseQuality();
  }
}

async function checkDissolve(page) {
  const mock = await mockRoom(page);
  let releaseLate;
  const waitForLateCover = new Promise(resolve => { releaseLate = resolve; });
  await page.route('**/dissolve-*.svg', async route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('late.svg')) await waitForLateCover;
    const warm = url.pathname.endsWith('warm.svg');
    await route.fulfill({ contentType: 'image/svg+xml', body: `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160"><rect width="160" height="160" fill="${warm ? '#8b4020' : '#293aa9'}"/><circle cx="100" cy="70" r="44" fill="${warm ? '#ffc942' : '#9275ff'}"/></svg>` });
  });
  await page.addInitScript(() => {
    const decode = HTMLImageElement.prototype.decode;
    window.dissolveDecoded = [];
    HTMLImageElement.prototype.decode = function () {
      const src = this.src;
      return decode.call(this).then(() => { window.dissolveDecoded.push(src); });
    };
  });
  const cover = (name, song, line) => ({ ...song, coverUrl: `${origin}/dissolve-${name}.svg`, lyrics: `[00:00.00]${line}` });
  const outgoing = cover('warm', first, '上一首最后一行');
  const incoming = cover('cool', next, '下一首第一行');
  const slow = cover('late', third, '封面慢到的一首');
  const scene = page.locator('.ambient-layer');
  const color = () => scene.evaluate(node => {
    const context = document.createElement('canvas').getContext('2d');
    context.fillStyle = getComputedStyle(node).getPropertyValue('--scene-1').trim();
    return context.fillStyle;
  });
  try {
    await page.goto(origin);
    await page.getByRole('heading', { name: first.name }).waitFor();
    const defaultColor = await color();
    mock.event('SetNowPlaying', outgoing, '测试访客', 0, 0, false);
    mock.setQueue(incoming);
    await page.waitForFunction(urls => urls.every(url => window.dissolveDecoded.includes(url)),
      [outgoing.coverUrl, incoming.coverUrl]);
    await page.waitForFunction(() => !document.querySelector('.room-track-art-layer[aria-hidden=true]'));
    await page.waitForFunction(() => document.querySelector('.open-room-player').style.getPropertyValue('--track-ink'));
    await sleep(850);
    const startColor = await color();
    await scene.evaluate(node => {
      node.dataset.fixturePreserved = 'yes';
      // Record the palette in the renderer before triggering the cut. A slow
      // runner can finish the fade between two Playwright round trips.
      const ctx = document.createElement('canvas').getContext('2d');
      window.fixturePalette = new Set();
      window.fixtureObserver = new MutationObserver(() => {
        ctx.fillStyle = node.style.getPropertyValue('--scene-1').trim();
        window.fixturePalette.add(ctx.fillStyle);
      });
      window.fixtureObserver.observe(node, { attributes: true, attributeFilter: ['style'] });
      // Capture the transient layers at commit, before the browser can remove
      // them. Sample the actual CSS effects at deterministic timeline offsets.
      const layers = [
        '.room-track-lyric-stack [data-track-text=outgoing]',
        '.room-track-lyric-stack [data-track-text=incoming]',
        '.room-track-art-layer[data-track-enter=true]:not([aria-hidden=true])',
        '.room-track-art-layer[aria-hidden=true]',
      ];
      const observer = new MutationObserver(() => {
        const nodes = layers.map(selector => document.querySelector(selector));
        if (!nodes.every(Boolean)) return;
        const animations = nodes.map(el => el.getAnimations()[0]);
        if (!animations.every(Boolean)) return;
        observer.disconnect();
        const timings = animations.map(animation => animation.effect.getComputedTiming());
        const times = animations.map(animation => animation.currentTime);
        const samples = [];
        try {
          for (let t = 0; t <= 560; t += 20) {
            animations.forEach(animation => { animation.currentTime = t; });
            const [old, next, cover, previousCover] = nodes.map(el => Number(getComputedStyle(el).opacity));
            samples.push({ old, next, cover, previousCover });
          }
        } finally {
          animations.forEach((animation, index) => { animation.currentTime = times[index] ?? 0; });
        }
        window.fixtureTransition = {
          samples, oldText: nodes[0].textContent,
          lyricOverlap: timings[0].endTime - timings[1].delay,
          coverIn: timings[2].endTime, coverOut: timings[3].endTime,
        };
      });
      observer.observe(document.querySelector('.open-room-player'), {
        subtree: true, childList: true, attributes: true,
      });
    });
    const start = await page.evaluate(() => performance.now());
    mock.event('SetNowPlaying', incoming, '测试访客', 0, 0, false);
    await page.waitForFunction(() => !!window.fixtureTransition);
    const { samples, oldText, lyricOverlap, coverIn, coverOut } = await page.evaluate(() => window.fixtureTransition);
    assert.match(oldText, /上一首最后一行/);
    assert.ok(Math.abs(coverIn - 640) < 1 && Math.abs(coverOut - coverIn) < 1, 'Both covers use the 640ms transition');
    assert.ok(samples.some(frame => frame.previousCover > .05 && frame.cover > .05), 'Covers crossfade');
    assert.ok(samples.at(-1).previousCover < samples[0].previousCover, 'The old cover fades away');
    assert.ok(samples.every(frame => Math.min(frame.old, frame.next) < .3), 'No two sharp lyric lines compete');
    assert.ok(lyricOverlap > 0 && samples.some(frame => frame.next > .3), 'The incoming lyric starts before the outgoing animation ends');
    assert.ok(samples.every((frame, index) => !index || frame.cover >= samples[index - 1].cover - .001),
      'The incoming cover fades in continuously');
    await page.waitForFunction(() => !document.querySelector('.room-track-art-layer[aria-hidden=true]'));
    await page.waitForFunction(at => performance.now() - at >= 930, start);
    const endColor = await color();
    const palette = await page.evaluate(() => {
      window.fixtureObserver.disconnect();
      return [...window.fixturePalette];
    });
    assert.notEqual(endColor, startColor, 'The incoming artwork changes the palette');
    assert.ok(palette.some(value => value !== startColor && value !== endColor),
      'The background painted an intermediate color during the crossfade');
    assert.equal(await scene.getAttribute('data-fixture-preserved'), 'yes');
    assert.equal(await scene.count(), 1);

    await page.evaluate(() => {
      const observer = new MutationObserver(() => {
        const art = document.querySelector('.room-track-art-layer[data-decoding=true]');
        if (!art) return;
        window.fixtureDecodingOpacity = getComputedStyle(art).opacity;
        observer.disconnect();
      });
      observer.observe(document.querySelector('.open-room-player'), { subtree: true, childList: true, attributes: true });
    });
    mock.event('SetNowPlaying', slow, '测试访客', 0, 0, false);
    await page.getByRole('heading', { name: slow.name }).waitFor();
    assert.equal(await page.evaluate(() => window.fixtureDecodingOpacity), '0');
    await page.waitForFunction(() => !document.querySelector('.room-track-art-layer[aria-hidden=true]'));
    assert.equal(await page.locator('.room-track-art-layer .album-empty').count(), 1);
    const keptColor = await color();
    releaseLate();
    await page.locator('.room-track-art-layer img').waitFor();
    assert.equal(await page.locator('.room-track-art-layer[data-track-enter=true]').count(), 0);
    assert.equal(await color(), keptColor, 'Late album art does not restart the palette transition');
    mock.event('SetNowPlaying', { ...outgoing, playbackId: 'rapid-before' }, '测试访客', 0, 0, false);
    await page.getByRole('heading', { name: outgoing.name }).waitFor();
    mock.event('SetNowPlaying', { ...incoming, playbackId: 'rapid-after' }, '测试访客', 0, 0, false);
    await page.getByRole('heading', { name: incoming.name }).waitFor();
    assert.ok(await page.locator('.room-track-art-layer').count() <= 3, 'Rapid cuts retain only a bounded number of cover layers');
    await page.waitForFunction(() => !document.querySelector('.room-track-art-layer[aria-hidden=true]'));
    assert.equal(await page.locator('.room-track-art-layer img').getAttribute('src'), incoming.coverUrl);

    mock.setQueue();
    mock.event('PlaybackStopped', 'rapid-after');
    await page.getByRole('heading', { name: '等待播放' }).waitFor();
    const idle = page.locator('.room-track-art-layer[data-track-idle=true]');
    await idle.and(page.locator('[data-track-enter=true]')).waitFor({ state: 'attached' });
    assert.equal(await page.locator('.room-track-art-layer[aria-hidden=true] img').getAttribute('src'), incoming.coverUrl);
    await page.waitForFunction(expected => {
      const context = document.createElement('canvas').getContext('2d');
      context.fillStyle = getComputedStyle(document.querySelector('.ambient-layer')).getPropertyValue('--scene-1').trim();
      return context.fillStyle === expected && !document.querySelector('.room-track-art-layer[aria-hidden=true]');
    }, defaultColor);
    assert.equal(await scene.getAttribute('data-fixture-preserved'), 'yes');

    const restart = { ...outgoing, playbackId: 'from-idle', startAt: new Date(Date.now() + 650).toISOString() };
    mock.event('SetNowPlaying', restart, '测试访客', 0, 0, false);
    await sleep(150);
    assert.equal(await idle.getAttribute('aria-hidden'), null, 'The waiting cover holds until the new song starts');
    await page.getByRole('heading', { name: restart.name }).waitFor();
    assert.equal(await idle.getAttribute('aria-hidden'), 'true');
    await page.waitForFunction(() => !document.querySelector('.room-track-art-layer[aria-hidden=true]'));
    assert.equal(await page.locator('.room-track-art-layer img').getAttribute('src'), restart.coverUrl);

    mock.setQueue(incoming);
    mock.event('PlaybackStopped', restart.playbackId);
    await sleep(150);
    assert.equal(await idle.count(), 0, 'A queued handoff keeps the live artwork');
    assert.equal(await page.locator('.room-track-art-layer img').getAttribute('src'), restart.coverUrl);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    mock.event('SetNowPlaying', outgoing, '测试访客', 0, 0, false);
    await page.getByRole('heading', { name: outgoing.name }).waitFor();
    assert.equal(await page.locator('.room-track-art-layer[data-track-enter=true]').count(), 0);
    console.log('Cover dissolve, default background and restart, queued handoff, late art and reduced motion verified.');
  } finally {
    releaseLate();
  }
}

async function checkPlaylistWindow(page) {
  await mockRoom(page, true);
  await page.route('**/api/musicservices', r => r.fulfill({ json: ['NeteaseCloudMusic'] }));
  await page.route('**/api/bindinfo', r => r.fulfill({ json: [{ key: 'NeteaseCloudMusic' }] }));
  await page.route('**/downloads', r => r.fulfill({ json: { ids: [], tracks: [] } }));
  await page.route('**/myplaylists', r => r.fulfill({ json: [{ id: '111', name: '长歌单' }] }));
  let lastPage = 0;
  await page.route('**/playlistmusics/**', route => {
    lastPage = Number(new URL(route.request().url()).searchParams.get('page'));
    return route.fulfill({ json: lastPage > 20 ? [] : Array.from({ length: 10 }, (_, i) => ({
      ...first, id: String(lastPage * 10 + i), name: 'Song' + (lastPage * 10 + i),
    })) });
  });
  await page.goto(origin);
  await page.getByRole('heading', { name: first.name }).waitFor();
  await page.getByRole('button', { name: '点歌', exact: true }).click();
  await page.getByRole('tab', { name: '我的歌单', selected: true }).waitFor();
  const list = page.getByRole('button', { name: '打开歌单 长歌单', exact: true });
  await list.click();
  const catalog = page.locator('.record-window').last();
  const pane = catalog.locator('.catalog-page[data-kind="playlist"]');
  await catalog.getByRole('heading', { name: '长歌单', exact: true }).waitFor();
  await pane.getByText('Song10', { exact: true }).waitFor();
  const order = pane.getByRole('button', { name: '点歌 Song10', exact: true });
  await order.click();
  await pane.getByText('再点', { exact: true }).waitFor();
  await order.evaluate(button => button.blur());
  for (let n = 0; n < 100 && lastPage < 21; n++) {
    await pane.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await sleep(100);
  }
  await pane.getByText('Song209', { exact: true }).waitFor();
  assert.ok(lastPage >= 21, `Playlist auto-pagination stopped at page ${lastPage}`);
  assert.equal(await pane.locator('[data-song-id]').count(), 200, 'All loaded playlist songs remain addressable');
  await pane.evaluate(el => { el.scrollTop = 0; });
  await order.waitFor();
  assert.equal((await order.innerText()).trim(), '再点');
  await catalog.getByRole('button', { name: '关闭音乐详情', exact: true }).click();
  await catalog.waitFor({ state: 'detached' });
  console.log('200-track playlist auto-pagination, order state and close transition verified');
}

async function checkListeningSync(page) {
  await mockRoom(page);
  let syncEnabled = false;
  let account;
  await page.route('**/api/musicservices', r => r.fulfill({ json: ['NeteaseCloudMusic'] }));
  await page.route('**/api/neteasecloudmusic/visitor', r => r.fulfill({ json: { authenticated: !!account, account, syncEnabled } }));
  await page.route('**/api/NeteaseCloudMusic/listening-sync', r => {
    const body = r.request().postDataJSON();
    assert.equal(body.account, '1001');
    syncEnabled = body.enabled;
    return r.fulfill({ json: { syncEnabled } });
  });
  await page.goto(origin);
  await page.locator('.room-settings-button').click();
  const toggle = page.locator('#listening-sync');
  await page.getByText('请先扫码登录自己的网易云账号。').waitFor();
  assert.ok(await toggle.isDisabled());
  account = '1001';
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForSelector('#listening-sync:enabled', { state: 'attached' });
  assert.ok(!await toggle.isChecked());
  for (const enabled of [true, false]) {
    await page.locator('label[for="listening-sync"]').first().click();
    await page.waitForFunction(expected => document.querySelector('#listening-sync')?.checked === expected, enabled);
    assert.equal(syncEnabled, enabled);
  }
}

async function checkHiddenHandoff(page) {
  await observeMedia(page);
  let ended = false;
  let requests = 0;
  const mock = await mockRoom(page, false, async () => {
    if (!ended) return;
    // First snapshot still reports the old song. Drop the actual broadcast.
    if (++requests === 1) return 3.98;
    mock.event('SetNowPlaying', next, '测试访客', 0, 0, false);
  });
  await page.goto(origin);
  await page.waitForFunction(() => document.querySelector('[data-testid=room-audio]')?.paused === false);
  mock.setQueue(next);
  mock.cue(next);
  await page.waitForFunction(url => Array.from(document.querySelectorAll('audio'))
    .some(el => el.currentSrc === url && el.readyState >= 3), next.url);
  ended = true;
  assert.ok(page.workers().some(w => w.url().endsWith('/playback-timer-v1.js')));
  await page.evaluate(() => {
    const timeout = window.setTimeout;
    window.setTimeout = (fn, ms, ...args) => timeout(fn, ms >= 300 ? 30000 : ms, ...args);
    document.addEventListener('ended', e => e.stopImmediatePropagation(), true);
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
    document.querySelector('[data-testid=room-audio]').currentTime = 3.7;
  });
  await page.waitForFunction(url => document.hidden && window.mediaEvents.some(e =>
    e.kind === 'playing' && e.url === url), next.url, { timeout: 5500 });
  assert.equal(requests, 2);
  const trace = await page.evaluate(() => window.musicPartyTiming());
  assert.ok(trace.some(row => row.event === 'ended' && row.hidden));
  assert.ok(trace.some(row => row.event === 'room-track' && row.track === 'next'));
  assert.ok(trace.some(row => row.event === 'playing' && row.track === 'next'));
  assert.ok(!trace.some(row => row.event === 'timer-fallback'));
  console.log('Worker recovered missed EOF and track broadcast under delayed window timers');
}

async function checkBackgroundSync(page) {
  await page.addInitScript(() => { window.Worker = undefined; });
  await observeMedia(page);
  const audio = page.getByTestId('room-audio');
  let drift;
  let readings = 0;
  let lastTarget;
  const long = Buffer.concat([pcm, ...Array(9).fill(pcm.subarray(44))]);
  long.writeUInt32LE(long.length - 8, 4);
  long.writeUInt32LE(long.length - 44, 40);
  const mock = await mockRoom(page, false, async () => {
    if (drift === undefined) return;
    readings++;
    lastTarget = await audio.evaluate(el => el.currentTime) + drift;
    return lastTarget;
  }, long);
  await page.goto(origin);
  const wait = predicate => page.waitForFunction(predicate, undefined, { timeout: 6500 });
  await wait(() => document.querySelector('[data-testid=room-audio]')?.currentTime > 2);
  await audio.evaluate(el => {
    el.volume = .7;
    window.volumes = [];
    el.addEventListener('volumechange', () => window.volumes.push(el.volume));
  });
  const visible = hidden => page.evaluate(value => {
    Object.defineProperty(document, 'hidden', { configurable: true, value });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
  await visible(true);
  drift = 6;
  await visible(false);
  await sleep(450);
  assert.equal(readings, 1);
  assert.equal(await page.evaluate(() => mediaEvents.some(e => e.kind === 'seeking')), false);
  assert.ok(await page.evaluate(() => window.musicPartyTiming().some(row => row.event === 'timer-fallback')));
  drift = .8;
  await sleep(1400);
  assert.equal(readings, 2);
  assert.equal(await audio.evaluate(el => el.playbackRate), 1);
  assert.equal(await page.evaluate(() => mediaEvents.some(e => e.kind === 'seeking')), false);
  await visible(true);
  assert.equal(await audio.evaluate(el => el.playbackRate), 1);
  drift = 3;
  readings = 0;
  await visible(false);
  await wait(() => mediaEvents.some(e => e.kind === 'seeking') && volumes.at(-1) === .7);
  assert.equal(readings, 3);
  assert.ok(await page.evaluate(() => volumes.includes(0)));
  const corrected = await audio.evaluate(el => ({ time: el.currentTime, rate: el.playbackRate, duration: el.duration }));
  assert.equal(corrected.rate, 1);
  assert.ok(Math.abs(corrected.time - lastTarget) < .6, JSON.stringify({ corrected, lastTarget }));
  drift = undefined;
  mock.event('PlaybackPosition', first.playbackId, 1, new Date(Date.now() - 1000).toISOString());
  await wait(() => document.querySelector('[data-testid=room-audio]').currentTime < 2);
  console.log('Visibility recovery, outlier rejection, native rate, fade and explicit seek verified');
}

async function main() {
  let server;
  let browser;
  try {
    if (!process.env.MUSICPARTY_TEST_ORIGIN) {
      server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', '3737'],
        { cwd: frontend, stdio: 'inherit', windowsHide: true });
      let ready = false;
      for (let i = 0; i < 60 && !ready; i++) {
        if (server.exitCode !== null) throw new Error('Next.js fixture server stopped');
        try { ready = (await fetch(origin)).ok; } catch { await sleep(150); }
      }
      assert.ok(ready, 'Next.js fixture server started');
    }
    const channel = process.env.MUSICPARTY_BROWSER_CHANNEL;
    browser = await chromium.launch({ channel, args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] });
    for (const check of [checkListeningSync, checkHiddenHandoff, checkBackgroundSync, checkDissolve, checkPlaylistWindow, checkHandoff, checkBufferedIntro, checkNoticeStack, checkRoomPauseAndSchedule, checkDelayedSource, checkMpvPendingStop]) {
      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 }, reducedMotion: [checkDissolve, checkPlaylistWindow, checkNoticeStack].includes(check) ? 'no-preference' : 'reduce',
      });
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await check(page);
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally {
    await browser?.close();
    server?.kill();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
