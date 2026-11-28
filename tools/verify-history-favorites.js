async (page) => {
  const context = await page.context().browser().newContext({ viewport: { width: 1600, height: 1000 } });
  const view = await context.newPage();
  const errors = [], pending = [], posts = [];
  let authenticated = true, failFavorite = false, historyRevision = 0;
  const hearts = new Set(['1002']);
  const songs = Array.from({ length: 34 }, (_, i) => ({ id: String(1001 + i), name: `日推歌曲 ${i + 1}`,
    artists: ['歌手 A', '歌手 B'], artistRefs: [{ id: '11', name: '歌手 A' }, { id: '12', name: '歌手 B' }],
    albumId: '111', album: '精选专辑', duration: 180000 }));
  const playing = { ...songs[0], playbackId: 'playing-one', serviceName: 'NeteaseCloudMusic', length: 180000,
    lyrics: '[00:00.00]测试歌词', url: 'https://test.music.126.net/check.wav' };
  const queue = songs.slice(1, 4).map((music, i) => ({ actionId: `queue-${i}`, music, enqueuerName: `朋友 ${i + 1}` }));
  let history = [];
  const json = (route, value, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(value) });
  await context.route('**/api/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname.toLowerCase();
    if (path === '/api/profile') return json(route, { id: 'self', name: '我的昵称' });
    if (path === '/api/musicservices') return json(route, ['NeteaseCloudMusic']);
    if (path === '/api/bindinfo') return json(route, []);
    if (path.endsWith('/visitor')) return json(route, { authenticated });
    if (path.endsWith('/favorites')) return json(route, { ids: [...hearts] });
    if (path.endsWith('/daily')) return json(route, { date: '2026-11-12', songs });
    if (path.includes('/playable/')) return json(route, { url: playing.url, quality: 'lossless' });
    if (path.includes('/like/') && request.method() === 'POST') {
      const id = path.split('/').pop(); posts.push(id);
      if (!authenticated) return json(route, { requiresLogin: true, message: '请登录自己的网易云账号' }, 409);
      if (failFavorite) return json(route, { message: '测试收藏失败' }, 502);
      hearts.add(id); return json(route, { liked: true });
    }
    if (/\/artist\/\d+$/.test(path)) return json(route, { id: path.split('/').pop(), name: '歌手 A', songs, albumCount: 1, songCount: 34, description: '' });
    if (path.endsWith('/albums')) return json(route, { albums: [], hasMore: false });
    if (path.endsWith('/album/111')) return json(route, { album: { id: '111', name: '精选专辑', artistRefs: songs[0].artistRefs, songCount: 34, publishedAt: 0 }, songs, description: '' });
    return json(route, []);
  });
  await context.route('**/music?*', async route => {
    const req = route.request();
    if (req.method() === 'POST') {
      for (const part of (req.postData() || '').split('\x1e').filter(Boolean)) {
        const event = JSON.parse(part);
        if (event.protocol) { pending.push({}, { type: 1, target: 'SetNowPlaying', arguments: [playing, '点歌人甲', 20, 0, false] }); continue; }
        if (event.target === 'NextSong') {
          history = Array.from({ length: 32 }, (_, i) => ({ playbackId: `past-${i}`, music: songs[i], serviceName: 'NeteaseCloudMusic', enqueuerName: i ? `朋友 ${i}` : '点歌人甲', playedAt: new Date().toISOString() }));
          pending.push({ type: 1, target: 'PlaybackHistoryChanged', arguments: [{ revision: ++historyRevision, entries: history }] });
        }
        if (event.invocationId !== undefined) pending.push({ type: 3, invocationId: event.invocationId,
          result: event.target === 'GetQueueState' ? { revision: 1, entries: queue } :
            event.target === 'GetPlaybackHistory' ? { revision: historyRevision, entries: history } :
            event.target === 'GetRoomEvents' || event.target === 'GetOnlineUsers' ? [] : null });
      }
      return route.fulfill({ status: 200, body: '' });
    }
    if (req.method() === 'DELETE') return route.fulfill({ status: 202 });
    await new Promise(resolve => setTimeout(resolve, 120));
    return route.fulfill({ status: 200, contentType: 'text/plain', body: pending.splice(0).map(e => JSON.stringify(e) + '\x1e').join('') || '{"type":6}\x1e' });
  });
  await context.route('**/music/negotiate?*', route => json(route, { negotiateVersion: 1, connectionId: 'history-test', connectionToken: 'history-test', availableTransports: [{ transport: 'LongPolling', transferFormats: ['Text', 'Binary'] }] }));
  const silence = Buffer.alloc(8000 * 2 * 30 + 44); silence.write('RIFF'); silence.writeUInt32LE(silence.length - 8, 4); silence.write('WAVEfmt ', 8);
  silence.writeUInt32LE(16, 16); silence.writeUInt16LE(1, 20); silence.writeUInt16LE(1, 22); silence.writeUInt32LE(8000, 24);
  silence.writeUInt32LE(16000, 28); silence.writeUInt16LE(2, 32); silence.writeUInt16LE(16, 34); silence.write('data', 36); silence.writeUInt32LE(silence.length - 44, 40);
  await context.route(playing.url, route => route.fulfill({ status: 200, contentType: 'audio/wav', body: silence }));
  view.on('pageerror', error => errors.push(error.message));
  const check = (value, message) => { if (!value) throw new Error(message); };
  const waitUntil = async predicate => { for (let i = 0; i < 70; i++) { if (await predicate()) return; await view.waitForTimeout(100); } throw new Error('Condition timed out'); };
  const closeCatalog = () => view.getByRole('button', { name: '关闭音乐详情', exact: true }).click();
  try {
    await view.goto('http://127.0.0.1:3303/', { waitUntil: 'domcontentloaded' });
    await view.getByRole('heading', { name: songs[0].name, exact: true }).waitFor();
    const sidebar = view.locator('.social-panel');
    await sidebar.getByRole('tab', { name: /^已播/ }).click();
    await sidebar.getByText('听过的好歌会留在这里').waitFor();
    await view.getByRole('tab', { name: '我的歌单', exact: true }).click();
    await view.getByRole('button', { name: '展开今日日推' }).click();
    await view.getByRole('button', { name: '已红心 日推歌曲 2', exact: true }).waitFor();
    const quick = view.getByRole('button', { name: '红心 日推歌曲 1', exact: true });
    check((await quick.innerText()).trim() === '', 'Quick favorite contains visible text instead of only the heart icon');
    await quick.click();
    await view.getByRole('button', { name: '已红心 日推歌曲 1', exact: true }).waitFor();
    await view.getByRole('button', { name: '已加入网易云红心', exact: true }).waitFor();
    check(posts.filter(id => id === '1001').length === 1, 'Favorite click sent duplicate writes');
    await waitUntil(async () => await view.getByRole('button', { name: '已红心 日推歌曲 1', exact: true }).evaluate(el => getComputedStyle(el).color === 'rgb(223, 65, 97)'));
    failFavorite = true;
    await view.getByRole('button', { name: '红心 日推歌曲 3', exact: true }).click();
    await view.getByText('测试收藏失败', { exact: true }).waitFor();
    check(await view.getByRole('button', { name: '红心 日推歌曲 3', exact: true }).isEnabled(), 'Failed favorite incorrectly appeared liked');
    failFavorite = false;
    await sidebar.getByRole('tab', { name: /^待播/ }).click();
    const queued = sidebar.locator('[data-action-id="queue-0"]');
    await queued.getByRole('button', { name: '查看歌手 歌手 A', exact: true }).click();
    await view.getByRole('dialog').getByRole('heading', { name: '歌手 A', exact: true }).waitFor(); await closeCatalog();
    await queued.getByRole('button', { name: '查看专辑 精选专辑', exact: true }).click();
    await view.getByRole('dialog').getByRole('heading', { name: '精选专辑', exact: true }).waitFor(); await closeCatalog();
    await view.getByRole('button', { name: '下一首', exact: true }).click();
    await sidebar.getByRole('tab', { name: /^已播/ }).click();
    const past = sidebar.locator('[data-playback-id="past-0"]');
    await past.getByText('点歌人甲 点播', { exact: true }).waitFor();
    await past.getByRole('button', { name: '已红心 日推歌曲 1', exact: true }).waitFor();
    await sidebar.locator('[data-playback-id="past-2"]').getByRole('button', { name: '红心 日推歌曲 3', exact: true }).click();
    await view.locator('[data-song-id="1003"]').getByRole('button', { name: '已红心 日推歌曲 3', exact: true }).waitFor();
    await past.getByRole('button', { name: '查看歌手 歌手 B', exact: true }).click();
    await view.getByRole('dialog').waitFor(); await closeCatalog();
    await past.getByRole('button', { name: '查看专辑 精选专辑', exact: true }).click();
    await view.getByRole('dialog').getByRole('heading', { name: '精选专辑', exact: true }).waitFor(); await closeCatalog();
    const scroll = sidebar.getByLabel('已播放歌曲', { exact: true });
    await scroll.hover(); await view.mouse.wheel(0, 1500); await view.waitForTimeout(250);
    check(await scroll.evaluate(el => el.scrollTop > 0), 'History cannot scroll');
    await view.evaluate(() => window.scrollTo(0, 0));
    await view.screenshot({ path: 'output/playwright/history-favorites-desktop.png' });
    await view.reload({ waitUntil: 'domcontentloaded' });
    await sidebar.getByRole('tab', { name: /^已播/ }).click();
    await sidebar.locator('[data-playback-id="past-0"]').getByText('点歌人甲 点播').waitFor();
    check(await sidebar.locator('[data-playback-id]').count() === 32, 'Reload lost history');
    pending.push({ type: 1, target: 'PlaybackHistoryChanged', arguments: [{ revision: 0, entries: [] }] });
    await view.waitForTimeout(300);
    check(await sidebar.locator('[data-playback-id]').count() === 32, 'Stale history overwrote a newer snapshot');
    await view.setViewportSize({ width: 390, height: 844 });
    await view.getByRole('button', { name: '打开聊天和队列', exact: true }).click();
    const drawer = view.getByRole('dialog');
    await drawer.getByRole('tab', { name: /^已播/ }).click();
    await drawer.locator('[data-playback-id="past-0"]').waitFor();
    await view.screenshot({ path: 'output/playwright/history-favorites-mobile.png' });
    await drawer.locator('[data-playback-id="past-0"]').getByRole('button', { name: '查看专辑 精选专辑', exact: true }).click();
    await view.getByRole('dialog').getByRole('heading', { name: '精选专辑', exact: true }).waitFor(); await closeCatalog();
    await view.getByRole('tab', { name: '我的歌单', exact: true }).click();
    await view.getByRole('button', { name: '展开今日日推' }).click();
    await view.getByRole('button', { name: '已红心 日推歌曲 1', exact: true }).waitFor();
    check(await view.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Quick hearts overflow narrow viewport');
    await view.screenshot({ path: 'output/playwright/daily-hearts-mobile.png' });
    authenticated = false;
    await view.reload({ waitUntil: 'domcontentloaded' });
    await view.getByRole('button', { name: '打开聊天和队列', exact: true }).click();
    await view.getByRole('dialog').getByRole('tab', { name: /^已播/ }).click();
    await view.getByRole('dialog').getByRole('button', { name: '红心 日推歌曲 1', exact: true }).click();
    await view.getByRole('dialog').getByText('账号与设置', { exact: true }).waitFor();
    check(!errors.length, errors.join('; '));
    return { dailyQuickHearts: true, ownAccountOnly: true, sharedHeartState: true, failedHeartRetry: true,
      queueArtistAlbumLinks: true, historyArtistAlbumLinks: true, historyEnqueuer: true, refreshRestoresHistory: true,
      staleRevisionIgnored: true, historyScroll: true, mobileLayout: true, loginPrompt: true, errors };
  } finally { await context.close(); }
}
