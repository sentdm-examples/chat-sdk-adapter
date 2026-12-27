import { expect, test } from '../support/test';

test.describe('keyboard use', () => {
  test('the skip link is first and moves to the conversation', async ({ demo, browserName }) => {
    test.skip(browserName === 'webkit', 'Safari moves Tab between form fields only, and to links only when the user turns that on in its settings.');
    const { page } = demo;
    await page.keyboard.press('Tab');
    const skip = page.getByRole('link', { name: 'Skip to the conversation' });
    await expect(skip).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('#conversation')).toBeFocused();
  });

  test('the channel is chosen with the arrow keys, and a text is sent with the keyboard alone', async ({ demo }) => {
    const { page } = demo;
    await page.getByRole('radio', { name: 'SMS' }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('radio', { name: 'WhatsApp' })).toBeChecked();
    await page.keyboard.press('Tab');
    await expect(page.getByLabel('Text to send')).toBeFocused();
    await page.keyboard.type('hello');
    await page.keyboard.press('Enter');
    await expect(demo.customer).toHaveText(/hello/);
    await expect(page.getByTestId('channel')).toHaveText('WhatsApp');
  });

  test('every control has a name', async ({ demo }) => {
    const { page } = demo;
    for (const button of await page.getByRole('button').all()) await expect(button).toHaveAccessibleName(/\S/);
    for (const field of await page.getByRole('textbox').all()) await expect(field).toHaveAccessibleName(/\S/);
  });

  test('the messages are a live log, so a screen reader hears the reply', async ({ demo }) => {
    await expect(demo.page.getByRole('log', { name: 'Messages in this thread' })).toHaveAttribute('aria-live', 'polite');
  });

  test('the focus ring is visible', async ({ demo }) => {
    const { page } = demo;
    await page.getByLabel('Text to send').focus();
    const outline = await page.getByLabel('Text to send').evaluate((node) => getComputedStyle(node).outlineStyle);
    expect(outline).not.toBe('none');
  });
});
