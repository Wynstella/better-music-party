// After pnpm build in music-party, run node tools/verify-live-room.cjs at the repo root.
// MUSICPARTY_DIST_DIR, MUSICPARTY_PLAYWRIGHT and MUSICPARTY_BROWSER_CHANNEL are inherited.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const frontend = path.resolve(__dirname, '../music-party');
const project = path.join(__dirname, 'RoomIntegration', 'RoomIntegration.csproj');
const host = '127.0.0.1';
const trackName = 'Room integration tone';
const activeAudio = '[data-testid="room-audio"]';
const timeout = 15000;

async function listen(server) {
  server.listen(0, host);
  await once(server, 'listening');
  return `http://${host}:${server.address().port}`;
}

async function serveNext() {
  const next = require(require.resolve('next', { paths: [frontend] }));
  let handle;
  const server = http.createServer((request, response) => handle(request, response).catch(error => {
    console.error(error);
    if (!response.headersSent) response.writeHead(500);
    response.end();
  }));
  const origin = await listen(server);
  try {
    const app = next({ dev: false, dir: frontend, hostname: host, port: server.address().port });
    await app.prepare();
    handle = app.getRequestHandler();
    console.log(`ROOM_INTEGRATION_READY ${origin}`);
  } catch (error) {
    server.close();
    throw error;
  }
}

function start(command, args, options = {}) {
  const child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], ...options });
  let output = '';
  const capture = chunk => { output = (output + chunk).slice(-16000); };
  child.stdout.setEncoding('utf8').on('data', capture);
  child.stderr.setEncoding('utf8').on('data', capture);
  const done = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  // The startup waiter and cleanup can attach after a spawn error.
  void done.catch(() => {});
  let exit;
  done.then(result => { exit = result.code ?? result.signal; }, error => { exit = error.message; });
  return { child, done, output: () => output, exit: () => exit };
}

async function waitFor(callback, message, limit = timeout) {
  const deadline = Date.now() + limit;
  do {
    const result = await callback();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 40));
  } while (Date.now() < deadline);
  throw new Error(message);
}

async function ready(server, label) {
  try {
    return await waitFor(() => {
      if (server.exit() !== undefined) throw new Error(`${label} exited (${server.exit()})`);
      return /ROOM_INTEGRATION_READY (http:\/\/127\.0\.0\.1:\d+)/.exec(server.output())?.[1];
    }, `${label} startup timed out`, 40000);
  } catch (error) {
    throw new Error(`${error.message}\n${server.output()}`, { cause: error });
  }
}

function gateway(targets) {
  return http.createServer((request, response) => {
    const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
    const isBackend = pathname === '/music' || ['/music/', '/api/', '/fixture/'].some(prefix => pathname.startsWith(prefix));
    const target = isBackend ? targets.backend : targets.next;
    if (!target) {
      response.writeHead(503).end();
      return;
    }
    const upstream = http.request(target, { path: request.url, method: request.method, headers: request.headers }, incoming => {
      response.writeHead(incoming.statusCode, incoming.headers);
      incoming.on('error', () => response.destroy());
      incoming.pipe(response);
    });
    upstream.on('error', error => {
      if (response.headersSent) response.destroy(error);
      else response.writeHead(502).end();
    });
    response.on('close', () => upstream.destroy());
    request.on('error', () => upstream.destroy());
    request.pipe(upstream);
  });
}

async function openListener(browser, origin, id) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 }, reducedMotion: id === 'fixture-owner' ? 'no-preference' : 'reduce',
  });
  await context.route('**/*', route => new URL(route.request().url()).origin === origin
    ? route.continue() : route.abort());
  const login = await context.request.post(`${origin}/fixture/session/${id}`);
  assert.equal(login.status(), 204, `Initialize ${id}`);

  const page = await context.newPage();
  page.setDefaultTimeout(timeout);
  await page.addInitScript(() => {
    localStorage.setItem('music-party.audio-quality', 'lossless');
    window.fixtureMedia = [];
    window.fixtureCoverTransitions = [];
    document.addEventListener('animationstart', event => {
      if (event.animationName !== 'room-track-cover-in') return;
      window.fixtureCoverTransitions.push(getComputedStyle(event.target).animationDuration);
    });
    const record = (kind, audio) => {
      if (!audio.currentSrc) return;
      window.fixtureMedia.push({
        kind, url: audio.currentSrc, time: performance.timeOrigin + performance.now(),
        position: audio.currentTime, duration: audio.duration, rate: audio.playbackRate,
      });
    };
    for (const kind of ['playing', 'ended', 'pause', 'timeupdate']) {
      document.addEventListener(kind, event => {
        const audio = event.target;
        if (audio instanceof HTMLAudioElement && (kind !== 'timeupdate' || !audio.paused)) record(kind, audio);
      }, true);
    }
  });

  const frames = [];
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', async response => {
    const url = new URL(response.url());
    if (url.pathname !== '/music' || response.request().method() !== 'GET' || !response.ok()) return;
    try {
      const body = await response.text();
      for (const part of body.split('\x1e').filter(Boolean)) {
        const frame = JSON.parse(part);
        if (frame.type === 1) frames.push(frame);
      }
    } catch (error) {
      if (!page.isClosed() && !/aborted|No resource with given identifier/.test(error.message)) errors.push(error.message);
    }
  });
  const profileResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/profile');
  await page.goto(origin);
  assert.equal((await (await profileResponse).json()).id, id);
  return { page, frames, errors, id };
}

async function event(client, target, matches, from = 0) {
  try {
    return await waitFor(() => client.frames.slice(from).find(frame => frame.target === target && matches(frame.arguments))?.arguments,
      `${client.id} did not receive ${target}`);
  } catch (error) {
    throw new Error(`${error.message}. Saw ${client.frames.slice(from).map(frame => frame.target).join(', ')}`, { cause: error });
  }
}

async function enqueue({ page }, duplicate = false) {
  await page.getByRole('button', { name: '点歌', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '点歌', exact: true });
  await dialog.getByRole('tab', { name: '搜索歌曲' }).click();
  await dialog.getByRole('textbox', { name: '搜索网易云歌曲' }).fill(trackName);
  await dialog.getByRole('button', { name: '搜索', exact: true }).click();
  const order = dialog.getByRole('button', { name: `点歌 ${trackName}` });
  if (duplicate) {
    const confirmation = page.waitForEvent('dialog').then(async prompt => {
      const valid = prompt.type() === 'confirm' && prompt.message().includes('已在待播列表');
      if (valid) await prompt.accept();
      else await prompt.dismiss();
      assert.ok(valid, 'Expected the duplicate song confirmation');
    });
    await Promise.all([confirmation, order.click()]);
  } else await order.click();
  const notice = page.locator('.room-track-notice[data-track-notice="ordered"]');
  await notice.last().getByText(trackName, { exact: true }).waitFor({ state: 'visible' });
  assert.ok(await dialog.isVisible(), 'Ordering leaves the search dialog open');
  await dialog.getByRole('button', { name: '关闭点歌' }).click();
}

function waitForAudio({ page }, url, paused, position = null) {
  return page.waitForFunction(({ selector, url, paused, position }) => {
    const audio = document.querySelector(selector);
    return audio?.currentSrc === url && audio.paused === paused && audio.readyState >= 2
      && (position === null || (!audio.seeking && Math.abs(audio.currentTime - position) < 0.25));
  }, { selector: activeAudio, url, paused, position }, { timeout });
}

function queueCount({ page }, count) {
  return Promise.all([
    page.locator(`.room-queue-button[title="播放列表 · ${count} 首待播"]`).waitFor({ state: 'attached' }),
    page.waitForFunction(value => document.querySelector('.room-discovery-count')?.textContent === String(value), count),
  ]);
}

async function checkRoom(clients) {
  const [owner, listener] = clients;
  await Promise.all(clients.map(client => event(client, 'RoomOwnerChanged', ([isOwner]) => isOwner === (client === owner))));
  await enqueue(owner);
  const initial = await Promise.all(clients.map(client => event(client, 'SetNowPlaying', ([song]) => song?.name === trackName)));
  const [first] = initial[0];
  assert.ok(first.playbackId && first.url);
  for (const [song, enqueuer] of initial) {
    assert.equal(song.playbackId, first.playbackId);
    assert.equal(song.url, first.url);
    assert.equal(enqueuer, owner.id);
  }
  const firstFrames = clients.map(client => client.frames.findIndex(frame =>
    frame.target === 'SetNowPlaying' && frame.arguments[0]?.playbackId === first.playbackId));
  await Promise.all(clients.map(client => waitForAudio(client, first.url, false)));

  const orderFrames = clients.map(client => client.frames.length);
  await enqueue(listener);
  const [sharedOrder] = (await Promise.all(clients.map((client, i) => event(client, 'RoomEvent',
    ([entry]) => entry.kind === 'order' && entry.userId === listener.id, orderFrames[i]))))[0];
  await Promise.all(clients.map(async ({ page }) => {
    const card = page.locator(`[data-track-notice-id="${sharedOrder.id}"]`);
    await card.getByText(`${listener.id} 点了`, { exact: true }).waitFor();
    await card.getByText('Fixture artist', { exact: true }).waitFor();
    assert.equal(await page.locator(`.open-room-chat-viewport [data-event-id="${sharedOrder.id}"]`).count(), 0);
  }));
  await Promise.all(clients.map(client => queueCount(client, 1)));
  const prepared = await Promise.all(clients.map(client => event(client, 'PrepareNextPlayback',
    ([cue]) => cue?.currentPlaybackId === first.playbackId)));
  const [next] = prepared[0];
  assert.ok(next.actionId && next.playbackId && next.url);
  assert.notEqual(next.playbackId, first.playbackId);
  assert.equal(next.id, first.id, 'The repeat keeps the catalog ID');
  assert.deepEqual(prepared[1][0], next);
  const appended = await Promise.all(clients.map(client => event(client, 'QueueDelta',
    ([delta]) => delta?.kind === 'append' && delta.actionId === next.actionId)));
  assert.deepEqual(appended[0], appended[1]);
  await Promise.all(clients.map(({ page }) => page.waitForFunction(url => Array.from(document.querySelectorAll('audio'))
    .some(audio => audio.currentSrc === url && audio.readyState >= 3 && audio.paused), next.url, { timeout })));

  await owner.page.waitForFunction(selector => document.querySelector(selector)?.currentTime > 0.75,
    activeAudio, { timeout });
  await owner.page.getByRole('button', { name: '账号与设置' }).click();
  await owner.page.getByRole('tab', { name: '播放与音频' }).click();
  await owner.page.getByRole('button', { name: '全房间暂停', exact: true }).click();
  await Promise.all(clients.map(async client => {
    await event(client, 'RoomPlaybackState', ([paused, , id]) => paused && id === first.playbackId);
    await waitForAudio(client, first.url, true);
  }));
  const settings = owner.page.getByRole('dialog', { name: '账号与设置' });
  await owner.page.keyboard.press('Escape');
  await settings.waitFor({ state: 'hidden' });
  await owner.page.locator('.open-room-capsule').hover();
  const seek = clients.map(client => client.frames.length);
  await owner.page.getByRole('slider', { name: '房间播放进度' }).press('Home');
  await Promise.all(clients.map(async (client, index) => {
    await event(client, 'PlaybackPosition', ([id, seconds]) => id === first.playbackId && seconds === 0, seek[index]);
    await waitForAudio(client, first.url, true, 0);
    assert.equal(await client.page.locator(activeAudio).evaluate(audio => audio.paused), true);
  }));

  await owner.page.getByRole('button', { name: '账号与设置' }).click();
  await owner.page.getByRole('tab', { name: '播放与音频' }).click();
  const coverTransitionCount = await owner.page.evaluate(() => window.fixtureCoverTransitions.length);
  const resume = clients.map(client => client.frames.length);
  await owner.page.getByRole('button', { name: '全房间恢复播放', exact: true }).click();
  await Promise.all(clients.map(async (client, index) => {
    await event(client, 'RoomPlaybackState', ([paused, position, id]) =>
      !paused && position === 0 && id === first.playbackId, resume[index]);
    await waitForAudio(client, first.url, false);
  }));
  console.log('Both listeners shared a playback ID and received owner pause, paused seek and resume.');

  await listener.page.locator('.room-track-notice[data-track-notice="upcoming"]').getByText(trackName, { exact: true }).waitFor();
  const switched = await Promise.all(clients.map(async (client, index) => {
    const [song, enqueuer] = await event(client, 'SetNowPlaying', ([music]) => music?.playbackId === next.playbackId);
    assert.equal(song.url, next.url);
    assert.equal(song.id, first.id);
    assert.equal(enqueuer, listener.id);
    await waitForAudio(client, next.url, false);
    const [removed] = await event(client, 'QueueDelta', ([delta]) => delta?.kind === 'remove' && delta.actionId === next.actionId);
    assert.equal(removed.revision, appended[0][0].revision + 1);
    await queueCount(client, 0);
    const media = await client.page.evaluate(() => window.fixtureMedia);
    const start = media.find(entry => entry.kind === 'playing' && entry.url === next.url);
    assert.ok(start, `${client.id} recorded the repeat start`);
    const old = media.filter(entry => entry.url === first.url && entry.time <= start.time);
    const ended = old.findLast(entry => entry.kind === 'ended');
    // The server boundary can replace the deck before Chromium dispatches ended.
    const sample = old.findLast(entry => entry.kind === 'timeupdate');
    assert.ok(ended || sample, `${client.id} recorded the outgoing audio clock`);
    if (!ended) assert.ok(sample.duration - sample.position < 0.65,
      `${client.id} replaced the old deck at ${sample.position.toFixed(2)}s of ${sample.duration.toFixed(2)}s`);
    const boundary = ended?.time ?? sample.time + (sample.duration - sample.position) * 1000 / sample.rate;
    const gap = start.time - boundary;
    console.log(`${client.id} handoff: ${gap.toFixed(1)} ms (${ended ? 'ended to playing' : 'estimated media end to playing'})`);
    assert.ok(gap >= -350 && gap < 1000, `${client.id} handoff outside the -350 to 1000 ms window`);
    assert.ok(!client.frames.slice(firstFrames[index]).some(frame => ['MusicCut', 'PlaybackStopped'].includes(frame.target)),
      'The broadcaster advanced directly at the boundary');
    assert.deepEqual(client.errors, []);
    return start.time;
  }));
  const skew = Math.abs(switched[0] - switched[1]);
  assert.ok(skew < 700, `Repeat started ${skew.toFixed(1)} ms apart`);
  console.log(`Both listeners drained the queue and played the same-track repeat. Start skew: ${skew.toFixed(1)} ms.`);
  assert.equal(await owner.page.evaluate(() => window.fixtureCoverTransitions.length), coverTransitionCount);
  assert.deepEqual(await listener.page.evaluate(() => window.fixtureCoverTransitions), []);
  await owner.page.locator('.room-track-art-layer[aria-hidden=true]').waitFor({ state: 'detached' });
  console.log('Repeating the same track does not animate its artwork again.');

  await owner.page.getByRole('button', { name: '全房间暂停', exact: true }).click();
  await owner.page.keyboard.press('Escape');
  for (let i = 1; i <= 3; i++) {
    await enqueue(owner, i > 1);
    await queueCount(owner, i);
  }
  for (const client of clients) {
    await queueCount(client, 3);
    await client.page.locator('.open-room-capsule').hover();
    await client.page.getByRole('button', { name: '打开播放列表', exact: true }).click();
  }
  const rows = page => page.locator('.room-playback-lists [data-action-id]');
  const order = page => rows(page).evaluateAll(items => items.map(item => item.dataset.actionId));
  const [a, b, c] = await order(owner.page);
  assert.ok(c && new Set([a, b, c]).size === 3);
  const expectOrder = expected => Promise.all(clients.map(client => waitFor(
    async () => JSON.stringify(await order(client.page)) === JSON.stringify(expected),
    `${client.id} did not receive the expected queue order`,
  )));
  const row = id => owner.page.locator(`.room-playback-lists [data-action-id="${id}"]`);
  const last = await row(c).boundingBox();
  assert.ok(last);
  await row(a).dragTo(row(c), { sourcePosition: { x: 12, y: 24 }, targetPosition: { x: 18, y: last.height - 7 } });
  await expectOrder([b, c, a]);
  await row(a).press('Alt+ArrowUp');
  await expectOrder([b, a, c]);
  await row(c).dragTo(row(b), { sourcePosition: { x: 12, y: 24 }, targetPosition: { x: 18, y: 7 } });
  await expectOrder([c, b, a]);
  console.log('Drag before/after and keyboard moves synchronized to both listeners.');

  await listener.page.getByRole('button', { name: '关闭播放列表', exact: true }).click();
  await listener.page.setViewportSize({ width: 390, height: 844 });
  await enqueue(listener, true);
  await Promise.all(clients.map(client => queueCount(client, 4)));
  const notice = listener.page.locator('.room-track-notice[data-track-notice="ordered"]').last();
  await notice.waitFor({ state: 'visible' });
  await waitFor(async () => {
    const box = await notice.boundingBox();
    return box && box.x >= 0 && box.x <= 32 && box.x + box.width <= 390 && box.y >= 0 && box.y + box.height <= 844;
  }, 'Order confirmation fits at the lower left after entering on a narrow viewport');
  assert.equal(await notice.evaluate(node => getComputedStyle(node).pointerEvents), 'none');
  await notice.waitFor({ state: 'detached', timeout: 6500 });
  console.log('Unified song notices and synchronized order count verified on desktop and mobile.');
}

function withWavTags(audio, title, album) {
  const chunk = (tag, data) => {
    const header = Buffer.alloc(8);
    header.write(tag);
    header.writeUInt32LE(data.length, 4);
    return Buffer.concat([header, data, Buffer.alloc(data.length % 2)]);
  };
  const info = Object.entries({ INAM: title, IART: 'Room fixture vocalist', IPRD: album });
  const list = chunk('LIST', Buffer.concat([Buffer.from('INFO'),
    ...info.map(([key, value]) => chunk(key, Buffer.from(value + '\0')))]));
  const tagged = Buffer.concat([audio, list]);
  tagged.writeUInt32LE(tagged.length - 8, 4);
  return tagged;
}

async function checkLocalTracks(clients, origin) {
  const [owner, listener] = clients;
  const { page } = owner;
  const fallback = 'Unmatched local tone';
  const matched = 'Local catalog tone';
  const getAudio = await fetch(origin + '/fixture/audio/0123456789abcdef0123456789abcdef.wav');
  assert.equal(getAudio.status, 200);
  const wav = Buffer.from(await getAudio.arrayBuffer());
  const unauthenticated = await fetch(origin + '/api/local-tracks', {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Track-Filename': 'audio.wav' },
    body: wav, redirect: 'manual',
  });
  assert.ok([302, 401, 403].includes(unauthenticated.status), 'Guests need their room session to upload');
  const queueRows = page.locator('.room-playback-lists [data-action-id]');
  for (let count = 4; count > 0; count--) {
    await queueRows.first().getByRole('button', { name: `删除 ${trackName}`, exact: true }).click();
    await queueCount(owner, count - 1);
  }
  await page.getByRole('button', { name: '关闭播放列表', exact: true }).click();
  await page.getByRole('button', { name: '点歌', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '点歌', exact: true });
  const zone = dialog.locator('[data-local-track-drop]');
  const drop = async (fileName, bytes) => {
    const dataTransfer = await page.evaluateHandle(({ base64, fileName }) => {
      const data = new DataTransfer();
      data.items.add(new File([Uint8Array.from(atob(base64), c => c.charCodeAt(0))], fileName, { type: 'audio/wav' }));
      return data;
    }, { fileName, base64: bytes.toString('base64') });
    try {
      await zone.dispatchEvent('dragenter', { dataTransfer });
      await zone.getByText('松开文件，加入待播').waitFor();
      await zone.dispatchEvent('drop', { dataTransfer });
    } finally { await dataTransfer.dispose(); }
  };

  await drop('broken.wav', Buffer.from('A renamed text file'));
  await dialog.getByRole('alert').getByText(/无法读取音频/).waitFor();
  await queueCount(owner, 0);
  const start = clients.map(client => client.frames.length);
  const matchedFile = withWavTags(wav, matched, 'Catalog album');
  await drop('filename.wav', matchedFile);
  await Promise.all(clients.map(client => queueCount(client, 1)));
  await waitFor(() => dialog.getByRole('button', { name: '本地上传' }).isEnabled(), 'First upload is complete');
  await dialog.locator('input[type=file]').setInputFiles({
    name: 'another-filename.wav', mimeType: 'audio/wav', buffer: withWavTags(wav, fallback, 'Original album'),
  });
  await Promise.all(clients.map(async (client, index) => {
    await queueCount(client, 2);
    for (const title of [matched, fallback]) {
      const [entry] = await event(client, 'RoomEvent', ([item]) => item.kind === 'order' && item.songName === title, start[index]);
      assert.equal(entry.userId, owner.id);
    }
  }));
  assert.ok(await dialog.isVisible());
  await dialog.getByRole('button', { name: '关闭点歌' }).click();
  await page.getByRole('button', { name: '账号与设置' }).click();
  await page.getByRole('tab', { name: '播放与音频' }).click();
  await page.getByRole('button', { name: '全房间恢复播放', exact: true }).click();
  await page.keyboard.press('Escape');
  const [prepared] = (await Promise.all(clients.map(client => event(client, 'PrepareNextPlayback',
    ([cue]) => cue?.serviceName === 'LocalAudio'))))[0];
  const absolute = new URL(prepared.url, origin).href;
  await Promise.all(clients.map(({ page }) => page.waitForFunction(url => Array.from(document.querySelectorAll('audio'))
    .some(audio => audio.currentSrc === url && audio.readyState >= 3 && audio.paused), absolute, { timeout })));
  const slice = await fetch(absolute, { headers: { Range: 'bytes=0-15' } });
  assert.equal(slice.status, 206);
  assert.equal(slice.headers.get('content-type'), 'audio/wav');
  assert.deepEqual(Buffer.from(await slice.arrayBuffer()), matchedFile.subarray(0, 16));
  assert.equal((await fetch(absolute.replace(prepared.playbackId, 'bad-token'))).status, 404);
  await Promise.all(clients.map(async client => {
    const [music] = await event(client, 'SetNowPlaying', ([song]) => song?.playbackId === prepared.playbackId);
    assert.equal(music.name, matched);
    assert.equal(music.album, 'Catalog album');
    assert.equal(music.lyrics, '[00:00.00]Catalog lyric', 'Prefer the matching album with its official artist alias and a 2.93 s difference');
    assert.equal(music.wordLyrics, '[0,1000](0,1000,0)Catalog lyric');
    assert.equal(music.translatedLyrics, '[00:00.00]测试歌词');
    await waitForAudio(client, absolute, false);
  }));

  await Promise.all(clients.map(async client => {
    const [music] = await event(client, 'SetNowPlaying', ([song]) => song?.name === fallback);
    assert.equal(music.album, 'Original album');
    assert.deepEqual(music.artists, ['Room fixture vocalist']);
    assert.equal(music.lyrics, '', 'Reject the same duration difference when the album does not match');
    await waitForAudio(client, new URL(music.url, origin).href, false);
  }));
  const expired = await fetch(absolute);
  assert.equal(expired.status, 404);
  console.log('Local drop and file picker, catalog match and tag fallback, scoped Range audio and two-client preloading verified.');

  const sidecarLyrics = '[00:00.00]Sidecar lyric';
  const sidecar = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(sidecarLyrics, 'utf16le')]);
  await page.getByRole('button', { name: '点歌', exact: true }).click();
  const files = dialog.locator('input[type=file]');
  await files.setInputFiles({ name: 'orphan.lrc', mimeType: 'text/plain', buffer: sidecar });
  await dialog.getByRole('alert').getByText(/未找到同名音频/).waitFor();
  await queueCount(owner, 0);
  const beforeSidecar = clients.map(client => client.frames.length);
  const upload = page.waitForResponse(response => response.request().method() === 'POST'
    && new URL(response.url()).pathname === '/api/local-tracks');
  await files.setInputFiles([
    { name: 'sidecar.LRC', mimeType: 'text/plain', buffer: sidecar },
    { name: 'Sidecar.wav', mimeType: 'audio/wav', buffer: matchedFile },
  ]);
  const response = await upload;
  assert.equal(response.status(), 204, response.ok() ? undefined : (await response.text()).slice(0, 200));
  await Promise.all(clients.map(async (client, index) => {
    const [music] = await event(client, 'SetNowPlaying', ([song]) => song?.name === matched, beforeSidecar[index]);
    assert.equal(music.lyrics, sidecarLyrics, 'The uploaded LRC takes priority over matching catalog lyrics');
    assert.equal(music.translatedLyrics, '', 'Translations from the catalog cannot replace an uploaded LRC');
    assert.equal(music.wordLyrics, '', 'Word lyrics from the catalog cannot replace an uploaded LRC');
  }));
  await Promise.all(clients.map(client => queueCount(client, 0)));
  console.log('Paired UTF-16 LRC used on both clients; unmatched LRC did not enter the queue.');
}

async function main() {
  const { chromium } = require(process.env.MUSICPARTY_PLAYWRIGHT || 'playwright');
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'musicparty-live-room-'));
  const data = await fs.mkdtemp(path.join(temporary, 'data-'));
  const artifacts = path.join(temporary, 'dotnet');
  const processes = [];
  const targets = {};
  const server = gateway(targets);
  let browser;
  let cancelled;
  const cancel = () => {
    cancelled = new Error('Live room verification interrupted');
    for (const { child } of processes) child.kill();
    void browser?.close().catch(() => {});
  };
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  const deadline = setTimeout(cancel, 240000);
  try {
    const origin = await listen(server);
    const build = start('dotnet', ['build', project, '--artifacts-path', artifacts, '--disable-build-servers',
      '-p:UseSharedCompilation=false', '-m:1']);
    processes.push(build);
    const { code } = await build.done;
    if (cancelled) throw cancelled;
    assert.equal(code, 0, `Room integration build failed\n${build.output()}`);
    const backend = start('dotnet', [path.join(artifacts, 'bin', 'RoomIntegration', 'debug', 'RoomIntegration.dll'), data, origin]);
    const next = start(process.execPath, [__filename, '--next'], { cwd: frontend });
    processes.push(backend, next);
    [targets.backend, targets.next] = await Promise.all([ready(backend, 'Room host'), ready(next, 'Next build')]);
    browser = await chromium.launch({
      channel: process.env.MUSICPARTY_BROWSER_CHANNEL,
      args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling'],
    });
    if (cancelled) throw cancelled;
    const clients = await Promise.all(['fixture-owner', 'fixture-listener'].map(id => openListener(browser, origin, id)));
    await checkRoom(clients);
    await checkLocalTracks(clients, origin);
  } finally {
    try {
      await browser?.close();
    } finally {
      server.close();
      server.closeAllConnections();
      for (const { child } of processes) child.kill();
      const force = setTimeout(() => {
        for (const { child } of processes) child.kill('SIGKILL');
      }, 5000);
      await Promise.allSettled(processes.map(child => child.done));
      clearTimeout(force);
      clearTimeout(deadline);
      process.removeListener('SIGINT', cancel);
      process.removeListener('SIGTERM', cancel);
      await fs.rm(temporary, { recursive: true, force: true, maxRetries: 5 });
    }
  }
}

(process.argv[2] === '--next' ? serveNext() : main()).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
