import { test, expect } from '@playwright/test';

test('customer menu switches to Bengali and Hindi', async ({ page }) => {
  await page.goto('/menu/spice-corner');
  for (const [label, language, section, dish, addToCart] of [
    ['বাংলা', 'bn', 'স্টার্টার', 'পনির টিক্কা', 'কার্টে যোগ করুন'],
    ['हिन्दी', 'hi', 'स्टार्टर्स', 'पनीर टिक्का', 'कार्ट में जोड़ें'],
  ]) {
    const languageLink = page.getByRole('navigation', { name: 'Languages' })
      .getByRole('link', { name: label, exact: true });
    await languageLink.click();
    await expect(page.locator('html')).toHaveAttribute('lang', language);
    await expect(languageLink).toHaveAttribute('aria-current', 'true');
    await expect(page.getByRole('heading', { name: section, exact: true })).toBeVisible();
    const card = page.locator('article').filter({ has: page.getByRole('heading', { name: dish, exact: true }) });
    await expect(card.getByRole('button', { name: addToCart, exact: true })).toBeVisible();
  }
});

test('restaurant layout and shopping cart work at desktop and mobile widths', async ({page}) => {
  for (const width of [1280,390]) {
    await page.setViewportSize({width,height:850});
    await page.goto('/menu/spice-corner');
    await expect(page.getByRole('heading',{name:'Spice Corner'})).toBeVisible();
    for (const name of ['Starters','Main Courses','Drinks']) {
      await expect(page.getByRole('heading',{name,exact:true})).toBeVisible();
    }
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if (width===390) {
      await page.locator('.mobile-cart').click();
      await expect(page.locator('#cart')).toBeInViewport();
    }
  }
});

test('photo attribution is available from a single menu footer link', async ({page}) => {
  await page.goto('/menu/spice-corner');
  await expect(page.getByRole('link',{name:'Photo source & license'})).toHaveCount(0);
  await expect(page.getByRole('link',{name:'Photo credits',exact:true})).toHaveCount(1);
  await page.locator('footer').getByRole('link',{name:'Photo credits'}).click();
  await expect(page.getByRole('heading',{name:'Photo credits'})).toBeVisible();
  for (const [title,creator,file] of [
    ['Restaurant cover','Biswarup Ganguly','Sanjha Chulha Restaurant Interior - 88 EM Bypass - Kolkata 20180204205656.jpg'],
    ['Paneer Tikka','Nicolaus711','Paneer-Tikka.jpg'],
    ['Jeera Rice','AnsLibFan','Jeera Rice - Indian Cumin-Flavoured Rice.jpg'],
    ['Mango Lassi','JIP','Mango lassi at restaurant Momo & More in March 2024.jpg']
  ]) {
    const credit=page.getByRole('article').filter({has:page.getByRole('heading',{name:title,exact:true})});
    await expect(credit.getByText(creator,{exact:true})).toBeVisible();
    await expect(credit.getByRole('link',{name:'Original source'}))
      .toHaveAttribute('href','https://commons.wikimedia.org/wiki/File:'+encodeURIComponent(file));
    await expect(credit.getByRole('link',{name:'CC BY-SA 4.0'}))
      .toHaveAttribute('href','https://creativecommons.org/licenses/by-sa/4.0/');
  }
  await page.goto('/menu/bengal-kitchen?lang=bn');
  await page.locator('footer').getByRole('link',{name:'ছবির স্বীকৃতি'}).click();
  await expect(page.getByRole('heading',{name:'ছবির স্বীকৃতি'})).toBeVisible();
  await expect(page.getByText('Alone mask')).toBeVisible();
  await expect(page.getByText('Nicolaus711')).toHaveCount(0);
  await page.getByRole('link',{name:'মেনুতে ফিরুন'}).click();
  await expect(page).toHaveURL(/\/menu\/bengal-kitchen\?lang=bn$/);
});

test('owner can preview, approve, and remove a dish photo', async ({page}) => {
  await page.goto('/owner/login');
  await page.getByLabel('Restaurant username').fill('spice-corner');
  await page.getByLabel('Password').fill(process.env.SCAN_TEST_OWNER_PASSWORD);
  await page.getByRole('button',{name:'Sign in'}).click();
  const editor=page.locator('form').filter({has:page.locator('input[value="paneer"]')});
  await expect(editor.getByRole('link',{name:'Photo source & license'})).toBeVisible();
  const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jh4sAAAAASUVORK5CYII=';
  await editor.getByLabel('Upload photo').setInputFiles({name:'dish.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')});
  await expect(editor.getByAltText('Dish photo preview')).toHaveAttribute('src','data:image/png;base64,'+png);
  await editor.getByText('Photo attribution',{exact:true}).click();
  await editor.getByLabel('Photo creator').fill('Demo photographer');
  await editor.getByLabel('Original source page').fill('https://example.com/dish-photo');
  await editor.getByLabel('Photo license',{exact:true}).fill('CC BY 4.0');
  await editor.getByLabel('License URL').fill('https://creativecommons.org/licenses/by/4.0/');
  await editor.getByLabel('Approve this photo', {exact:false}).check();
  await editor.getByRole('button',{name:'Save item'}).click();
  await page.goto('/menu/spice-corner');
  const dish=page.locator('.dish').filter({has:page.getByRole('heading',{name:'Paneer Tikka'})});
  const photoPath = '/menu/spice-corner/photo/paneer';
  await expect(dish.getByAltText('Paneer Tikka')).toHaveAttribute('src', photoPath);
  const uploaded = await page.request.get(photoPath);
  expect(await uploaded.body()).toEqual(Buffer.from(png,'base64'));
  await page.locator('footer').getByRole('link',{name:'Photo credits'}).click();
  await expect(page.getByText('Demo photographer')).toBeVisible();
  await expect(page.getByRole('link',{name:'CC BY 4.0',exact:true}))
    .toHaveAttribute('href','https://creativecommons.org/licenses/by/4.0/');
  await page.goto('/owner');
  await editor.getByLabel('Remove current photo').check();
  await editor.getByRole('button',{name:'Save item'}).click();
  await page.goto('/menu/spice-corner');
  await expect(dish.locator('img')).toHaveCount(0);
  expect((await page.request.get(photoPath)).status()).toBe(404);
  await page.locator('footer').getByRole('link',{name:'Photo credits'}).click();
  await expect(page.getByRole('heading',{name:'Paneer Tikka'})).toHaveCount(0);
});
