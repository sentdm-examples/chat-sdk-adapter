import { mkdirSync } from 'node:fs';
import { chromium, type Page } from '@playwright/test';
import { startDemo } from './support/demo-server';

// npm run demo:screenshots (tsx e2e/screenshots.ts) writes docs/screenshots/*.png from the presentation view of the console (?view=present), with its
// fictional data. The customer is a person on the page and the mock of Sent stands in for Sent. Every desktop image is the 1280 by 800 viewport and the
// phone image is the 390 by 844 viewport, never a full page, so the images in the README grid have one size.
const PORT = 3411;
const OUT = new URL('../docs/screenshots/', import.meta.url).pathname;

async function main() {
  mkdirSync(OUT, { recursive: true });
  const stop = await startDemo(PORT, 120);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, baseURL: `http://127.0.0.1:${PORT}` });
    const settle = () => page.request.get('/api/idle');
    const shot = async (name: string) => {
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await page.screenshot({ path: `${OUT}${name}.png` });
    };
    const delivered = (count: number) => page.getByTestId('status').filter({ hasText: 'DELIVERED' }).nth(count - 1).waitFor();
    const text = async (words: string, channel: 'SMS' | 'WhatsApp' = 'SMS') => {
      await page.getByRole('radio', { name: channel }).check();
      await page.getByLabel('Text to send').fill(words);
      await page.getByRole('button', { name: 'Send text' }).click();
    };

    await page.goto('/?view=present');
    await page.getByTestId('empty').waitFor();

    await text('What are your hours?');
    await delivered(1);
    await text('How much is a visit?');
    await delivered(2);
    await settle();
    await shot('conversation-sms');

    await text('hello', 'WhatsApp');
    await page.getByTestId('window').filter({ hasText: 'Open for' }).waitFor();
    await delivered(1);
    await settle();
    await shot('whatsapp-open');

    // 25 hours later the window is closed, so the adapter sends the approved template.
    await page.request.post('/api/demo/clock', { data: { advanceMs: 25 * 3600 * 1000 } });
    await page.getByTestId('window').filter({ hasText: 'Closed at' }).waitFor();
    const threadId = (await page.getByTestId('thread-id').textContent().catch(() => null)) ?? (await currentThread(page));
    await page.request.post('/api/send', { data: { threadId, text: 'Your visit is tomorrow at 9:30am' } });
    await page.getByTestId('bot-message').nth(1).waitFor();
    await delivered(2);
    await settle();
    await shot('whatsapp-template');

    // A fresh thread for the booking and the STOP, so both fit in one image.
    await page.request.post('/api/demo/reset', { data: {} });
    await page.getByTestId('empty').waitFor();
    await text('Can I book a visit?');
    await delivered(1);
    await page.getByRole('button', { name: 'Text STOP' }).click();
    await page.getByTestId('opted-out').filter({ hasText: 'Yes' }).waitFor();
    await settle();
    await shot('opted-out');
    await phone(page);
  } finally {
    await browser.close();
    stop();
  }
}

// The presentation view does not show the thread id, so it is read from the state the page polls.
async function currentThread(page: Page): Promise<string> {
  const data = (await (await page.request.get('/api/state')).json()) as { threads: { threadId: string; channel: string }[] };
  const thread = data.threads.find((t) => t.channel === 'whatsapp');
  if (!thread) throw new Error('No WhatsApp thread.');
  return thread.threadId;
}

async function phone(page: Page) {
  await page.setViewportSize({ width: 390, height: 844 });
  // The conversation is the telling part of the page, so the card is scrolled to the top of the 390 by 844 viewport.
  await page.getByRole('heading', { name: 'Conversation' }).evaluate((el) => {
    const card = el.closest('section') ?? el;
    for (const box of card.querySelectorAll<HTMLElement>('*')) if (box.scrollHeight > box.clientHeight + 8 && getComputedStyle(box).overflowY !== 'visible') box.scrollTop = box.scrollHeight;
    const top = card.getBoundingClientRect().top + window.scrollY - 12;
    window.scrollTo(0, top);
  });
  await page.screenshot({ path: `${OUT}phone.png` });
}

await main();
