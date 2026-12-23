import { auditBoth } from '../support/axe';
import { expect, test } from '../support/test';

// The presentation view (?view=present) is the one the README screenshots and the GIF show. The developer view is the default and keeps the test controls.
test.describe('the presentation view', () => {
  test.beforeEach(async ({ page, request }) => {
    await request.post('/api/demo/reset', { data: {} });
    await page.goto('/?view=present');
    await expect(page.getByTestId('empty')).toBeVisible();
  });

  test('the header names the business with the bot chip and no mode chip, and the page does not call itself a demo', async ({ page }) => {
    await expect(page.locator('.brand .name')).toHaveText('Juniper Home Services');
    await expect(page.getByTestId('bot-chip')).toHaveText('FAQ bot');
    await expect(page.getByTestId('mode')).toBeHidden();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Customers text, the bot answers');
    const seen = await page.locator('header, main').allInnerTexts();
    expect(seen.join(' ')).not.toMatch(/mock|simulated|demo|developer/i);
    await expect(page).toHaveTitle(/^Juniper Home Services/);
  });

  test('the customer panel has the channel switch, the message box, three questions and STOP and START, and no test controls', async ({ page }) => {
    await expect(page.getByRole('heading', { name: 'Customer', exact: true })).toBeVisible();
    await expect(page.getByRole('radio', { name: 'SMS' })).toBeVisible();
    await expect(page.getByRole('radio', { name: 'WhatsApp' })).toBeVisible();
    await expect(page.getByLabel('Text to send')).toBeVisible();
    for (const name of ['Hours', 'Price', 'Services', 'Text STOP', 'Text START']) await expect(page.getByRole('button', { name })).toBeVisible();
    for (const name of ['Deliver the next text twice', 'Skip 25 hours', 'Start over']) await expect(page.getByRole('button', { name })).toBeHidden();
    await expect(page.getByText('Developer tools')).toBeHidden();
  });

  test('a question is answered with its delivery status, and the thread card shows the channel and the opt out', async ({ page }) => {
    await page.getByRole('button', { name: 'Hours' }).click();
    await page.getByRole('button', { name: 'Send text' }).click();
    await expect(page.getByTestId('bot-message').first()).toContainText('open Monday to Saturday');
    await expect(page.getByTestId('status').filter({ hasText: 'DELIVERED' })).toHaveCount(1);
    await expect(page.getByRole('heading', { name: 'Thread', exact: true })).toBeVisible();
    await expect(page.getByTestId('channel')).toHaveText('SMS');
    await expect(page.getByTestId('opted-out')).toHaveText('No');
    await expect(page.getByTestId('window')).toHaveCount(0);
    await expect(page.getByTestId('thread-id')).toHaveCount(0);
    await expect(page.getByTestId('log')).toBeHidden();
  });

  test('a WhatsApp thread shows the open window with a countdown', async ({ page }) => {
    await page.getByRole('radio', { name: 'WhatsApp' }).check();
    await page.getByLabel('Text to send').fill('hello');
    await page.getByRole('button', { name: 'Send text' }).click();
    await expect(page.getByTestId('window')).toHaveText(/^Open for \d+ h \d+ min$/);
    await expect(page.getByTestId('channel')).toHaveText('WhatsApp');
  });

  test('STOP marks the thread opted out and START turns texts back on', async ({ page }) => {
    await page.getByRole('button', { name: 'Text STOP' }).click();
    await expect(page.getByTestId('opted-out')).toHaveText('Yes');
    await page.getByRole('button', { name: 'Text START' }).click();
    await expect(page.getByTestId('opted-out')).toHaveText('No');
  });

  test('the one quiet line about the local stand in sits below the first screen, at desktop and phone size', async ({ page }) => {
    const line = page.getByText('Runs on a local stand in for Sent. Set SENT_DM_API_KEY to use your account.');
    await expect(line).toBeVisible();
    for (const [width, height] of [[1280, 800], [390, 844]] as const) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => window.scrollTo(0, 0));
      expect((await line.boundingBox())?.y ?? 0).toBeGreaterThanOrEqual(height);
    }
    await expect(page.getByRole('link', { name: 'Developer view' })).toHaveAttribute('href', '/');
  });

  test('the developer view keeps the test controls in an open Developer tools block and links to the presentation view', async ({ page }) => {
    await page.goto('/?view=dev');
    await expect(page.getByTestId('mode')).toHaveText('Demo: mock of Sent');
    await expect(page.locator('details.devtools')).toHaveAttribute('open', '');
    for (const name of ['Deliver the next text twice', 'Skip 25 hours', 'Start over']) await expect(page.getByRole('button', { name })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Presentation view' })).toHaveAttribute('href', '/?view=present');
  });

  test('axe finds nothing on a conversation after STOP, at 1280 and 390 pixels', async ({ page }) => {
    await page.getByRole('button', { name: 'Price' }).click();
    await page.getByRole('button', { name: 'Send text' }).click();
    await expect(page.getByTestId('status').filter({ hasText: 'DELIVERED' })).toHaveCount(1);
    await page.getByRole('button', { name: 'Text STOP' }).click();
    await expect(page.getByTestId('opted-out')).toHaveText('Yes');
    await auditBoth(page, 'the presentation view');
  });
});
