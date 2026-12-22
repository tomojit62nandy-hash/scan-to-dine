import { expect, test } from '@playwright/test';
import QR from 'qrcode';
import { makePassword, startReleaseServer } from './fixtures/local-release-server.js';
import { activateTableCode } from './fixtures/table-code.js';

async function signIn(client, base, role, slug, password) {
  const response = await client.post(base + '/' + role + '/login', {
    form:{username:slug,password},maxRedirects:0,
  });
  expect(response.status()).toBe(303);
}

test('guests choose where to pay while restaurant staff still confirm receipt', async ({browser}) => {
  test.setTimeout(45000);
  const ownerPassword = makePassword();
  const cashierPassword = makePassword();
  const app = await startReleaseServer(':memory:', ownerPassword);
  const pages = await Promise.all([
    browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true}),
    browser.newPage(), browser.newPage(), browser.newPage(),
  ]);
  const [guest, owner, cashier, other] = pages;
  try {
    await guest.route('https://commons.wikimedia.org/**',route => route.abort());
    await signIn(owner.request, app.url, 'owner', 'spice-corner', ownerPassword);
    const image = await QR.toBuffer('upi://pay?pa=test%40example');
    const settings = await owner.request.post(app.url + '/owner/payments',{
      form:{cashierPassword,upiQr:'data:image/png;base64,'+image.toString('base64')},maxRedirects:0,
    });
    expect(settings.status()).toBe(303);
    await owner.goto(app.url + '/owner');
    await signIn(cashier.request, app.url, 'cashier', 'spice-corner', cashierPassword);
    await signIn(other.request, app.url, 'owner', 'bengal-kitchen', ownerPassword);
    const table = 'QA-PAY';
    await guest.goto(app.url + '/menu/spice-corner?table=' + table);
    await guest.getByRole('article').filter({hasText:'Paneer Tikka'}).getByRole('button',{name:'Add to cart'}).click();
    await guest.getByLabel('Dine-in verification code').fill(await activateTableCode(owner.request,table,{base:app.url}));
    await guest.getByRole('button',{name:'Place guest order'}).click();
    const order = new URL(guest.url()).pathname;
    const id = order.split('/').at(-1);
    const choicePath = app.url + order + '/payment-location';
    expect((await other.request.post(choicePath,{form:{location:'counter'}})).status()).toBe(404);
    expect((await guest.request.post(choicePath.replace('spice-corner','bengal-kitchen'),{form:{location:'counter'}})).status()).toBe(404);
    expect((await guest.request.post(choicePath,{form:{location:'invalid'}})).status()).toBe(400);

    const card = owner.locator('[data-owner-overview] article').filter({hasText:'Table ' + table});
    await guest.getByRole('button',{name:'Pay at table',exact:true}).click();
    await expect(guest.getByRole('button',{name:'Pay at table',exact:true})).toHaveAttribute('aria-pressed','true');
    await guest.getByText('View UPI payment QR',{exact:true}).click();
    await expect(guest.getByAltText('Merchant UPI QR code')).toBeVisible();
    expect(await (await guest.request.get(app.url + order + '/payment-qr')).body()).toEqual(image);
    await expect(card).toContainText('Guest choice · Pay at table',{timeout:12000});
    await expect(guest.locator('[data-payment-status]')).toHaveText('Unpaid');

    await guest.getByRole('button',{name:'Pay at counter',exact:true}).click();
    await expect(guest.getByRole('button',{name:'Pay at counter',exact:true})).toHaveAttribute('aria-pressed','true');
    await expect(guest.getByText('Take your table number and order token to the counter.')).toBeVisible();
    await expect(guest.getByText('View UPI payment QR',{exact:true})).toHaveCount(0);
    await expect(card).toContainText('Guest choice · Pay at counter',{timeout:12000});
    await expect(owner.locator('[data-owner-overview] .amount')).toHaveText('₹0.00');
    expect((await other.request.get(app.url + '/owner?bill=' + id)).status()).toBe(404);

    await cashier.goto(app.url + '/cashier/reception');
    const listBill = cashier.getByRole('article').filter({hasText:'Table ' + table});
    await expect(listBill).toContainText('Guest choice · Pay at counter');
    await listBill.getByRole('link',{name:'Generate bill'}).click();
    await expect(cashier.getByText('Guest choice · Pay at counter')).toBeVisible();
    await cashier.getByRole('radio',{name:'Cash',exact:true}).check();
    await cashier.getByRole('button',{name:'Confirm payment'}).click();
    await expect(guest.locator('[data-payment-status]')).toHaveText('Paid',{timeout:12000});
    await expect(guest.locator('[data-order-status]')).toHaveText('Received');
    await expect(guest.getByRole('button',{name:'Pay at table',exact:true})).toBeHidden();
    expect((await guest.request.post(choicePath,{form:{location:'table'},maxRedirects:0})).status()).toBe(303);
    await expect(cashier.getByText('Guest choice · Pay at counter')).toBeVisible();
    await expect(cashier.locator('[data-payment-amount]')).toHaveText('₹220.00');
  } finally {
    await Promise.all(pages.map(page => page.close()));
    await app.stop();
  }
});

test('the local 10-table demo opens public menus and printable QR codes for the signed-in restaurant', async ({browser}) => {
  const password = makePassword();
  const app = await startReleaseServer(':memory:', password);
  const context = await browser.newContext();
  const owner = await context.newPage();
  try {
    await context.route('https://commons.wikimedia.org/**',route => route.abort());
    await signIn(owner.request,app.url,'owner','spice-corner',password);
    await owner.goto(app.url + '/owner');
    const demo = owner.getByRole('region',{name:'10-table demo'});
    await expect(demo.getByRole('listitem')).toHaveCount(10);
    for (let table = 1; table <= 10; table++) {
      const menuPath = '/menu/spice-corner?table=' + table;
      const qrPath = '/owner/table-link?table=' + table;
      await expect(demo.getByRole('link',{name:'Table ' + table + ' menu',exact:true})).toHaveAttribute('href',menuPath);
      await expect(demo.getByRole('link',{name:'Table ' + table + ' printable QR',exact:true})).toHaveAttribute('href',qrPath);
      const [printed, menu, png] = await Promise.all([
        owner.request.get(app.url + qrPath), owner.request.get(app.url + menuPath),
        owner.request.get(app.url + '/owner/qr?table=' + table),
      ]);
      expect(await printed.text()).toContain(app.url + menuPath);
      expect(await menu.text()).toContain('<strong>Table number ' + table + '</strong>');
      expect(await png.body()).toEqual(await QR.toBuffer(app.url + menuPath,{width:480}));
    }
    const [guest] = await Promise.all([context.waitForEvent('page'),demo.getByRole('link',{name:'Table 10 menu',exact:true}).click()]);
    await guest.getByRole('article').filter({hasText:'Paneer Tikka'}).getByRole('button',{name:'Add to cart'}).click();
    await guest.getByRole('button',{name:'Place guest order'}).click();
    await expect(guest.getByRole('alert')).toContainText('Ask staff for a current verification code');
    const verification = owner.getByRole('region',{name:'Dine-in verification'});
    await verification.getByLabel('Table number').fill('10');
    await verification.getByRole('button',{name:'Activate table code'}).click();
    await expect(verification.getByTestId('table-code')).toBeVisible();
    await guest.getByLabel('Dine-in verification code').fill(await verification.getByTestId('table-code').innerText());
    await guest.getByRole('button',{name:'Place guest order'}).click();
    await expect(guest.getByTestId('order-token')).toHaveText('001');
    await expect(owner.locator('[data-owner-overview]')).toContainText('Token 001 · Table 10',{timeout:12000});

    await signIn(owner.request,app.url,'owner','bengal-kitchen',password);
    await owner.goto(app.url + '/owner');
    await expect(demo.getByRole('link',{name:'Table 7 menu',exact:true})).toHaveAttribute('href','/menu/bengal-kitchen?table=7');
    await expect(owner.locator('[data-owner-overview]')).toContainText('No orders yet.');
  } finally {
    await context.close();
    await app.stop();
  }
});
