#!/usr/bin/env node
// Turns the <text> of hand written SVG sources into outlined paths, so the SVG looks the same in an <img>
// on GitHub without any font. Config: "outline": [{ "from": "docs/src/banner.src.svg", "to": "docs/banner.svg" }].
// Usage: node scripts/make-outline.mjs [repoDir] [config.json]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fromRepo, parseArgs } from './lib/deps.mjs';
import { loadFonts, textPath } from './lib/outline.mjs';

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&apos;': "'" };
const decode = (s) => s.replace(/&(?:amp|lt|gt|quot|apos|#39);/g, (m) => ENTITIES[m]);

function attrs(source) {
  const out = {};
  for (const m of source.matchAll(/([a-zA-Z:-]+)="([^"]*)"/g)) out[m[1]] = m[2];
  return out;
}

function outlineSvg(fonts, svg) {
  return svg.replace(/<text\b([^>]*)>([^<]*)<\/text>/g, (_, rawAttrs, body) => {
    const a = attrs(rawAttrs);
    const d = textPath(fonts, {
      text: decode(body),
      x: Number(a.x ?? 0),
      y: Number(a.y ?? 0),
      size: Number(a['font-size'] ?? 16),
      weight: Number(a['font-weight'] ?? 400),
      mono: /mono|menlo|consolas/i.test(a['font-family'] ?? ''),
      letterSpacing: Number(a['letter-spacing'] ?? 0),
      anchor: a['text-anchor'] ?? 'start',
    });
    if (!d) return '';
    const opacity = a.opacity ? ` opacity="${a.opacity}"` : '';
    return `<path d="${d}" fill="${a.fill ?? '#000'}"${opacity}/>`;
  });
}

{
  const { repo, config, fontsDir } = parseArgs();
  const opentype = fromRepo(repo, 'opentype.js');
  const fonts = loadFonts(opentype, fontsDir);
  for (const { from, to } of config.outline ?? []) {
    const svg = outlineSvg(fonts, readFileSync(resolve(repo, from), 'utf8'));
    mkdirSync(dirname(resolve(repo, to)), { recursive: true });
    writeFileSync(resolve(repo, to), svg);
    console.log(`outlined ${from} -> ${to}`);
  }
}
