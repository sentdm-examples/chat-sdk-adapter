import { expect, test } from '../support/test';

test.describe('SMS and WhatsApp', () => {
  test('a WhatsApp text is its own thread, as the sender profile, with an open 24 hour window', async ({ demo }) => {
    await demo.text('What are your hours?', 'WhatsApp');
    await expect(demo.bot).toHaveCount(1);
    await expect(demo.page.getByTestId('channel')).toHaveText('WhatsApp');
    await expect(demo.page.getByTestId('account')).toHaveText(/^Sender profile 5b7e9c21$/);
    await expect(demo.page.getByTestId('thread-id')).toHaveText(/^sent:whatsapp:12125550142:[0-9a-f-]{36}$/);
    await expect(demo.page.getByTestId('window')).toHaveText(/^Open for 23 h 5\d min$|^Open for 24 h 0 min$/);
  });

  test('one person on both channels has two threads, and each shows its own messages', async ({ demo }) => {
    await demo.text('hello on sms', 'SMS');
    await expect(demo.bot).toHaveCount(1);
    await demo.text('hello on whatsapp', 'WhatsApp');
    const tabs = demo.page.getByTestId('thread-tab');
    await expect(tabs).toHaveCount(2);
    await expect(tabs.first()).toContainText('WhatsApp');
    await expect(demo.customer).toHaveText(/hello on whatsapp/);
    await tabs.nth(1).click();
    await expect(demo.customer).toHaveText(/hello on sms/);
    await expect(tabs.nth(1)).toHaveAttribute('aria-pressed', 'true');
  });

  test('after 25 hours the window is closed, and the next reply on WhatsApp is the approved template', async ({ demo }) => {
    const { page } = demo;
    await demo.text('hello', 'WhatsApp');
    await expect(demo.bot).toHaveCount(1);
    await demo.delivered(1);
    await page.getByRole('button', { name: 'Skip 25 hours' }).click();
    await expect(page.getByTestId('window')).toContainText('Closed at');
    // A reply posted by the bot now cannot be free text. The console sends it through the same adapter the bot uses.
    const threadId = await page.getByTestId('thread-id').textContent();
    const answer = await page.request.post('/api/send', { data: { threadId, text: 'Your order shipped', idempotencyKey: 'e2e-ship-1' } });
    expect((await answer.json()).ok).toBe(true);
    await expect(demo.bot).toHaveCount(2);
    await expect(demo.bot.nth(1)).toContainText('following up on your message');
    await expect(demo.bot.nth(1)).toContainText('Bot, template support_follow_up');
    await expect(page.getByTestId('log')).toContainText('The window is closed, so the template support_follow_up was sent');
  });

  test('a new WhatsApp text from the customer opens the window again', async ({ demo }) => {
    const { page } = demo;
    await demo.text('hello', 'WhatsApp');
    await expect(demo.bot).toHaveCount(1);
    await page.getByRole('button', { name: 'Skip 25 hours' }).click();
    await expect(page.getByTestId('window')).toContainText('Closed at');
    await demo.text('are you there?', 'WhatsApp');
    await expect(page.getByTestId('window')).toContainText('Open for');
  });
});
