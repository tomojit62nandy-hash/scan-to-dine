import { expect, test as baseTest } from '@playwright/test';
import { makePassword, startReleaseServer } from './fixtures/local-release-server.js';

const test = baseTest.extend({
  motionOwnerPassword: async ({},use)=>{await use(makePassword());},
  baseURL: async ({motionOwnerPassword},use)=>{
    const preview = await startReleaseServer(':memory:',motionOwnerPassword);
    try {
      await use(preview.url);
    } finally {
      await preview.stop();
    }
  },
});

const menu = '/menu/spice-corner';
const recordMotion = () => {
  window.guestAnimations = [];
  document.addEventListener('animationstart',event=>window.guestAnimations.push(event.animationName));
};
const motionCount = (page,name) => page.evaluate(name=>window.guestAnimations.filter(value=>value===name).length,name);
const waitForMotion = (page,name) => expect.poll(()=>motionCount(page,name)).toBeGreaterThan(0);

test.use({viewport:{width:390,height:844},isMobile:true,hasTouch:true});

test('guest motion runs once for the menu, and responds to mobile cart actions and new orders', async ({page,request,motionOwnerPassword})=>{
  test.setTimeout(45000);
  await page.addInitScript(recordMotion);
  await page.route('https://commons.wikimedia.org/**',route=>route.abort());
  await page.goto(menu);
  await waitForMotion(page,'guest-dish-fade');
  const dish = page.locator('.dish').filter({hasText:'Paneer Tikka'});
  await dish.getByRole('button',{name:'Add to cart',exact:true}).click();
  const badge = page.locator('[data-cart-badge]');
  await expect(badge.locator('[data-cart-count]')).toHaveText('1');
  await waitForMotion(page,'guest-cart-pulse');
  expect(await motionCount(page,'guest-dish-fade')).toBe(0);
  await badge.click();
  await waitForMotion(page,'guest-cart-rise');
  await expect(page.locator('#cart')).toBeInViewport();
  await expect(page.getByRole('button',{name:'Place guest order'})).toBeEnabled();

  await page.getByRole('link',{name:'বাংলা',exact:true}).click();
  await expect(page.getByRole('heading',{name:'কার্ট',exact:true})).toBeAttached();
  await expect(page.locator('[data-cart-count]')).toHaveText('1');
  expect(await motionCount(page,'guest-dish-fade')).toBe(0);
  expect(await motionCount(page,'guest-cart-pulse')).toBe(0);
  await page.getByRole('link',{name:'English',exact:true}).click();
  await page.locator('select[name="service"]').selectOption('counter');
  await page.getByRole('button',{name:'Place guest order'}).click();
  await expect(page.getByRole('heading',{name:'Order confirmed',exact:true})).toBeVisible();
  await waitForMotion(page,'guest-confirmation-pop');
  expect(new URL(page.url()).searchParams.has('placed')).toBe(false);
  const orderId = new URL(page.url()).pathname.split('/').at(-1);

  await request.post('/owner/login',{
    form:{username:'spice-corner',password:motionOwnerPassword},
  });
  await request.post('/owner/order',{form:{id:orderId,action:'preparing'}});
  await expect(page.locator('[data-order-status]')).toHaveText('Preparing');
  expect(await motionCount(page,'guest-confirmation-pop')).toBe(1);

  await page.reload();
  await expect(page.getByRole('heading',{name:'Order confirmed',exact:true})).toBeVisible();
  expect(await motionCount(page,'guest-confirmation-pop')).toBe(0);
});

test('reduced motion preserves mobile checkout and staff pages load no guest motion script', async ({page,motionOwnerPassword})=>{
  test.setTimeout(45000);
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.addInitScript(recordMotion);
  await page.route('https://commons.wikimedia.org/**',route=>route.abort());
  await page.goto(menu);
  await expect(page.locator('[data-guest-menu]')).toHaveClass(/guest-menu-enter/);
  await page.locator('.dish').filter({hasText:'Paneer Tikka'}).getByRole('button',{name:'Add to cart'}).click();
  await expect(page.locator('[data-cart-count]')).toHaveText('1');
  await page.locator('[data-cart-badge]').click();
  await expect(page.locator('#cart')).toBeInViewport();
  expect(await page.evaluate(()=>window.guestAnimations)).toEqual([]);
  await page.locator('select[name="service"]').selectOption('counter');
  await page.getByRole('button',{name:'Place guest order'}).click();
  await expect(page.getByRole('heading',{name:'Order confirmed',exact:true})).toBeVisible();
  await expect(page.locator('.guest-confirmation-check')).toBeVisible();
  expect(await page.evaluate(()=>window.guestAnimations)).toEqual([]);

  for (const role of ['owner','kitchen','cashier']) {
    await page.goto('/' + role + '/login');
    await expect(page.locator('script[src="/guest-motion.js"]')).toHaveCount(0);
    await expect(page.locator('[data-guest-menu], .guest-confirmation-check')).toHaveCount(0);
  }
  await page.goto('/owner/login');
  await page.getByLabel('Restaurant username').fill('spice-corner');
  await page.getByLabel('Password',{exact:true}).fill(motionOwnerPassword);
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Owner counter'})).toBeVisible();
  await expect(page.locator('script[src="/guest-motion.js"]')).toHaveCount(0);
});
