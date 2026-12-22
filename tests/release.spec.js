import { mkdirSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import QR from 'qrcode';
import { makePassword, startReleaseServer } from './fixtures/local-release-server.js';
import { activateTableCode } from './fixtures/table-code.js';

async function signIn(page, url, role, slug, password) {
  await page.goto(url + '/' + role + '/login');
  await page.getByLabel('Restaurant username').fill(slug);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', {name:'Sign in'}).click();
}

test('mobile table QR leads through live kitchen, requests and exactly one cashier settlement', async ({browser}, testInfo) => {
  test.setTimeout(65000);
  mkdirSync(testInfo.outputDir, {recursive:true});
  const password = makePassword();
  let app = await startReleaseServer(testInfo.outputPath('workflow.sqlite'), password);
  const mobile = await browser.newContext({viewport:{width:390, height:844}, isMobile:true, hasTouch:true});
  const guest = await mobile.newPage();
  const owner = await browser.newPage();
  const kitchen = await browser.newPage();
  const cashier = await browser.newPage();
  const other = await browser.newPage();
  const pages = [guest, owner, kitchen, cashier, other];
  const kitchenPassword = makePassword();
  const cashierPassword = makePassword();
  const table = 'PATIO-7';
  const spiceReview = 'https://g.page/r/SpiceSample/review';
  const bengalReview = 'https://g.page/r/BengalSample/review';
  const qr = await QR.toBuffer('upi://pay?pa=fixture%40example');
  const qrData = 'data:image/png;base64,' + qr.toString('base64');
  const live = {timeout:12000};
  try {
    await Promise.all(pages.map(page => page.context().route('https://commons.wikimedia.org/**', route => route.abort())));
    await signIn(owner, app.url, 'owner', 'spice-corner', password);
    await signIn(other, app.url, 'owner', 'bengal-kitchen', password);
    for (const [page, review] of [[owner, spiceReview], [other, bengalReview]]) {
      await page.getByLabel('Google review link').fill(review);
      await page.getByRole('button', {name:'Save review link'}).click();
      await expect(page.getByLabel('Google review link')).toHaveValue(review);
    }
    await owner.getByLabel('Default preparation time (minutes)').fill('35');
    await owner.getByLabel('New kitchen password').fill(kitchenPassword);
    await owner.getByRole('button', {name:'Save kitchen settings'}).click();
    expect((await owner.request.post(app.url + '/owner/payments', {
      form:{cashierPassword,upiQr:qrData}, maxRedirects:0,
    })).status()).toBe(303);
    await signIn(kitchen, app.url, 'kitchen', 'spice-corner', kitchenPassword);
    await signIn(cashier, app.url, 'cashier', 'spice-corner', cashierPassword);
    expect((await cashier.request.get(app.url + '/kitchen/orders')).status()).toBe(401);
    for (const path of ['/owner/overview','/owner/staff-alerts']) {
      expect((await cashier.request.get(app.url + path)).status()).toBe(401);
    }
    const cashierMenuEdit = await cashier.request.post(app.url + '/owner/menu/stock', {
      form:{id:'paneer',soldOut:'yes'}, maxRedirects:0,
    });
    expect(cashierMenuEdit.headers().location).toBe('/owner/login');
    await owner.goto(app.url + '/owner');
    const restaurantLink = app.url + '/menu/spice-corner';
    const qrPath = await owner.getByRole('link', {name:'Restaurant QR code'}).getAttribute('href');
    const restaurantQr = await owner.request.get(app.url + qrPath);
    expect(await restaurantQr.body()).toEqual(await QR.toBuffer(restaurantLink, {width:480}));
    await guest.goto(restaurantLink);
    await expect(guest.getByRole('heading', {name:'Spice Corner'})).toBeVisible();
    await expect(guest.locator('.hero')).not.toContainText('Table number');
    await owner.getByRole('region', {name:'Table links and QR codes'}).getByLabel('Table number').fill(table);
    await owner.getByRole('button', {name:'Open table QR'}).click();
    const menuLink = app.url + '/menu/spice-corner?table=' + table;
    await expect(owner.getByRole('link', {name:menuLink})).toHaveAttribute('href', menuLink);
    const generated = await owner.request.get(app.url + '/owner/qr?table=' + table);
    expect(await generated.body()).toEqual(await QR.toBuffer(menuLink, {width:480}));
    await owner.emulateMedia({media:'print'});
    await expect(owner.getByAltText('Ordering QR for table ' + table)).toBeVisible();
    await expect(owner.getByRole('banner')).toBeHidden();
    await owner.emulateMedia({media:'screen'});
    await owner.goto(app.url + '/owner');

    await guest.goto(menuLink);
    await expect(guest.getByRole('heading', {name:'Spice Corner'})).toBeVisible();
    await guest.getByRole('link', {name:'বাংলা', exact:true}).click();
    await expect(guest).toHaveURL(/lang=bn&table=PATIO-7/);
    await guest.getByRole('link', {name:'English', exact:true}).click();
    const dish = guest.locator('.dish').filter({hasText:'Paneer Tikka'});
    await dish.getByRole('button', {name:'Add to cart'}).click();
    await expect(guest.getByLabel('Table number')).toHaveValue(table);
    await expect(guest.getByLabel('Table number')).not.toBeEditable();
    await guest.getByLabel('Dine-in verification code').fill(await activateTableCode(cashier.request, table, {base:app.url,role:'cashier'}));
    await guest.getByRole('button', {name:'Place guest order'}).click();
    await expect(guest.getByText('Estimated ready time')).toBeVisible();
    const order = new URL(guest.url()).pathname;
    const token = await guest.getByTestId('order-token').innerText();
    expect(token).toBe('001');
    const kitchenCard = kitchen.locator('[data-kitchen-card="' + order.split('/').at(-1) + '"]');
    await expect(kitchenCard).toContainText('Order token ' + token, live);
    await expect(kitchenCard).toContainText('Table number ' + table);
    await expect(kitchenCard).toContainText('Paneer Tikka × 1');
    const overview = owner.locator('[data-owner-overview]');
    await expect(overview.getByRole('heading', {name:'Token ' + token + ' · Table ' + table})).toBeVisible(live);
    await expect(overview.getByRole('heading', {name:'Busy tables'}).locator('..')).toContainText('1 · ' + table);
    await expect(overview.locator('.amount')).toHaveText('₹0.00');
    const originalEta = await guest.locator('[data-ready-time]').getAttribute('datetime');
    await kitchenCard.getByRole('button', {name:'Mark preparing'}).click();
    await expect(guest.locator('[data-order-status]')).toHaveText('Preparing', live);
    await kitchenCard.getByLabel('Minutes until ready').fill('5');
    await kitchenCard.getByRole('button', {name:'Update estimate'}).click();
    await expect(guest.locator('[data-ready-time]')).not.toHaveAttribute('datetime', originalEta, live);
    await expect(kitchenCard.getByText('Preparing', {exact:true})).toBeVisible();
    for (const [page, name] of [[guest,'guest-order.png'],[kitchen,'kitchen-screen.png']]) {
      const path = testInfo.outputPath(name);
      await page.screenshot({path, animations:'disabled'});
      await testInfo.attach(name, {path, contentType:'image/png'});
    }
    await kitchenCard.getByRole('button', {name:'Mark ready'}).click();
    await expect(guest.locator('[data-order-status]')).toHaveText('Ready', live);
    await expect(overview.getByRole('heading', {name:'Average preparation time'}).locator('..')).toContainText('1 order', live);

    await guest.locator('[data-staff-call] button').evaluateAll(buttons => buttons.forEach(button => button.click()));
    const requests = owner.locator('[data-staff-alerts]');
    for (const name of ['Call staff','Request bill','More water']) await expect(requests).toContainText(name, live);
    await expect(requests.locator('[data-staff-alert-id]')).toHaveCount(1);
    await expect(guest.getByText('Staff has been notified for your table.')).toBeVisible();
    const alertId = await requests.locator('[data-staff-alert-id]').getAttribute('data-staff-alert-id');
    expect((await other.request.post(app.url + '/owner/staff-alerts/acknowledge', {form:{id:alertId}, maxRedirects:0})).status()).toBe(404);
    await expect(other.locator('[data-staff-alerts]')).toContainText('No active staff calls.');
    expect((await owner.request.post(app.url + '/owner/staff-alerts/acknowledge', {
      form:{id:alertId,requestTypes:'["staff"]'}, maxRedirects:0,
    })).status()).toBe(303);
    expect(await (await owner.request.get(app.url + '/owner/staff-alerts')).text()).toContain('More water');
    await requests.getByRole('button', {name:'Acknowledge'}).click();
    await expect(requests).toContainText('No active staff calls.');
    await expect(guest.getByRole('button', {name:'More water'})).toBeEnabled(live);
    await kitchenCard.getByRole('button', {name:'Mark served'}).click();
    await expect(guest.locator('[data-order-status]')).toHaveText('Served', live);
    await expect(guest.getByRole('button', {name:'Call staff'})).toBeHidden();
    await guest.getByRole('button', {name:'Request bill'}).click();
    await expect(requests.locator('[data-staff-alert-id]')).toContainText('Request bill', live);
    await expect(requests.locator('[data-staff-alert-id]')).toContainText('Table ' + table);
    await expect(requests.locator('[data-staff-alert-id]')).toContainText('Order token ' + token);
    await expect(guest.getByRole('link', {name:'Review us on Google'})).toHaveAttribute('href', spiceReview);
    await guest.getByText('View UPI payment QR', {exact:true}).click();
    await expect(guest.getByAltText('Merchant UPI QR code')).toBeVisible();
    expect(await (await guest.request.get(app.url + order + '/payment-qr')).body()).toEqual(qr);
    expect((await other.request.get(app.url + order + '/payment-qr')).status()).toBe(404);
    expect((await guest.request.get(app.url + order.replace('spice-corner','bengal-kitchen') + '/payment-qr')).status()).toBe(404);

    await cashier.goto(app.url + '/cashier/reception');
    await cashier.locator('article').filter({has:cashier.getByRole('heading', {name:'Table ' + table, exact:true})})
      .getByRole('link', {name:'Generate bill'}).click();
    const billPath = new URL(cashier.url()).pathname;
    const snapshot = await cashier.locator('[name=snapshot]').inputValue();
    const confirmations = await Promise.all([
      [cashier, billPath, 'cash'],
      [owner, billPath.replace('/cashier/', '/owner/'), 'card'],
    ].map(([page, path, method]) => page.request.post(app.url + path, {
      form:{method,snapshot}, headers:{Accept:'application/json'}, maxRedirects:0,
    })));
    expect(confirmations.map(r => r.status())).toEqual([204,204]);
    await cashier.reload();
    const timestamp = await cashier.locator('[data-payment-time]').getAttribute('datetime');
    const method = await cashier.locator('[data-payment-method]').innerText();
    expect(['Cash','Card']).toContain(method);
    await expect(cashier.locator('[data-payment-amount]')).toHaveText('₹220.00');
    await expect(guest.locator('[data-payment-status]')).toHaveText('Paid', live);
    await expect(guest.locator('[data-payment-method]')).toHaveText(method);
    await expect(guest.locator('[data-payment-amount]')).toHaveText('₹220.00');
    await expect(guest.locator('[data-payment-time]')).toHaveAttribute('datetime',timestamp);
    await expect(guest.getByText('View UPI payment QR', {exact:true})).toBeHidden();
    await expect(owner.locator('[data-owner-overview] .amount')).toHaveText('₹220.00', live);
    const receiptScreenshot = testInfo.outputPath('paid-receipt.png');
    await guest.screenshot({path:receiptScreenshot, animations:'disabled', fullPage:true});
    await testInfo.attach('paid-receipt.png', {path:receiptScreenshot, contentType:'image/png'});

    const guestCookie = (await mobile.cookies()).find(cookie => cookie.name === 'guest');
    await app.stop();
    app = await startReleaseServer(testInfo.outputPath('workflow.sqlite'), password);
    const reopened = await guest.request.get(app.url + order, {headers:{Cookie:'guest=' + guestCookie.value}});
    expect(await reopened.text()).toContain(timestamp);
    await signIn(cashier, app.url, 'cashier', 'spice-corner', cashierPassword);
    await cashier.goto(app.url + billPath);
    await expect(cashier.locator('[data-payment-time]')).toHaveAttribute('datetime', timestamp);
    await expect(cashier.locator('[data-payment-method]')).toHaveText(method);
    await guest.goto(app.url + '/menu/bengal-kitchen?table=PATIO-7');
    await guest.getByRole('button', {name:'Add to cart'}).click();
    await signIn(other, app.url, 'owner', 'bengal-kitchen', password);
    await guest.getByLabel('Dine-in verification code').fill(await activateTableCode(other.request, table, {base:app.url}));
    await guest.getByRole('button', {name:'Place guest order'}).click();
    await expect(guest.getByRole('link', {name:'Review us on Google'})).toHaveAttribute('href', bengalReview);
    await expect(guest.getByText('View UPI payment QR', {exact:true})).toHaveCount(0);
  } finally {
    await Promise.all(pages.map(page => page.context().close()));
    await app.stop();
  }
});

test('sold-out dishes cannot be added or ordered from an existing cart and can be restored', async ({browser}, testInfo) => {
  mkdirSync(testInfo.outputDir, {recursive:true});
  const password = makePassword();
  const app = await startReleaseServer(testInfo.outputPath('stock.sqlite'), password);
  const guest = await browser.newPage();
  const owner = await browser.newPage();
  try {
    await Promise.all([guest,owner].map(page => page.context().route('https://commons.wikimedia.org/**', route => route.abort())));
    await signIn(owner, app.url, 'owner', 'spice-corner', password);
    const card = owner.locator('article').filter({has:owner.locator('input[value="Paneer Tikka"]')});
    const menu = app.url + '/menu/spice-corner?table=4';
    await guest.goto(menu);
    const dish = guest.locator('.dish').filter({hasText:'Paneer Tikka'});
    await dish.getByRole('button', {name:'Add to cart'}).click();
    await card.getByRole('button', {name:'Mark sold out'}).click();
    const tableCode = await activateTableCode(owner.request, '4', {base:app.url});
    const rejected = await guest.request.post(menu, {form:{action:'checkout',table:'4',tableCode}});
    expect(rejected.status()).toBe(409);
    await guest.reload();
    await expect(dish.getByText('Sold out', {exact:true})).toBeVisible();
    await expect(dish.getByRole('button', {name:'Add to cart'})).toHaveCount(0);
    await expect(guest.getByRole('button', {name:'Place guest order'})).toBeDisabled();
    await guest.getByRole('button', {name:'Remove one Paneer Tikka'}).click();
    await card.getByRole('button', {name:'Mark back in stock'}).click();
    await guest.goto(menu);
    await expect(dish.getByRole('button', {name:'Add to cart'})).toBeEnabled();
  } finally {
    await Promise.all([guest.context().close(),owner.context().close()]);
    await app.stop();
  }
});
