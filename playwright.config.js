import { defineConfig } from '@playwright/test';

// Only the test process: its localhost readiness probe must not be routed through HTTP_PROXY.
process.env.NO_PROXY = [process.env.NO_PROXY, '127.0.0.1', 'localhost'].filter(Boolean).join(',');

export default defineConfig({
  testDir: './tests/browser',
  timeout: 60000,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:5173',
    channel: process.env.PLAYWRIGHT_CHANNEL || 'chrome',
    viewport: { width: 1440, height: 1000 },
    launchOptions: { args: process.env.PLAYWRIGHT_SOFTWARE_RENDERING === '1'
      ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [] },
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'npm run dev -- --port 5173 --strictPort',
    url: 'http://127.0.0.1:5173',
    reuseExistingServer: true,
  },
});
