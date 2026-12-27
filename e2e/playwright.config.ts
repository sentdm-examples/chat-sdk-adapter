import { defineConfig, devices } from '@playwright/test';
import { APP_PORT } from './support/env';

// The suite drives the offline demo (npm run demo): the console, the example FAQ bot, the adapter and the mock of Sent in one process. The customer
// is simulated, the webhooks are signed by the mock, and nothing leaves the machine. No account, no key and no phone.
//
// The demo holds one conversation for the whole server, so every project runs one test at a time. Each test starts from a reset demo.
//
// Projects:
//   chromium    Desktop Chrome.
//   phone       Chrome at 390 by 844 with touch, for the specs named *.phone.spec.ts.
//   firefox, webkit, webkit-iphone   the smoke subset (*.smoke.spec.ts) with E2E_GROUP=engines. E2E_GROUP=firefox runs the whole suite on Firefox, and
//                                    E2E_GROUP=webkit the whole suite on WebKit and the phone spec on WebKit with an iPhone 13 profile.

const slow = Number(process.env.E2E_SLOW ?? 0);
// E2E_TIMEOUT_FACTOR=3 triples every timeout, for a machine that is busy with other work.
const factor = Number(process.env.E2E_TIMEOUT_FACTOR ?? 1);
const GROUP = process.env.E2E_GROUP ?? 'all';
const ci = Boolean(process.env.CI);

export default defineConfig({
  testDir: './tests',
  outputDir: './test-results',
  timeout: 45_000 * factor,
  expect: { timeout: 10_000 * factor },
  fullyParallel: false,
  workers: 1,
  forbidOnly: ci,
  // Only the Chrome job retries, once on CI. The other engines do not: a test that fails there fails the job, so a flake cannot hide.
  retries: ci && GROUP === 'all' ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never', outputFolder: './playwright-report' }], ['json', { outputFile: './test-results/results.json' }]],
  use: {
    baseURL: `http://127.0.0.1:${APP_PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
    actionTimeout: 10_000 * factor,
    navigationTimeout: 20_000 * factor,
  },
  webServer: process.env.E2E_NO_SERVER
    ? undefined
    : {
        command: 'npx tsx scripts/demo.ts',
        cwd: '..',
        env: { PORT: String(APP_PORT), DEMO_STEP_MS: '60' },
        wait: { stdout: /Demo on http/ },
        timeout: 60_000,
        reuseExistingServer: false,
        stdout: 'pipe',
        stderr: 'pipe',
        gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
      },
  projects:
    GROUP === 'engines'
      ? [
          { name: 'firefox', use: { ...devices['Desktop Firefox'], launchOptions: { slowMo: slow } }, testMatch: /\.smoke\.spec\.ts/ },
          { name: 'webkit', use: { ...devices['Desktop Safari'], launchOptions: { slowMo: slow } }, testMatch: /\.smoke\.spec\.ts/ },
          { name: 'webkit-iphone', use: { ...devices['iPhone 13'], launchOptions: { slowMo: slow } }, testMatch: /\.smoke\.spec\.ts/ },
        ]
      : GROUP === 'firefox'
        ? // The whole suite of the Chrome job, on Firefox. The phone spec is Chrome's own device profile, so it stays with Chrome.
          [{ name: 'firefox', use: { ...devices['Desktop Firefox'], launchOptions: { slowMo: slow } }, testIgnore: [/\.phone\.spec\.ts/, /\.smoke\.spec\.ts/] }]
        : GROUP === 'webkit'
          ? // The whole suite on WebKit, and the phone spec on WebKit with an iPhone 13 profile at 390 by 844.
            [
              { name: 'webkit', use: { ...devices['Desktop Safari'], launchOptions: { slowMo: slow } }, testIgnore: [/\.phone\.spec\.ts/, /\.smoke\.spec\.ts/] },
              { name: 'webkit-iphone', use: { ...devices['iPhone 13'], viewport: { width: 390, height: 844 }, launchOptions: { slowMo: slow } }, testMatch: /\.phone\.spec\.ts/, dependencies: ['webkit'] },
            ]
          : [
              { name: 'chromium', use: { ...devices['Desktop Chrome'], launchOptions: { slowMo: slow } }, testIgnore: [/\.phone\.spec\.ts/, /\.smoke\.spec\.ts/] },
              { name: 'phone', use: { ...devices['Pixel 7'], viewport: { width: 390, height: 844 }, launchOptions: { slowMo: slow } }, testMatch: /\.phone\.spec\.ts/, dependencies: ['chromium'] },
            ],
});
