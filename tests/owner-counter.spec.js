import { expect, test } from '@playwright/test';
import { request } from 'playwright';
import { makePassword, startReleaseServer } from './fixtures/local-release-server.js';

test('one Owner session runs the counter and settles a Received order independently of service status', async ({browser}) => {
  test.setTimeout(45000);
  const ownerPassword = makePassword();
  const app = await startReleaseServer(':memory:', ownerPassword);
  const context = await browser.newContext({viewport:{width:1280,height:900}});
  try {
    await context.route('https://commons.wikimedia.org/**', route => route.abort());
    const owner = await context.newPage();
    await owner.goto(app.url + '/owner/login');
    await owner.getByLabel('Restaurant username').fill('spice-corner');
    await owner.getByLabel('Password').fill(ownerPassword);
    await owner.getByRole('button',{name:'Sign in'}).click();
    await expect(owner.getByRole('heading',{name:'Owner counter'})).toBeVisible();
    const ownerNav = owner.getByRole('navigation',{name:'Owner dashboard'});
    const verification = owner.getByRole('region',{name:'Dine-in verification'});
    await verification.getByLabel('Table number').fill('QA-COUNTER');
    await verification.getByRole('button',{name:'Activate table code'}).click();
    await expect(verification.getByTestId('table-code')).toHaveText(/^[0-9A-F]{5}-[0-9A-F]{5}$/);
    await expect(owner).toHaveURL(app.url + '/owner');

    const [guest] = await Promise.all([context.waitForEvent('page'),ownerNav.getByRole('link',{name:'Guest preview'}).click()]);
    await expect(guest.getByRole('heading',{name:'Spice Corner'})).toBeVisible();
    await guest.goto(app.url + '/menu/spice-corner?table=QA-COUNTER');
    const paneer = guest.getByRole('article').filter({has:guest.getByRole('heading',{name:'Paneer Tikka'})});
    await paneer.getByRole('button',{name:'Add to cart'}).click();
    await paneer.getByRole('button',{name:'Add to cart'}).click();
    await guest.getByLabel('Dine-in verification code').fill(await verification.getByTestId('table-code').innerText());
    await guest.getByRole('button',{name:'Place guest order'}).click();
    const token = await guest.getByTestId('order-token').innerText();
    const overview = owner.locator('[data-owner-overview]');
    const order = overview.getByRole('article').filter({hasText:'Token ' + token + ' · Table QA-COUNTER'});
    await expect(order).toContainText('Paneer Tikka × 2',{timeout:12000});
    await expect(order.locator('.counter-order-state')).toHaveText('ServiceReceivedPaymentUnpaid');
    await expect(overview.locator('.amount')).toHaveText('₹0.00');
    await guest.getByRole('button',{name:'Request bill'}).click();
    await expect(owner.locator('[data-staff-alerts]')).toContainText('Request bill',{timeout:12000});
    await order.getByRole('link',{name:'Settle bill'}).click();
    await expect(owner).toHaveURL(/\/owner\?bill=[a-f0-9]+#counter-bill$/);
    const bill = owner.getByRole('region',{name:'Counter bill'});
    await expect(bill.getByTestId('table-bill-total')).toHaveText('₹440.00');
    await bill.getByRole('radio',{name:'Cash',exact:true}).check();
    await bill.getByRole('button',{name:'Confirm payment'}).click();
    await expect(bill.getByRole('heading',{name:'Payment receipt'})).toBeVisible();
    await expect(bill.locator('[data-payment-method]')).toHaveText('Cash');
    await expect(overview.locator('.amount')).toHaveText('₹440.00');
    await expect(order.locator('.counter-order-state')).toHaveText('ServiceReceivedPaymentPaid');
    await expect(guest.locator('[data-payment-status]')).toHaveText('Paid',{timeout:12000});
    await expect(guest.locator('[data-order-status]')).toHaveText('Received');
    await expect(guest.getByRole('button',{name:'Request bill'})).toBeHidden();
    await bill.getByRole('link',{name:'Close bill'}).click();
    await order.getByRole('button',{name:'Mark served'}).click();
    await expect(order.locator('.counter-order-state')).toHaveText('ServiceServedPaymentPaid');
    await expect(overview.locator('.amount')).toHaveText('₹440.00');
    await ownerNav.getByRole('link',{name:'Manage menu'}).click();
    await expect(owner.getByRole('heading',{name:'Manage menu',exact:true})).toBeInViewport();
    await ownerNav.getByRole('link',{name:'Restaurant settings and staff access'}).click();
    await expect(owner.getByRole('heading',{name:'Restaurant settings and staff access',exact:true})).toBeInViewport();
    expect(context.pages()).toEqual([owner,guest]);
  } finally {
    await context.close();
    await app.stop();
  }
});

test('Kitchen and Cashier have restaurant-scoped routes and cannot perform Owner actions', async () => {
  const ownerPassword = makePassword();
  const kitchenPassword = makePassword();
  const cashierPassword = makePassword();
  const app = await startReleaseServer(':memory:', ownerPassword);
  const contexts = [];
  async function signIn(role, restaurant, password) {
    const client = await request.newContext({baseURL:app.url});
    contexts.push(client);
    const response = await client.post('/' + role + '/login', {
      form:{username:restaurant,password},maxRedirects:0,
    });
    expect(response.status()).toBe(303);
    return client;
  }
  const post = (client, path, form) => client.post(path,{form,maxRedirects:0});
  try {
    const owner = await signIn('owner','spice-corner',ownerPassword);
    const other = await signIn('owner','bengal-kitchen',ownerPassword);
    expect((await post(owner,'/owner/kitchen',{minutes:'20',kitchenPassword})).status()).toBe(303);
    expect((await post(owner,'/owner/payments',{cashierPassword})).status()).toBe(303);
    const kitchen = await signIn('kitchen','spice-corner',kitchenPassword);
    const cashier = await signIn('cashier','spice-corner',cashierPassword);
    const guest = await request.newContext({baseURL:app.url});
    contexts.push(guest);
    const otherTable = '/menu/bengal-kitchen?table=QA-SCOPE';
    const codePage = await post(other,'/owner/reception/table-code',{table:'QA-SCOPE'});
    const code = /data-testid="table-code">([^<]+)/.exec(await codePage.text())[1];
    await post(guest,otherTable,{action:'add',item:'dal'});
    const placed = await post(guest,otherTable,{action:'checkout',tableCode:code});
    expect(placed.status()).toBe(303);
    const orderId = new URL(placed.headers().location,app.url).pathname.split('/').at(-1);
    const cashierBill = '/cashier/reception/bill/' + orderId;
    expect((await cashier.get(cashierBill)).status()).toBe(404);
    expect((await post(cashier,cashierBill,{method:'cash',snapshot:orderId})).status()).toBe(404);
    expect((await post(kitchen,'/kitchen/order',{action:'ready',id:orderId})).status()).toBe(404);
    expect(await (await kitchen.get('/kitchen/orders')).text()).not.toContain(orderId);

    for (const staff of [kitchen,cashier]) {
      expect((await staff.get('/owner/overview')).status()).toBe(401);
      for (const path of ['/owner/menu','/owner/description','/owner/kitchen','/owner/payments','/owner/staff-access']) {
        const denied = await post(staff,path,{slug:'bengal-kitchen',role:'cashier'});
        expect(denied.status()).toBe(303);
        expect(denied.headers().location).toBe('/owner/login');
      }
    }
    expect((await post(kitchen,'/cashier/reception/table-code',{table:'QA-SCOPE'})).headers().location).toBe('/cashier/login');
    expect((await post(kitchen,cashierBill,{method:'cash',snapshot:orderId})).headers().location).toBe('/cashier/login');
    expect((await post(cashier,'/kitchen/order',{action:'ready',id:orderId})).status()).toBe(401);
    expect((await post(cashier,'/cashier/reception/table-code',{table:'QA-SCOPE',slug:'bengal-kitchen'})).status()).toBe(200);
    expect(await (await other.get('/owner?bill=' + orderId)).text()).toContain('Dal and Rice × 1');
    expect((await owner.get('/owner?bill=' + orderId)).status()).toBe(404);
    expect((await post(owner,'/owner/order',{action:'served',id:orderId})).status()).toBe(404);

    expect((await post(owner,'/owner/staff-access',{role:'kitchen'})).status()).toBe(303);
    expect((await post(owner,'/owner/staff-access',{role:'cashier'})).status()).toBe(303);
    expect((await kitchen.get('/kitchen/orders')).status()).toBe(401);
    expect((await cashier.get('/cashier/reception',{maxRedirects:0})).headers().location).toBe('/cashier/login');
    expect((await post(kitchen,'/kitchen/login',{username:'spice-corner',password:kitchenPassword})).status()).toBe(401);
    expect((await post(cashier,'/cashier/login',{username:'spice-corner',password:cashierPassword})).status()).toBe(401);
  } finally {
    await Promise.all(contexts.map(client => client.dispose()));
    await app.stop();
  }
});
