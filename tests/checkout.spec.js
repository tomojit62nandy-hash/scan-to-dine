import { test, expect } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import QR from 'qrcode';
import { fillTableCode } from './fixtures/table-code.js';

test.describe.configure({ mode: 'default' });

test('guest table order shows a token and the correct itemized total', async ({ page }) => {
  await page.goto('/menu/spice-corner');
  const dish = page.locator('article').filter({ has: page.getByRole('heading', { name: 'Paneer Tikka' }) });
  await dish.getByRole('button', { name: 'Add to cart' }).click();
  await page.getByLabel('Table number').fill('7');
  await fillTableCode(page, 'spice-corner', '7');
  await page.getByRole('button', { name: 'Place guest order' }).click();
  await expect(page.getByRole('heading', { name: 'Order confirmed' })).toBeVisible();
  await expect(page.getByTestId('order-token')).toHaveText('001');
  await expect(page.getByTestId('bill-total')).toHaveText('₹220.00');
  await expect(page.getByTestId('bill-gst')).toHaveText('₹0.00');
  await expect(page.getByText('Table number 7', { exact: false })).toBeVisible();
  await expect(page.getByText('Paneer Tikka × 1', { exact: false })).toBeVisible();
});

test('Bengal Kitchen owner sees their own orders and cannot see Spice Corner orders', async ({ page }) => {
  for (const [restaurant, dish, table] of [
    ['spice-corner', 'Jeera Rice', 'SP-42'],
    ['bengal-kitchen', 'Dal and Rice', 'BK-17'],
  ]) {
    await page.goto('/menu/' + restaurant);
    await page.locator('article').filter({ has: page.getByRole('heading', { name: dish, exact: true }) })
      .getByRole('button', { name: 'Add to cart' }).click();
    await page.getByLabel('Table number').fill(table);
    await fillTableCode(page, restaurant, table);
    await page.getByRole('button', { name: 'Place guest order' }).click();
    await expect(page.getByRole('heading', { name: 'Order confirmed' })).toBeVisible();
    await expect(page.getByText('Table number ' + table, { exact: false })).toBeVisible();
  }

  for (const [username, restaurant, ownTable, otherTable] of [
    ['spice-corner', 'Spice Corner', 'SP-42', 'BK-17'],
    ['bengal-kitchen', 'Bengal Kitchen', 'BK-17', 'SP-42'],
  ]) {
    await page.goto('/owner/login');
    await page.getByLabel('Restaurant username').fill(username);
    await page.getByLabel('Password').fill(process.env.SCAN_TEST_OWNER_PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(/\/owner$/);
    await expect(page.getByRole('heading', { level: 1, name: restaurant })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Table ' + ownTable })).toBeVisible();
    await expect(page.getByText('Table ' + otherTable, { exact: false })).toHaveCount(0);
  }
});

test('guest opening the owner dashboard is redirected to sign-in', async ({ page }) => {
  await page.goto('/menu/spice-corner');
  await page.goto('/owner');
  await expect(page).toHaveURL(/\/owner\/login$/);
  await expect(page.getByRole('heading', { name: 'Owner sign in' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Order queue' })).toHaveCount(0);
});

async function placeOrder(page, restaurant, dish, table) {
  await page.goto(`/menu/${restaurant}`);
  const card = page.locator('.dish').filter({has: page.getByRole('heading', {name: dish, exact: true})});
  await card.getByRole('button', {name: 'Add to cart'}).click();
  await page.getByLabel('Table number').fill(table);
  await fillTableCode(page, restaurant, table);
  await page.getByRole('button', {name: 'Place guest order'}).click();
  await expect(page.getByRole('heading', {name: 'Order confirmed'})).toBeVisible();
  return new URL(page.url()).pathname + '/feedback';
}

async function signIn(page, slug) {
  await page.goto('/owner/login');
  await page.getByLabel('Restaurant username').fill(slug);
  await page.getByLabel('Password').fill(process.env.SCAN_TEST_OWNER_PASSWORD);
  await page.getByRole('button', {name: 'Sign in'}).click();
  await expect(page).toHaveURL(/\/owner$/);
}

async function serveOrder(page, table) {
  const order = page.locator('article').filter({has: page.getByRole('heading', {name: new RegExp(` · Table ${table}$`)})});
  for (const status of ['Preparing', 'Ready', 'Served']) {
    await order.getByRole('button', {name: 'Mark ' + status.toLowerCase()}).click();
    await expect(order.locator('.counter-order-state')).toContainText(status);
  }
}

test('guests can review only their served orders once, and feedback stays with the receiving restaurant', async ({page, browser, request}) => {
  const ownerPage = await browser.newPage();
  try {
    const spice = await placeOrder(page, 'spice-corner', 'Paneer Tikka', 'FB-SP');
    await page.goto('/menu/spice-corner/history');
    await expect(page.getByRole('button', {name: 'Leave feedback'})).toHaveCount(0);
    const feedback = {foodQuality: '5', experience: '3', comment: 'Fresh food & friendly staff.'};
    const early = await page.request.post(spice, {form: feedback, maxRedirects: 0});
    expect(early.status()).toBe(403);

    const bengal = await placeOrder(page, 'bengal-kitchen', 'Dal and Rice', 'FB-BK');
    await signIn(ownerPage, 'spice-corner');
    await serveOrder(ownerPage, 'FB-SP');
    await signIn(ownerPage, 'bengal-kitchen');
    await serveOrder(ownerPage, 'FB-BK');

    const outsider = await request.post(spice, {form: feedback, maxRedirects: 0});
    expect(outsider.status()).toBe(404);
    const wrongRestaurant = await page.request.post(spice.replace('spice-corner', 'bengal-kitchen'), {
      form: feedback, maxRedirects: 0,
    });
    expect(wrongRestaurant.status()).toBe(404);
    const invalid = await page.request.post(spice, {form: {...feedback, foodQuality: '6'}, maxRedirects: 0});
    expect(invalid.status()).toBe(400);

    await page.goto('/menu/spice-corner/history');
    await page.getByRole('button', {name: 'Leave feedback'}).click();
    await page.getByRole('group', {name: 'Food quality'}).getByRole('radio', {name: '5', exact: true}).check();
    await page.getByRole('group', {name: 'Overall restaurant experience'}).getByRole('radio', {name: '3', exact: true}).check();
    await page.getByLabel('Comment (optional)').fill(feedback.comment);
    await page.getByRole('button', {name: 'Submit feedback'}).click();
    await expect(page).toHaveURL(/\/menu\/spice-corner\/history/);
    await expect(page.getByText('Feedback submitted')).toBeVisible();
    await expect(page.getByRole('button', {name: 'Leave feedback'})).toHaveCount(0);
    await expect(page.getByText(feedback.comment)).toHaveCount(0);
    const repeated = await page.request.post(spice, {form: {...feedback, comment: 'Attempted overwrite'}, maxRedirects: 0});
    expect(repeated.status()).toBe(409);

    const simultaneous = await Promise.all([1, 2].map(() => page.request.post(bengal, {
      form: {foodQuality: '2', experience: '4'}, maxRedirects: 0,
    })));
    expect(simultaneous.map(result => result.status()).sort()).toEqual([303, 409]);

    const privateFeedback = ownerPage.getByRole('region', {name: 'Guest feedback'});
    await ownerPage.reload();
    await expect(privateFeedback.locator('article')).toHaveCount(1);
    await expect(privateFeedback.getByText('Food quality 2/5')).toBeVisible();
    await expect(privateFeedback.getByText('Overall restaurant experience 4/5')).toBeVisible();
    await expect(privateFeedback.getByText(feedback.comment)).toHaveCount(0);
    await signIn(ownerPage, 'spice-corner');
    await expect(privateFeedback.locator('article')).toHaveCount(1);
    await expect(privateFeedback.getByText(feedback.comment)).toBeVisible();
    await expect(privateFeedback.getByText('Food quality 5/5')).toBeVisible();
    await expect(privateFeedback.getByText('Overall restaurant experience 3/5')).toBeVisible();
    await expect(privateFeedback.getByText('Attempted overwrite')).toHaveCount(0);
  } finally {
    await ownerPage.close();
  }
});

async function expectBill(page, {subtotal, tax, total, label}) {
  await expect(page.getByTestId('bill-subtotal')).toHaveText(subtotal);
  await expect(page.getByTestId('bill-gst')).toHaveText(tax);
  await expect(page.getByTestId('bill-total')).toHaveText(total);
  await expect(page.getByText(label, {exact: true})).toBeVisible();
}

test('GST settings are opt-in and each bill keeps its original tax treatment', async ({page, browser}) => {
  const owner = await browser.newPage();
  const originalGstin = '19ABCDE1234F1Z5';
  const newGstin = '19FGHIJ5678K1Z6';
  const settings = owner.getByRole('region', {name: 'GST billing settings'});
  const charge = settings.getByLabel('Charge GST');
  const rate = settings.getByLabel('GST rate (%)');
  const mode = settings.getByLabel('Menu price tax treatment');
  const save = settings.getByRole('button', {name: 'Save GST settings'});
  const off = {subtotal:'₹220.00', tax:'₹0.00', total:'₹220.00', label:'GST (off)'};
  const added = {subtotal:'₹220.00', tax:'₹11.55', total:'₹231.55', label:'GST (5.25%, added)'};
  const included = {subtotal:'₹209.52', tax:'₹10.48', total:'₹220.00', label:'GST (5%, included)'};

  async function buy(slug, dish, table, bill) {
    await page.goto(`/menu/${slug}`);
    const card = page.locator('.dish').filter({has: page.getByRole('heading', {name: dish, exact: true})});
    await card.getByRole('button', {name: 'Add to cart'}).click();
    await expectBill(page, bill);
    await page.getByLabel('Table number').fill(table);
    await fillTableCode(page, slug, table);
    await page.getByRole('button', {name: 'Place guest order'}).click();
    await expect(page.getByRole('heading', {name: 'Order confirmed'})).toBeVisible();
    await expectBill(page, bill);
    return page.url();
  }

  try {
    await signIn(owner, 'spice-corner');
    await expect(charge).not.toBeChecked();
    await settings.getByLabel('GSTIN').fill(originalGstin);
    await save.click();
    await expect(charge).not.toBeChecked();
    const offOrder = await buy('spice-corner','Paneer Tikka','GST-OFF',off);
    await expect(page.getByText(originalGstin,{exact:true})).toHaveCount(0);

    await charge.check();
    await save.click();
    await expect(settings.getByRole('alert')).toContainText('greater than 0');
    await rate.fill('5.25');
    await mode.selectOption('exclusive');
    await save.click();
    await expect(owner).toHaveURL(/\/owner$/);
    const addedOrder = await buy('spice-corner','Paneer Tikka','GST-ADD',added);
    await expect(page.getByText(originalGstin,{exact:true})).toBeVisible();

    await settings.getByLabel('GSTIN').fill(newGstin);
    await rate.fill('5');
    await mode.selectOption('inclusive');
    await save.click();
    const includedOrder = await buy('spice-corner','Paneer Tikka','GST-IN',included);
    await expect(page.getByText(newGstin,{exact:true})).toBeVisible();

    await signIn(owner, 'bengal-kitchen');
    await expect(settings.getByLabel('GSTIN')).toHaveValue('');
    await expect(charge).not.toBeChecked();
    await buy('bengal-kitchen','Dal and Rice','GST-BK', {
      subtotal:'₹150.00', tax:'₹0.00', total:'₹150.00', label:'GST (off)',
    });

    await signIn(owner, 'spice-corner');
    await expect(charge).toBeChecked();
    await expect(mode).toHaveValue('inclusive');
    await charge.uncheck();
    await save.click();
    await expect(charge).not.toBeChecked();

    await page.goto(offOrder);
    await expectBill(page, off);
    await page.goto(addedOrder);
    await expectBill(page, added);
    await expect(page.getByText(originalGstin,{exact:true})).toBeVisible();
    await page.goto(includedOrder);
    await expectBill(page, included);
    await expect(page.getByText(newGstin,{exact:true})).toBeVisible();
  } finally {
    await owner.close();
  }
});

test('kitchen staff see live restaurant orders and guests see status and ready-time changes without reloading', async ({page, browser}) => {
  test.setTimeout(60000);
  const owner = await browser.newPage();
  const kitchen = await browser.newPage();
  const otherGuest = await browser.newPage();
  const timeout = {timeout: 12000};
  const kitchenPassword = randomBytes(16).toString('hex');
  const otherPassword = randomBytes(16).toString('hex');
  const settings = owner.getByRole('region', {name:'Kitchen settings'});
  const clock = page.locator('[data-ready-time]');
  try {
    await Promise.all([page, owner, otherGuest].map(view =>
      view.context().route('https://commons.wikimedia.org/**', route => route.abort())));
    for (const [slug, minutes, password] of [['spice-corner','35',kitchenPassword], ['bengal-kitchen','25',otherPassword]]) {
      await signIn(owner, slug);
      await settings.getByLabel('Default preparation time (minutes)').fill(minutes);
      await settings.getByLabel('New kitchen password').fill(password);
      await settings.getByRole('button', {name:'Save kitchen settings'}).click();
      await expect(settings.getByLabel('Default preparation time (minutes)')).toHaveValue(minutes);
    }

    await kitchen.goto('/kitchen');
    await expect(kitchen).toHaveURL(/\/kitchen\/login$/);
    await kitchen.getByLabel('Restaurant username').fill('spice-corner');
    await kitchen.getByLabel('Password').fill(kitchenPassword);
    await kitchen.getByRole('button', {name:'Sign in'}).click();
    await expect(kitchen.getByRole('heading', {name:'Kitchen screen'})).toBeVisible();

    const bengalFeedback = await placeOrder(otherGuest, 'bengal-kitchen', 'Dal and Rice', 'KIT-BK');
    const estimatedFrom = Date.now();
    const spiceFeedback = await placeOrder(page, 'spice-corner', 'Paneer Tikka', 'KIT-SP');
    const spiceId = spiceFeedback.split('/').at(-2);
    const bengalId = bengalFeedback.split('/').at(-2);
    await expect(page.getByText('Estimated ready time')).toBeVisible();
    const initialTime = await clock.getAttribute('datetime');
    expect(Date.parse(initialTime)).toBeGreaterThanOrEqual(estimatedFrom + 35 * 60000);
    expect(Date.parse(initialTime)).toBeLessThan(Date.now() + 35 * 60000 + 1000);

    const history = await page.context().newPage();
    await history.goto('/menu/spice-corner/history');
    const historyStatus = history.locator('[data-order-status]');
    const historyClock = history.locator('[data-ready-time]');
    await expect(historyStatus).toHaveText('Received');
    await expect(historyClock).toHaveAttribute('datetime',initialTime);

    const order = kitchen.locator(`[data-kitchen-card="${spiceId}"]`);
    await expect(order).toContainText('Table number KIT-SP',timeout);
    await expect(order.getByRole('heading',{name:/Order token/})).toBeVisible();
    await expect(order).toContainText('Paneer Tikka × 1');
    await expect(kitchen.getByText('Table number KIT-BK')).toHaveCount(0);
    await expect(kitchen.getByText('Today’s sales')).toHaveCount(0);
    await expect(kitchen.getByRole('link',{name:'Settle bill'})).toHaveCount(0);
    await expect(kitchen.getByText('Manage menu')).toHaveCount(0);

    for (const [path, options] of [
      ['/owner', {}],
      ['/owner/order', {method:'POST', form:{id:spiceId, action:'paid'}}],
      ['/owner/menu', {method:'POST', form:{id:'paneer', en:'Unauthorised edit', price:'1'}}],
    ]) {
      const denied = await kitchen.request.fetch(path, {...options, maxRedirects:0});
      expect(denied.status()).toBe(303);
      expect(denied.headers().location).toBe('/owner/login');
    }
    for (const [fields, expected] of [[{id:spiceId, action:'paid'},403],
      [{id:bengalId, action:'ready'},404], [{id:bengalId, action:'estimate', minutes:'5'},404]]) {
      const denied = await kitchen.request.post('/kitchen/order', {form:fields, maxRedirects:0});
      expect(denied.status()).toBe(expected);
    }
    const hidden = await otherGuest.request.get(`/menu/spice-corner/order/${spiceId}/status`);
    expect(hidden.status()).toBe(404);

    await order.getByRole('button', {name:'Mark preparing'}).click();
    await expect(order.locator('[data-order-status]')).toHaveText('Preparing');
    await expect(page.locator('[data-order-status]')).toHaveText('Preparing',timeout);
    await expect(historyStatus).toHaveText('Preparing',timeout);
    const adjustedFrom = Date.now();
    await order.getByLabel('Minutes until ready').fill('7');
    await order.getByRole('button', {name:'Update estimate'}).click();
    await expect(clock).not.toHaveAttribute('datetime',initialTime,timeout);
    const adjusted = await clock.getAttribute('datetime');
    expect(Date.parse(adjusted)).toBeGreaterThanOrEqual(adjustedFrom + 7 * 60000);
    expect(Date.parse(adjusted)).toBeLessThan(Date.now() + 7 * 60000 + 1000);
    await expect(historyClock).toHaveAttribute('datetime',adjusted,timeout);

    await order.getByRole('button', {name:'Mark ready'}).click();
    await expect(page.locator('[data-order-status]')).toHaveText('Ready',timeout);
    await expect(historyStatus).toHaveText('Ready',timeout);
    await expect(clock).toBeHidden();
    await expect(historyClock).toBeHidden();
    await expect(otherGuest.locator('[data-order-status]')).toHaveText('Received');

    await signIn(owner, 'spice-corner');
    const ownerOrder = owner.locator('article').filter({has:owner.getByRole('heading',{name:/ · Table KIT-SP$/})});
    await expect(ownerOrder.getByRole('link',{name:'Settle bill'})).toBeVisible();
    await expect(owner.getByText('Unauthorised edit')).toHaveCount(0);
    await ownerOrder.getByRole('button',{name:'Mark served'}).click();
    await expect(history.getByRole('button',{name:'Leave feedback'})).toBeVisible(timeout);
  } finally {
    await Promise.all([owner.close(), kitchen.close(), otherGuest.close()]);
  }
});

test('staff calls arrive live, deduplicate by table, and can be acknowledged only by that owner', async ({page, browser, request}) => {
  test.setTimeout(60000);
  const owner = await browser.newPage();
  const otherOwner = await browser.newPage();
  const secondGuest = await browser.newPage();
  const timeout = {timeout: 12000};
  const ownerAlerts = owner.getByRole('region', {name:'Staff alerts'});
  try {
    await Promise.all([page, owner, otherOwner, secondGuest].map(view =>
      view.context().route('https://commons.wikimedia.org/**', route => route.abort())));
    await signIn(owner, 'spice-corner');
    await signIn(otherOwner, 'bengal-kitchen');
    await expect(ownerAlerts.getByText('No active staff calls.')).toBeVisible();
    const dashboardLoad = await owner.evaluate(() => performance.timeOrigin);

    const firstOrder = (await placeOrder(page, 'spice-corner', 'Paneer Tikka', 'CALL-12')).replace(/\/feedback$/, '');
    const firstToken = await page.getByTestId('order-token').innerText();
    const endpoint = firstOrder + '/call-staff';
    expect((await request.post(endpoint, {headers:{Accept:'application/json'}})).status()).toBe(404);
    await page.getByRole('button', {name:'Call staff'}).click();
    await expect(page.getByText('Staff has been notified for your table.')).toBeVisible();
    await expect(page.getByRole('button', {name:'Call staff'})).toBeDisabled();

    const alert = ownerAlerts.locator('[data-staff-alert-id]');
    await expect(alert.getByRole('heading', {name:'Table CALL-12'})).toBeVisible(timeout);
    await expect(alert.getByText('Order token ' + firstToken, {exact:true})).toBeVisible();
    expect(await owner.evaluate(() => performance.timeOrigin)).toBe(dashboardLoad);
    const firstAlertId = await alert.getAttribute('data-staff-alert-id');

    const secondOrder = (await placeOrder(secondGuest, 'spice-corner', 'Jeera Rice', 'call-12')).replace(/\/feedback$/, '');
    const secondToken = await secondGuest.getByTestId('order-token').innerText();
    const duplicateResponses = await Promise.all([page.request.post(endpoint, {headers:{Accept:'application/json'}}),
      secondGuest.request.post(secondOrder + '/call-staff', {headers:{Accept:'application/json'}})]);
    expect(duplicateResponses.map(response => response.status())).toEqual([204, 204]);
    const activeList = await (await owner.request.get('/owner/staff-alerts')).text();
    expect([...activeList.matchAll(/data-staff-alert-id=/g)]).toHaveLength(1);
    expect(activeList).toContain('Order token ' + firstToken);

    const otherList = await (await otherOwner.request.get('/owner/staff-alerts')).text();
    expect(otherList).not.toContain('CALL-12');
    await expect(otherOwner.getByRole('region', {name:'Staff alerts'}).getByText('No active staff calls.')).toBeVisible();
    const denied = await otherOwner.request.post('/owner/staff-alerts/acknowledge', {
      form:{id:firstAlertId}, maxRedirects:0,
    });
    expect(denied.status()).toBe(404);
    await expect(alert).toHaveAttribute('data-staff-alert-id', firstAlertId);

    await alert.getByRole('button', {name:'Acknowledge'}).click();
    await expect(ownerAlerts.getByText('No active staff calls.')).toBeVisible();
    await expect(secondGuest.getByRole('button', {name:'Call staff'})).toBeEnabled(timeout);
    await secondGuest.getByRole('button', {name:'Call staff'}).click();
    await expect(secondGuest.getByText('Staff has been notified for your table.')).toBeVisible();
    await expect(alert.getByText('Order token ' + secondToken, {exact:true})).toBeVisible(timeout);
    await expect(alert).not.toHaveAttribute('data-staff-alert-id', firstAlertId);

    await secondGuest.goto('/menu/spice-corner');
    await secondGuest.locator('.dish').filter({has:secondGuest.getByRole('heading', {name:'Paneer Tikka',exact:true})})
      .getByRole('button', {name:'Add to cart'}).click();
    await secondGuest.getByRole('combobox', {name:'Table service'}).selectOption('counter');
    await secondGuest.getByRole('button', {name:'Place guest order'}).click();
    await expect(secondGuest.getByRole('heading', {name:'Order confirmed'})).toBeVisible();
    await expect(secondGuest.getByRole('button', {name:'Call staff'})).toHaveCount(0);
    const counterEndpoint = new URL(secondGuest.url()).pathname + '/call-staff';
    expect((await secondGuest.request.post(counterEndpoint, {headers:{Accept:'application/json'}})).status()).toBe(404);
  } finally {
    await Promise.all([owner.close(), otherOwner.close(), secondGuest.close()]);
  }
});

test('table reception settles Cash, Card, UPI and Scan QR once and keeps payments restaurant-scoped', async ({page, browser}) => {
  test.setTimeout(75000);
  const owner = await browser.newPage();
  const cashier = await browser.newPage();
  const otherOwner = await browser.newPage();
  const otherCashier = await browser.newPage();
  const password = randomBytes(16).toString('hex');
  const otherPassword = randomBytes(16).toString('hex');
  const settings = owner.getByRole('region', {name:'Payment settings'});
  const spice = 'spice-corner';

  async function orderAt(table, dish = 'Paneer Tikka') {
    return (await placeOrder(page, spice, dish, table)).replace(/\/feedback$/, '');
  }
  async function openBill(view, role, table) {
    await view.goto(`/${role}/reception`);
    const card = view.locator('article').filter({has:view.getByRole('heading', {name:'Table ' + table, exact:true})});
    await card.getByRole('link', {name:'Generate bill'}).click();
    await expect(view.getByRole('heading', {name:'Generated bill'})).toBeVisible();
    await expect(view.locator('[data-payment-status]')).toHaveText('Unpaid');
  }
  async function confirm(view, option, method, amount) {
    await view.getByRole('radio', {name:option, exact:true}).check();
    await expect(view.locator('[data-payment-status]')).toHaveText('Unpaid');
    await view.getByRole('button', {name:'Confirm payment'}).click();
    await expect(view.getByRole('heading', {name:'Payment receipt'})).toBeVisible();
    await expect(view.locator('[data-payment-status]')).toHaveText('Paid');
    await expect(view.locator('[data-payment-method]')).toHaveText(method);
    await expect(view.locator('[data-payment-amount]')).toHaveText(amount);
    await expect(view.locator('[data-payment-time]')).toHaveAttribute('datetime', /^\d{4}-\d\d-\d\dT/);
  }
  async function signInCashier(view, slug, secret) {
    await view.goto('/cashier/login');
    await view.getByLabel('Restaurant username').fill(slug);
    await view.getByLabel('Password').fill(secret);
    await view.getByRole('button', {name:'Sign in'}).click();
    await expect(view.getByRole('heading', {name:'Table reception'})).toBeVisible();
  }

  try {
    await Promise.all([page, owner, cashier, otherOwner, otherCashier].map(view =>
      view.context().route('https://commons.wikimedia.org/**', route => route.abort())));
    await signIn(owner, spice);
    await settings.getByLabel('New cashier password').fill(password);
    await settings.getByRole('button', {name:'Save payment settings'}).click();
    await signInCashier(cashier, spice, password);
    expect((await cashier.request.get('/owner/reception', {maxRedirects:0})).headers().location).toBe('/owner/login');
    await signIn(otherOwner, 'bengal-kitchen');
    await otherOwner.getByLabel('New cashier password').fill(otherPassword);
    await otherOwner.getByRole('button', {name:'Save payment settings'}).click();
    await signInCashier(otherCashier, 'bengal-kitchen', otherPassword);

    const cashOrder = await orderAt('PAY-CASH');
    await openBill(owner, 'owner', 'PAY-CASH');
    expect(await owner.getByTestId('table-bill-total').innerText()).toBe('₹220.00');
    await expect(owner.getByText('No UPI payment QR configured.')).toBeVisible();
    await expect(owner.getByRole('radio', {name:'Scan QR'})).toBeDisabled();
    for (const method of ['Cash','Card','UPI']) await expect(owner.getByRole('radio', {name:method,exact:true})).toBeEnabled();
    const ownerBill = new URL(owner.url()).pathname;
    const billSnapshot = () => owner.locator('input[name="snapshot"]').inputValue();
    const firstSnapshot = await billSnapshot();
    const withoutQr = await owner.request.post(ownerBill, {form:{method:'upi-qr', snapshot:firstSnapshot}, maxRedirects:0});
    expect(withoutQr.status()).toBe(400);

    const cashExtra = await orderAt('pay-cash', 'Jeera Rice');
    await owner.getByRole('radio', {name:'Cash',exact:true}).check();
    await owner.getByRole('button', {name:'Confirm payment'}).click();
    await expect(owner.getByRole('alert')).toContainText('The bill changed');
    await expect(owner.locator('[data-payment-status]')).toHaveText('Unpaid');
    await expect(owner.getByTestId('table-bill-total')).toHaveText('₹340.00');
    const snapshot = await billSnapshot();
    const cashierBill = ownerBill.replace('/owner/', '/cashier/');

    for (const [view, path] of [[otherOwner,ownerBill],[otherCashier,cashierBill]]) {
      expect((await view.request.get(path)).status()).toBe(404);
      expect((await view.request.post(path, {form:{method:'cash',snapshot}, maxRedirects:0})).status()).toBe(404);
      const reception = await view.request.get(path.split('/bill/')[0]);
      expect(await reception.text()).not.toContain('PAY-CASH');
    }
    await confirm(owner,'Cash','Cash','₹340.00');
    const cashTime = await owner.locator('[data-payment-time]').getAttribute('datetime');
    await Promise.all([1,2].map(() => cashier.request.post(cashierBill, {form:{method:'card',snapshot}, maxRedirects:0})
      .then(result => expect(result.status()).toBe(303))));
    await owner.reload();
    await expect(owner.locator('[data-payment-method]')).toHaveText('Cash');
    await expect(owner.locator('[data-payment-time]')).toHaveAttribute('datetime',cashTime);
    for (const receipt of [cashOrder,cashExtra]) {
      await page.goto(receipt);
      await expect(page.locator('[data-payment-status]')).toHaveText('Paid');
      await expect(page.locator('[data-payment-method]')).toHaveText('Cash');
      await expect(page.locator('[data-payment-amount]')).toHaveText('₹340.00');
      await expect(page.locator('[data-payment-time]')).toHaveAttribute('datetime',cashTime);
    }

    for (const [table, role, staff, method] of [['PAY-CARD','cashier',cashier,'Card'], ['PAY-UPI','owner',owner,'UPI']]) {
      await orderAt(table);
      await openBill(staff,role,table);
      await confirm(staff,method,method,'₹220.00');
      const receivedAt = await staff.locator('[data-payment-time]').getAttribute('datetime');
      await expect(page.locator('[data-payment-status]')).toHaveText('Paid',{timeout:12000});
      await expect(page.locator('[data-payment-method]')).toHaveText(method);
      await expect(page.locator('[data-payment-amount]')).toHaveText('₹220.00');
      await expect(page.locator('[data-payment-time]')).toHaveAttribute('datetime',receivedAt);
    }

    await owner.goto('/owner#payment-settings');
    const qr = await QR.toBuffer('upi://pay?pa=merchant%40example&pn=Test%20Restaurant');
    await settings.getByLabel('UPI payment QR').setInputFiles({name:'merchant.png',mimeType:'image/png',buffer:qr});
    await expect(settings.getByText('Payment QR ready to save.')).toBeVisible();
    await settings.getByRole('button', {name:'Save payment settings'}).click();
    await expect(settings.getByAltText('Configured UPI payment QR')).toBeVisible();
    await orderAt('PAY-QR');
    await openBill(cashier,'cashier','PAY-QR');
    await cashier.getByText('Show payment QR', {exact:true}).click();
    await expect(cashier.getByAltText('Restaurant UPI payment QR')).toBeVisible();
    const merchantImage = await cashier.request.get('/cashier/reception/payment-qr');
    expect(await merchantImage.body()).toEqual(qr);
    expect((await otherCashier.request.get('/cashier/reception/payment-qr')).status()).toBe(404);
    await expect(page.locator('[data-payment-status]')).toHaveText('Unpaid');
    await confirm(cashier,'Scan QR','UPI via QR','₹220.00');
    await expect(page.locator('[data-payment-status]')).toHaveText('Paid',{timeout:12000});
    await expect(page.locator('[data-payment-method]')).toHaveText('UPI via QR');
    await expect(page.locator('[data-payment-amount]')).toHaveText('₹220.00');
    const qrReceivedAt = await cashier.locator('[data-payment-time]').getAttribute('datetime');
    await expect(page.locator('[data-payment-time]')).toHaveAttribute('datetime',qrReceivedAt);
  } finally {
    await Promise.all([owner.close(), cashier.close(), otherOwner.close(), otherCashier.close()]);
  }
});

test('cashiers recover from connection loss before or after confirmation without collecting payment again', async ({page, browser}) => {
  test.setTimeout(60000);
  const owner = await browser.newPage();
  const cashier = await browser.newPage();
  const password = randomBytes(16).toString('hex');
  const spice = 'spice-corner';
  const guestStatus = page.locator('[data-payment-status]');
  const pendingMessage = page.getByText('If you already paid, ask staff to verify your original payment.');
  const cashierStatus = cashier.locator('[data-payment-status]');
  const showQr = cashier.getByText('Show payment QR', {exact:true});
  const qrImage = cashier.getByAltText('Restaurant UPI payment QR');

  try {
    await Promise.all([page, owner, cashier].map(view =>
      view.context().route('https://commons.wikimedia.org/**', route => route.abort())));
    await signIn(owner, spice);
    const qr = await QR.toBuffer('upi://pay?pa=merchant%40example&pn=Test%20Restaurant');
    const settings = await owner.request.post('/owner/payments', {
      form:{cashierPassword:password, upiQr:'data:image/png;base64,' + qr.toString('base64')}, maxRedirects:0,
    });
    expect(settings.status()).toBe(303);
    await cashier.goto('/cashier/login');
    await cashier.getByLabel('Restaurant username').fill(spice);
    await cashier.getByLabel('Password').fill(password);
    await cashier.getByRole('button', {name:'Sign in'}).click();
    await expect(cashier.getByRole('heading', {name:'Table reception'})).toBeVisible();

    for (const [table, forward] of [['DROP-BEFORE',false],['DROP-AFTER',true]]) {
      const receipt = (await placeOrder(page, spice, 'Paneer Tikka', table)).replace(/\/feedback$/, '');
      await expect(guestStatus).toHaveText('Unpaid');
      await expect(pendingMessage).toBeVisible();
      const guestQr = page.getByText('View UPI payment QR', {exact:true});
      await expect(guestQr).toBeVisible();
      await expect(page.getByAltText('Merchant UPI QR code')).toBeHidden();
      await cashier.goto('/cashier/reception');
      const card = cashier.locator('article').filter({has:cashier.getByRole('heading', {name:'Table ' + table, exact:true})});
      await card.getByRole('link', {name:'Generate bill'}).click();
      const billUrl = cashier.url();
      const snapshot = await cashier.locator('input[name="snapshot"]').inputValue();
      const interrupt = async route => {
        if (route.request().method() !== 'POST') return route.continue();
        if (forward) {
          const saved = await route.fetch({maxRedirects:0});
          expect(saved.status()).toBe(204);
        }
        await route.abort('connectionreset');
      };

      await cashier.getByRole('radio', {name:'Scan QR', exact:true}).check();
      await showQr.click();
      await expect(qrImage).toBeVisible();
      await cashier.route(billUrl, interrupt);
      await cashier.getByRole('button', {name:'Confirm payment'}).click();
      await expect(cashier.getByRole('alert')).toContainText('Confirmation status is unknown');
      await expect(qrImage).toBeHidden();
      await expect(cashier.getByRole('button', {name:'Confirm payment'})).toBeDisabled();
      await cashier.unroute(billUrl, interrupt);

      let savedAt;
      if (forward) {
        await expect(guestStatus).toHaveText('Paid', {timeout:12000});
        savedAt = await page.locator('[data-payment-time]').getAttribute('datetime');
        expect(savedAt).toMatch(/^\d{4}-\d\d-\d\dT/);
        await expect(pendingMessage).toBeHidden();
      } else {
        await page.goto(receipt);
        await expect(guestStatus).toHaveText('Unpaid');
        await expect(pendingMessage).toBeVisible();
        await expect(guestQr).toBeVisible();
        await expect(page.getByAltText('Merchant UPI QR code')).toBeHidden();
        await guestQr.click();
        await expect(page.getByText(/verify any payment already made before sending money/)).toBeVisible();
        await guestQr.click();
      }
      await expect(page.getByText('Pay at the restaurant', {exact:true})).toHaveCount(0);
      await expect(page.getByAltText('Merchant UPI QR code')).toBeHidden();
      await cashier.getByRole('link', {name:'Reopen bill'}).click();

      if (!forward) {
        await expect(cashierStatus).toHaveText('Unpaid');
        await expect(cashier.getByText('If the guest has paid, verify and record that original payment.')).toBeVisible();
        await expect(qrImage).toBeHidden();
        await cashier.getByRole('radio', {name:'Scan QR', exact:true}).check();
        await expect(qrImage).toBeHidden();
        await cashier.getByRole('button', {name:'Confirm payment'}).click();
      }
      await expect(cashier.getByRole('heading', {name:'Payment receipt'})).toBeVisible();
      await expect(cashierStatus).toHaveText('Paid');
      await expect(cashier.locator('[data-payment-method]')).toHaveText('UPI via QR');
      await expect(cashier.locator('[data-payment-amount]')).toHaveText('₹220.00');
      await expect(cashier.getByRole('button', {name:'Confirm payment'})).toHaveCount(0);
      const receiptTime = await cashier.locator('[data-payment-time]').getAttribute('datetime');
      if (forward) expect(receiptTime).toBe(savedAt);
      const repeat = await cashier.request.post(billUrl, {form:{method:'cash', snapshot}, maxRedirects:0});
      expect(repeat.status()).toBe(303);
      await cashier.reload();
      await expect(cashier.locator('[data-payment-method]')).toHaveText('UPI via QR');
      await expect(cashier.locator('[data-payment-time]')).toHaveAttribute('datetime',receiptTime);
      await expect(guestStatus).toHaveText('Paid', {timeout:12000});
      await expect(page.locator('[data-payment-method]')).toHaveText('UPI via QR');
      await expect(page.locator('[data-payment-amount]')).toHaveText('₹220.00');
      await expect(page.locator('[data-payment-time]')).toHaveAttribute('datetime',receiptTime);
      await expect(pendingMessage).toBeHidden();
    }
  } finally {
    await Promise.all([owner.close(), cashier.close()]);
  }
});
