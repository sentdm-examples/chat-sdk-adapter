import { T } from './tokens.mjs';

// The paper frame shared by the banner and the diagrams: the dotted paper, the hairlines and the plus marks
// of the hero of sent.dm, with the same radius (16) and the same 1px border.
export function defs() {
  return `<defs><pattern id="dots" width="14" height="14" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="0.75" fill="${T.line2}"/></pattern><filter id="sh" x="-10%" y="-10%" width="120%" height="140%"><feDropShadow dx="0" dy="2" stdDeviation="4" flood-color="${T.ink}" flood-opacity="0.06"/></filter></defs>`;
}

export function frame(w, h, inset = 28) {
  let s = `<rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="16" fill="${T.paper}" stroke="${T.line2}"/>`;
  s += `<rect x="1" y="1" width="${w - 2}" height="${h - 2}" rx="15" fill="url(#dots)"/>`;
  s += `<path d="M${inset} 1V${h - 1}M${w - inset} 1V${h - 1}M1 ${inset}H${w - 1}M1 ${h - inset}H${w - 1}" stroke="#ebe9e9" stroke-width="1" fill="none"/>`;
  s += `<g stroke="${T.taupe}" stroke-width="1.25" stroke-linecap="round" fill="none">`;
  for (const [x, y] of [[inset, inset], [w - inset, inset], [inset, h - inset], [w - inset, h - inset]]) {
    s += `<path d="M${x - 5} ${y}H${x + 5}M${x} ${y - 5}V${y + 5}"/>`;
  }
  return `${s}</g>`;
}
