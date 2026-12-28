#!/usr/bin/env node
// Renders README.md through GitHub's markdown API (needs `gh auth login`), puts it in a page styled like the repository
// page, and screenshots it at 1280 and 390 px, in light and dark, so a person can LOOK at every part.
// Writes readme-<width>-<scheme>.png (the whole page) and sec-<width>-<scheme>-<nn>-<heading>.png (one per H2 plus the hero),
// and prints broken images and images wider than the column.
// Usage: node scripts/verify-readme.mjs [repoDir] [config.json] [outDir] [1280-light]
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fromRepo, parseArgs } from './lib/deps.mjs';

const { repo, config } = parseArgs();
const out = resolve(process.argv[4] ?? join(repo, 'design-check'));
const only = process.argv[5];
const { chromium } = fromRepo(repo, ['playwright', 'playwright-core', '@playwright/test']);
mkdirSync(out, { recursive: true });

const html = execFileSync('gh', ['api', '-X', 'POST', 'markdown', '-F', `text=@${join(repo, 'README.md')}`, '-f', 'mode=gfm', '-f', `context=${config.repo}`], { encoding: 'utf8', maxBuffer: 50e6 });
const css = await (await fetch('https://cdn.jsdelivr.net/npm/github-markdown-css@5.8.1/github-markdown.css')).text();
const tmp = mkdtempSync(join(tmpdir(), 'readme-'));
const file = join(tmp, 'readme.html');
// The README sits in a bordered box 896 px wide at most, as on a repository page. Relative images load from the working tree.
writeFileSync(
  file,
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><base href="${pathToFileURL(repo).href}/"><style>${css}
:root{color-scheme:light dark}
body{margin:0;background:#fff}
@media (prefers-color-scheme: dark){body{background:#0d1117}}
.wrap{box-sizing:border-box;max-width:896px;margin:0 auto}
.markdown-body{box-sizing:border-box;padding:32px;border:1px solid #d1d9e0;border-radius:6px}
@media (prefers-color-scheme: dark){.markdown-body{border-color:#3d444d}}
@media (max-width:767px){.wrap{padding:0 16px}.markdown-body{padding:16px}}
</style></head><body><div class="wrap"><article class="markdown-body">${html}</article></div></body></html>`,
);

const browser = await chromium.launch();
for (const width of [1280, 390]) {
  for (const scheme of ['light', 'dark']) {
    const name = `${width}-${scheme}`;
    if (only && only !== name) continue;
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: scheme, deviceScaleFactor: width === 390 ? 2 : 1 });
    const p = await ctx.newPage();
    await p.goto(pathToFileURL(file).href, { waitUntil: 'networkidle' });
    await p.waitForFunction(() => [...document.images].every((i) => i.complete), null, { timeout: 30000 }).catch(() => {});
    await p.waitForTimeout(500);
    const broken = await p.evaluate(() => [...document.images].filter((i) => !i.naturalWidth).map((i) => i.src.slice(0, 120)));
    const wide = await p.evaluate(() => {
      const box = document.querySelector('.markdown-body').getBoundingClientRect();
      return [...document.images].filter((i) => i.getBoundingClientRect().right > box.right + 1).map((i) => i.src.slice(-60));
    });
    const h1 = await p.evaluate(() => {
      const h = document.querySelector('.markdown-body h1');
      return h ? Math.round(h.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(h).lineHeight)) : 0;
    });
    const tables = await p.evaluate(() => [...document.querySelectorAll('table')].map((t) => Math.round(t.rows[0].cells[0].getBoundingClientRect().width)));
    const info = await p.evaluate(() => {
      const top = (el) => el.getBoundingClientRect().top + window.scrollY;
      const list = [...document.querySelectorAll('.markdown-body h2')].map((h) => ({ id: h.textContent.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''), y: top(h) }));
      return { list, total: document.documentElement.scrollHeight };
    });
    await p.screenshot({ path: join(out, `readme-${name}.png`), fullPage: true });
    const cuts = [{ id: 'hero', y: 0 }, ...info.list];
    for (const [i, cut] of cuts.entries()) {
      const y0 = Math.max(0, cut.y - 12);
      const y1 = Math.min(info.total, i + 1 < cuts.length ? cuts[i + 1].y - 12 : info.total, y0 + 1800);
      await p.screenshot({ path: join(out, `sec-${name}-${String(i).padStart(2, '0')}-${cut.id}.png`), fullPage: true, clip: { x: 0, y: y0, width, height: Math.max(40, y1 - y0) } });
    }
    console.log(name, JSON.stringify({ h1Lines: h1, firstColumnOfTables: tables, broken, widerThanColumn: wide, pageHeight: info.total }));
    await ctx.close();
  }
}
await browser.close();
