// Splitting a long reply into messages, and counting what an SMS costs.

export const SMS_PART_LIMIT = 1600;
export const WHATSAPP_PART_LIMIT = 4096;

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
// A cut that leaves less than this share of the limit in the first part is a poor one: it makes a tiny part followed by a long one.
const MIN_SHARE = 0.4;
const SENTENCE_END = /[.!?\u2026\u3002\uff01\uff1f]["')\]\u201d\u2019]*\s/g;

// The largest index of text that is at or below `max` and falls between two user perceived characters, so that no emoji, flag, family
// of joined emoji, accent or Hangul syllable is cut in two. A single character longer than `max` is cut between code points as a last
// resort, which never splits a surrogate pair.
function boundaryAtMost(text: string, max: number): number {
  let best = 0;
  for (const { index, segment } of graphemes.segment(text.slice(0, max + 64))) {
    const end = index + segment.length;
    if (end > max) break;
    best = end;
  }
  if (best > 0) return best;
  let cut = 0;
  for (const char of text) {
    if (cut + char.length > max) break;
    cut += char.length;
  }
  return cut;
}

function lastSentenceEnd(window: string, min: number): number {
  let found = -1;
  for (const match of window.matchAll(SENTENCE_END)) {
    const end = match.index + match[0].trimEnd().length;
    if (end >= min) found = end;
  }
  return found;
}

// Cuts at the best place in the first `limit` UTF-16 code units: after a blank line, else after a line break, else after the end of a
// sentence, else at a space, else (a long word or a long run without spaces) at the last whole character. Spaces at the cut are dropped.
// Every part is at most `limit` code units, none is empty, and the parts hold every character of the text, in order.
export function splitText(text: string, limit: number = SMS_PART_LIMIT): string[] {
  if (!Number.isInteger(limit) || limit < 2) throw new RangeError('The part limit must be an integer of at least 2');
  if (text.length <= limit) return [text];
  const parts: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    const end = boundaryAtMost(rest, limit);
    // One unit past the window, so that a space or a line break right after the last character that fits is a place to cut.
    const probe = rest.slice(0, end + 1);
    const min = Math.floor(limit * MIN_SHARE);
    let cut = probe.lastIndexOf('\n\n');
    if (cut < min) cut = probe.lastIndexOf('\n');
    if (cut < min) cut = lastSentenceEnd(probe, min);
    if (cut < min) cut = probe.lastIndexOf(' ');
    if (cut < min || cut > end) cut = end;
    const head = rest.slice(0, cut).trim();
    if (head !== '') parts.push(head);
    rest = rest.slice(cut).trimStart();
  }
  const last = rest.trimEnd();
  if (last !== '') parts.push(last);
  return parts;
}

// The 128 characters of the GSM 03.38 default alphabet, and the ten of its extension table that cost two.
const GSM_BASIC = new Set(
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà',
);
const GSM_EXTENDED = new Set('\f^{}\\[~]|€');

export interface SmsSegments {
  encoding: 'gsm-7' | 'ucs-2';
  // Characters as the encoding counts them: an extension character of GSM-7 counts 2, a character outside the basic plane counts 2 in UCS-2.
  units: number;
  segments: number;
  // The characters one segment holds: 160 or 70 for a single segment, 153 or 67 when the message is concatenated.
  perSegment: number;
}

// How an SMS is encoded and how many segments Sent bills for it, by the rules of https://docs.sent.dm/start/concepts/sms-encoding-and-length:
// one character outside GSM-7 switches the whole message to UCS-2, 160 or 70 characters fit one segment, a longer message holds 153 or 67 per
// segment, and a two unit character is never split across segments.
export function smsSegments(text: string): SmsSegments {
  const chars = [...text];
  const gsm = chars.every((char) => GSM_BASIC.has(char) || GSM_EXTENDED.has(char));
  const width = (char: string): number => (gsm ? (GSM_EXTENDED.has(char) ? 2 : 1) : char.length);
  const units = chars.reduce((sum, char) => sum + width(char), 0);
  const single = gsm ? 160 : 70;
  if (units === 0) return { encoding: gsm ? 'gsm-7' : 'ucs-2', units: 0, segments: 0, perSegment: single };
  if (units <= single) return { encoding: gsm ? 'gsm-7' : 'ucs-2', units, segments: 1, perSegment: single };
  const perSegment = gsm ? 153 : 67;
  let segments = 1;
  let used = 0;
  for (const char of chars) {
    const w = width(char);
    if (used + w > perSegment) {
      segments += 1;
      used = 0;
    }
    used += w;
  }
  return { encoding: gsm ? 'gsm-7' : 'ucs-2', units, segments, perSegment };
}
