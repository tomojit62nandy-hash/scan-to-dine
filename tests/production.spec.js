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
import { activateTableCode } from './fixtures/table-code.js';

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
      await use({db, token, endpoint: `http://127.0.0.1:${server.address().port}/v2/pipeline`});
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

test('production redeploy preserves orders, kitchen settings, estimates, billing and restaurant details in Turso', async ({ request, turso }, testInfo) => {
  const env = productionEnv(testInfo, turso);
  const menu = '/menu/spice-corner';
  const release = testInfo.outputPath('replacement-release');
  mkdirSync(release, { recursive: true });
  for (const name of ['package.json', 'server.js', 'storage.js', 'notifications.js', 'billing.js', 'payments.js', 'style.css', 'photos.js', 'live-orders.js']) {
    copyFileSync(new URL('../' + name, import.meta.url), join(release, name));
  }
  copyFileSync(new URL('../guest-motion.js', import.meta.url), join(release, 'guest-motion.js'));
  let server = await startServer(testInfo.outputDir, env);
  try {
    const guest = cookieHeader(await request.get(server.url + menu), 'guest');
    const owner = cookieHeader(await login(request, server, 'spice-corner', spicePassword, origin), 'owner', true);
    const productionDashboard = await request.get(server.url + '/owner', {headers:{Cookie:owner}});
    expect(await productionDashboard.text()).not.toContain('10-table demo');
    const issueTableCode = table => activateTableCode(request, table, {base:server.url,headers:{Cookie:owner,Origin:origin}});
    const added = await request.post(server.url + menu, {
      form: { action: 'add', item: 'paneer' }, headers: { Cookie: guest }, maxRedirects: 0,
    });
    const cart = cookieHeader(added, 'cart_spice-corner');
    const checkout = await request.post(server.url + menu, {
      form: { action: 'checkout', table: 'P-17', tableCode:await issueTableCode('P-17') }, headers: { Cookie: `${guest}; ${cart}` }, maxRedirects: 0,
    });
    expect(checkout.status()).toBe(303);
    const orderPath = checkout.headers().location;
    const firstOrder = new URL(orderPath, server.url).pathname;
    const call = await request.post(server.url + firstOrder + '/call-staff', {
      headers: {Cookie:guest, Origin:origin, Accept:'application/json'}, maxRedirects:0,
    });
    expect(call.status()).toBe(204);

    const otherOrders = await Promise.all(['P-18', 'P-19'].map(async table => {
      const placed = await request.post(server.url + menu, {
        form: { action: 'checkout', table, tableCode:await issueTableCode(table) }, headers: { Cookie: `${guest}; ${cart}` }, maxRedirects: 0,
      });
      expect(placed.status()).toBe(303);
      const path = placed.headers().location;
      const page = await request.get(server.url + path, { headers: { Cookie: guest } });
      return {path, token: /data-testid="order-token">(\d+)</.exec(await page.text())?.[1]};
    }));
    expect(otherOrders.map(order => order.token).sort()).toEqual(['002', '003']);

    const description = 'A neighbourhood kitchen for family meals.';
    const profile = await request.post(server.url + '/owner/description', {
      form: {description, slug: 'bengal-kitchen'}, headers: {Cookie: owner, Origin: origin}, maxRedirects: 0,
    });
    expect(profile.status()).toBe(303);
    const address = '18 Sample Road, Kolkata';
    const landmark = 'Beside the library';
    const mapsUrl = 'https://maps.app.goo.gl/ExampleDirections123';
    const location = await request.post(server.url + '/owner/location', {
      form: {address, landmark, mapsUrl, slug: 'bengal-kitchen'}, headers: {Cookie: owner, Origin: origin}, maxRedirects: 0,
    });
    expect(location.status()).toBe(303);
    const upload = await request.post(server.url + '/owner/menu', {
      form: { id: 'paneer', en: 'House Paneer Tikka', price: '220', active: 'on', category: 'starters', upload: photo },
      headers: { Cookie: owner, Origin: origin }, maxRedirects: 0,
    });
    expect(upload.status()).toBe(303);

    expect((await login(request, server, 'spice-corner', spicePassword, 'https://other.example.com')).status()).toBe(403);
    const qr = await request.get(server.url + '/owner/qr', { headers: { Cookie: owner, 'X-Forwarded-Host': 'internal.example.com' } });
    expect(qr.headers()['content-type']).toBe('image/png');
    expect(await qr.body()).toEqual(await QR.toBuffer(origin + menu, { width: 480 }));
    const tableQr = await request.get(server.url + '/owner/qr?table=P-17', {headers:{Cookie:owner}});
    expect(await tableQr.body()).toEqual(await QR.toBuffer(origin + menu + '?table=P-17', {width:480}));
    const reviewLink = 'https://g.page/r/FixtureSpice/review';
    expect((await request.post(server.url + '/owner/review-link', {
      form:{reviewUrl:reviewLink},headers:{Cookie:owner,Origin:origin},maxRedirects:0,
    })).status()).toBe(303);
    expect((await request.post(server.url + '/owner/whatsapp', {
      form:{recipient:'+15550000199',summaryTime:'21:30',enabled:'yes'},headers:{Cookie:owner,Origin:origin},maxRedirects:0,
    })).status()).toBe(303);

    const orderId = new URL(orderPath, server.url).pathname.split('/').at(-1);
    const payment = await request.post(server.url + '/owner/reception/bill/' + orderId, {
      form: { method: 'cash', snapshot: orderId }, headers: { Cookie: owner, Origin: origin }, maxRedirects: 0,
    });
    expect(payment.status()).toBe(303);

    const feedbackOrder = new URL(otherOrders[0].path, server.url).pathname;
    const feedbackOrderId = feedbackOrder.split('/').at(-1);
    for (let stage = 0; stage < 3; stage++) {
      const advanced = await request.post(server.url + '/owner/order', {
        form: {id: feedbackOrderId, action: 'next'}, headers: {Cookie: owner, Origin: origin}, maxRedirects: 0,
      });
      expect(advanced.status()).toBe(303);
    }
    const review = {foodQuality: '5', experience: '4', comment: 'Great food, quick service.'};
    const submitted = await request.post(server.url + feedbackOrder + '/feedback', {
      form: review, headers: {Cookie: guest, Origin: origin}, maxRedirects: 0,
    });
    expect(submitted.status()).toBe(303);

    const gstSettings = {gstin: '19ABCDE1234F1Z5', chargeGst: 'yes', gstRate: '5', gstMode: 'exclusive', slug: 'bengal-kitchen'};
    const saveGst = settings => request.post(server.url + '/owner/gst', {
      form: settings, headers: {Cookie: owner, Origin: origin}, maxRedirects: 0,
    });
    expect((await saveGst(gstSettings)).status()).toBe(303);
    const kitchenPassword = randomBytes(16).toString('hex');
    const savedKitchen = await request.post(server.url + '/owner/kitchen', {
      form: {minutes: '33', kitchenPassword}, headers: {Cookie: owner, Origin: origin}, maxRedirects: 0,
    });
    expect(savedKitchen.status()).toBe(303);
    const kitchenLogin = () => request.post(server.url + '/kitchen/login', {
      form: {username:'spice-corner', password:kitchenPassword}, headers: {Origin: origin}, maxRedirects: 0,
    });
    const taxed = await request.post(server.url + menu, {
      form: {action: 'checkout', table: 'GST-17', tableCode:await issueTableCode('GST-17')}, headers: {Cookie: `${guest}; ${cart}`}, maxRedirects: 0,
    });
    expect(taxed.status()).toBe(303);
    expect((await saveGst({...gstSettings, gstMode: 'inclusive'})).status()).toBe(303);

    const taxedPath = new URL(taxed.headers().location, server.url).pathname;
    const taxedId = taxedPath.split('/').at(-1);
    expect((await request.post(server.url + taxedPath + '/payment-location', {
      form:{location:'counter'},headers:{Cookie:guest,Origin:origin},maxRedirects:0,
    })).status()).toBe(303);
    const kitchen = cookieHeader(await kitchenLogin(), 'kitchen', true);
    for (const [action, minutes] of [['preparing',''],['estimate','9']]) {
      const updated = await request.post(server.url + '/kitchen/order', {
        form: {id:taxedId, action, minutes}, headers: {Cookie:kitchen, Origin:origin}, maxRedirects:0,
      });
      expect(updated.status()).toBe(303);
    }
    const progress = async () => (await request.get(server.url + taxedPath + '/status', {headers:{Cookie:guest}})).json();
    const [beforeRestart] = await progress();
    expect(beforeRestart.status).toBe('Preparing');
    expect(Date.parse(beforeRestart.readyAt)).toBeGreaterThan(Date.now());

    await server.stop();
    turso.db.exec('ALTER TABLE scan_staff_calls DROP COLUMN request_types');
    server = await startServer(release, env, join(release, 'server.js'));
    expect(await progress()).toEqual([beforeRestart]);
    const newKitchen = cookieHeader(await kitchenLogin(), 'kitchen', true);
    const liveQueue = await request.get(server.url + '/kitchen/orders', {headers:{Cookie:newKitchen}});
    expect(await liveQueue.text()).toContain('Table number GST-17');
    const order = await request.get(server.url + orderPath, { headers: { Cookie: guest } });
    expect(order.status()).toBe(200);
    expect(await order.text()).toContain('Table number P-17');
    expect(await order.text()).toContain('GST (off)');
    expect(await order.text()).toContain('data-payment-method>Cash');
    expect(await order.text()).toContain(reviewLink);
    const taxedBill = await request.get(server.url + taxed.headers().location, {headers: {Cookie: guest}});
    expect(await taxedBill.text()).toContain('value="counter" aria-pressed="true"');
    expect(await taxedBill.text()).toContain('GST (5%, added)');
    expect(await taxedBill.text()).toContain('data-testid="bill-total">₹231.00');
    const cartWithUpdatedGst = await request.get(server.url + menu, {headers: {Cookie: `${guest}; ${cart}`}});
    expect(await cartWithUpdatedGst.text()).toContain('GST (5%, included)');
    expect(await cartWithUpdatedGst.text()).toContain('data-testid="bill-gst">₹10.48');
    const menuPage = await (await request.get(server.url + menu)).text();
    expect(menuPage).toContain('House Paneer Tikka');
    expect(menuPage).toContain('<p class="restaurant-description">' + description + '</p>');
    expect(menuPage).toContain('<address>' + address + '</address>');
    expect(menuPage).toContain('<p>' + landmark + '</p>');
    expect(menuPage).toContain('href="' + mapsUrl + '" target="_blank" rel="noopener noreferrer">Get directions</a>');
    const bengalMenu = await (await request.get(server.url + '/menu/bengal-kitchen')).text();
    expect(bengalMenu).not.toContain('restaurant-description');
    expect(bengalMenu).not.toContain('restaurant-location');
    const uploaded = await request.get(server.url + menu + '/photo/paneer');
    expect(uploaded.headers()['content-type']).toBe('image/png');
    expect(await uploaded.body()).toEqual(Buffer.from(photo.split(',')[1], 'base64'));
    const newOwner = cookieHeader(await login(request, server, 'spice-corner', spicePassword, origin), 'owner', true);
    const dashboard = await (await request.get(server.url + '/owner', { headers: { Cookie: newOwner } })).text();
    expect(dashboard).toContain('Table P-17');
    expect(dashboard).toContain('class="amount">₹220.00');
    expect(dashboard).toMatch(/name="minutes" value="33"/);
    expect(dashboard).toContain('name="summaryTime" value="21:30"');
    const queued = turso.db.prepare('SELECT recipient, kind FROM scan_whatsapp_outbox WHERE reference=?').get(taxedId);
    expect(queued).toEqual({recipient:'+15550000199',kind:'new_order'});
    const alerts = await (await request.get(server.url + '/owner/staff-alerts', {headers:{Cookie:newOwner}})).text();
    expect(alerts).toContain('<h3>Table P-17</h3><p>Order token 001</p>');
    expect(alerts).toContain('Call staff');
    expect((await request.post(server.url + '/owner/staff-alerts/acknowledge', {
      form: {id: /data-staff-alert-id="([a-f0-9]+)"/.exec(alerts)[1]}, headers: {Cookie:newOwner, Origin:origin}, maxRedirects:0,
    })).headers().location).toBe('/owner#staff-alerts');
    expect(dashboard).toContain(review.comment);
    const repeated = await request.post(server.url + feedbackOrder + '/feedback', {
      form: review, headers: {Cookie: guest, Origin: origin}, maxRedirects: 0,
    });
    expect(repeated.status()).toBe(409);

    const bengal = cookieHeader(await login(request, server, 'bengal-kitchen', bengalPassword, origin), 'owner', true);
    await request.post(server.url + '/owner/order', {
      form: { id: orderId, action: 'next' }, headers: { Cookie: bengal, Origin: origin }, maxRedirects: 0,
    });
    const bengalDashboard = await (await request.get(server.url + '/owner', { headers: { Cookie: bengal } })).text();
    expect(bengalDashboard).not.toContain('Table P-17');
    expect(bengalDashboard).not.toContain(review.comment);
    expect(bengalDashboard).not.toContain(gstSettings.gstin);
    const spiceDashboard = await (await request.get(server.url + '/owner', { headers: { Cookie: newOwner } })).text();
    expect(spiceDashboard).not.toContain('Preparing');
  } finally {
    await server.stop();
  }
});

test('development migrates existing SQLite data once and persists restaurant details', async ({ request }, testInfo) => {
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
  const address = '44 Example Street, Kolkata';
  const mapsUrl = 'https://maps.google.co.in/?q=44+Example+Street';
  for (let start = 0; start < 2; start++) {
    const server = await startServer(testInfo.outputDir, env);
    try {
      const base = server.url + '/menu/spice-corner';
      const oldOrder = await request.get(base + '/order/' + order.id, {headers: {Cookie: 'guest=' + guest}});
      expect(await oldOrder.text()).toContain('data-testid="order-token">004');
      const oldPhoto = await request.get(base + '/photo/paneer');
      expect(await oldPhoto.body()).toEqual(Buffer.from(photo.split(',')[1], 'base64'));
      if (start === 0) {
        const owner = cookieHeader(await login(request, server, 'spice-corner', demoPassword), 'owner');
        const save = await request.post(server.url + '/owner/description', {
          form: {description: 'Traditional family recipes.'}, headers: {Cookie: owner}, maxRedirects: 0,
        });
        expect(save.status()).toBe(303);
        const location = await request.post(server.url + '/owner/location', {
          form: {address, mapsUrl}, headers: {Cookie: owner}, maxRedirects: 0,
        });
        expect(location.status()).toBe(303);
        const gst = await request.post(server.url + '/owner/gst', {
          form: {gstin: '19ABCDE1234F1Z5', chargeGst: 'yes', gstRate: '5', gstMode: 'exclusive'},
          headers: {Cookie: owner}, maxRedirects: 0,
        });
        expect(gst.status()).toBe(303);
      } else {
        const menu = await (await request.get(base)).text();
        expect(menu).toContain('Traditional family recipes.');
        expect(menu).toContain('<address>' + address + '</address>');
        expect(menu).toContain('href="' + mapsUrl + '" target="_blank" rel="noopener noreferrer">Get directions</a>');
        expect(await oldOrder.text()).toContain('GST (off)');
        expect(await oldOrder.text()).toContain('data-testid="bill-total">₹220.00');
      }
    } finally {
      await server.stop();
    }
  }
});
