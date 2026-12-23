import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

// The accessibility scan every spec shares. It runs axe with the WCAG 2.0, 2.1 and 2.2 A and AA rules and the best practice rules, and it fails on any
// violation, whatever its impact. No rule is switched off.
//
// This is an automated scan of the page. It is not a session with a screen reader: VoiceOver, NVDA and JAWS were not run.
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

export async function audit(page: Page, what: string) {
  await page.waitForFunction(() => document.title.trim() !== '');
  await page.waitForFunction(() => document.getAnimations().every((animation) => animation.playState !== 'running'));
  const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  const format = (violation: (typeof results.violations)[number]) => `${violation.impact} ${violation.id}: ${violation.help} | ${violation.nodes.slice(0, 3).map((node) => node.target.join(' ')).join(' ; ')}`;
  expect(results.violations.map(format), `axe on ${what}`).toEqual([]);
}

// The scan at the two widths the suite cares about: a desktop window of 1280 pixels and a phone of 390.
export async function auditBoth(page: Page, what: string) {
  for (const [width, height] of [[1280, 800], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await audit(page, `${what} at ${width} pixels`);
  }
}
