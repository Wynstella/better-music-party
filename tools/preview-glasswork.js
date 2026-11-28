async (page) => {
  const context = await page.context().browser().newContext({ viewport: { width: 1600, height: 1050 }, deviceScaleFactor: 1 });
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
    await context.route('**/glasswork-preview/scene.svg', route => route.fulfill({ contentType: 'image/svg+xml', path: 'output/playwright/glasswork/scene.svg' }));
    await context.route('**/glasswork-preview/lens.js', route => route.fulfill({ contentType: 'text/javascript', path: 'output/playwright/glasswork/lens.js' }));
    await view.goto('http://127.0.0.1:5000/', { waitUntil: 'domcontentloaded' });
    await view.getByRole('heading', { name: song.name, exact: true }).waitFor();
    await view.getByRole('button', { name: '一起听的人，3 人在线', exact: true }).waitFor();
    await view.addStyleTag({ path: 'output/playwright/glasswork/glass.css' });
    await view.addStyleTag({ path: 'docs/glasswork-mockup.css' });
    await view.evaluate(async () => {
      document.documentElement.classList.add('glasswork-preview');
      const { liquidGlass } = await import('/glasswork-preview/lens.js');
      window.previewLenses = Array.from(document.querySelectorAll('.surface, .immersive-player')).map(element => {
        element.classList.add('glass');
        element.dataset.kind = 'light';
        element.style.setProperty('--radius', element.classList.contains('immersive-player') ? '28' : '24');
        return liquidGlass(element, { rim: 44, edge: 1.1, power: 2.6, dispersion: .15 });
      });
      const audio = document.querySelector('audio');
      audio.currentTime = 68;
      audio.dispatchEvent(new Event('timeupdate'));
      await document.fonts.ready;
    });
    await waitUntil(() => view.evaluate(() => [...document.querySelectorAll('.glass')].every(el => el.style.getPropertyValue('--glass-lens'))));
    await view.waitForTimeout(1200);
    await view.screenshot({ path: 'output/playwright/glasswork-musicparty-desktop.png', fullPage: true });
    await view.screenshot({ path: 'output/playwright/glasswork-musicparty-main.png' });
    const detail = await view.locator('.members-panel').boundingBox();
    await view.screenshot({ path: 'output/playwright/glasswork-rim-detail.png', clip: { x: detail.x - 18, y: Math.max(0, detail.y - 18), width: detail.width + 36, height: detail.height + 36 } });
    const diagnostic = await view.evaluate(() => ({ lenses: window.previewLenses.map(lens => ({ supported: lens.supported, bezel: lens.bezel })), filters: document.querySelectorAll('feDisplacementMap').length }));
    await view.setViewportSize({ width: 390, height: 844 });
    await view.waitForTimeout(700);
    await view.screenshot({ path: 'output/playwright/glasswork-musicparty-mobile.png', fullPage: true });
    return { ...diagnostic, errors };
  } finally { await context.close(); }
}

