import { expect, test } from '@playwright/test';

async function signIn(page, slug) {
  await page.goto('/owner/login');
  await page.getByLabel('Restaurant username').fill(slug);
  await page.getByLabel('Password').fill(process.env.SCAN_TEST_OWNER_PASSWORD);
  await page.getByRole('button', {name: 'Sign in'}).click();
  await expect(page).toHaveURL(/\/owner$/);
}

test('restaurant descriptions are optional and each owner edits only their own menu', async ({page}) => {
  const spiceMenu = '/menu/spice-corner';
  const bengalMenu = '/menu/bengal-kitchen';
  const description = page.getByRole('textbox', {name: 'About the restaurant'});
  const about = page.locator('.hero h1 + .restaurant-description');
  const spiceText = 'A family kitchen with fresh naan & tandoori dishes.';
  const bengalText = 'Traditional Bengali dishes from a family kitchen.';

  const denied = await page.request.post('/owner/description', {
    form: {description: 'Unauthenticated change'}, maxRedirects: 0,
  });
  expect(denied.headers().location).toBe('/owner/login');

  await signIn(page, 'spice-corner');
  await expect(description).toHaveValue('');
  await description.fill(spiceText);
  await page.getByRole('button', {name: 'Save description'}).click();
  await expect(description).toHaveValue(spiceText);
  await page.getByRole('link', {name: 'Customer menu'}).click();
  await expect(page).toHaveURL(/\/menu\/spice-corner$/);
  await expect(about).toBeVisible();
  await expect(about).toHaveText(spiceText);

  await page.goto(bengalMenu);
  await expect(about).toHaveCount(0);
  await signIn(page, 'bengal-kitchen');
  await expect(description).toHaveValue('');
  await description.fill(bengalText);
  await page.getByRole('button', {name: 'Save description'}).click();
  await page.getByRole('link', {name: 'Customer menu'}).click();
  await expect(page).toHaveURL(/\/menu\/bengal-kitchen$/);
  await expect(about).toHaveText(bengalText);

  await signIn(page, 'spice-corner');
  await expect(description).toHaveValue(spiceText);
  await description.fill(' \n ');
  await page.getByRole('button', {name: 'Save description'}).click();
  await expect(description).toHaveValue('');
  await page.goto(spiceMenu);
  await expect(about).toHaveCount(0);
  await page.goto(bengalMenu);
  await expect(about).toHaveText(bengalText);
});

test('owners save their own location and directions only appear for a Google Maps link', async ({page}) => {
  const spiceMenu = '/menu/spice-corner';
  const bengalMenu = '/menu/bengal-kitchen';
  const address = page.getByLabel('Full address');
  const landmark = page.getByLabel('Landmark (optional)');
  const maps = page.getByLabel('Google Maps link (optional)');
  const save = page.getByRole('button', {name: 'Save location'});
  const location = page.getByRole('region', {name: 'Restaurant location'});
  const directions = location.getByRole('link', {name: 'Get directions'});
  const spiceAddress = '12 Example Road, Kolkata\nWest Bengal 700001';
  const bengalAddress = '24 Sample Lane, Kolkata';
  const googleMaps = 'https://www.google.com/maps/dir/?api=1&destination=12+Example+Road+Kolkata';

  await signIn(page, 'spice-corner');
  await page.getByLabel('About the restaurant').fill('A family kitchen.');
  await page.getByRole('button', {name: 'Save description'}).click();
  await address.fill(spiceAddress);
  await landmark.fill('Opposite Central Market');
  await maps.fill('https://www.google.com.example.test/maps/place/restaurant');
  await save.click();
  await expect(page.getByRole('alert')).toContainText('Enter a Google Maps HTTPS link');
  await expect(address).toHaveValue(spiceAddress);
  await expect(landmark).toHaveValue('Opposite Central Market');
  await maps.clear();
  await save.click();
  await expect(address).toHaveValue(spiceAddress);

  await page.goto(spiceMenu);
  await expect(location).toBeVisible();
  await expect(page.locator('.restaurant-description + .restaurant-location')).toBeVisible();
  await expect(location.locator('address')).toHaveText(spiceAddress);
  await expect(location.getByText('Opposite Central Market')).toBeVisible();
  await expect(directions).toHaveCount(0);

  await page.goto('/owner');
  await maps.fill(googleMaps);
  await save.click();
  await expect(maps).toHaveValue(googleMaps);
  await page.goto(spiceMenu);
  await expect(directions).toHaveAttribute('href', googleMaps);

  await page.goto(bengalMenu);
  await expect(location).toHaveCount(0);
  await signIn(page, 'bengal-kitchen');
  await expect(address).toHaveValue('');
  await expect(maps).toHaveValue('');
  await address.fill(bengalAddress);
  await save.click();
  await page.goto(bengalMenu);
  await expect(location.locator('address')).toHaveText(bengalAddress);
  await expect(directions).toHaveCount(0);

  await signIn(page, 'spice-corner');
  await expect(address).toHaveValue(spiceAddress);
  await expect(maps).toHaveValue(googleMaps);
  await address.clear();
  await landmark.clear();
  await maps.clear();
  await save.click();
  await page.goto(spiceMenu);
  await expect(location).toHaveCount(0);
  await page.goto(bengalMenu);
  await expect(location.locator('address')).toHaveText(bengalAddress);
});
