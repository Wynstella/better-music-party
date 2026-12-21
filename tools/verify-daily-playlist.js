async (page) => {
  const context = await page.context().browser().newContext();
  const view = await context.newPage();
  const errors = [], pending = [], enqueued = [];
  view.on('pageerror', e => errors.push(e.message));
  let mode = 'login', fetches = 0;
  const date = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  const songs = Array.from({ length: 30 }, (_, i) => ({ id: String(1001 + i), name: `日推歌曲 ${i + 1}`,
    artists: ['日推歌手'], artistRefs: [{ id: '11', name: '日推歌手' }], albumId: '111', album: '日推专辑', duration: 180000 }));
  const json = (route, value, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(value) });
  await context.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname.toLowerCase();
    if (path === '/api/profile') return json(route, { id: 'daily-test', name: '日推测试' });
    if (path === '/api/musicservices') return json(route, ['NeteaseCloudMusic']);
    if (path === '/api/bindinfo') return json(route, []);
    if (path.endsWith('/visitor')) return json(route, { authenticated: false });
    if (path.endsWith('/daily')) {
      fetches++;
      if (mode === 'login') return json(route, { message: '请先扫码登录自己的网易云账号。', requiresLogin: true }, 409);
      if (mode === 'error') return json(route, { message: '网易云暂时无法完成操作，请稍后重试。' }, 502);
      return json(route, { date, songs: mode === 'empty' ? [] : songs });
    }
    if (path.endsWith('/artist/11')) return json(route, { id: '11', name: '日推歌手', description: '', songCount: 30, albumCount: 1, songs });
    if (path.endsWith('/artist/11/albums')) return json(route, { albums: [], hasMore: false });
    if (path.endsWith('/album/111')) return json(route, { album: { id: '111', name: '日推专辑', artistRefs: [{ id: '11', name: '日推歌手' }], songCount: 30, publishedAt: 0, type: '专辑' }, description: '', songs });
    return json(route, []);
  });
  await context.route('**/music?*', async route => {
    const req = route.request();
    if (req.method() === 'POST') {
      for (const part of (req.postData() || '').split('\x1e').filter(Boolean)) {
        const event = JSON.parse(part);
        if (event.protocol) { pending.push({}); continue; }
        if (event.target === 'EnqueueMusic') {
          enqueued.push(event.arguments);
          const song = songs.find(entry => entry.id === event.arguments[0]);
          if (song) pending.push({ type: 1, target: 'RoomEvent', arguments: [{
            id: `order-${enqueued.length}`, kind: 'order', sequence: enqueued.length, userId: 'daily-test',
            name: '日推测试', sentAt: new Date().toISOString(), songId: song.id, songName: song.name, songArtists: song.artists,
          }] });
        }
        if (event.invocationId !== undefined) pending.push({ type: 3, invocationId: event.invocationId,
          result: event.target === 'GetQueueState' ? { revision: 1, entries: [] } : event.target === 'GetOnlineUsers' || event.target === 'GetRoomEvents' ? [] : null });
      }
      return route.fulfill({ status: 200, body: '' });
    }
    if (req.method() === 'DELETE') return route.fulfill({ status: 202 });
    await new Promise(resolve => setTimeout(resolve, 120));
    return route.fulfill({ status: 200, contentType: 'text/plain', body: pending.splice(0).map(e => JSON.stringify(e) + '\x1e').join('') || '{"type":6}\x1e' });
  });
  await context.route('**/music/negotiate?*', route => json(route, { negotiateVersion: 1, connectionId: 'daily-test', connectionToken: 'daily-test',
    availableTransports: [{ transport: 'LongPolling', transferFormats: ['Text', 'Binary'] }] }));
  const check = (value, message) => { if (!value) throw new Error(message); };
  try {
    await view.goto('http://127.0.0.1:3303/', { waitUntil: 'domcontentloaded' });
    await view.getByRole('tab', { name: '我的歌单', exact: true }).click();
    const daily = view.getByRole('button', { name: '展开今日日推', exact: true });
    await daily.waitFor();
    check(fetches === 0, 'Daily songs fetched before expansion');
    await daily.click();
    await view.getByText('请先扫码登录自己的网易云账号。', { exact: true }).waitFor();
    await view.getByRole('button', { name: '登录网易云账号', exact: true }).click();
    await view.getByRole('button', { name: '绑定网易云音乐账号', exact: true }).waitFor();
    await view.getByRole('button', { name: 'Close', exact: true }).click();
    mode = 'songs';
    await view.getByRole('button', { name: '刷新今日日推', exact: true }).click();
    await view.getByText(`${date} · 30 首推荐`, { exact: true }).waitFor();
    await view.getByRole('button', { name: '点歌 日推歌曲 1', exact: true }).click();
    await view.locator('.room-track-notice[data-track-notice="ordered"]').getByText('日推歌曲 1', { exact: true }).waitFor();
    check(enqueued.some(args => args[0] === '1001' && args[1] === 'NeteaseCloudMusic'), 'Wrong recommendation enqueued');
    await view.getByRole('button', { name: '查看歌手 日推歌手', exact: true }).first().click();
    await view.getByRole('dialog').getByRole('heading', { name: '日推歌手', exact: true }).waitFor();
    await view.getByRole('button', { name: '关闭音乐详情', exact: true }).click();
    await view.getByRole('button', { name: '查看专辑 日推专辑', exact: true }).first().click();
    await view.getByRole('dialog').getByRole('heading', { name: '日推专辑', exact: true }).waitFor();
    await view.getByRole('button', { name: '关闭音乐详情', exact: true }).click();
    const before = fetches;
    await daily.click(); await daily.click();
    await view.getByText(`${date} · 30 首推荐`, { exact: true }).waitFor();
    check(fetches > before, 'Reopening used stale daily songs');
    mode = 'error';
    await view.getByRole('button', { name: '刷新今日日推', exact: true }).click();
    await view.getByText('网易云暂时无法完成操作，请稍后重试。', { exact: true }).waitFor();
    mode = 'empty'; await view.getByRole('button', { name: '重试', exact: true }).click();
    await view.getByText('网易云暂未返回今日推荐，稍后刷新再看看。', { exact: true }).waitFor();
    mode = 'songs'; await view.getByRole('button', { name: '刷新今日日推', exact: true }).click();
    await view.getByText(`${date} · 30 首推荐`, { exact: true }).waitFor();
    await view.setViewportSize({ width: 390, height: 844 });
    await daily.scrollIntoViewIfNeeded();
    await view.waitForTimeout(300);
    check(await view.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Daily songs overflow mobile viewport');
    await view.screenshot({ path: 'output/playwright/daily-playlist-mobile.png' });
    check(!errors.length, errors.join('; '));
    return { loginPrompt: true, ownDailyList: true, enqueue: true, artistAndAlbumLinks: true, refreshOnReopen: true, retry: true, emptyState: true, mobileLayout: true, errors };
  } finally { await context.close(); }
}
