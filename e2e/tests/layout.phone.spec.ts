import { expect, test } from '../support/test';

test.describe('on a phone', () => {
  test('nothing scrolls sideways, and a text can be sent', async ({ demo }) => {
    const { page } = demo;
    await demo.text('SERVICES');
    await expect(demo.bot).toHaveCount(2);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    for (const button of await page.getByRole('button').all()) {
      const box = await button.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(24);
    }
  });

  test('the cards stack in one column', async ({ demo }) => {
    const boxes = await demo.page.locator('.card').evaluateAll((nodes) => nodes.filter((n) => (n as HTMLElement).offsetParent !== null).map((n) => n.getBoundingClientRect().left));
    expect(new Set(boxes.map((left) => Math.round(left))).size).toBe(1);
  });
});
