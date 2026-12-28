#!/usr/bin/env node
// Draws the narrow banner for phones from the "banner" block of the config: logo and label, a two line title, a wrapped
// subtitle, the chips, and the outcome tiles. The wide banner stays a hand drawn source (docs/src/banner.src.svg) that
// make-outline.mjs turns into paths. The README shows this one below 600 px with <picture>.
// Usage: node scripts/make-banner.mjs [repoDir] [config.json]
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fromRepo, parseArgs } from './lib/deps.mjs';
import { defs, frame } from './lib/frame.mjs';
import { logo } from './lib/logo.mjs';
import { loadFonts, measure, textEl } from './lib/outline.mjs';
import { T } from './lib/tokens.mjs';

const { repo, config, fontsDir } = parseArgs();
const b = config.banner;
const fonts = loadFonts(fromRepo(repo, 'opentype.js'), fontsDir);
const n = (v) => +v.toFixed(2);
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

const W = 640;
const M = 56; // the same content margin as the wide banner
const COL = W - 2 * M;
const TITLE = 56;
const SUB = 22;
const CAP_SANS = 0.727;
const CAP_MONO = 0.698;

const wrap = (text, size) => {
  const lines = [];
  let line = '';
  for (const word of text.split(' ')) {
    const next = line ? `${line} ${word}` : word;
    if (line && measure(fonts, { text: next, size }) > COL) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  return [...lines, line];
};

let y = M;
let s = '';
// logo and label chip, centred on one line
s += logo({ x: M, y });
const lw = measure(fonts, { text: b.label, size: 12, weight: 500, mono: true, letterSpacing: 1.2 });
const cx = M + 93 + 16;
const cw = lw + 36;
s += `<rect x="${n(cx + 0.5)}" y="${y + 0.5}" width="${n(cw)}" height="24" rx="12" fill="#ffffff" stroke="${T.line2}"/>`;
s += textEl(fonts, { text: b.label, x: cx + 0.5 + cw / 2, y: y + 12.5 + (12 * CAP_MONO) / 2, size: 12, weight: 500, mono: true, letterSpacing: 1.2, anchor: 'middle' }, T.ink);
y += 25 + 44;
for (const line of b.title) {
  y += TITLE * CAP_SANS;
  s += textEl(fonts, { text: line, x: M, y, size: TITLE, weight: 600, letterSpacing: -1.6 }, T.ink);
  y += TITLE * 0.4;
}
y += 14;
for (const line of wrap(b.subtitle, SUB)) {
  y += 12 + SUB * CAP_SANS;
  s += textEl(fonts, { text: line, x: M, y, size: SUB }, T.muted);
  y += 6;
}
y += 26;
// chips, wrapped to the column
let x = M;
for (const chip of b.chips) {
  const w = measure(fonts, { text: chip, size: 13, weight: 500, mono: true }) + 28;
  if (x > M && x + w > M + COL) {
    x = M;
    y += 40;
  }
  s += `<rect x="${n(x + 0.5)}" y="${n(y + 0.5)}" width="${n(w)}" height="29" rx="14.5" fill="#ffffff" stroke="${T.line2}"/>`;
  s += textEl(fonts, { text: chip, x: x + 0.5 + w / 2, y: y + 15 + (13 * CAP_MONO) / 2, size: 13, weight: 500, mono: true, anchor: 'middle' }, T.ink);
  x += w + 8;
}
y += 29 + 36;
// outcome tiles, two of equal width
const tileW = (COL - 16) / 2;
b.outcomes.forEach((o, i) => {
  const tx = M + i * (tileW + 16);
  const stroke = o.dashed ? `stroke="${T.muted}" stroke-width="2" stroke-dasharray="6 4"` : `stroke="${T.blue}" stroke-width="2"`;
  s += `<rect x="${n(tx + 1)}" y="${n(y + 1)}" width="${n(tileW - 2)}" height="62" rx="12" fill="#ffffff" ${stroke} filter="url(#sh)"/>`;
  s += textEl(fonts, { text: o.title, x: tx + tileW / 2, y: y + 28, size: 17, weight: 600, anchor: 'middle' }, T.ink);
  s += textEl(fonts, { text: o.code, x: tx + tileW / 2, y: y + 48, size: 13, mono: true, anchor: 'middle' }, T.muted);
});
y += 62 + M;
const H = Math.round(y);
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-labelledby="t d">
<title id="t">${esc(b.alt)}</title>
<desc id="d">${esc(b.desc)}</desc>
${defs()}
${frame(W, H)}
${s}
</svg>
`;
const out = resolve(repo, b.out);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, svg);
console.log(`${b.out} ${W}x${H}`);
