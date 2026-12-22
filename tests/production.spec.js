import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { copyFileSync, mkdirSync } from 'node:fs';
import http from 'node:http';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { expect, test as baseTest } from '@playwright/test';
import QR from 'qrcode';

const entrypoint = fileURLToPath(new URL('../server.js', import.meta.url));
const transport = new URL('./fixtures/turso-fetch.js', import.meta.url).href;
const origin = 'https://menu.example.com';
const spicePassword = randomBytes(16).toString('hex');
const bengalPassword = randomBytes(16).toString('hex');
const demoPassword = randomBytes(8).toString('hex');
const photo = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jh4sAAAAASUVORK5CYII=';

const test = baseTest.extend({
  turso: async ({}, use) => {
    const db = new DatabaseSync(':memory:');
    const token = randomBytes(32).toString('hex');
    const server = http.createServer(async (req, res) => {
      if (req.method !== 'POST' || req.url !== '/v2/pipeline' || req.headers.authorization !== `Bearer ${token}`) {
        res.writeHead(401).end();
        return;
      }
      let body = '';
      for await (const chunk of req.setEncoding('utf8')) body += chunk;
      const results = JSON.parse(body).requests.map(({type, stmt}) => {
        if (type === 'close') return {type: 'ok', response: {type}};
        try {
          const sql = db.prepare(stmt.sql);
          sql.setReturnArrays(true);
          const rows = sql.all(...stmt.args.map(({type, value}) => type === 'null' ? null : type === 'integer' ? Number(value) : value));
          const result = {cols: sql.columns().map(({name}) => ({name})), rows: rows.map(row => row.map(value =>
            value === null ? {type: 'null'} : {type: Number.isInteger(value) ? 'integer' : 'text', value: String(value)}))};
          return {type: 'ok', response: {type, result}};
        } catch (error) {
          return {type: 'error', error: {message: error.message}};
        }
      });
      res.writeHead(200, {'Content-Type': 'application/json'}).end(JSON.stringify({results, baton: null}));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      await use({token, endpoint: `http://127.0.0.1:${server.address().port}/v2/pipeline`});
    } finally {
      await new Promise(resolve => server.close(resolve));
      db.close();
    }
  },
});

function productionEnv(testInfo, turso) {
  return {
    ...process.env, HOST: '127.0.0.1', PORT: '0', NODE_ENV: 'production',
    SCAN_ORIGIN: origin + '/', SCAN_DB: testInfo.outputPath('absent-folder', 'must-not-open.sqlite'),
    TURSO_DATABASE_URL: 'libsql://scantodine.test', TURSO_AUTH_TOKEN: turso?.token ?? 'fixture-token',
    SCAN_TEST_TURSO_ENDPOINT: turso?.endpoint ?? '', SCAN_DEMO_PASSWORD: demoPassword,
    SCAN_OWNER_PASSWORD_SPICE_CORNER: spicePassword,
    SCAN_OWNER_PASSWORD_BENGAL_KITCHEN: bengalPassword,
  };
}

async function startServer(cwd, env, script = entrypoint) {
  const child = spawn(process.execPath, ['--import', transport, script], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const exit = once(child, 'exit');
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const lines = createInterface({ input: child.stdout });
  async function stop() {
    child.kill();
    await exit;
  }
  try {
    const [line] = await Promise.race([
      once(lines, 'line', { signal: AbortSignal.timeout(5000) }),
      exit.then(([code]) => { throw new Error(`ScanToDine exited with ${code}: ${stderr}`); }),
    ]);
    const port = /^ScanToDine listening on port (\d+)$/.exec(line)?.[1];
    if (!port) throw new Error(`Unexpected startup output: ${line}`);
    return { url: 'http://127.0.0.1:' + port, stop };
  } catch (error) {
    await stop();
    throw error;
  } finally {
    lines.close();
  }
}

function cookieHeader(response, name, secure = false) {
  const cookie = response.headersArray().find(header => header.name.toLowerCase() === 'set-cookie' && header.value.startsWith(name + '='));
  expect(cookie, `${name} cookie`).toBeDefined();
  if (secure) expect(cookie.value).toContain('; Secure');
  return cookie.value.split(';', 1)[0];
}

function login(request, server, username, password, requestOrigin) {
  return request.post(server.url + '/owner/login', {
    form: { username, password }, maxRedirects: 0,
    headers: requestOrigin ? { Origin: requestOrigin } : {},
  });
}

test('production refuses unsafe or incomplete startup settings', ({}, testInfo) => {
  const env = productionEnv(testInfo);
  for (const [overrides, message] of [
    [{ SCAN_ORIGIN: '' }, 'SCAN_ORIGIN must be the public HTTPS origin'],
    [{ SCAN_ORIGIN: 'http://menu.example.com' }, 'SCAN_ORIGIN must be the public HTTPS origin'],
    [{ SCAN_ORIGIN: origin + '/menu' }, 'SCAN_ORIGIN must be the public HTTPS origin'],
    [{ TURSO_DATABASE_URL: '' }, 'TURSO_DATABASE_URL must be'],
    [{ TURSO_DATABASE_URL: 'http://scantodine.test' }, 'TURSO_DATABASE_URL must be'],
    [{ TURSO_AUTH_TOKEN: '' }, 'TURSO_AUTH_TOKEN must contain'],
    [{ SCAN_OWNER_PASSWORD_SPICE_CORNER: '' }, 'SCAN_OWNER_PASSWORD_SPICE_CORNER must contain'],
    [{ SCAN_OWNER_PASSWORD_BENGAL_KITCHEN: demoPassword }, 'SCAN_OWNER_PASSWORD_BENGAL_KITCHEN must contain'],
    [{ SCAN_OWNER_PASSWORD_BENGAL_KITCHEN: spicePassword }, 'Set a different production owner password'],
  ]) {
    const result = spawnSync(process.execPath, [entrypoint], { env: {...env, ...overrides}, encoding: 'utf8', timeout: 5000 });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
  }
});

test('fresh production database seeds both owners with distinct production credentials', async ({ request, turso }, testInfo) => {
  const env = productionEnv(testInfo, turso);
  mkdirSync(testInfo.outputDir, { recursive: true });
  const server = await startServer(testInfo.outputDir, env);
  try {
    cookieHeader(await request.get(server.url), 'guest', true);
    for (const [slug, password] of [['spice-corner', spicePassword], ['bengal-kitchen', bengalPassword]]) {
      expect(await (await login(request, server, slug, demoPassword, origin)).text()).toContain('Invalid username or password.');
      const accepted = await login(request, server, slug, password, origin);
      expect(accepted.status()).toBe(303);
      cookieHeader(accepted, 'owner', true);
    }
  } finally {
    await server.stop();
  }
});

test('production redeploy preserves menu changes, orders, payment and photos in Turso', async ({ request, turso }, testInfo) => {
  const env = productionEnv(testInfo, turso);
  const menu = '/menu/spice-corner';
  const release = testInfo.outputPath('replacement-release');
  mkdirSync(release, { recursive: true });
  for (const name of ['package.json', 'server.js', 'storage.js', 'style.css', 'photos.js']) {
    copyFileSync(new URL('../' + name, import.meta.url), join(release, name));
  }
  let server = await startServer(testInfo.outputDir, env);
  try {
    const guest = cookieHeader(await request.get(server.url + menu), 'guest');
    const added = await request.post(server.url + menu, {
      form: { action: 'add', item: 'paneer' }, headers: { Cookie: guest }, maxRedirects: 0,
    });
    const cart = cookieHeader(added, 'cart_spice-corner');
    const checkout = await request.post(server.url + menu, {
      form: { action: 'checkout', table: 'P-17' }, headers: { Cookie: `${guest}; ${cart}` }, maxRedirects: 0,
    });
    expect(checkout.status()).toBe(303);
    const orderPath = checkout.headers().location;

    const orderTokens = await Promise.all(['P-18', 'P-19'].map(async table => {
      const placed = await request.post(server.url + menu, {
        form: { action: 'checkout', table }, headers: { Cookie: `${guest}; ${cart}` }, maxRedirects: 0,
      });
      expect(placed.status()).toBe(303);
      const page = await request.get(server.url + placed.headers().location, { headers: { Cookie: guest } });
      return /data-testid="order-token">(\d+)</.exec(await page.text())?.[1];
    }));
    expect(orderTokens.sort()).toEqual(['002', '003']);

    const owner = cookieHeader(await login(request, server, 'spice-corner', spicePassword, origin), 'owner', true);
    const upload = await request.post(server.url + '/owner/menu', {
      form: { id: 'paneer', en: 'House Paneer Tikka', price: '220', active: 'on', category: 'starters', upload: photo, approvePhoto: 'yes' },
      headers: { Cookie: owner, Origin: origin }, maxRedirects: 0,
    });
    expect(upload.status()).toBe(303);

    expect((await login(request, server, 'spice-corner', spicePassword, 'https://other.example.com')).status()).toBe(403);
    const qr = await request.get(server.url + '/owner/qr', { headers: { Cookie: owner, 'X-Forwarded-Host': 'internal.example.com' } });
    expect(qr.headers()['content-type']).toBe('image/png');
    expect(await qr.body()).toEqual(await QR.toBuffer(origin + menu, { width: 480 }));

    const orderId = new URL(orderPath, server.url).pathname.split('/').at(-1);
    const payment = await request.post(server.url + '/owner/order', {
      form: { id: orderId, action: 'paid' }, headers: { Cookie: owner, Origin: origin }, maxRedirects: 0,
    });
    expect(payment.status()).toBe(303);

    await server.stop();
    server = await startServer(release, env, join(release, 'server.js'));
    const order = await request.get(server.url + orderPath, { headers: { Cookie: guest } });
    expect(order.status()).toBe(200);
    expect(await order.text()).toContain('Table number P-17');
    const menuPage = await (await request.get(server.url + menu)).text();
    expect(menuPage).toContain('House Paneer Tikka');
    const uploaded = await request.get(server.url + menu + '/photo/paneer');
    expect(uploaded.headers()['content-type']).toBe('image/png');
    expect(await uploaded.body()).toEqual(Buffer.from(photo.split(',')[1], 'base64'));
    const newOwner = cookieHeader(await login(request, server, 'spice-corner', spicePassword, origin), 'owner', true);
    const dashboard = await (await request.get(server.url + '/owner', { headers: { Cookie: newOwner } })).text();
    expect(dashboard).toContain('Table P-17');
    expect(dashboard).toContain('class="amount">₹220.00');

    const bengal = cookieHeader(await login(request, server, 'bengal-kitchen', bengalPassword, origin), 'owner', true);
    await request.post(server.url + '/owner/order', {
      form: { id: orderId, action: 'next' }, headers: { Cookie: bengal, Origin: origin }, maxRedirects: 0,
    });
    const bengalDashboard = await (await request.get(server.url + '/owner', { headers: { Cookie: bengal } })).text();
    expect(bengalDashboard).not.toContain('Table P-17');
    const spiceDashboard = await (await request.get(server.url + '/owner', { headers: { Cookie: newOwner } })).text();
    expect(spiceDashboard).not.toContain('Preparing');
  } finally {
    await server.stop();
  }
});

test('development migrates existing SQLite data and uploaded images once', async ({ request }, testInfo) => {
  mkdirSync(testInfo.outputDir, { recursive: true });
  const databasePath = testInfo.outputPath('legacy.sqlite');
  const database = new DatabaseSync(databasePath);
  const guest = randomBytes(32).toString('hex');
  const order = {id: 'abcdef', guest, date: '2026-01-01', token: '004', status: 'Served', table: 'L-4',
    total: 22000, lines: [{names: ['Old Paneer'], price: 22000, qty: 1}], paidAt: '2026-01-01T10:00:00Z'};
  database.exec('CREATE TABLE state (id INTEGER PRIMARY KEY, body TEXT NOT NULL)');
  database.prepare('INSERT INTO state VALUES (1, ?)').run(JSON.stringify([{
    slug: 'spice-corner', name: 'Spice Corner', orders: [order],
    items: [{id: 'paneer', names: ['Old Paneer'], price: 22000, active: true, photo: {url: photo}}],
  }]));
  database.close();

  const env = {...productionEnv(testInfo), NODE_ENV: 'test', SCAN_ORIGIN: '', SCAN_DB: databasePath};
  for (let start = 0; start < 2; start++) {
    const server = await startServer(testInfo.outputDir, env);
    try {
      const base = server.url + '/menu/spice-corner';
      const oldOrder = await request.get(base + '/order/' + order.id, {headers: {Cookie: 'guest=' + guest}});
      expect(await oldOrder.text()).toContain('data-testid="order-token">004');
      const oldPhoto = await request.get(base + '/photo/paneer');
      expect(await oldPhoto.body()).toEqual(Buffer.from(photo.split(',')[1], 'base64'));
    } finally {
      await server.stop();
    }
  }
});
