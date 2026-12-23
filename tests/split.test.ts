import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { SMS_PART_LIMIT, smsSegments, splitText, WHATSAPP_PART_LIMIT } from '../src/split.ts';

// A lone surrogate is half of a character: a part that holds one was cut in the middle of an emoji.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const graphemes = (text: string): string[] => [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)].map((s) => s.segment);
const FAMILY = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}';
const FLAG = '\u{1F1FA}\u{1F1F8}';
const E_ACUTE = 'e\u0301';

// A small deterministic generator, so a failure repeats.
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

function checkParts(original: string, parts: string[], limit: number): void {
  assert.ok(parts.length > 0);
  for (const part of parts) {
    assert.ok(part.length > 0, 'an empty part');
    assert.ok(part.length <= limit, `a part of ${part.length} units is over the limit ${limit}`);
    assert.equal(LONE_SURROGATE.test(part), false, 'a part holds half of an emoji');
    assert.equal(part, part.trim(), 'a part starts or ends with a blank');
  }
  // Nothing is lost and nothing is added: the same characters in the same order, blanks aside.
  assert.equal(parts.join('').replace(/\s/g, ''), original.replace(/\s/g, ''));
}

describe('splitText', () => {
  test('the limits are the SMS and WhatsApp part sizes', () => {
    assert.equal(SMS_PART_LIMIT, 1600);
    assert.equal(WHATSAPP_PART_LIMIT, 4096);
  });

  test('a text at the limit is one part, unchanged', () => {
    const text = 'a'.repeat(1600);
    assert.deepEqual(splitText(text), [text]);
    assert.deepEqual(splitText('short'), ['short']);
    assert.deepEqual(splitText('line one\n\nline two\n'), ['line one\n\nline two\n']);
  });

  test('a text one unit over the limit is two parts', () => {
    const parts = splitText(`${'a'.repeat(1599)} bb`);
    assert.equal(parts.length, 2);
    checkParts(`${'a'.repeat(1599)} bb`, parts, 1600);
  });

  test('cuts after a blank line when there is one in the second half', () => {
    const text = `${'a'.repeat(30)}\n\n${'b'.repeat(30)}`;
    assert.deepEqual(splitText(text, 40), ['a'.repeat(30), 'b'.repeat(30)]);
  });

  test('cuts after a line break when there is no blank line', () => {
    const text = `${'a'.repeat(30)}\n${'b'.repeat(30)}`;
    assert.deepEqual(splitText(text, 40), ['a'.repeat(30), 'b'.repeat(30)]);
  });

  test('cuts after the end of a sentence', () => {
    const text = 'One two three four. Five six seven eight nine ten eleven twelve.';
    assert.deepEqual(splitText(text, 30), ['One two three four.', 'Five six seven eight nine ten', 'eleven twelve.']);
  });

  test('cuts at a space when there is no sentence end', () => {
    assert.deepEqual(splitText('alpha beta gamma delta epsilon zeta', 16), ['alpha beta gamma', 'delta epsilon', 'zeta']);
  });

  test('cuts a word longer than the limit at the limit', () => {
    assert.deepEqual(splitText('x'.repeat(25), 10), ['x'.repeat(10), 'x'.repeat(10), 'x'.repeat(5)]);
  });

  test('keeps a joined emoji whole at the limit', () => {
    const text = `${'a'.repeat(1595)}${FAMILY}${'b'.repeat(40)}`;
    const parts = splitText(text);
    checkParts(text, parts, 1600);
    assert.ok(parts.some((part) => part.includes(FAMILY)), 'the family emoji is in one part');
    assert.equal(parts[0], 'a'.repeat(1595));
  });

  test('keeps a flag, an accent made of two code points and an emoji with a skin tone whole', () => {
    for (const unit of [FLAG, E_ACUTE, '\u{1F44D}\u{1F3FD}', '\u{1F469}\u200D\u{1F4BB}', '\u1112\u1161\u11ab']) {
      const text = `${'z'.repeat(13)}${unit}${'y'.repeat(20)}`;
      const parts = splitText(text, 14);
      checkParts(text, parts, 14);
      assert.ok(
        parts.some((part) => part.includes(unit)),
        `${JSON.stringify(unit)} was cut`,
      );
    }
  });

  test('a surrogate pair is never cut, also when the limit falls inside it', () => {
    const text = '\u{1F600}'.repeat(30);
    for (const limit of [2, 3, 5, 7, 11]) checkParts(text, splitText(text, limit), limit);
  });

  test('a single character longer than the limit is cut between code points as a last resort', () => {
    const parts = splitText(FAMILY, 4);
    assert.ok(parts.length > 1);
    for (const part of parts) assert.ok(part.length <= 4 && !LONE_SURROGATE.test(part));
    assert.equal(parts.join(''), FAMILY);
  });

  test('refuses a limit that cannot hold a character', () => {
    assert.throws(() => splitText('abc', 1), RangeError);
    assert.throws(() => splitText('abc', 0), RangeError);
    assert.throws(() => splitText('abc', 2.5), RangeError);
    assert.throws(() => splitText('abc', Number.NaN), RangeError);
  });

  test('a long text of three thousand five hundred characters is three parts of at most 1600', () => {
    const sentence = 'We answer every text within one business hour. ';
    const text = sentence.repeat(Math.ceil(3500 / sentence.length)).slice(0, 3500).trim();
    const parts = splitText(text);
    assert.equal(parts.length, 3);
    checkParts(text, parts, 1600);
  });

  test('properties hold for random text with emoji, accents, flags, newlines and long words', () => {
    const pieces = ['a', 'bb', 'word', ' ', ' ', '\n', '\n\n', '. ', '!', '?', FAMILY, FLAG, E_ACUTE, '\u{1F600}', '\u{1F44D}\u{1F3FD}', '\u4f60\u597d', 'x'.repeat(40), '\u00e9'];
    const next = random(7);
    for (let round = 0; round < 300; round++) {
      let text = '';
      const target = 20 + Math.floor(next() * 400);
      while (text.length < target) text += pieces[Math.floor(next() * pieces.length)];
      const limit = 12 + Math.floor(next() * 60);
      const parts = splitText(text, limit);
      if (text.length <= limit) {
        assert.deepEqual(parts, [text]);
        continue;
      }
      checkParts(text, parts, limit);
      // No user perceived character is split across two parts, unless it is longer than the limit itself.
      const whole = graphemes(text).filter((g) => g.trim() !== '' && g.length <= limit);
      for (const grapheme of whole) assert.ok(parts.some((part) => part.includes(grapheme)), `${JSON.stringify(grapheme)} was split in round ${round}`);
    }
  });

  test('text that is mostly blanks still ends', () => {
    const parts = splitText(`${' '.repeat(50)}a${' '.repeat(50)}b`, 10);
    assert.ok(parts.length >= 1);
    for (const part of parts) assert.ok(part.length <= 10 && part.length > 0);
  });
});

describe('smsSegments', () => {
  const cases: [string, string, { encoding: string; units: number; segments: number }][] = [
    ['empty', '', { encoding: 'gsm-7', units: 0, segments: 0 }],
    ['160 GSM-7 characters', 'a'.repeat(160), { encoding: 'gsm-7', units: 160, segments: 1 }],
    ['161 GSM-7 characters', 'a'.repeat(161), { encoding: 'gsm-7', units: 161, segments: 2 }],
    ['306 GSM-7 characters', 'a'.repeat(306), { encoding: 'gsm-7', units: 306, segments: 2 }],
    ['307 GSM-7 characters', 'a'.repeat(307), { encoding: 'gsm-7', units: 307, segments: 3 }],
    ['459 GSM-7 characters', 'a'.repeat(459), { encoding: 'gsm-7', units: 459, segments: 3 }],
    ['460 GSM-7 characters', 'a'.repeat(460), { encoding: 'gsm-7', units: 460, segments: 4 }],
    ['an extension character counts two', '{}', { encoding: 'gsm-7', units: 4, segments: 1 }],
    ['80 euro signs fit one segment', '\u20ac'.repeat(80), { encoding: 'gsm-7', units: 160, segments: 1 }],
    ['81 euro signs need two', '\u20ac'.repeat(81), { encoding: 'gsm-7', units: 162, segments: 2 }],
    ['the example of the Sent docs: Balance: {amount}', 'Balance: {amount}', { encoding: 'gsm-7', units: 19, segments: 1 }],
    ['one emoji makes the whole text UCS-2', `${'a'.repeat(100)}\u{1F600}`, { encoding: 'ucs-2', units: 102, segments: 2 }],
    ['70 UCS-2 units fit one segment', '\u4f60'.repeat(70), { encoding: 'ucs-2', units: 70, segments: 1 }],
    ['71 UCS-2 units need two', '\u4f60'.repeat(71), { encoding: 'ucs-2', units: 71, segments: 2 }],
    ['134 UCS-2 units are two segments', '\u4f60'.repeat(134), { encoding: 'ucs-2', units: 134, segments: 2 }],
    ['135 UCS-2 units are three', '\u4f60'.repeat(135), { encoding: 'ucs-2', units: 135, segments: 3 }],
    ['a curly quote is not GSM-7', 'it\u2019s', { encoding: 'ucs-2', units: 4, segments: 1 }],
    ['an arrow is not GSM-7', 'a \u2192 b', { encoding: 'ucs-2', units: 5, segments: 1 }],
    ['an accent of the GSM-7 table stays GSM-7', '\u00e9\u00e8\u00f9\u00f2\u00c7', { encoding: 'gsm-7', units: 5, segments: 1 }],
  ];
  for (const [name, text, expected] of cases) {
    test(name, () => {
      const result = smsSegments(text);
      assert.equal(result.encoding, expected.encoding);
      assert.equal(result.units, expected.units);
      assert.equal(result.segments, expected.segments);
    });
  }

  test('an extension character is never split across two segments', () => {
    // 152 + the euro sign (2) would end the first segment at 154, so the sign starts the second: 306 units become three segments.
    const text = `${'a'.repeat(152)}\u20ac${'a'.repeat(152)}`;
    const result = smsSegments(text);
    assert.equal(result.units, 306);
    assert.equal(result.segments, 3);
  });

  test('a character outside the basic plane is not split across two UCS-2 segments', () => {
    const text = `${'\u4f60'.repeat(66)}\u{1F600}${'\u4f60'.repeat(66)}`;
    const result = smsSegments(text);
    assert.equal(result.units, 134);
    assert.equal(result.segments, 3);
  });

  test('reports the size of one segment', () => {
    assert.equal(smsSegments('a').perSegment, 160);
    assert.equal(smsSegments('a'.repeat(200)).perSegment, 153);
    assert.equal(smsSegments('\u4f60').perSegment, 70);
    assert.equal(smsSegments('\u4f60'.repeat(100)).perSegment, 67);
  });
});
