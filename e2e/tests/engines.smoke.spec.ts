import { expect, test } from '../support/test';

// The subset that runs on Firefox, WebKit and WebKit with an iPhone 13 profile.
test.describe('smoke', () => {
  test('the page loads with its heading and the phone', async ({ demo }) => {
    await expect(demo.page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(demo.page.getByLabel('Text to send')).toBeVisible();
  });

  test('a question is answered and its reply is delivered', async ({ demo }) => {
    await demo.text('What are your hours?');
    await expect(demo.bot.first()).toContainText('open Monday to Saturday');
    await demo.delivered(1);
  });

  test('STOP marks the thread', async ({ demo }) => {
    await demo.text('hello');
    await expect(demo.bot).toHaveCount(1);
    await demo.page.getByRole('button', { name: 'Text STOP' }).click();
    await expect(demo.page.getByTestId('opted-out')).toContainText('Yes');
  });

  test('WhatsApp is its own thread', async ({ demo }) => {
    await demo.text('hello', 'WhatsApp');
    await expect(demo.page.getByTestId('channel')).toHaveText('WhatsApp');
  });

  test('markup in a text stays text', async ({ demo }) => {
    await demo.text('<b>bold?</b>');
    await expect(demo.customer).toContainText('<b>bold?</b>');
    await expect(demo.page.locator('main b')).toHaveCount(0);
  });
});
