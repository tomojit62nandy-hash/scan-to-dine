import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './tests',
  use: { baseURL: 'http://127.0.0.1:3107', channel: process.env.SCAN_BROWSER_CHANNEL },
  webServer: {
    command: 'node server.js',
    url: 'http://127.0.0.1:3107',
    env: { PORT: '3107', SCAN_DB: ':memory:' },
  },
});

