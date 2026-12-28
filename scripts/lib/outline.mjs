import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Text to outlined paths: an SVG used as an <img> cannot load a web font, so every glyph becomes a path.
// Sans is Inter (weights 400, 500, 600). Mono is IBM Plex Mono (400, 500), which is 0.6 em wide per glyph.
const FILES = {
  sans: { 400: 'Inter-Regular.ttf', 500: 'Inter-Medium.ttf', 600: 'Inter-SemiBold.ttf' },
  mono: { 400: 'PlexMono-Regular.ttf', 500: 'PlexMono-Medium.ttf' },
};

export function loadFonts(opentype, dir) {
  const fonts = {};
  for (const [family, weights] of Object.entries(FILES)) {
    fonts[family] = {};
    for (const [weight, file] of Object.entries(weights)) {
      const buf = readFileSync(join(dir, file));
      fonts[family][weight] = opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    }
  }
  return fonts;
}

function pick(fonts, family, weight) {
  const set = fonts[family];
  const weights = Object.keys(set).map(Number);
  const best = weights.reduce((a, b) => (Math.abs(b - weight) < Math.abs(a - weight) ? b : a));
  return set[best];
}

/** Width in px of a string, with kerning and letter spacing in px. */
export function measure(fonts, { text, size, weight = 400, mono = false, letterSpacing = 0 }) {
  return layout(fonts, { text, size, weight, mono, letterSpacing }).width;
}

function layout(fonts, { text, size, weight, mono, letterSpacing }) {
  const font = pick(fonts, mono ? 'mono' : 'sans', weight);
  const scale = size / font.unitsPerEm;
  const glyphs = font.stringToGlyphs(text);
  let x = 0;
  const placed = [];
  glyphs.forEach((glyph, i) => {
    if (glyph.index === 0 && text[i] !== undefined) throw new Error(`The font has no glyph for "${text[i]}" in "${text}"`);
    placed.push({ glyph, x });
    x += glyph.advanceWidth * scale + letterSpacing;
    const next = glyphs[i + 1];
    if (next) x += font.getKerningValue(glyph, next) * scale;
  });
  // No trailing letter spacing, so centred text is centred on the ink.
  return { width: Math.max(0, x - (glyphs.length ? letterSpacing : 0)), placed, font, scale };
}

/** The `d` attribute of an outlined string. anchor is start, middle or end, y is the baseline. */
export function textPath(fonts, { text, x, y, size, weight = 400, mono = false, letterSpacing = 0, anchor = 'start' }) {
  const { width, placed } = layout(fonts, { text, size, weight, mono, letterSpacing });
  const x0 = anchor === 'middle' ? x - width / 2 : anchor === 'end' ? x - width : x;
  let d = '';
  for (const { glyph, x: gx } of placed) d += glyph.getPath(x0 + gx, y, size).toPathData(2);
  return d;
}

/** A <path> element for a string. Spaces only produce an empty path, which is skipped. */
export function textEl(fonts, opts, fill, extra = '') {
  const d = textPath(fonts, opts);
  return d ? `<path d="${d}" fill="${fill}"${extra ? ` ${extra}` : ''}/>` : '';
}
