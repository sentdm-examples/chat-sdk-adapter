import { expect, type Page, test as base } from '@playwright/test';

// A page of the console that starts from a clean demo: a new bot, an empty mock and the clock back to now. The demo holds one conversation state for
// the whole server, so the suite runs one test at a time.
export const test = base.extend<{ demo: Demo }>({
  demo: async ({ page, request }, use) => {
    await request.post('/api/demo/reset', { data: {} });
    await page.goto('/');
    await expect(page.getByTestId('mode')).toHaveText('Demo: mock of Sent');
    await use(new Demo(page));
  },
});

export class Demo {
  constructor(readonly page: Page) {}

  // Types a text on the simulated phone and sends it.
  async text(words: string, channel: 'SMS' | 'WhatsApp' = 'SMS') {
    await this.page.getByRole('radio', { name: channel }).check();
    await this.page.getByLabel('Text to send').fill(words);
    await this.page.getByRole('button', { name: 'Send text' }).click();
  }

  get bot() {
    return this.page.getByTestId('bot-message');
  }

  get customer() {
    return this.page.getByTestId('customer-message');
  }

  // The last reply of the bot has reached the status.
  async delivered(count = 1) {
    await expect(this.page.getByTestId('status').filter({ hasText: 'DELIVERED' })).toHaveCount(count);
  }
}

export { expect };
