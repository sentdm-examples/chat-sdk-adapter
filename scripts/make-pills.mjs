#!/usr/bin/env node
// Writes one outlined SVG per pill of the config, 40 px high, and prints the Markdown row that links them.
// Primary: ink fill, white text. Others: white fill, 1px #dedcdc border, ink text. Inter 15 medium, no web font needed.
// Usage: node scripts/make-pills.mjs [repoDir] [config.json]
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fromRepo, parseArgs } from './lib/deps.mjs';
import { loadFonts, measure, textEl } from './lib/outline.mjs';
import { T } from './lib/tokens.mjs';

const { repo, config, fontsDir } = parseArgs();
const fonts = loadFonts(fromRepo(repo, 'opentype.js'), fontsDir);
const dir = join(repo, config.pillsDir ?? 'docs/assets');
mkdirSync(dir, { recursive: true });

const H = 40;
const SIZE = 15;
const PAD = 20;
const CAP = 0.727;
const n = (v) => +v.toFixed(2);
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

const rows = [];
for (const pill of config.pills) {
  const tw = measure(fonts, { text: pill.label, size: SIZE, weight: 500, letterSpacing: -0.1 });
  const w = Math.round(tw + 2 * PAD);
  const fill = pill.primary ? T.ink : '#ffffff';
  // A hairline in a lighter ink on the primary pill keeps its edge visible on GitHub's dark theme.
  const stroke = pill.primary ? '#6b6560' : T.line2;
  const text = textEl(
    fonts,
    { text: pill.label, x: w / 2, y: H / 2 + (SIZE * CAP) / 2, size: SIZE, weight: 500, letterSpacing: -0.1, anchor: 'middle' },
    pill.primary ? T.paper : T.ink,
  );
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${H}" viewBox="0 0 ${w} ${H}" role="img" aria-label="${esc(pill.label)}">
<title>${esc(pill.label)}</title>
<rect x="0.5" y="0.5" width="${n(w - 1)}" height="${H - 1}" rx="${H / 2 - 0.5}" fill="${fill}" stroke="${stroke}"/>
${text}
</svg>
`;
  writeFileSync(join(dir, pill.file), svg);
  rows.push(`<a href="${esc(pill.href)}"><img src="${esc(config.pillsDir ?? 'docs/assets')}/${esc(pill.file)}" alt="${esc(pill.label)}" width="${w}" height="${H}"></a>`);
}
console.log(`<p align="center">\n  ${rows.join('&nbsp;\n  ')}\n</p>`);
