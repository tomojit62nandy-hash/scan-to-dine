import { test, expect } from '@playwright/test';

test.describe.configure({ mode: 'default' });

test('guest table order shows a token and the correct itemized total', async ({ page }) => {
  await page.goto('/menu/spice-corner');
  const dish = page.locator('article').filter({ has: page.getByRole('heading', { name: 'Paneer Tikka' }) });
  await dish.getByRole('button', { name: 'Add to cart' }).click();
  await page.getByLabel('Table number').fill('7');
  await page.getByRole('button', { name: 'Place guest order' }).click();
  await expect(page.getByRole('heading', { name: 'Order confirmed' })).toBeVisible();
  await expect(page.getByTestId('order-token')).toHaveText('001');
  await expect(page.getByTestId('bill-total')).toHaveText('₹220.00');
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
