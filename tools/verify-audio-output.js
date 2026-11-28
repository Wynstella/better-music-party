async (page) => {
  const context = await page.context().browser().newContext();
  const view = await context.newPage();
  const errors = [];
  view.on('pageerror', e => errors.push(e.message));
  let installed = false;
  let active = false;
  let failOutput = false;
  let delayed = false;
  const calls = [];
  const pending = [];
  const song = { id: 'test-song', playbackId: 'play-one', name: '音频输出检查', artists: ['测试歌手'],
    album: '测试专辑', albumId: '1', serviceName: 'NeteaseCloudMusic', url: 'https://m801.music.126.net/check.wav',
    length: 180000, lyrics: '[00:00.00]测试歌词\n[00:32.00]同步收听\n[00:40.00]实时进度' };
  const json = (route, value, status = 200, extra = {}) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(value), ...extra });
  await context.route('http://127.0.0.1:47836/**', async route => {
    const request = route.request();
    const action = new URL(request.url()).pathname.split('/').pop();
    const headers = { 'access-control-allow-origin': 'http://127.0.0.1:3303', 'access-control-allow-headers': 'Authorization, Content-Type',
      'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-private-network': 'true' };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const body = request.postDataJSON();
    calls.push({ action, body });
    if (action === 'pair') return json(route, { token: 'test-pair-token' }, 200, { headers });
    if (action === 'status') return json(route, { installed, message: installed ? '本地助手已连接' : '尚未安装 mpv' }, 200, { headers });
    if (action === 'install') { installed = true; return json(route, { installed }, 200, { headers }); }
    if (action === 'devices') return json(route, { devices: [{ name: 'wasapi/test-usb', description: '测试 USB DAC' }] }, 200, { headers });
    if (action === 'sync') {
      if (delayed) { delayed = false; await new Promise(resolve => setTimeout(resolve, 700)); }
      if (failOutput) return json(route, { message: '测试：USB 设备不可用' }, 400, { headers });
      active = Boolean(body.url);
      return json(route, { position: body.position, duration: 180, paused: body.paused, active }, 200, { headers });
    }
    if (action === 'stop') { active = false; return json(route, { stopped: true }, 200, { headers }); }
    return json(route, {}, 404, { headers });
  });
  await context.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname.toLowerCase();
    if (path === '/api/profile') return json(route, { id: 'audio-test', name: '音频测试' });
    if (path === '/api/musicservices') return json(route, ['NeteaseCloudMusic']);
    if (path.endsWith('/visitor')) return json(route, { authenticated: false });
    if (path.includes('/playable/')) return json(route, { url: song.url, quality: 'lossless' });
    return json(route, []);
  });
  await context.route('**/music?*', async route => {
    const req = route.request();
    if (req.method() === 'POST') {
      for (const part of (req.postData() || '').split('\x1e').filter(Boolean)) {
        const event = JSON.parse(part);
        if (event.protocol) { pending.push({}, { type: 1, target: 'SetNowPlaying', arguments: [song, '测试点播', 32, 0, false] }); continue; }
        if (event.target === 'RequestSetNowPlaying') pending.push({ type: 1, target: 'SetNowPlaying', arguments: [song, '测试点播', 32, 0, false] });
        if (event.invocationId !== undefined) pending.push({ type: 3, invocationId: event.invocationId,
          result: event.target === 'GetQueueState' ? { revision: 1, entries: [] } : event.target === 'GetOnlineUsers' || event.target === 'GetRoomEvents' ? [] : null });
      }
      return route.fulfill({ status: 200, body: '' });
    }
    if (req.method() === 'DELETE') return route.fulfill({ status: 202 });
    await new Promise(resolve => setTimeout(resolve, 120));
    const events = pending.splice(0);
    return route.fulfill({ status: 200, contentType: 'text/plain', body: events.map(e => JSON.stringify(e) + '\x1e').join('') || '{"type":6}\x1e' });
  });
  await context.route('**/music/negotiate?*', route => json(route, { negotiateVersion: 1, connectionId: 'test-connection', connectionToken: 'test-connection',
    availableTransports: [{ transport: 'LongPolling', transferFormats: ['Text', 'Binary'] }] }));
  const silence = Buffer.alloc(44 + 8000 * 2 * 180);
  silence.write('RIFF', 0); silence.writeUInt32LE(silence.length - 8, 4); silence.write('WAVEfmt ', 8);
  silence.writeUInt32LE(16, 16); silence.writeUInt16LE(1, 20); silence.writeUInt16LE(1, 22);
  silence.writeUInt32LE(8000, 24); silence.writeUInt32LE(16000, 28); silence.writeUInt16LE(2, 32); silence.writeUInt16LE(16, 34);
  silence.write('data', 36); silence.writeUInt32LE(silence.length - 44, 40);
  await context.route(song.url, route => route.fulfill({ status: 200, contentType: 'audio/wav', body: silence }));
  const check = (condition, description) => { if (!condition) throw new Error(description); };
  const waitUntil = async predicate => { for (let n = 0; n < 60; n++) { if (await predicate()) return; await new Promise(r => setTimeout(r, 100)); } throw new Error('Condition timed out'); };
  try {
    await view.goto('http://127.0.0.1:3303/', { waitUntil: 'domcontentloaded' });
    await view.getByRole('heading', { name: song.name, exact: true }).waitFor({ timeout: 20000 });
    await view.getByRole('button', { name: '音频输出设置', exact: true }).click();
    const dialog = view.getByRole('dialog');
    await dialog.getByRole('link', { name: '下载音频助手（Windows x64）' }).waitFor();
    await dialog.getByRole('textbox', { name: '音频助手配对码' }).fill('12345678');
    await dialog.getByRole('button', { name: '连接本地助手' }).click();
    await dialog.getByText('开启 mpv 时会自动下载', { exact: false }).waitFor();
    const enabled = dialog.getByLabel('使用 mpv 本地播放', { exact: true });
    await dialog.getByText('使用 mpv 本地播放', { exact: true }).click();
    await waitUntil(() => enabled.isChecked());
    await waitUntil(() => calls.some(c => c.action === 'sync' && c.body.url));
    const beforeVisibleSync = calls.filter(c => c.action === 'sync').length;
    await view.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, value: false }); document.dispatchEvent(new Event('visibilitychange')); });
    await waitUntil(() => calls.filter(c => c.action === 'sync').length > beforeVisibleSync);
    check(calls.filter(c => c.action === 'install').length === 1, 'Missing mpv did not install exactly once');
    check(await view.locator('audio').evaluate(audio => audio.paused && !audio.getAttribute('src')), 'Browser audio still active in mpv mode');
    await dialog.getByText('使用 mpv 本地播放', { exact: true }).click();
    await waitUntil(async () => !(await enabled.isChecked()));
    await waitUntil(() => !active);
    await dialog.getByRole('button', { name: '刷新设备列表' }).click();
    await dialog.getByRole('combobox', { name: 'mpv 输出设备' }).selectOption('wasapi/test-usb');
    await dialog.getByText('使用 mpv 本地播放', { exact: true }).click();
    await waitUntil(() => enabled.isChecked());
    await waitUntil(() => calls.some(c => c.action === 'sync' && c.body.device === 'wasapi/test-usb'));
    await dialog.getByLabel('WASAPI 独占输出', { exact: true }).uncheck({ force: true });
    await waitUntil(() => calls.some(c => c.action === 'sync' && c.body.exclusive === false));
    await dialog.getByRole('slider', { name: 'mpv 个人音量' }).focus();
    await view.keyboard.press('Home'); await view.keyboard.press('ArrowRight');
    await waitUntil(() => calls.some(c => c.action === 'sync' && c.body.volume === 1));
    await view.getByRole('button', { name: '关闭音频输出设置' }).click();
    await view.getByRole('button', { name: '暂停本机收听', exact: true }).click();
    await waitUntil(() => calls.some(c => c.action === 'sync' && c.body.paused));
    await view.getByRole('button', { name: '开始同步收听', exact: true }).click();
    await waitUntil(() => calls.filter(c => c.action === 'sync').at(-1)?.body.paused === false);
    failOutput = true;
    await waitUntil(() => view.getByText('mpv 输出未就绪', { exact: false }).isVisible());
    check(await view.locator('audio').evaluate(audio => audio.paused), 'Browser played over failed mpv');
    await view.getByRole('button', { name: '音频输出设置', exact: true }).click();
    await dialog.getByText('测试：USB 设备不可用', { exact: true }).waitFor();
    await dialog.getByRole('button', { name: '停止 mpv，切回浏览器', exact: true }).click();
    await waitUntil(async () => !(await enabled.isChecked()));
    await waitUntil(() => !active);
    failOutput = false;
    await dialog.getByText('使用 mpv 本地播放', { exact: true }).click();
    await waitUntil(() => enabled.isChecked());
    await waitUntil(async () => !(await view.getByText('mpv 输出未就绪', { exact: false }).isVisible()));
    delayed = true;
    const previous = calls.length;
    await dialog.getByLabel('WASAPI 独占输出', { exact: true }).check({ force: true });
    await waitUntil(() => calls.length > previous && calls.at(-1)?.action === 'sync');
    await dialog.getByText('使用 mpv 本地播放', { exact: true }).click();
    await waitUntil(async () => !(await enabled.isChecked()));
    await waitUntil(() => !active);
    check(calls.at(-1).action === 'stop' || calls.at(-1).action === 'status', 'An in-flight sync revived mpv after disable');
    await view.setViewportSize({ width: 390, height: 844 });
    await view.getByRole('button', { name: '关闭音频输出设置' }).click();
    await view.getByRole('button', { name: '音频输出设置', exact: true }).click();
    await dialog.getByText('WASAPI 独占输出', { exact: true }).waitFor();
    await view.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await view.waitForFunction(() => getComputedStyle(document.querySelector('[role="dialog"]')).opacity === '1');
    await view.waitForTimeout(350);
    await view.screenshot({ path: 'output/playwright/audio-output-mobile.png', animations: 'disabled' });
    check(await dialog.evaluate(el => el.getBoundingClientRect().width <= window.innerWidth), 'Settings overflow mobile width');
    const beforePageExit = calls.filter(c => c.action === 'stop').length;
    await view.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
    await waitUntil(() => calls.filter(c => c.action === 'stop').length > beforePageExit);
    check(!errors.length, 'Page errors: ' + errors.join('; '));
    return { automaticInstall: true, browserMuted: true, devices: true, exclusiveToggle: true, personalVolume: true,
      pauseResume: true, outputFailureVisible: true, safeDisableDuringSync: true, backgroundResumeSync: true,
      pageExitReleasesHelper: true, mobileLayout: true, errors };
  } finally { await context.close(); }
}
