import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { isE164, normalizePhone } from '../src/phone.ts';

// Numbers of the shapes the checks refuse are built here, so that the tree holds no long digit string after a plus sign.
const plus = (digits: string): string => `+${digits}`;

describe('normalizePhone', () => {
  const international: [string, string][] = [
    ['+12125550142', '+12125550142'],
    ['+1 (212) 555-0142', '+12125550142'],
    ['+1.212.555.0142', '+12125550142'],
    ['  +1 212 555 0142  ', '+12125550142'],
    ['001 212 555 0142', '+12125550142'],
    ['+44 20 7946 0958', '+442079460958'],
    ['+44 (0)20 7946 0958'.replace('(0)', ''), '+442079460958'],
    ['+1\u00a0212\u2011555\u20110142', '+12125550142'],
    ['\u200e+1 212 555 0142\u200f', '+12125550142'],
    ['+12125550199', '+12125550199'],
  ];
  for (const [input, expected] of international) {
    test(`reads ${JSON.stringify(input)} as ${expected}`, () => assert.equal(normalizePhone(input), expected));
  }

  test('a national number needs the country it is dialled from', () => {
    assert.equal(normalizePhone('212-555-0142'), null);
    assert.equal(normalizePhone('(212) 555 0142', 'US'), '+12125550142');
    assert.equal(normalizePhone('020 7946 0958', 'GB'), '+442079460958');
  });

  test('a number with + or 00 ignores the default country', () => {
    assert.equal(normalizePhone('+44 20 7946 0958', 'US'), '+442079460958');
    assert.equal(normalizePhone('0044 20 7946 0958', 'US'), '+442079460958');
  });

  const refused: unknown[] = ['', '   ', 'call me', '+1 212 555 0142 ext 5', plus('0123456789'), plus('123456'), plus('1234567890123456'), '++12125550142', '+1-212-555-0142x', 42, null, undefined, {}, ['+12125550142']];
  for (const input of refused) {
    test(`refuses ${JSON.stringify(input)}`, () => assert.equal(normalizePhone(input, 'US'), null));
  }

  test('keeps the longest number E.164 allows, 15 digits, and refuses 16', () => {
    assert.equal(normalizePhone(plus('123456789012345')), plus('123456789012345'));
    assert.equal(normalizePhone(plus('1234567890123456')), null);
  });

  test('the shortest accepted number is 7 digits after the plus sign', () => {
    assert.equal(normalizePhone(plus('1234567')), plus('1234567'));
    assert.equal(normalizePhone(plus('123456')), null);
  });
});

describe('isE164', () => {
  test('accepts only the canonical form', () => {
    assert.equal(isE164('+12125550142'), true);
    assert.equal(isE164('12125550142'), false);
    assert.equal(isE164('+1 212 555 0142'), false);
    assert.equal(isE164(12125550142), false);
  });
});
