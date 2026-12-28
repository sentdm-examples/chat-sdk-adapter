# How do I split a long SMS into 1600 character parts without breaking emoji?

Call `splitText(text)`. It returns parts of at most 1600 UTF-16 code units, cut after a blank line, a line break, the end of a sentence or a space, and never inside an emoji, a flag or a letter with an accent. `thread.post` and `adapter.postMessage` call it for you, so a long reply goes out as several messages in order.

## Split a text

```ts
import { smsSegments, splitText } from 'chat-adapter-sent';

const text = 'a'.repeat(1599) + '😀 end of the text';
const parts = splitText(text); // limit 1600 by default
console.log(parts.map((part) => part.length)); // [1599, 18]
console.log(parts[1]);                         // '😀 end of the text'

console.log(smsSegments('a'.repeat(1599) + '😀'));
// { encoding: 'ucs-2', units: 1600, segments: 24, perSegment: 67 }
```

The emoji starts at the last unit of the first part and takes two units, so it would be cut in half at 1600. The cut goes before it instead, and it opens the second part. The parts hold every character of the text, in order, and none is empty.

## The limits

A part on SMS is at most 1600 units and a part on WhatsApp at most 4096. Change them with `smsMaxLength` and `whatsappMaxLength`, or pass a limit as the second argument of `splitText`. A single character that is longer than the limit is cut between code points as a last resort, never inside a surrogate pair.

## What it costs

An SMS is billed by segment. One character outside the GSM-7 alphabet, such as an emoji or a curly quote, makes the whole text UCS-2, which holds 70 characters in one segment and 67 in each segment of a longer one, against 160 and 153. `smsSegments(text)` counts the segments before you send, so you can shorten a text that is a segment over.

## Try it

```bash
npm install
npm test -- tests/split.test.ts
```

[How do I send a text from a Chat SDK bot?](how-do-i-send-a-text-from-a-chat-sdk-bot.md) shows the whole send, and [Limitations](limitations.md) lists what the adapter does not do.
