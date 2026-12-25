import { mkdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from '@playwright/test';
import { makePassword, startReleaseServer } from './fixtures/local-release-server.js';
import { activateTableCode } from './fixtures/table-code.js';

test('table links stay public and dine-in checkout requires a current code for the exact restaurant and table', async ({browser}, testInfo) => {
  mkdirSync(testInfo.outputDir, {recursive:true});
  const database = testInfo.outputPath('table-verification.sqlite');
  const password = makePassword();
  const app = await startReleaseServer(database, password);
  const spiceStaff = await browser.newContext();
  const bengalStaff = await browser.newContext();
  const guestContext = await browser.newContext({viewport:{width:390,height:844}, isMobile:true, hasTouch:true});
  const db = new DatabaseSync(database);
  try {
    await guestContext.route('https://commons.wikimedia.org/**', route => route.abort());
    for (const [context, username] of [[spiceStaff,'spice-corner'],[bengalStaff,'bengal-kitchen']]) {
      const response = await context.request.post(app.url + '/owner/login', {
        form:{username,password}, maxRedirects:0,
      });
      expect(response.status()).toBe(303);
    }
    const owner = await spiceStaff.newPage();
    await owner.goto(app.url + '/owner/table-link?table=7');
    const expectedLink = app.url + '/menu/spice-corner?table=7';
    const copiedLink = await owner.getByRole('link',{name:expectedLink,exact:true}).getAttribute('href');
    const guest = await guestContext.newPage();
    await guest.goto(copiedLink);
    await expect(guest.getByRole('heading',{name:'Spice Corner',exact:true})).toBeVisible();
    await expect(guest.getByText('Table number 7',{exact:true})).toBeVisible();

    await guest.getByRole('button',{name:'Add to cart'}).first().click();
    const checkoutButton = guest.getByRole('button',{name:'Place guest order'});
    const blocked = await Promise.all([
      guest.waitForResponse(response => new URL(response.url()).pathname === '/menu/spice-corner' &&
        new URLSearchParams(response.request().postData() ?? '').get('action') === 'checkout'),
      checkoutButton.click(),
    ]);
    expect(blocked[0].status()).toBe(403);
    await expect(guest.getByRole('alert')).toContainText('current verification code');
    expect((await guest.request.post(app.url + '/owner/reception/table-code',{
      form:{table:'7'}, maxRedirects:0,
    })).headers().location).toBe('/owner/login');

    const issue = (client, table) => activateTableCode(client, table, {base:app.url});
    const code = await issue(spiceStaff.request, '7');
    const otherTableCode = await issue(spiceStaff.request, '8');
    const otherRestaurantCode = await issue(bengalStaff.request, '7');
    const wrongCode = (code.startsWith('0') ? '1' : '0') + code.slice(1);
    const remainingSeconds = db.prepare(`SELECT expires_at-unixepoch() AS seconds FROM scan_table_codes
      WHERE slug='spice-corner' AND table_key='7'`).get().seconds;
    expect(remainingSeconds).toBeGreaterThan(870);
    expect(remainingSeconds).toBeLessThanOrEqual(900);
    const submit = (tableCode, url=copiedLink) => guest.request.post(url, {
      form:{action:'checkout',table:'7',tableCode}, maxRedirects:0,
    });
    for (const rejectedCode of [wrongCode, otherTableCode, otherRestaurantCode]) {
      expect((await submit(rejectedCode)).status()).toBe(403);
    }
    expect((await submit(wrongCode, app.url + '/menu/spice-corner')).status()).toBe(403);
    db.prepare("UPDATE scan_table_codes SET expires_at=unixepoch() WHERE slug='spice-corner' AND table_key='7'").run();
    expect((await submit(code)).status()).toBe(403);
    const replacement = await issue(spiceStaff.request, '7');
    expect((await submit(code)).status()).toBe(403);
    expect(db.prepare('SELECT count(*) AS n FROM scan_orders').get().n).toBe(0);

    await guest.getByLabel('Dine-in verification code').fill(replacement.toLowerCase().replace('-', ''));
    await checkoutButton.click();
    await expect(guest.getByTestId('order-token')).toHaveText('001');
    await expect(guest.getByText('Table number 7',{exact:false})).toBeVisible();
    const rows = db.prepare("SELECT slug, json_extract(body, '$.table') AS table_number FROM scan_orders").all();
    expect(rows).toEqual([{slug:'spice-corner', table_number:'7'}]);
  } finally {
    db.close();
    await Promise.all([spiceStaff, bengalStaff, guestContext].map(context => context.close()));
    await app.stop();
  }
});
