#!/usr/bin/env node
// Draws the swimlane diagrams from the "flow" block of the config: a wide one and a narrow one for phones.
// Every position comes from the numbers below, so lanes, gutters, step circles and text stay aligned.
// Usage: node scripts/make-flow.mjs [repoDir] [config.json]
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fromRepo, parseArgs } from './lib/deps.mjs';
import { defs, frame } from './lib/frame.mjs';
import { logo } from './lib/logo.mjs';
import { loadFonts, measure, textEl } from './lib/outline.mjs';
import { T } from './lib/tokens.mjs';

const { repo, config, fontsDir } = parseArgs();
const flow = config.flow;
const fonts = loadFonts(fromRepo(repo, 'opentype.js'), fontsDir);
const n = (v) => +v.toFixed(2);
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

const LABEL = 12; // lane labels, px
const BODY = 16; // step text, px
const label = (text, x, baseline, anchor = 'middle', fill = T.muted) =>
  textEl(fonts, { text, x, y: baseline, size: LABEL, weight: 500, mono: true, letterSpacing: 0.8, anchor }, fill);
const body = (text, x, baseline, anchor = 'middle', fill = T.ink, size = BODY) =>
  textEl(fonts, { text, x, y: baseline, size, weight: 400, anchor }, fill);
const CAP_MONO = 0.698;
const CAP_SANS = 0.727;

function circle(cx, cy, num, fill) {
  const t = textEl(fonts, { text: String(num), x: cx, y: cy + (13 * CAP_SANS) / 2, size: 13, weight: 600, anchor: 'middle' }, '#ffffff');
  return `<circle cx="${n(cx)}" cy="${n(cy)}" r="12" fill="${fill}"/>${t}`;
}

function svg(w, h, inner) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-labelledby="t d">
<title id="t">${esc(flow.title)}</title>
<desc id="d">${esc(flow.desc)}</desc>
${defs()}
${frame(w, h)}
${inner}
</svg>
`;
}

const fillFor = (i) => (i === 0 ? T.ink : T.blue);

// ---- wide ----
function wide() {
  const W = 1280;
  const M = 56; // content margin, the same as the banner
  const lanes = flow.lanes;
  const boxW = Math.ceil(Math.max(...lanes.map((l) => measure(fonts, { text: l.label, size: LABEL, weight: 500, mono: true, letterSpacing: 0.8 }))) + 28);
  const first = M + boxW / 2;
  const last = W - M - boxW / 2;
  const step = (last - first) / (lanes.length - 1);
  const cx = lanes.map((_, i) => first + i * step);
  const headTop = M;
  const headH = 40;
  const row0 = headTop + headH + 36;
  const pitch = 46;
  const rowN = row0 + (flow.steps.length - 1) * pitch;
  const lineEnd = rowN + 30;
  const H = lineEnd + M;
  let s = '';
  for (const x of cx) s += `<path d="M${n(x)} ${headTop + headH}V${lineEnd}" stroke="${T.line2}" stroke-width="1.5"/>`;
  lanes.forEach((lane, i) => {
    const x = cx[i] - boxW / 2;
    if (lane.brand) {
      s += `<rect x="${n(x)}" y="${headTop}" width="${boxW}" height="${headH}" rx="12" fill="${T.blue}"/>`;
      const sc = 0.62;
      s += logo({ x: n(cx[i] - (93 * sc) / 2), y: n(headTop + headH / 2 - (25 * sc) / 2), scale: sc, fill: '#ffffff' });
    } else {
      s += `<rect x="${n(x + 0.5)}" y="${headTop + 0.5}" width="${boxW - 1}" height="${headH - 1}" rx="12" fill="#ffffff" stroke="${T.line2}"/>`;
      s += label(lane.label, cx[i], headTop + headH / 2 + (LABEL * CAP_MONO) / 2);
    }
  });
  flow.steps.forEach((st, k) => {
    const y = row0 + k * pitch;
    const dir = Math.sign(cx[st.to] - cx[st.from]);
    const color = fillFor(k);
    const x1 = cx[st.from] + dir * 18;
    const x2 = cx[st.to];
    const tip = x2 - dir * 1;
    s += `<path d="M${n(x1)} ${y}H${n(tip - dir * 8)}" stroke="${color}" stroke-width="1.5"/>`;
    s += `<path d="M${n(tip)} ${y}L${n(tip - dir * 9)} ${y - 4.5}V${y + 4.5}Z" fill="${color}"/>`;
    const mid = (x1 + x2) / 2;
    const tw = measure(fonts, { text: st.text, size: BODY });
    const base = y - 9;
    // paper behind the label, so a lifeline that crosses it does not run through the letters
    s += `<rect x="${n(mid - tw / 2 - 6)}" y="${base - 15}" width="${n(tw + 12)}" height="20" rx="4" fill="${T.paper}"/><rect x="${n(mid - tw / 2 - 6)}" y="${base - 15}" width="${n(tw + 12)}" height="20" rx="4" fill="url(#dots)"/>`;
    s += body(st.text, mid, base);
    s += circle(cx[st.from], y, k + 1, color);
  });
  return { w: W, h: H, svg: svg(W, H, s) };
}

// ---- narrow ----
function narrow() {
  const W = 420;
  const M = 28; // the box edge sits on the hairline inset, like the banner
  const boxX = M + 8;
  const boxW = W - 2 * boxX;
  const headH = 44;
  const rowH = 42;
  const gap = 16;
  let y = M + 12;
  let s = '';
  flow.lanes.forEach((lane, i) => {
    const steps = flow.steps.map((st, k) => ({ ...st, k })).filter((st) => (st.narrowLane ?? st.from) === i);
    const h = headH + steps.length * rowH + 8;
    if (lane.brand) {
      s += `<rect x="${boxX + 0.5}" y="${y + 0.5}" width="${boxW - 1}" height="${h - 1}" rx="16" fill="#ffffff" stroke="${T.blue}"/>`;
      s += `<path d="M${boxX} ${y + headH}V${y + 16}A16 16 0 0 1 ${boxX + 16} ${y}H${boxX + boxW - 16}A16 16 0 0 1 ${boxX + boxW} ${y + 16}V${y + headH}Z" fill="${T.blue}"/>`;
      const sc = 0.62;
      s += logo({ x: boxX + 20, y: n(y + headH / 2 - (25 * sc) / 2), scale: sc, fill: '#ffffff' });
    } else {
      s += `<rect x="${boxX + 0.5}" y="${y + 0.5}" width="${boxW - 1}" height="${h - 1}" rx="16" fill="#ffffff" stroke="${T.line2}"/>`;
      s += `<path d="M${boxX + 1} ${y + headH}H${boxX + boxW - 1}" stroke="${T.line}"/>`;
      s += label(lane.label, boxX + 20, y + headH / 2 + (LABEL * CAP_MONO) / 2, 'start');
    }
    steps.forEach((st, j) => {
      const cy = y + headH + j * rowH + rowH / 2 + 4;
      s += circle(boxX + 20 + 12, cy, st.k + 1, fillFor(st.k));
      s += body(st.narrowText ?? st.text, boxX + 20 + 24 + 12, cy + (BODY * CAP_SANS) / 2, 'start');
    });
    y += h + gap;
  });
  const H = y - gap + M + 12;
  return { w: W, h: H, svg: svg(W, H, s) };
}

for (const [key, make] of [['out', wide], ['outNarrow', narrow]]) {
  if (!flow[key]) continue;
  const { w, h, svg: text } = make();
  mkdirSync(dirname(resolve(repo, flow[key])), { recursive: true });
  writeFileSync(resolve(repo, flow[key]), text);
  console.log(`${flow[key]} ${w}x${h}`);
}
