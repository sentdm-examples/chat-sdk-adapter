import { expect, test } from '../support/test';

test.describe('a conversation by text', () => {
  test('starts empty, with the simulated phone', async ({ demo }) => {
    const { page } = demo;
    await expect(page).toHaveTitle('Chat SDK adapter for Sent: console');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('A Chat SDK bot on SMS and WhatsApp');
    await expect(page.getByTestId('empty')).toHaveText('No text has arrived yet.');
    await expect(page.getByTestId('bot-chip')).toHaveText('FAQ bot');
    await expect(page.getByTestId('mode')).toHaveClass(/demo/);
  });

  test('a question is answered, and the reply goes from queued to delivered', async ({ demo }) => {
    await demo.text('What are your hours?');
    await expect(demo.customer).toHaveText(/What are your hours\?/);
    await expect(demo.bot.first()).toContainText('open Monday to Saturday, 7am to 6pm');
    await demo.delivered(1);
    await expect(demo.page.getByTestId('status').first()).toHaveAttribute('data-status', 'DELIVERED');
  });

  test('the field is empty and focused again after sending, so the next text can be typed at once', async ({ demo }) => {
    await demo.text('hours');
    await expect(demo.page.getByLabel('Text to send')).toHaveValue('');
    await expect(demo.page.getByLabel('Text to send')).toBeFocused();
  });

  test('the first text greets, and the next ones are answered without another mention', async ({ demo }) => {
    await demo.text('hello');
    await expect(demo.bot).toHaveCount(1);
    await expect(demo.bot.first()).toContainText('this is Juniper Home Services');
    await demo.delivered(1);
    await demo.text('How much is a visit?');
    await expect(demo.bot).toHaveCount(2);
    await expect(demo.bot.nth(1)).toContainText('$89');
    await demo.text('thanks');
    await expect(demo.bot.nth(2)).toContainText('You are welcome');
  });

  test('a long answer goes out as several texts, each with its own status', async ({ demo }) => {
    await demo.text('SERVICES');
    await expect(demo.bot).toHaveCount(2);
    await demo.delivered(2);
    await expect(demo.page.getByTestId('log')).toContainText('Reply sent in 2 parts');
    for (const text of await demo.bot.locator('.bubble').allTextContents()) expect(text.length).toBeLessThanOrEqual(1600);
  });

  test('the ideas fill the field, and Enter sends', async ({ demo }) => {
    const { page } = demo;
    await page.getByRole('button', { name: 'Price' }).click();
    await expect(page.getByLabel('Text to send')).toHaveValue('How much is a visit?');
    await page.getByLabel('Text to send').press('Enter');
    await expect(demo.bot.first()).toContainText('$89');
  });

  test('the same text delivered twice is shown and answered once', async ({ demo }) => {
    const { page } = demo;
    await page.getByRole('button', { name: 'Deliver the next text twice' }).click();
    await expect(page.getByRole('button', { name: 'Deliver the next text twice' })).toHaveAttribute('aria-pressed', 'true');
    await demo.text('What are your hours?');
    await expect(demo.bot).toHaveCount(1);
    await demo.delivered(1);
    await page.waitForTimeout(400);
    await expect(demo.customer).toHaveCount(1);
    await expect(demo.bot).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Deliver the next text twice' })).toHaveAttribute('aria-pressed', 'false');
  });

  test('the thread state names the thread and its channel', async ({ demo }) => {
    await demo.text('hello');
    await expect(demo.bot).toHaveCount(1);
    await expect(demo.page.getByTestId('thread-id')).toHaveText('sent:sms:12125550142');
    await expect(demo.page.getByTestId('channel')).toHaveText('SMS');
    await expect(demo.page.getByTestId('opted-out')).toHaveText('No');
    await expect(demo.page.getByTestId('window')).toHaveText('Not used on SMS');
  });

  test('start over clears the conversation', async ({ demo }) => {
    await demo.text('hello');
    await expect(demo.bot).toHaveCount(1);
    await demo.page.getByRole('button', { name: 'Start over' }).click();
    await expect(demo.page.getByTestId('empty')).toBeVisible();
    await expect(demo.customer).toHaveCount(0);
  });
});
