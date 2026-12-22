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

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jh4sAAAAASUVORK5CYII=', 'base64');

async function signIn(page) {
  await page.goto('/owner/login');
  await page.getByLabel('Restaurant username').fill('spice-corner');
  await page.getByLabel('Password').fill(process.env.SCAN_TEST_OWNER_PASSWORD);
  await page.getByRole('button',{name:'Sign in'}).click();
  await expect(page).toHaveURL(/\/owner$/);
}

async function selectPhoto(page, editor, action, buffer) {
  const chooser = page.waitForEvent('filechooser');
  await editor.getByRole('button', {name:action}).click();
  await (await chooser).setFiles({name:'dish.png', mimeType:'image/png', buffer});
  const preview = editor.getByAltText('Dish photo preview');
  await expect(preview).toHaveAttribute('src', 'data:image/png;base64,' + buffer.toString('base64'));
  await expect(preview).toBeVisible();
}

test('owner can add a dish without a photo, then upload, replace, and remove its photo', async ({page}) => {
  await page.setViewportSize({width:390,height:850});
  await signIn(page);
  const name = 'House Salad';
  const newDish = page.locator('form').filter({has:page.getByRole('button',{name:'Add dish'})});
  await newDish.getByLabel('English name').fill(name);
  await newDish.getByLabel('Price in rupees').fill('170');
  await expect(newDish.getByRole('button',{name:'Upload photo'})).toBeVisible();
  await expect(newDish.getByLabel('Original source page')).toBeHidden();
  await newDish.getByRole('button',{name:'Add dish'}).click();

  const dishes = page.locator('form[action="/owner/menu"]');
  const editor = dishes.filter({has:page.locator(`input[name="en"][value="${name}"]`)});
  const id = await editor.locator('input[name="id"]').inputValue();
  const photoPath = '/menu/spice-corner/photo/' + id;
  const dish = page.locator('.dish').filter({has:page.getByRole('heading',{name, exact:true})});
  await page.goto('/menu/spice-corner');
  await expect(dish.getByRole('heading',{name})).toBeVisible();
  await expect(dish.locator('img')).toHaveCount(0);

  await page.goto('/owner');
  await selectPhoto(page, editor, 'Upload photo', png);
  await expect(editor.getByLabel('Confirm permission to use this web image')).toBeHidden();
  await editor.getByRole('button',{name:'Save dish'}).click();
  await expect(editor.getByAltText('Current dish photo')).toHaveAttribute('src', photoPath);
  await expect(editor.getByAltText('Current dish photo')).toBeVisible();
  expect(await (await page.request.get(photoPath)).body()).toEqual(png);

  const replacement = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 2;
    const context = canvas.getContext('2d');
    context.fillStyle = '#24633f';
    context.fillRect(0, 0, 2, 2);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  const replacementBytes = Buffer.from(replacement, 'base64');
  await selectPhoto(page, editor, 'Replace photo', replacementBytes);
  await editor.getByRole('button',{name:'Save dish'}).click();
  await expect(editor.getByAltText('Current dish photo')).toHaveAttribute('src', photoPath);
  await page.goto('/menu/spice-corner');
  await expect(dish.getByAltText(name)).toHaveAttribute('src', photoPath);
  expect(await (await page.request.get(photoPath)).body()).toEqual(replacementBytes);

  await page.goto('/owner');
  await editor.getByLabel('Remove photo').check();
  await expect(editor.locator('.photo-frame img')).toHaveCount(0);
  await editor.getByRole('button',{name:'Save dish'}).click();
  await page.goto('/menu/spice-corner');
  await expect(dish.locator('img')).toHaveCount(0);
  expect((await page.request.get(photoPath)).status()).toBe(404);
});

test('optional web-image controls retain existing and newly added photo credits', async ({page}) => {
  const webImage = 'https://example.com/paneer.png';
  const source = 'https://example.com/dish-photo';
  await page.route(webImage, route => route.fulfill({contentType:'image/png', body:png}));
  await signIn(page);
  const editor = page.locator('form').filter({has:page.locator('input[value="paneer"]')});
  await expect(editor.getByRole('button',{name:'Replace photo'})).toBeVisible();
  await expect(editor.getByLabel('Image URL',{exact:true})).toBeHidden();
  await expect(editor.getByLabel('Original source page')).toBeHidden();
  await expect(editor.getByLabel('Photo license',{exact:true})).toBeHidden();
  await expect(editor.getByRole('button',{name:'Search Google Images by dish name'})).toBeHidden();
  await editor.getByRole('button',{name:'Save dish'}).click();
  await editor.getByText('Use a web image',{exact:true}).click();
  await expect(editor.getByRole('link',{name:'Photo source & license'})).toBeVisible();
  await expect(editor.getByText('Nicolaus711')).toBeVisible();
  await expect(editor.getByRole('button',{name:'Search Google Images by dish name'})).toBeVisible();
  await editor.getByLabel('Image URL',{exact:true}).fill(webImage);
  await expect(editor.getByAltText('Dish photo preview')).toHaveAttribute('src', webImage);
  await editor.getByLabel('Original source page').fill(source);
  await editor.getByLabel('Photo creator').fill('Demo photographer');
  await editor.getByLabel('Photo license',{exact:true}).fill('CC BY 4.0');
  await editor.getByLabel('License URL').fill('https://creativecommons.org/licenses/by/4.0/');
  await editor.getByLabel('Confirm permission to use this web image').check();
  await editor.getByRole('button',{name:'Save dish'}).click();
  await editor.getByRole('button',{name:'Save dish'}).click();

  await page.goto('/menu/spice-corner');
  await page.locator('footer').getByRole('link',{name:'Photo credits'}).click();
  const paneer = page.locator('article').filter({has:page.getByRole('heading',{name:'Paneer Tikka',exact:true})});
  await expect(paneer.getByText('Demo photographer')).toBeVisible();
  await expect(paneer.getByRole('link',{name:'Original source'})).toHaveAttribute('href', source);
  await expect(paneer.getByRole('link',{name:'CC BY 4.0',exact:true})).toHaveAttribute('href','https://creativecommons.org/licenses/by/4.0/');
});
