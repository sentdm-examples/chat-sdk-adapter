import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Page } from '@playwright/test';
import { startDemo } from './support/demo-server';

// npm run demo:gif records docs/demo.gif: a walk through the presentation view of the offline demo, in Chromium (about 25 seconds). Nothing leaves the
// machine and no secret is used: the console runs against the mock of Sent and the people are fictional. A caption at the bottom says what the viewer is looking at.
// The captions are added to the page for the recording only. The page behaves as it does in a normal run.
//
// It needs ffmpeg. The video is turned into a GIF with the palette method (palettegen, then paletteuse), 800 pixels wide, and the file is kept under 3 MB.
const PORT = 3412;
const OUTPUT = new URL('../docs/demo.gif', import.meta.url).pathname;
const MAX_BYTES = 3 * 1024 * 1024;
const PACE = Number(process.env.DEMO_PACE ?? 1);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms * PACE));

async function caption(page: Page, text: string) {
  await page.evaluate((words) => {
    let bar = document.getElementById('demo-caption');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'demo-caption';
      bar.setAttribute('aria-hidden', 'true');
      bar.style.cssText = 'position:fixed;left:0;right:0;bottom:0;padding:14px 20px;background:#130f0c;color:#fdfcfc;font:600 18px/1.35 Inter,system-ui,sans-serif;z-index:99999;min-height:62px';
      document.body.append(bar);
    }
    bar.textContent = words;
  }, text);
}

async function walk(page: Page) {
  const type = async (words: string) => {
    await page.getByLabel('Text to send').click();
    await page.getByLabel('Text to send').pressSequentially(words, { delay: 55 });
    await pause(300);
    await page.getByRole('button', { name: 'Send text' }).click();
  };
  const delivered = (count: number) => page.getByTestId('status').filter({ hasText: 'DELIVERED' }).nth(count - 1).waitFor();

  await page.goto('/?view=present');
  await caption(page, 'A customer texts Juniper Home Services, and a Chat SDK bot answers.');
  await pause(1800);

  await caption(page, 'The customer asks for the hours. Sent hands the text to the adapter.');
  await type('What are your hours?');
  await page.getByTestId('bot-message').first().waitFor();
  await caption(page, 'The bot answers, and each reply shows its delivery status.');
  await delivered(1);
  await pause(2000);

  await caption(page, 'Next, the price.');
  await page.getByRole('button', { name: 'Price' }).click();
  await pause(500);
  await page.getByRole('button', { name: 'Send text' }).click();
  await delivered(2);
  await pause(2000);

  await caption(page, 'The customer texts STOP. The thread is marked opted out.');
  await page.getByRole('button', { name: 'Text STOP' }).click();
  await page.getByTestId('opted-out').filter({ hasText: 'Yes' }).waitFor();
  await pause(3000);

  await caption(page, 'START turns texts back on.');
  await page.getByRole('button', { name: 'Text START' }).click();
  await page.getByTestId('opted-out').filter({ hasText: 'No' }).waitFor();
  await pause(1500);

  await caption(page, 'The bot answers again.');
  await type('Can I book a visit?');
  await delivered(3);
  await pause(2800);
}

async function main() {
  if (spawnSync('ffmpeg', ['-version']).status !== 0) throw new Error('ffmpeg is needed to make the GIF.');
  const dir = mkdtempSync(join(tmpdir(), 'demo-gif-'));
  const stop = await startDemo(PORT, 450);
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, baseURL: `http://127.0.0.1:${PORT}`, recordVideo: { dir, size: { width: 1280, height: 800 } } });
    const page = await context.newPage();
    await walk(page);
    await context.close();
    const video = readdirSync(dir).find((name) => name.endsWith('.webm'));
    if (!video) throw new Error('No video was recorded.');
    const palette = join(dir, 'palette.png');
    // Try narrower and slower settings until the file fits.
    for (const [width, fps] of [[800, 10], [800, 8], [720, 8], [640, 7]] as const) {
      const filters = `fps=${fps},scale=${width}:-1:flags=lanczos`;
      spawnSync('ffmpeg', ['-y', '-i', join(dir, video), '-vf', `${filters},palettegen=max_colors=96:stats_mode=diff`, palette], { stdio: 'ignore' });
      spawnSync('ffmpeg', ['-y', '-i', join(dir, video), '-i', palette, '-lavfi', `${filters} [x]; [x][1:v] paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`, OUTPUT], { stdio: 'ignore' });
      const size = existsSync(OUTPUT) ? statSync(OUTPUT).size : 0;
      console.log(`${width} pixels, ${fps} frames a second: ${(size / 1024 / 1024).toFixed(2)} MB`);
      if (size > 0 && size <= MAX_BYTES) break;
    }
  } finally {
    await browser.close();
    stop();
    rmSync(dir, { recursive: true, force: true });
  }
}

await main();
