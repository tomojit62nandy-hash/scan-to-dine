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
const mockPhoto = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jh4sAAAAASUVORK5CYII=','base64');
const recordMotion = () => {
  window.guestAnimations = [];
  window.cartFlights = [];
  document.addEventListener('animationstart',event=>window.guestAnimations.push(event.animationName));
  const animate = Element.prototype.animate;
  Element.prototype.animate = function(frames,options) {
    if (this.classList.contains('guest-cart-flight')) {
      const icon = document.querySelector('[data-cart-badge] [data-cart-target]').getBoundingClientRect();
      window.cartFlights.push({
        image:this.querySelector('img')?.src || null,
        placeholder:this.textContent,
        frames,
        landingOffset:[
          icon.left + icon.width / 2 - parseFloat(this.style.left),
          icon.top + icon.height / 2 - parseFloat(this.style.top),
        ],
      });
    }
    return animate.call(this,frames,options);
  };
};
const motionCount = (page,name) => page.evaluate(name=>window.guestAnimations.filter(value=>value===name).length,name);
const waitForMotion = (page,name) => expect.poll(()=>motionCount(page,name)).toBeGreaterThan(0);
const cartCount = page => page.locator('[data-cart-badge] [data-cart-count]');

test.use({viewport:{width:390,height:844},isMobile:true,hasTouch:true});

test('guest motion runs once for the menu, and responds to mobile cart actions and new orders', async ({page,request,motionOwnerPassword})=>{
  test.setTimeout(45000);
  await page.addInitScript(recordMotion);
  await page.route('https://commons.wikimedia.org/**',route=>route.request().url().includes('Paneer-Tikka.jpg')
    ? route.fulfill({contentType:'image/png',body:mockPhoto})
    : route.abort());
  await page.goto(menu);
  await waitForMotion(page,'guest-dish-fade');
  const dish = page.locator('.dish').filter({hasText:'Paneer Tikka'});
  await expect.poll(()=>dish.locator('img').evaluate(image=>image.naturalWidth)).toBeGreaterThan(0);
  await dish.getByRole('button',{name:'Add to cart',exact:true}).tap();
  await expect(cartCount(page)).toHaveText('1');
  const [flight] = await page.evaluate(()=>window.cartFlights);
  expect(flight.image).toBe(await dish.locator('img').getAttribute('src'));
  const [dx,dy] = flight.landingOffset;
  const translation = /translate\(([-\d.]+)px,([-\d.]+)px\)/;
  const earlyY = Number(flight.frames[1].transform.match(translation)[2]);
  expect(earlyY).toBeGreaterThan(dy * .35);
  const landing = flight.frames.at(-1).transform;
  const [,landingX,landingY] = landing.match(translation).map(Number);
  expect(landingX).toBeCloseTo(dx);
  expect(landingY).toBeCloseTo(dy);
  expect(landing).toContain('scale(.15)');
  await expect(page.locator('.guest-cart-flight')).toHaveCount(0);
  expect(await motionCount(page,'guest-cart-pulse')).toBe(0);

  const badge = page.locator('[data-cart-badge]');
  await badge.click();
  await waitForMotion(page,'guest-cart-rise');
  await expect(page.locator('#cart')).toBeInViewport();
  await expect(page.getByRole('button',{name:'Place guest order'})).toBeEnabled();

  await page.getByRole('link',{name:'বাংলা',exact:true}).click();
  await expect(page.getByRole('heading',{name:'কার্ট',exact:true})).toBeAttached();
  await expect(cartCount(page)).toHaveText('1');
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
  await expect(cartCount(page)).toHaveText('1');
  expect(await page.evaluate(()=>window.cartFlights)).toEqual([]);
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

test('rapid taps update the count before the server replies and use the existing placeholder', async ({page})=>{
  await page.addInitScript(recordMotion);
  await page.route('https://commons.wikimedia.org/**',route=>route.abort());
  let releaseFirstAdd;
  const firstAddPaused = new Promise(resolve=>{ releaseFirstAdd = resolve; });
  let adds = 0;
  await page.route(url=>url.pathname === menu,async route=>{
    if (route.request().method() === 'POST' && ++adds === 1) await firstAddPaused;
    await route.continue();
  });
  await page.goto(menu);
  const add = page.locator('.dish').filter({hasText:'Paneer Tikka'}).getByRole('button',{name:'Add to cart'});
  try {
    await add.tap();
    await expect(cartCount(page)).toHaveText('1');
    await expect(add).toBeEnabled();
    await add.tap();
    await expect(cartCount(page)).toHaveText('2');
    await expect.poll(()=>adds).toBe(1);
    const flights = await page.evaluate(()=>window.cartFlights);
    expect(flights).toHaveLength(2);
    expect(flights.map(({image,placeholder})=>({image,placeholder}))).toEqual([
      {image:null,placeholder:'ScanToDine'},{image:null,placeholder:'ScanToDine'},
    ]);
  } finally {
    releaseFirstAdd();
  }
  await expect(page.getByText(/Paneer Tikka × 2/)).toBeAttached();
  await expect(page.locator('.guest-cart-flight')).toHaveCount(0);
  await page.reload();
  await expect(cartCount(page)).toHaveText('2');
  await page.getByRole('link',{name:'Cart · 2'}).click();
  await page.getByRole('button',{name:'Remove one Paneer Tikka'}).click();
  await expect(cartCount(page)).toHaveText('1');
  await expect(page.getByText(/Paneer Tikka × 1/)).toBeVisible();
});

test('an offscreen cart icon does not animate', async ({page})=>{
  await page.addInitScript(recordMotion);
  await page.route('https://commons.wikimedia.org/**',route=>route.abort());
  await page.goto(menu);
  await page.addStyleTag({content:'[data-cart-badge]{transform:translateX(100vw)}'});
  await page.locator('.dish').filter({hasText:'Paneer Tikka'}).getByRole('button',{name:'Add to cart'}).tap();
  await expect(cartCount(page)).toHaveText('1');
  await expect(page.getByText(/Paneer Tikka × 1/)).toBeAttached();
  expect(await page.evaluate(()=>window.cartFlights)).toEqual([]);
});
