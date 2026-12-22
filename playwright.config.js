import { defineConfig } from '@playwright/test';
import { randomBytes } from 'node:crypto';

const port = process.env.SCAN_TEST_PORT || '3107';
const baseURL = 'http://127.0.0.1:' + port;
const ownerPassword = process.env.SCAN_TEST_OWNER_PASSWORD ??= randomBytes(16).toString('hex');

export default defineConfig({
  testDir: './tests',
  use: { baseURL, channel: process.env.SCAN_BROWSER_CHANNEL },
  webServer: {
    command: 'node server.js',
    url: baseURL,
    env: { NODE_ENV: 'test', HOST: '127.0.0.1', PORT: port, SCAN_DB: ':memory:', SCAN_ORIGIN: '', SCAN_DEMO_PASSWORD: ownerPassword },
  },
});

