#!/usr/bin/env node
// Turns raw screenshots into 'cards' for the README: Sent paper with the dotted texture and plus marks, the screenshot
// in a rounded white frame, a mono label top left and a one sentence caption below. Rendered by Playwright from an
// HTML template, fonts from the kit (Inter and IBM Plex Mono). All cards of a set get the same height.
// Usage: node scripts/make-cards.mjs [repoDir] [config.json]
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fromRepo, parseArgs } from './lib/deps.mjs';
import { T } from './lib/tokens.mjs';

const { repo, config, fontsDir } = parseArgs();
const cards = config.cards;
const { chromium } = fromRepo(repo, ['playwright', 'playwright-core', '@playwright/test']);
const WIDTH = 1280;
const PAD = 56; // the same content margin as the banner and the diagrams
const CAPTION = cards.captionSize ?? 34; // px at 1280 wide, shown at about 49% in the README
const font = (file) => pathToFileURL(join(fontsDir, file)).href;
// Used in element text and in the alt attribute of an image, so quotes are escaped as well.
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

function html(item, index, captionHeight) {
  const shot = pathToFileURL(resolve(repo, cards.from, item.file)).href;
  const no = String(index + 1).padStart(2, '0');
  return `<!doctype html><meta charset="utf-8"><style>
@font-face{font-family:Inter;font-weight:400;src:url(${font('Inter-Regular.ttf')})}
@font-face{font-family:Inter;font-weight:500;src:url(${font('Inter-Medium.ttf')})}
@font-face{font-family:Plex;font-weight:500;src:url(${font('PlexMono-Medium.ttf')})}
*{box-sizing:border-box}
html,body{margin:0}
#c{width:${WIDTH}px;background:${T.paper} radial-gradient(circle at 1px 1px,${T.line2} 0.75px,transparent 1px) 0 0/14px 14px;border:1px solid ${T.line2};border-radius:16px;position:relative;overflow:hidden}
.card{padding:${PAD}px ${PAD}px ${PAD}px;position:relative}
.label{font:500 24px/1 Plex,monospace;letter-spacing:.1em;color:${T.muted};white-space:pre;text-transform:uppercase}
.label b{font-weight:500;color:${T.blue}}
.frame{margin-top:26px;border:1px solid ${T.line2};border-radius:20px;background:#fff;overflow:hidden;line-height:0;box-shadow:0 14px 40px rgba(19,15,12,.08),0 1px 2px rgba(19,15,12,.05)}
.frame img{display:block;width:100%;height:auto}
.cap{margin-top:34px;font:400 ${CAPTION}px/1.38 Inter,sans-serif;color:${T.muted};letter-spacing:-.01em;${captionHeight ? `height:${captionHeight}px` : ''}}
</style><div id="c"><div class="card"><div class="label"><b>${no}</b>  ${esc(item.label)}</div><div class="frame"><img src="${shot}" alt=""></div><div class="cap" id="cap">${esc(item.caption)}</div></div></div>`;
}

const dir = mkdtempSync(join(tmpdir(), 'cards-'));
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: WIDTH, height: 1200 }, deviceScaleFactor: 1 });
  const file = join(dir, 'card.html');
  const load = async (item, i, captionHeight) => {
    writeFileSync(file, html(item, i, captionHeight));
    await page.goto(pathToFileURL(file).href);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForFunction(() => [...document.images].every((img) => img.complete && img.naturalWidth > 0));
  };
  // Pass 1: the tallest caption decides the height of every card, so rows are equal.
  let tallest = 0;
  for (const [i, item] of cards.items.entries()) {
    await load(item, i, 0);
    tallest = Math.max(tallest, await page.evaluate(() => document.getElementById('cap').getBoundingClientRect().height));
  }
  mkdirSync(resolve(repo, cards.out), { recursive: true });
  const printed = [];
  for (const [i, item] of cards.items.entries()) {
    await load(item, i, Math.ceil(tallest));
    const height = await page.evaluate(() => Math.ceil(document.querySelector('.card').getBoundingClientRect().height));
    // hairlines and plus marks at the 28 px inset, as on the banner
    await page.evaluate(
      ({ h, w }) => {
        const add = (css) => {
          const el = document.createElement('i');
          el.style.cssText = css;
          document.getElementById('c').appendChild(el);
          return el;
        };
        for (const x of [28, w - 30]) add(`position:absolute;left:${x}px;top:0;width:1px;height:${h}px;background:#ebe9e9`);
        for (const y of [28, h - 28]) add(`position:absolute;left:0;top:${y}px;width:${w}px;height:1px;background:#ebe9e9`);
        for (const x of [28, w - 30]) {
          for (const y of [28, h - 28]) add(`position:absolute;left:${x - 5}px;top:${y - 5}px;width:11px;height:11px;background:linear-gradient(#a59f97,#a59f97) center/11px 1.25px no-repeat,linear-gradient(#a59f97,#a59f97) center/1.25px 11px no-repeat`);
        }
        document.getElementById('c').style.height = `${h + 2}px`;
      },
      { h: height, w: WIDTH },
    );
    await page.setViewportSize({ width: WIDTH, height: height + 2 });
    await page.screenshot({ path: resolve(repo, cards.out, item.file), omitBackground: true, clip: { x: 0, y: 0, width: WIDTH, height: height + 2 } });
    console.log(`${cards.out}/${item.file} ${WIDTH}x${height + 2}`);
    printed.push(`<img src="${cards.out}/${item.file}" alt="${esc(item.caption)}" width="49%">`);
  }
  const rows = [];
  for (let i = 0; i < printed.length; i += 2) rows.push(`<p align="center">\n  ${printed.slice(i, i + 2).join('\n  ')}\n</p>`);
  console.log(`\nREADME rows:\n${rows.join('\n\n')}`);
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
