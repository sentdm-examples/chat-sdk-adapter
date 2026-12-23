import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { SentFormatConverter } from '../src/format.ts';

const sms = new SentFormatConverter('sms');
const whatsapp = new SentFormatConverter('whatsapp');

describe('Markdown to text for SMS', () => {
  const cases: [string, string, string][] = [
    ['bold and italic lose their marks', '**bold** and _italic_', 'bold and italic'],
    ['a link shows its address', 'See [our page](https://example.com/p).', 'See our page (https://example.com/p).'],
    ['a link whose text is the address shows it once', '<https://example.com>', 'https://example.com'],
    ['a list gets bullets', '- one\n- two', '\u2022 one\n\u2022 two'],
    ['an ordered list keeps its numbers', '1. one\n2. two', '1. one\n2. two'],
    ['paragraphs are separated by a blank line', 'One.\n\nTwo.', 'One.\n\nTwo.'],
    ['code keeps its text', 'Run `npm test` now', 'Run npm test now'],
    ['a code block keeps its lines', '```\nline 1\nline 2\n```', 'line 1\nline 2'],
    ['an image shows its address', '![the logo](https://example.com/l.png)', 'the logo (https://example.com/l.png)'],
    ['a quote keeps its text', '> quoted', 'quoted'],
  ];
  for (const [name, markdown, expected] of cases) test(name, () => assert.equal(sms.fromMarkdown(markdown), expected));

  test('a card becomes its title and its text, one to a line', () => {
    const text = sms.renderPostable({ card: { type: 'card', title: 'Order 42', children: [{ type: 'text', content: 'Ready for pickup' }] } });
    assert.equal(text, 'Order 42\nReady for pickup');
  });
});

describe('Markdown to text for WhatsApp', () => {
  const cases: [string, string, string][] = [
    ['bold uses one asterisk', '**bold**', '*bold*'],
    ['italic uses underscores', '*soft*', '_soft_'],
    ['strikethrough uses one tilde', '~~old~~', '~old~'],
    ['inline code keeps its backticks', 'run `npm test`', 'run `npm test`'],
    ['a code block keeps its fences', '```\nx = 1\n```', '```x = 1```'],
    ['a link shows its address', '[page](https://example.com)', 'page (https://example.com)'],
    ['a marked word inside a link keeps its mark', '[**page**](https://example.com)', '*page* (https://example.com)'],
  ];
  for (const [name, markdown, expected] of cases) test(name, () => assert.equal(whatsapp.fromMarkdown(markdown), expected));
});

describe('text that arrives from a contact', () => {
  test('is not read as Markdown', () => {
    const parsed = sms.parseIncoming('*not bold* and _not italic_ and # not a heading');
    assert.equal(parsed.text, '*not bold* and _not italic_ and # not a heading');
  });

  test('keeps line breaks and splits blocks at blank lines', () => {
    const parsed = sms.parseIncoming('line one\nline two\n\nsecond block');
    assert.equal(parsed.formatted.children.length, 2);
    assert.match(parsed.text, /line one\nline two/);
  });

  test('turns a bare address into a link, and nothing else', () => {
    const parsed = sms.parseIncoming('see https://example.com/a?b=1 now');
    assert.equal(JSON.stringify(parsed.formatted).includes('"type":"link"'), true);
    assert.equal(parsed.text, 'see https://example.com/a?b=1 now');
  });

  test('a text of ten thousand line breaks is read at once', () => {
    const started = Date.now();
    const parsed = sms.parseIncoming(`a${'\n'.repeat(10_000)}b`);
    assert.ok(Date.now() - started < 500);
    assert.equal(parsed.formatted.children.length, 2);
  });

  test('an empty text is an empty message', () => {
    assert.equal(sms.parseIncoming('').text, '');
  });

  test('keeps emoji and every script', () => {
    const text = 'Hola \u{1F44B} \u4f60\u597d \u0645\u0631\u062d\u0628\u0627';
    assert.equal(sms.parseIncoming(text).text, text);
  });

  test('a very long text is kept as it is and not parsed', () => {
    const text = `${'word '.repeat(5000)}`.trim();
    assert.equal(sms.parseIncoming(text).text, text);
  });
});
