import { expect } from '@playwright/test';
import { request } from 'playwright';

export async function activateTableCode(client, table, {base = '', role = 'owner', headers = {}} = {}) {
  const response = await client.post(base + '/' + role + '/reception/table-code', {
    form:{table}, headers, maxRedirects:0,
  });
  expect(response.status()).toBe(200);
  const code = /data-testid="table-code">([0-9A-F]{5}-[0-9A-F]{5})<\/strong>/.exec(await response.text())?.[1];
  expect(code).toBeDefined();
  return code;
}

export async function fillTableCode(guest, restaurant, table) {
  const staff = await request.newContext({baseURL:new URL(guest.url()).origin});
  try {
    const login = await staff.post('/owner/login', {
      form:{username:restaurant, password:process.env.SCAN_TEST_OWNER_PASSWORD}, maxRedirects:0,
    });
    expect(login.status()).toBe(303);
    await guest.getByLabel('Dine-in verification code').fill(await activateTableCode(staff, table));
  } finally {
    await staff.dispose();
  }
}
