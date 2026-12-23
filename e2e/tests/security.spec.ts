import { expect, test } from '../support/test';

test.describe('text from a contact is only ever text', () => {
  test('markup in a message is shown as characters and runs nothing', async ({ demo }) => {
    const { page } = demo;
    let dialog = false;
    page.on('dialog', async (d) => {
      dialog = true;
      await d.dismiss();
    });
    await demo.text('<img src=x onerror=alert(1)> <script>alert(2)</script>');
    await expect(demo.customer).toContainText('<img src=x onerror=alert(1)>');
    await expect(page.locator('main img')).toHaveCount(0);
    await expect(page.locator('main script')).toHaveCount(0);
    expect(dialog).toBe(false);
  });

  test('the page sends no request to another site', async ({ demo }) => {
    const { page } = demo;
    const foreign: string[] = [];
    page.on('request', (request) => {
      if (!request.url().startsWith('http://127.0.0.1')) foreign.push(request.url());
    });
    await demo.text('hello');
    await expect(demo.bot).toHaveCount(1);
    expect(foreign).toEqual([]);
  });
});
