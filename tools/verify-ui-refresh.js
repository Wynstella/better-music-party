async (page) => {
  const context = await page.context().browser().newContext({ viewport: { width: 1600, height: 1100 }, deviceScaleFactor: 1 });
  const view = await context.newPage();
  const errors = [], pending = [];
  view.on('pageerror', error => errors.push(error.message));
  const cover = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="900" viewBox="0 0 900 900">
    <defs><linearGradient id="sky" x2="0" y2="1"><stop stop-color="#e47b52"/><stop offset="1" stop-color="#f4be88"/></linearGradient>
    <linearGradient id="water" x2=".8" y2="1"><stop stop-color="#326e86"/><stop offset="1" stop-color="#142d50"/></linearGradient>
    <filter id="grain"><feTurbulence baseFrequency=".7" numOctaves="3" stitchTiles="stitch"/><feColorMatrix type="saturate" values="0"/><feComponentTransfer><feFuncA type="linear" slope=".07"/></feComponentTransfer><feBlend in="SourceGraphic" mode="soft-light"/></filter></defs>
    <rect width="900" height="900" fill="url(#sky)"/><circle cx="592" cy="330" r="147" fill="#ffdec0"/>
    <path d="M0 570 Q155 455 320 540 Q475 610 640 500 Q760 435 900 480 V900H0Z" fill="#a46061"/>
    <path d="M0 610 Q235 500 410 595 Q610 690 900 530V900H0Z" fill="#3d6174"/>
    <path d="M0 674 Q190 599 356 660 Q600 738 900 625V900H0Z" fill="url(#water)"/>
    <path d="M430 697h215M465 720h145M478 743h117M509 766h62" stroke="#f9c59f" stroke-width="4" opacity=".65"/>
    <text x="68" y="110" fill="#fff5e6" font-family="Georgia,serif" font-size="42" letter-spacing="14">SLOW SUNDOWN</text>
    <text x="70" y="151" fill="#fff5e6" opacity=".85" font-family="sans-serif" font-size="13" letter-spacing="5">A MOMENT TO STAY / VOL. 01</text>
    <text x="70" y="831" fill="#ffead6" font-family="serif" font-size="25" letter-spacing="10">LISTEN TOGETHER</text><rect width="900" height="900" filter="url(#grain)" opacity=".22"/>
  </svg>`;
  const users = [{ id: 'me', name: 'Wynstella' }, { id: 'u2', name: '小岛' }, { id: 'u3', name: '晚风' }];
  const song = { id: '1001', playbackId: 'ui-preview', name: '日落之前', artists: ['听觉漫游'], artistRefs: [{ id: '11', name: '听觉漫游' }],
    album: 'Slow Sundown', albumId: '111', coverUrl: 'http://127.0.0.1:3303/ui-preview-cover.svg', serviceName: 'NeteaseCloudMusic',
    url: 'https://m801.music.126.net/ui-preview.wav', length: 238000,
    lyrics: '[00:00.00]让时间，再慢一点\n[00:18.00]城市把喧嚣留在身后\n[00:35.00]让晚风，轻轻经过\n[00:52.00]我们在同一片日落里\n[01:06.00]听见彼此的心跳\n[01:28.00]把这一刻留在歌里\n[01:48.00]等下一阵温柔的风\n[02:08.00]就这样，一起慢慢走' };
  const now = new Date().toISOString();
  const events = [
    { id: 'ev1', sequence: 1, kind: 'join', userId: 'u2', name: '小岛', sentAt: now },
    { id: 'ev2', sequence: 2, kind: 'chat', userId: 'u2', name: '小岛', content: '这首好适合傍晚听。', sentAt: now },
    { id: 'ev3', sequence: 3, kind: 'chat', userId: 'me', name: 'Wynstella', content: '把今天的好心情分你一半 ☀', sentAt: now },
    { id: 'ev4', sequence: 4, kind: 'like', userId: 'u3', name: '晚风', songName: song.name, sentAt: now },
    { id: 'ev5', sequence: 5, kind: 'chat', userId: 'u3', name: '晚风', content: '下一首我来选！', sentAt: now },
  ];
  const json = (route, value, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(value) });
  await context.route('**/ui-preview-cover.svg', route => route.fulfill({ contentType: 'image/svg+xml', body: cover }));
  await context.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname.toLowerCase();
    if (path === '/api/profile') return json(route, users[0]);
    if (path === '/api/musicservices') return json(route, ['NeteaseCloudMusic']);
    if (path.endsWith('/visitor')) return json(route, { authenticated: false });
    if (path === '/api/bindinfo') return json(route, []);
    return json(route, {});
  });
  await context.route('**/music?*', async route => {
    const req = route.request();
    if (req.method() === 'POST') {
      for (const part of (req.postData() || '').split('\x1e').filter(Boolean)) {
        const event = JSON.parse(part);
        if (event.protocol) { pending.push({}, { type: 1, target: 'SetNowPlaying', arguments: [song, '小岛', 68, 8, false] }); continue; }
        if (event.invocationId !== undefined) pending.push({ type: 3, invocationId: event.invocationId,
          result: event.target === 'GetQueueState' ? { revision: 1, entries: [] } : event.target === 'GetOnlineUsers' ? users : event.target === 'GetRoomEvents' ? events : null });
      }
      return route.fulfill({ status: 200, body: '' });
    }
    if (req.method() === 'DELETE') return route.fulfill({ status: 202 });
    await new Promise(resolve => setTimeout(resolve, 120));
    return route.fulfill({ status: 200, contentType: 'text/plain', body: pending.splice(0).map(event => JSON.stringify(event) + '\x1e').join('') || '{"type":6}\x1e' });
  });
  await context.route('**/music/negotiate?*', route => json(route, { negotiateVersion: 1, connectionId: 'ui-preview', connectionToken: 'ui-preview',
    availableTransports: [{ transport: 'LongPolling', transferFormats: ['Text', 'Binary'] }] }));
  const silence = Buffer.alloc(44 + 8000 * 2 * 240);
  silence.write('RIFF'); silence.writeUInt32LE(silence.length - 8, 4); silence.write('WAVEfmt ', 8);
  silence.writeUInt32LE(16, 16); silence.writeUInt16LE(1, 20); silence.writeUInt16LE(1, 22);
  silence.writeUInt32LE(8000, 24); silence.writeUInt32LE(16000, 28); silence.writeUInt16LE(2, 32); silence.writeUInt16LE(16, 34);
  silence.write('data', 36); silence.writeUInt32LE(silence.length - 44, 40);
  await context.route(song.url, route => route.fulfill({ contentType: 'audio/wav', body: silence }));
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const waitUntil = async predicate => { for (let n = 0; n < 60; n++) { if (await predicate()) return; await view.waitForTimeout(100); } throw new Error('UI condition timed out'); };
  try {
    await view.goto('http://127.0.0.1:3303/', { waitUntil: 'domcontentloaded' });
    await view.getByRole('heading', { name: song.name, exact: true }).waitFor();
    await waitUntil(() => view.evaluate(() => Boolean(document.documentElement.style.getPropertyValue('--cover-rgb'))));
    check(await view.getByText('我们的音乐客厅', { exact: true }).count() === 0, 'Old room label remains');
    const bounds = await view.evaluate(() => {
      const player = document.querySelector('.immersive-player').getBoundingClientRect();
      const members = document.querySelector('.members-panel').getBoundingClientRect();
      return { playerWidth: player.width, membersX: members.x, playerRight: player.right, membersY: members.y, playerY: player.y };
    });
    check(bounds.playerWidth > 1100, 'Desktop player has not gained width');
    check(bounds.membersX > bounds.playerRight && bounds.membersY <= bounds.playerY, 'Members are not at upper right');
    await view.locator('audio').evaluate(audio => { audio.dataset.identity = 'persistent-player'; });
    await view.getByRole('button', { name: '账号与设置', exact: true }).click();
    await view.getByRole('button', { name: '主题色：鸢尾紫', exact: true }).click();
    await waitUntil(() => view.evaluate(() => localStorage.getItem('music-party.theme-color') === '#7962b8'));
    check(await view.locator('audio').evaluate(audio => audio.dataset.identity === 'persistent-player'), 'Changing theme remounted audio');
    await view.getByRole('button', { name: 'Close', exact: true }).click();
    await view.getByRole('tab', { name: '我的歌单', exact: true }).click();
    check(await view.locator('audio').evaluate(audio => audio.dataset.identity === 'persistent-player'), 'Changing tab remounted audio');
    await view.reload({ waitUntil: 'domcontentloaded' });
    await view.getByRole('heading', { name: song.name, exact: true }).waitFor();
    await view.getByRole('button', { name: '一起听的人，3 人在线', exact: true }).waitFor();
    await waitUntil(() => view.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() !== '#286652'));
    await view.getByRole('button', { name: '账号与设置', exact: true }).click();
    check(await view.getByRole('button', { name: '主题色：鸢尾紫', exact: true }).getAttribute('aria-pressed') === 'true', 'Theme did not persist');
    await view.getByLabel('自定义主题色', { exact: true }).fill('#387db3');
    check(await view.evaluate(() => localStorage.getItem('music-party.theme-color')) === '#387db3', 'Custom theme did not save');
    await view.waitForTimeout(500);
    await view.getByRole('dialog').screenshot({ path: 'output/playwright/ui-theme-settings.png' });
    await view.getByRole('button', { name: '恢复默认主题色', exact: true }).click();
    await view.getByRole('button', { name: 'Close', exact: true }).click();
    await view.waitForTimeout(600);
    await view.screenshot({ path: 'output/playwright/ui-refresh-desktop.png', fullPage: true });
    await view.addStyleTag({ path: 'docs/liquid-glass-preview.css' });
    await view.evaluate(() => document.documentElement.classList.add('glass-preview'));
    await view.screenshot({ path: 'output/playwright/liquid-glass-desktop.png', fullPage: true });
    for (const width of [1280, 1024, 768, 390]) {
      await view.setViewportSize({ width, height: width < 768 ? 844 : 1000 });
      await view.waitForTimeout(250);
      check(await view.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Horizontal overflow at ${width}px`);
    }
    await view.getByRole('button', { name: '一起听的人，3 人在线', exact: true }).click();
    await view.getByText('分享此刻，也分享好音乐', { exact: true }).waitFor();
    await view.getByRole('button', { name: 'Close', exact: true }).click();
    await view.getByRole('dialog').waitFor({ state: 'hidden' });
    await view.screenshot({ path: 'output/playwright/liquid-glass-mobile.png', fullPage: true });
    check(errors.length === 0, errors.join('; '));
    return { membersUpperRight: true, expandedPlayerWidth: bounds.playerWidth, oldRoomLabelRemoved: true, coverPalette: true,
      themePreset: true, customTheme: true, themePersists: true, audioElementPreserved: true, responsiveLayouts: true, mobileMembers: true, errors };
  } finally { await context.close(); }
}
