async (page) => {
  const context = await page.context().browser().newContext({ viewport: { width: 1600, height: 1100 }, deviceScaleFactor: 1 });
  const view = await context.newPage();
  const errors = [], pending = [];
  view.on('pageerror', error => errors.push(error.message));
  let cover = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="900" viewBox="0 0 900 900">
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
  let song = { id: '1001', playbackId: 'ui-preview', name: '日落之前', artists: ['听觉漫游'], artistRefs: [{ id: '11', name: '听觉漫游' }],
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
  await context.route('**/ui-preview-cover.svg*', route => route.fulfill({ contentType: 'image/svg+xml', body: cover }));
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
        if (event.protocol) {
          const entries = Array.from({ length: 14 }, (_, n) => ({ actionId: `queue-${n}`, music: { ...song, id: String(3000 + n), name: `待播歌曲 ${n}` }, enqueuerName: '小岛' }));
          pending.push({}, { type: 1, target: 'SetNowPlaying', arguments: [song, '小岛', 68, 8, false] },
            { type: 1, target: 'QueueChanged', arguments: [{ revision: 1, entries }] });
          continue;
        }
        if (event.invocationId !== undefined) pending.push({ type: 3, invocationId: event.invocationId,
          result: event.target === 'GetQueueState' ? { revision: 1, entries: Array.from({ length: 14 }, (_, n) => ({ actionId: `queue-${n}`, music: { ...song, id: String(3000 + n), name: `待播歌曲 ${n}` }, enqueuerName: '小岛' })) } : event.target === 'GetOnlineUsers' ? users : event.target === 'GetRoomEvents' ? events : null });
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
  const songs = Array.from({ length: 14 }, (_, n) => ({ ...song, id: String(2000 + n), name: ['日落之前', '晚风经过', '慢慢靠近', '海边来信'][n % 4] + (n > 3 ? ` ${n}` : ''), duration: 238000 }));
  const album = { id: '111', name: 'Slow Sundown', coverUrl: song.coverUrl, artistRefs: song.artistRefs, publishedAt: Date.UTC(2026, 10, 1), songCount: songs.length, type: '专辑' };
  await context.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname.toLowerCase();
    if (path.endsWith('/search')) return json(route, { songs, hasMore: false });
    if (path.endsWith('/artist/11')) return json(route, { id: '11', name: '听觉漫游', coverUrl: song.coverUrl, description: '把日落和晚风，写进每一段旋律。', songCount: 14, albumCount: 1, songs });
    if (path.endsWith('/artist/11/albums')) return json(route, { albums: [album], hasMore: false });
    if (path.endsWith('/album/111')) return json(route, { album, description: '在同一段旋律里，慢慢走。', songs });
    if (path === '/api/bindinfo') return json(route, [{ key: 'NeteaseCloudMusic', value: 'me' }]);
    if (path.endsWith('/myplaylists')) return json(route, [{ id: '123', name: '傍晚一起听' }]);
    if (path.includes('/playlistmusics/')) return json(route, songs);
    return route.fallback();
  });
  const styleName = () => view.locator('.ambient-layer').last().getAttribute('data-background-style');
  const publish = async (target, args) => { pending.push({ type: 1, target, arguments: args }); await view.waitForTimeout(250); };
  try {
    await view.goto('http://127.0.0.1:3303/', { waitUntil: 'domcontentloaded' });
    await view.getByRole('heading', { name: song.name, exact: true }).waitFor();
    await waitUntil(() => view.evaluate(() => document.querySelector('.immersive-player')?.style.getPropertyValue('--glass-lens')));
    await view.waitForTimeout(1500);
    await waitUntil(() => view.locator('.ambient-layer').last().locator('canvas').count());
    check(await view.locator('.ambient-layer').last().getAttribute('data-renderer') === 'paper', 'Paper renderer did not initialize');
    await view.locator('audio').evaluate(audio => { audio.dataset.identity = 'persistent-glass-player'; });
    const initialStyle = await styleName();
    const initialSerial = await view.locator('.ambient-layer').last().getAttribute('style');
    await publish('SetNowPlaying', [song, '小岛', 69, 8, false]);
    check(await styleName() === initialStyle, 'Same-track resync changed the background style');
    check(await view.locator('.ambient-layer').last().getAttribute('style') === initialSerial, 'Same-track resync changed the palette');
    const styles = ['柔雾', '流光', '涟漪', '绸缎', '云霞'];
    for (let variant = 0; variant < styles.length; variant++) {
      const previous = styles.indexOf(await styleName());
      const target = previous === variant ? (variant + 1) % styles.length : variant;
      const choice = target < previous ? target : target - 1;
      await view.evaluate(value => { window.originalRandom = Math.random; Math.random = () => value; }, (choice + .1) / 4);
      song = { ...song, playbackId: `glass-style-${variant}` };
      await publish('SetNowPlaying', [song, '小岛', 69, 8, false]);
      await waitUntil(async () => await styleName() === styles[target]);
      await view.evaluate(() => { Math.random = window.originalRandom; });
      await view.waitForTimeout(1500);
      await view.screenshot({ path: `output/playwright/glasswork-live-style-${target}.png`, fullPage: true });
      check(await view.locator('.ambient-layer').count() === 1, 'Outgoing background was not released');
      check(await view.locator('audio').evaluate(audio => audio.dataset.identity === 'persistent-glass-player'), 'Switching background remounted the player');
      check(await view.locator('.immersive-player').evaluate(el => el.classList.contains('glass') && getComputedStyle(el).backdropFilter.includes('url(')), 'Playback state lost its glass material');
      check(await view.locator('.ambient-layer canvas').count() === 1, 'Outgoing WebGL canvas was not released');
    }
    await view.getByRole('button', { name: '账号与设置', exact: true }).click();
    await view.getByRole('dialog').waitFor();
    await view.waitForTimeout(500);
    check(await view.getByRole('dialog').evaluate(el => Number(getComputedStyle(el).getPropertyValue('--floor')) <= .4), 'Settings glass still has an opaque white wash');
    check(await view.locator('.chakra-modal__overlay').evaluate(el => Number(getComputedStyle(el).backgroundColor.match(/[\d.]+/g)[3]) < .2), 'Modal overlay still darkens the glass too much');
    await view.getByRole('button', { name: '主题色：鸢尾紫', exact: true }).click();
    await view.getByRole('dialog').screenshot({ path: 'output/playwright/glasswork-live-settings.png' });
    await view.getByRole('button', { name: 'Close', exact: true }).click();
    await view.getByRole('dialog').waitFor({ state: 'hidden' });
    const filterCount = await view.locator('filter').count();
    await view.getByRole('button', { name: '查看歌手 听觉漫游', exact: true }).first().click();
    await view.getByRole('heading', { name: '听觉漫游', exact: true }).waitFor();
    await view.waitForTimeout(500);
    check(await view.getByRole('dialog').evaluate(el => el.classList.contains('glass')), 'Artist dialog was not decorated');
    const scrollable = view.locator('.catalog-page').filter({ visible: true });
    check(await scrollable.evaluate(el => el.scrollHeight > el.clientHeight), 'Artist list is not scrollable');
    await scrollable.evaluate(el => { el.scrollTop = 180; });
    check(await scrollable.evaluate(el => el.scrollTop) > 0, 'Artist scroll is blocked');
    await view.screenshot({ path: 'output/playwright/glasswork-live-artist.png' });
    await view.getByRole('tab', { name: '最近专辑', exact: true }).click();
    await view.getByRole('button', { name: '查看专辑 Slow Sundown', exact: true }).last().click();
    await view.getByRole('heading', { name: 'Slow Sundown', exact: true }).waitFor();
    await view.screenshot({ path: 'output/playwright/glasswork-live-album.png' });
    await view.getByRole('button', { name: '关闭音乐详情', exact: true }).click();
    await view.getByRole('dialog').waitFor({ state: 'hidden' });
    await view.waitForTimeout(300);
    check(await view.locator('filter').count() === filterCount, 'Closing a dialog leaked its refraction filter');
    await view.getByLabel('搜索网易云歌曲', { exact: true }).fill('日落');
    await view.getByRole('button', { name: '搜索', exact: true }).click();
    await view.locator('[aria-label="搜索结果"] .song-row').first().waitFor();
    check(await view.locator('.discovery-panel').evaluate(el => Number(getComputedStyle(el).getPropertyValue('--floor')) <= .3), 'Song list glass still has an opaque white wash');
    await view.locator('.discovery-panel').screenshot({ path: 'output/playwright/glasswork-live-search.png' });
    await view.getByRole('tab', { name: '我的歌单', exact: true }).click();
    await view.getByRole('button', { name: /傍晚一起听/ }).click();
    await view.locator('#song-discovery .chakra-accordion__panel li:visible').first().waitFor();
    await view.locator('.discovery-panel').screenshot({ path: 'output/playwright/glasswork-live-playlist.png' });
    check(await view.locator('audio').evaluate(audio => audio.dataset.identity === 'persistent-glass-player'), 'Dialogs or song tabs remounted the player');
    for (const width of [1280, 1024, 768, 390]) {
      await view.setViewportSize({ width, height: width < 768 ? 844 : 1000 });
      await view.waitForTimeout(250);
      check(await view.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Horizontal overflow at ${width}px`);
    }
    for (const [width, height] of [[1536, 864], [1280, 720], [1100, 620]]) {
      await view.setViewportSize({ width, height });
      await view.evaluate(() => scrollTo(0, 0));
      await view.waitForTimeout(300);
      const beforeFocus = await view.evaluate(() => ({ y: scrollY, playerTop: document.querySelector('.immersive-player').getBoundingClientRect().top }));
      const chatInput = view.getByRole('textbox', { name: '聊天消息', exact: true });
      await chatInput.click();
      const afterFocus = await view.evaluate(() => ({ y: scrollY, playerTop: document.querySelector('.immersive-player').getBoundingClientRect().top,
        inputBottom: document.querySelector('input[aria-label="聊天消息"]').getBoundingClientRect().bottom }));
      await chatInput.pressSequentially('滚动不应跟随键盘输入', { delay: 40 });
      await chatInput.press('ArrowLeft'); await chatInput.press('Backspace'); await chatInput.press('Home'); await chatInput.press('End');
      const afterKeys = await view.evaluate(() => ({ y: scrollY, playerTop: document.querySelector('.immersive-player').getBoundingClientRect().top }));
      check(Math.abs(afterFocus.y - beforeFocus.y) < 2 && Math.abs(afterKeys.y - beforeFocus.y) < 2,
        `Typing in the chat moved the page at ${width}x${height}: ${JSON.stringify({ beforeFocus, afterFocus, afterKeys })}`);
      check(afterFocus.inputBottom <= height, `Chat input is clipped at ${width}x${height}: ${JSON.stringify(afterFocus)}`);
      await chatInput.fill('');
      const queueTab = view.getByRole('tab', { name: /待播/ });
      await queueTab.click();
      const queueMetrics = await view.locator('.room-queue-scroll').evaluate(el => ({ top: el.scrollTop, height: el.clientHeight, scrollHeight: el.scrollHeight }));
      check(queueMetrics.scrollHeight > queueMetrics.height, `Long queue does not scroll internally at ${width}x${height}: ${JSON.stringify(queueMetrics)}`);
      await view.locator('.room-queue-scroll').evaluate(el => { el.scrollTop = el.scrollHeight; });
      check(await view.locator('.room-queue-scroll').evaluate(el => el.scrollTop > 0), `Queue cannot scroll at ${width}x${height}`);
      await view.getByRole('tab', { name: '聊天', exact: true }).click();
      await view.locator('[role="log"]').evaluate(el => { el.scrollTop = 0; });
      check(await view.locator('[role="log"]').evaluate(el => el.scrollHeight > el.clientHeight && el.scrollTop === 0),
        `Chat history does not have its own scroll area at ${width}x${height}`);
    }
    await view.setViewportSize({ width: 390, height: 844 });
    await view.getByRole('button', { name: '打开聊天和队列', exact: true }).click();
    await view.getByRole('dialog').waitFor();
    const drawerInput = view.getByRole('textbox', { name: '聊天消息', exact: true });
    await drawerInput.click();
    const drawerBeforeTyping = await view.evaluate(() => scrollY);
    await drawerInput.pressSequentially('手机聊天输入测试', { delay: 40 });
    check(await view.evaluate(() => scrollY) === drawerBeforeTyping, 'Typing in the mobile chat drawer scrolled the player behind it');
    check(await view.locator('.social-drawer-body').evaluate(el => el.scrollHeight <= el.clientHeight), 'Mobile chat drawer content exceeds its scroll container');
    await drawerInput.fill('');
    await view.getByRole('button', { name: 'Close', exact: true }).click();
    await view.getByRole('dialog').waitFor({ state: 'hidden' });
    await view.getByRole('button', { name: '打开聊天和队列', exact: true }).click();
    await view.getByRole('dialog').waitFor();
    await view.waitForTimeout(400);
    await view.screenshot({ path: 'output/playwright/glasswork-live-mobile-chat.png' });
    await view.getByRole('button', { name: 'Close', exact: true }).click();
    await view.getByRole('dialog').waitFor({ state: 'hidden' });
    await view.screenshot({ path: 'output/playwright/glasswork-live-mobile.png', fullPage: true });
    await view.setViewportSize({ width: 1600, height: 1100 });
    const palettes = [];
    const originalCover = cover;
    for (const [name, fill] of [['black', '#050505'], ['white', '#ffffff'], ['purple', '#330046']]) {
      cover = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="${fill}"/></svg>`;
      song = { ...song, playbackId: `palette-${name}`, coverUrl: `http://127.0.0.1:3303/ui-preview-cover.svg?palette=${name}` };
      await publish('SetNowPlaying', [song, '小岛', 69, 8, false]);
      await view.waitForTimeout(1700);
      const palette = await view.locator('.ambient-layer').last().evaluate(el => {
        const linear = v => { v /= 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; };
        const lum = rgb => rgb.map(linear).reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
        const colors = [1, 2, 3, 4].map(n => el.style.getPropertyValue(`--scene-${n}`).trim());
        const luminances = colors.map(hex => lum([1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))));
        const ink = document.querySelector('.immersive-player').style.getPropertyValue('--player-color');
        return { colors, luminances, ink, contrast: (Math.min(...luminances) + .05) / (lum(ink.match(/[\d.]+/g).map(Number)) + .05) };
      });
      check(palette.luminances.every(value => value >= .455 && value <= .81), `${name} cover produced an unreadable scene: ${JSON.stringify(palette)}`);
      check(palette.contrast >= 4.5, `${name} cover has insufficient lyric contrast`);
      palettes.push({ name, ...palette });
    }
    cover = originalCover;
    song = { ...song, playbackId: 'restored-artwork', coverUrl: 'http://127.0.0.1:3303/ui-preview-cover.svg?palette=restored' };
    await publish('SetNowPlaying', [song, '小岛', 69, 8, false]);
    await view.waitForTimeout(1700);
    await view.screenshot({ path: 'output/playwright/paper-glass-desktop.png' });
    await view.emulateMedia({ reducedMotion: 'reduce' });
    song = { ...song, playbackId: 'reduced-motion-song' };
    await publish('SetNowPlaying', [song, '小岛', 69, 8, false]);
    check(await view.locator('.ambient-layer').last().evaluate(el => getComputedStyle(el).animationName === 'none'), 'Reduced motion was ignored');
    await waitUntil(async () => await view.locator('.ambient-layer').last().getAttribute('data-motion') === 'still');
    const ordinary = await view.evaluate(() => {
      const el = document.querySelector('.immersive-player');
      const css = getComputedStyle(el);
      return { mode: document.documentElement.dataset.glassRefraction, background: css.backgroundColor, filter: css.backdropFilter, tint: css.getPropertyValue('--tint-a'), floor: css.getPropertyValue('--floor') };
    });
    check(ordinary.mode === 'svg' && ordinary.filter.includes('url('), `SVG refraction is inactive: ${JSON.stringify(ordinary)}`);
    await view.evaluate(() => { document.documentElement.dataset.glassRefraction = 'frosted'; });
    await waitUntil(() => view.locator('.discovery-panel').evaluate(el => Number(getComputedStyle(el).getPropertyValue('--floor')) >= .3));
    await view.waitForTimeout(1400);
    await view.locator('.ambient-layer').last().locator('canvas').evaluate(canvas => canvas.dispatchEvent(new Event('webglcontextlost', { bubbles: false, cancelable: true })));
    await waitUntil(async () => await view.locator('.ambient-layer').last().getAttribute('data-renderer') === 'css');
    check(await view.locator('audio').evaluate(audio => audio.dataset.identity === 'persistent-glass-player'), 'GPU fallback remounted the audio player');
    await view.close();
    const fallbackView = await context.newPage();
    fallbackView.on('pageerror', error => errors.push(error.message));
    await fallbackView.addInitScript(() => {
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function(kind, ...args) { return kind === 'webgl2' ? null : original.call(this, kind, ...args); };
    });
    await fallbackView.goto('http://127.0.0.1:3303/');
    await fallbackView.getByRole('heading', { name: song.name, exact: true }).waitFor();
    await fallbackView.waitForTimeout(1600);
    check(await fallbackView.locator('.ambient-layer').last().getAttribute('data-renderer') === 'css', 'No-WebGL browser did not use CSS fallback');
    check(await fallbackView.locator('.ambient-layer canvas').count() === 0, 'No-WebGL browser created a GPU renderer');
    await fallbackView.screenshot({ path: 'output/playwright/paper-glass-no-webgl.png' });
    check(errors.length === 0, errors.join('; '));
    return { fiveStyles: true, noRepeat: true, stableOnResync: true, oldBackgroundReleased: true, audioPreserved: true, dialogFiltersCleaned: true, search: true, playlist: true, artist: true, album: true, mobile: true, roomSidebarScroll: true, typingKeepsPagePosition: true, queueScroll: true, mobileDrawerTyping: true, reducedMotion: true, fallback: true, gpuFallback: true, noWebgl: true, palettes, ordinary, errors };
  } finally { await context.close(); }
}

