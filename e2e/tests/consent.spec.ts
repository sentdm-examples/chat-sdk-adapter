import { expect, test } from '../support/test';

test.describe('STOP and START', () => {
  test('STOP marks the thread, the bot says nothing, and a send is refused with the code of Sent', async ({ demo }) => {
    const { page } = demo;
    await demo.text('hello');
    await expect(demo.bot).toHaveCount(1);
    await page.getByRole('button', { name: 'Text STOP' }).click();
    await expect(page.getByTestId('opted-out')).toContainText('Yes, since');
    await expect(demo.customer.last()).toHaveText(/STOP/);
    await expect(page.getByTestId('log')).toContainText('Opted out');
    await page.waitForTimeout(300);
    await expect(demo.bot).toHaveCount(1);
    const threadId = await page.getByTestId('thread-id').textContent();
    const refused = await (await page.request.post('/api/send', { data: { threadId, text: 'Are you there?' } })).json();
    expect(refused.ok).toBe(false);
    expect(refused.code).toBe('BUSINESS_004');
    await expect(page.getByTestId('log')).toContainText('SentOptedOutError: BUSINESS_004');
    await expect(demo.bot).toHaveCount(1);
  });

  test('START opens the thread again, and the bot answers the next text', async ({ demo }) => {
    const { page } = demo;
    await demo.text('hello');
    await expect(demo.bot).toHaveCount(1);
    await page.getByRole('button', { name: 'Text STOP' }).click();
    await expect(page.getByTestId('opted-out')).toContainText('Yes');
    await page.getByRole('button', { name: 'Text START' }).click();
    await expect(page.getByTestId('opted-out')).toHaveText('No');
    await demo.text('What are your hours?');
    await expect(demo.bot).toHaveCount(2);
  });

  test('Sent answers the keyword with its own text, and the console lists both keyword texts as the customer\u2019s', async ({ demo }) => {
    const { page } = demo;
    await demo.text('hello');
    await expect(demo.bot).toHaveCount(1);
    await page.getByRole('button', { name: 'Text STOP' }).click();
    await page.getByRole('button', { name: 'Text START' }).click();
    await expect(page.getByTestId('opted-out')).toHaveText('No');
    await expect(demo.customer).toHaveCount(3);
  });
});
