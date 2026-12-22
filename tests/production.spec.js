import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import QR from 'qrcode';

const entrypoint = fileURLToPath(new URL('../server.js', import.meta.url));
const origin = 'https://menu.example.com';
const spicePassword = randomBytes(16).toString('hex');
const bengalPassword = randomBytes(16).toString('hex');
const demoPassword = randomBytes(8).toString('hex');
const photo = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jh4sAAAAASUVORK5CYII=';

function productionEnv(testInfo) {
  return {
    ...process.env, HOST: '127.0.0.1', PORT: '0', NODE_ENV: 'production',
    SCAN_ORIGIN: origin + '/', SCAN_DB: testInfo.outputPath('persistent', 'app.sqlite'),
    SCAN_OWNER_PASSWORD_SPICE_CORNER: spicePassword,
    SCAN_OWNER_PASSWORD_BENGAL_KITCHEN: bengalPassword,
  };
}

async function startServer(cwd, env, script = entrypoint) {
  const child = spawn(process.execPath, [script], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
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
    [{ SCAN_DB: ':memory:' }, 'SCAN_DB must be an absolute SQLite file path'],
    [{ SCAN_DB: 'app.sqlite' }, 'SCAN_DB must be an absolute SQLite file path'],
    [{ SCAN_OWNER_PASSWORD_SPICE_CORNER: '' }, 'SCAN_OWNER_PASSWORD_SPICE_CORNER must contain'],
    [{ SCAN_OWNER_PASSWORD_BENGAL_KITCHEN: demoPassword }, 'SCAN_OWNER_PASSWORD_BENGAL_KITCHEN must contain'],
    [{ SCAN_OWNER_PASSWORD_BENGAL_KITCHEN: spicePassword }, 'Set a different production owner password'],
  ]) {
    const result = spawnSync(process.execPath, [entrypoint], { env: {...env, ...overrides}, encoding: 'utf8', timeout: 5000 });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
  }
});

test('fresh production database seeds both owners with distinct production credentials', async ({ request }, testInfo) => {
  const env = productionEnv(testInfo);
  mkdirSync(testInfo.outputPath('persistent'), { recursive: true });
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

test('production upgrade and redeploy preserve an order, its payment and an uploaded photo', async ({ request }, testInfo) => {
  const env = productionEnv(testInfo);
  const menu = '/menu/spice-corner';
  const release = testInfo.outputPath('replacement-release');
  mkdirSync(testInfo.outputPath('persistent'), { recursive: true });
  mkdirSync(release, { recursive: true });
  for (const name of ['package.json', 'server.js', 'style.css', 'photos.js']) {
    copyFileSync(new URL('../' + name, import.meta.url), join(release, name));
  }
  let server = await startServer(testInfo.outputDir, { ...env, NODE_ENV: 'test', SCAN_ORIGIN: '', SCAN_DEMO_PASSWORD: demoPassword });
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

    const devOwner = cookieHeader(await login(request, server, 'spice-corner', demoPassword), 'owner');
    const upload = await request.post(server.url + '/owner/menu', {
      form: { id: 'paneer', en: 'Paneer Tikka', price: '220', active: 'on', category: 'starters', upload: photo, approvePhoto: 'yes' },
      headers: { Cookie: devOwner }, maxRedirects: 0,
    });
    expect(upload.status()).toBe(303);

    await server.stop();
    server = await startServer(testInfo.outputDir, env);
    for (const slug of ['spice-corner', 'bengal-kitchen']) {
      expect(await (await login(request, server, slug, demoPassword, origin)).text()).toContain('Invalid username or password.');
    }
    expect((await login(request, server, 'spice-corner', spicePassword, 'https://other.example.com')).status()).toBe(403);
    const owner = cookieHeader(await login(request, server, 'spice-corner', spicePassword, origin), 'owner', true);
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
    expect(await (await request.get(server.url + menu)).text()).toContain(photo);
    const newOwner = cookieHeader(await login(request, server, 'spice-corner', spicePassword, origin), 'owner', true);
    const dashboard = await (await request.get(server.url + '/owner', { headers: { Cookie: newOwner } })).text();
    expect(dashboard).toContain('Table P-17');
    expect(dashboard).toContain('class="amount">₹220.00');
  } finally {
    await server.stop();
  }
});
