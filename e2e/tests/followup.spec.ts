import { auditBoth } from '../support/axe';
import { expect, test } from '../support/test';

// The follow up button of the developer tools posts a text from the business through the adapter, to the thread on screen. It is how a person at the
// console sees a closed WhatsApp window bridged by the template, and a send to an opted out contact refused, without calling the route by hand.
test.describe('Send a follow up', () => {
  test('it waits for a thread, because there is nobody to text yet', async ({ demo }) => {
    await expect(demo.page.getByRole('button', { name: 'Send a follow up' })).toBeDisabled();
    await demo.text('hello');
    await expect(demo.bot).toHaveCount(1);
    await expect(demo.page.getByRole('button', { name: 'Send a follow up' })).toBeEnabled();
  });

  test('on SMS it is a free text, answered with a status like any reply', async ({ demo }) => {
    const { page } = demo;
    await demo.text('hello');
    await expect(demo.bot).toHaveCount(1);
    await page.getByRole('button', { name: 'Send a follow up' }).click();
    await expect(demo.bot).toHaveCount(2);
    await expect(demo.bot.nth(1)).toContainText('Your visit is confirmed for tomorrow at 9:30am.');
    await demo.delivered(2);
    await expect(page.getByTestId('notice')).toBeHidden();
  });

  test('on WhatsApp with the window open it is a free text, and with the window closed it is the approved template', async ({ demo }) => {
    const { page } = demo;
    await demo.text('hello', 'WhatsApp');
    await expect(demo.bot).toHaveCount(1);
    await page.getByRole('button', { name: 'Send a follow up' }).click();
    await expect(demo.bot).toHaveCount(2);
    await expect(demo.bot.nth(1)).toContainText('Your visit is confirmed');
    await page.getByRole('button', { name: 'Skip 25 hours' }).click();
    await expect(page.getByTestId('window')).toContainText('Closed at');
    await page.getByRole('button', { name: 'Send a follow up' }).click();
    await expect(demo.bot).toHaveCount(3);
    await expect(demo.bot.nth(2)).toContainText('Bot, template support_follow_up');
    await expect(demo.bot.nth(2)).toContainText('following up on your message');
    await expect(page.getByTestId('log')).toContainText('The window is closed, so the template support_follow_up was sent');
    await demo.delivered(3);
  });

  test('after STOP the adapter refuses it, the page says so, and nothing is sent', async ({ demo }) => {
    const { page } = demo;
    await demo.text('hello');
    await expect(demo.bot).toHaveCount(1);
    await page.getByRole('button', { name: 'Text STOP' }).click();
    await expect(page.getByTestId('opted-out')).toContainText('Yes');
    await page.getByRole('button', { name: 'Send a follow up' }).click();
    await expect(page.getByTestId('notice')).toContainText('The adapter refused it');
    await expect(page.getByTestId('notice')).toContainText('opted out');
    await expect(page.getByTestId('log')).toContainText('BUSINESS_004');
    await expect(demo.bot).toHaveCount(1);
    await auditBoth(page, 'the console with a refused follow up');
    await page.getByRole('button', { name: 'Text START' }).click();
    await expect(page.getByTestId('opted-out')).toHaveText('No');
    await page.getByRole('button', { name: 'Send a follow up' }).click();
    await expect(demo.bot).toHaveCount(2);
    await expect(page.getByTestId('notice')).toBeHidden();
  });
});
