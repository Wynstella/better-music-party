async (page) => {
  const context = await page.context().browser().newContext();
  const view = await context.newPage();
  const ticket = 'A'.repeat(64);
  const token = 'test-local-pair-token';
  let exchanges = 0;
  let acknowledgements = 0;
  const errors = [];
  view.on('pageerror', e => errors.push(e.message));
  await context.route('http://127.0.0.1:47836/**', async route => {
    const request = route.request();
    const action = new URL(request.url()).pathname.split('/').pop();
    const headers = { 'access-control-allow-origin': 'http://127.0.0.1:5000', 'access-control-allow-headers': 'Authorization, Content-Type',
      'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-private-network': 'true' };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (action === 'local-pair') {
      if (request.postDataJSON().ticket !== ticket) throw new Error('Desktop pairing ticket mismatch');
      exchanges++;
      return route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify({ token }) });
    }
    if (action === 'local-ready') {
      if (request.headers().authorization !== `Bearer ${token}`) throw new Error('Pair acknowledgement has no saved token');
      acknowledgements++;
      return route.fulfill({ status: 200, headers, contentType: 'application/json', body: '{"paired":true}' });
    }
    return route.fulfill({ status: 200, headers, contentType: 'application/json', body: '{"installed":false,"message":"已配对"}' });
  });
  try {
    await view.goto(`http://127.0.0.1:5000/#mp-local-pair=${ticket}`, { waitUntil: 'domcontentloaded' });
    for (let n = 0; n < 80 && acknowledgements === 0; n++) await view.waitForTimeout(100);
    if (exchanges !== 1 || acknowledgements !== 1) throw new Error('Desktop did not pair and acknowledge exactly once');
    if (await view.evaluate(() => localStorage.getItem('music-party.mpv-token')) !== token) throw new Error('Desktop pairing not persisted');
    if (new URL(view.url()).hash.includes('mp-local-pair')) throw new Error('Ticket remains in browser URL');
    if (errors.length) throw new Error(errors.join('; '));
    return { desktopPaired: true, tokenSaved: true, helperAcknowledged: true, ticketRemovedFromUrl: true, errors };
  } finally { await context.close(); }
}
