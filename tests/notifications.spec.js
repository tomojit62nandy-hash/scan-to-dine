import { once } from 'node:events';
import { mkdirSync } from 'node:fs';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from '@playwright/test';
import { makePassword, startReleaseServer } from './fixtures/local-release-server.js';
import { activateTableCode } from './fixtures/table-code.js';

test('WhatsApp queues committed orders, retries across restart and sends one confirmed-sales summary', async ({request}, testInfo) => {
  test.setTimeout(35000);
  mkdirSync(testInfo.outputDir, {recursive:true});
  const database = testInfo.outputPath('notifications.sqlite');
  const password = makePassword();
  const providerToken = makePassword();
  const schedulerToken = makePassword();
  const recipient = '+15550000199';
  const deliveries = new Map();
  const attempts = [];
  const provider = http.createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer ' + providerToken || req.url !== '/whatsapp') return res.writeHead(401).end();
    let body = '';
    for await (const chunk of req) body += chunk;
    const payload = JSON.parse(body);
    const key = req.headers['idempotency-key'];
    const read = new DatabaseSync(database, {readOnly:true});
    const reference = key.split(':').at(-1);
    const committed = !!read.prepare('SELECT id FROM scan_orders WHERE slug=? AND id=?').get('spice-corner',reference);
    read.close();
    attempts.push({key, payload, committed});
    if (attempts.length === 1) return res.writeHead(503).end();
    if (!deliveries.has(key)) {
      deliveries.set(key,payload);
      if (attempts.length === 2) return req.socket.destroy();
    }
    return res.writeHead(202).end();
  });
  provider.listen(0,'127.0.0.1');
  await once(provider,'listening');
  const env = {
    SCAN_WHATSAPP_PROVIDER_URL:`http://127.0.0.1:${provider.address().port}/whatsapp`,
    SCAN_WHATSAPP_PROVIDER_TOKEN:providerToken,
    SCAN_WHATSAPP_SCHEDULER_TOKEN:schedulerToken,
  };
  let app;
  let db;
  try {
    app = await startReleaseServer(database,password,env);
    db = new DatabaseSync(database);
    db.exec('PRAGMA busy_timeout=5000');
    const post = (path, form, cookie) => request.post(app.url + path, {
      form, headers:cookie ? {Cookie:cookie} : {}, maxRedirects:0,
    });
    const login = async slug => (await post('/owner/login',{username:slug,password},'owner=')).headersArray()
      .find(header => header.name.toLowerCase() === 'set-cookie' && header.value.startsWith('owner=')).value.split(';')[0];
    const spice = await login('spice-corner');
    const bengal = await login('bengal-kitchen');
    expect((await post('/owner/whatsapp',{recipient,summaryTime:'22:00',enabled:'yes'},spice)).status()).toBe(303);
    expect((await post('/owner/whatsapp',{recipient:'+15550000299',summaryTime:'22:00'},bengal)).status()).toBe(303);
    expect(await (await request.get(app.url + '/owner',{headers:{Cookie:bengal}})).text()).not.toContain(recipient);
    expect((await post('/internal/notifications/run',{})).status()).toBe(404);
    const wake = () => request.post(app.url + '/internal/notifications/run',{headers:{Authorization:'Bearer ' + schedulerToken}});
    const guest = 'guest=' + 'c'.repeat(64);
    async function place(slug, item, table, ownerCookie) {
      const path = '/menu/' + slug + '?table=' + table;
      const add = await post(path,{action:'add',item},guest);
      const cart = add.headersArray().find(header => header.name.toLowerCase() === 'set-cookie' && header.value.startsWith('cart_')).value.split(';')[0];
      const tableCode = await activateTableCode(request, table, {base:app.url,headers:{Cookie:ownerCookie}});
      const placed = await post(path,{action:'checkout',tableCode},guest + '; ' + cart);
      expect(placed.status()).toBe(303);
      return placed.headers().location.split('/').at(-1).split('?')[0];
    }
    const spiceOrder = await place('spice-corner','paneer','WA-5',spice);
    const bengalOrder = await place('bengal-kitchen','dal','WA-5',bengal);
    const event = () => db.prepare('SELECT * FROM scan_whatsapp_outbox WHERE reference=?').get(spiceOrder);
    expect((await wake()).status()).toBe(204);
    await expect.poll(() => event()?.attempts).toBe(1);
    expect(event().delivered_at).toBeNull();
    expect(attempts[0]).toEqual({
      key:`scantodine:spice-corner:new_order:${spiceOrder}`, committed:true,
      payload:{to:recipient,template:'new_order',parameters:{restaurant:'Spice Corner',orderToken:'001',table:'WA-5'}},
    });
    expect(db.prepare('SELECT 1 FROM scan_whatsapp_outbox WHERE reference=?').get(bengalOrder)).toBeUndefined();

    for (let attempt = 2; attempt <= 3; attempt++) {
      await app.stop();
      db.prepare('UPDATE scan_whatsapp_outbox SET available_at=0 WHERE reference=?').run(spiceOrder);
      app = await startReleaseServer(database,password,env);
      expect((await wake()).status()).toBe(204);
      await expect.poll(() => event().attempts).toBe(attempt);
    }
    expect(attempts.slice(0,3).map(entry => entry.key)).toEqual(Array(3).fill(attempts[0].key));
    expect(deliveries.size).toBe(1);
    expect(event().delivered_at).toBeGreaterThan(0);

    const newOwner = await login('spice-corner');
    expect((await post('/owner/reception/bill/' + spiceOrder,{method:'cash',snapshot:spiceOrder},newOwner)).status()).toBe(303);
    const pending = await place('spice-corner','rice','WA-6',newOwner);
    expect(db.prepare('SELECT paid_at FROM scan_orders WHERE id=?').get(pending).paid_at).toBeNull();
    const otherOwner = await login('bengal-kitchen');
    expect((await post('/owner/reception/bill/' + bengalOrder,{method:'card',snapshot:bengalOrder},otherOwner)).status()).toBe(303);

    const localYesterday = new Date(Date.now() + 330 * 60000 - 86400000).toISOString().slice(0,10);
    const paidYesterday = new Date(localYesterday + 'T12:00:00+05:30').toISOString();
    db.prepare('UPDATE scan_orders SET paid_at=? WHERE id IN (?,?)').run(paidYesterday,spiceOrder,bengalOrder);
    db.prepare('UPDATE scan_whatsapp_settings SET enabled_at=? WHERE slug=?').run(paidYesterday,'spice-corner');
    const responses = await Promise.all([wake(), wake(), wake()]);
    expect(responses.map(response => response.status())).toEqual([204,204,204]);
    await expect.poll(() => deliveries.get('scantodine:spice-corner:daily_sales:' + localYesterday)).toEqual({
      to:recipient, template:'daily_sales', parameters:{restaurant:'Spice Corner',date:localYesterday,totalPaise:22000},
    });
    const summaryAttempts = attempts.filter(entry => entry.key.endsWith(':daily_sales:' + localYesterday));
    expect(summaryAttempts).toHaveLength(1);
    expect(summaryAttempts[0].payload.to).toBe(recipient);
  } finally {
    if (app) await app.stop();
    db?.close();
    await new Promise(resolve => provider.close(resolve));
  }
});
