import { mkdirSync } from 'node:fs';
import { chromium, type Page } from '@playwright/test';
import { startDemo } from './support/demo-server';

// npm run demo:screenshots (tsx e2e/screenshots.ts) writes docs/screenshots/*.png from the offline demo, with its fictional data. The customer is
// simulated and the mock of Sent stands in for Sent. Every desktop image is the 1280 by 800 viewport and the phone image is the 390 by 844 viewport,
// never a full page, so the images in the README grid have one size.
const PORT = 3411;
const OUT = new URL('../docs/screenshots/', import.meta.url).pathname;

async function main() {
  mkdirSync(OUT, { recursive: true });
  const stop = await startDemo(PORT, 120);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, baseURL: `http://127.0.0.1:${PORT}` });
    const settle = () => page.request.get('/api/idle');
    const shot = (name: string) => page.screenshot({ path: `${OUT}${name}.png` });
    const text = async (words: string, channel: 'SMS' | 'WhatsApp' = 'SMS') => {
      await page.getByRole('radio', { name: channel }).check();
      await page.getByLabel('Text to send').fill(words);
      await page.getByRole('button', { name: 'Send text' }).click();
    };

    await page.goto('/');
    await page.getByTestId('empty').waitFor();

    await text('What are your hours?');
    await page.getByTestId('status').filter({ hasText: 'DELIVERED' }).first().waitFor();
    await text('SERVICES');
    await page.getByTestId('status').filter({ hasText: 'DELIVERED' }).nth(2).waitFor();
    await settle();
    await shot('conversation-sms');

    await text('hello', 'WhatsApp');
    await page.getByTestId('window').filter({ hasText: 'Open for' }).waitFor();
    await settle();

    await page.getByRole('button', { name: 'Skip 25 hours' }).click();
    await page.getByTestId('window').filter({ hasText: 'Closed at' }).waitFor();
    const threadId = (await page.getByTestId('thread-id').textContent()) ?? '';
    await page.request.post('/api/send', { data: { threadId, text: 'Your order shipped' } });
    await page.getByTestId('bot-message').nth(1).waitFor();
    await settle();
    await shot('whatsapp-template');

    await page.getByTestId('thread-tab').filter({ hasText: 'SMS' }).click();
    await page.getByRole('radio', { name: 'SMS' }).check();
    await page.getByRole('button', { name: 'Text STOP' }).click();
    await page.getByTestId('opted-out').filter({ hasText: 'Yes' }).waitFor();
    await page.request.post('/api/send', { data: { threadId: 'sent:sms:12125550142', text: 'Are you there?' } });
    await page.getByTestId('log').getByText(/BUSINESS_004/).first().waitFor();
    await settle();
    await shot('stop-refused');
    await page.getByRole('heading', { name: 'Thread state' }).evaluate((el) => (el.closest('section') ?? el).scrollIntoView({ block: 'start' }));
    await shot('thread-state');
    await phone(page);
  } finally {
    await browser.close();
    stop();
  }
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
