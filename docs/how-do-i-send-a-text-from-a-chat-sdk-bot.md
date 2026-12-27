# How do I send a text from a Chat SDK bot?

Add the adapter to your `Chat` instance and call `thread.post(...)` in a handler. The adapter sends the text with `POST /v3/messages`, pinned to the channel of the thread, with an idempotency key.

## A bot in one file

```ts
import { createMemoryState } from '@chat-adapter/state-memory';
import { Chat } from 'chat';
import { createSentAdapter } from 'chat-adapter-sent';

export const bot = new Chat({
  userName: 'my-bot',
  adapters: { sent: createSentAdapter() }, // reads SENT_DM_API_KEY and SENT_DM_WEBHOOK_SECRET
  state: createMemoryState(),
  concurrency: 'queue', // a customer who sends two texts in a row gets both answered
});

bot.onNewMention(async (thread, message) => {
  await thread.subscribe();
  await thread.post(`Hi, you said: ${message.text}`);
});

bot.onSubscribedMessage(async (thread, message, context) => {
  for (const earlier of context?.skipped ?? []) await thread.post(`You said: ${earlier.text}`);
  await thread.post(`You said: ${message.text}`);
});
```

Chat SDK drops a text that arrives while the handler of its thread is still running, unless `concurrency` is `'queue'`. A customer who sends two texts in a row would get one answer. With `'queue'` the handler runs again for the latest text and gets the ones in between as `context.skipped`.

`createSentAdapter()` throws when `SENT_DM_API_KEY` is not set, and it runs when this module is loaded. `next build` loads each route to collect its data, so the build fails with "The Sent API key is required" unless the key is in the build environment (`.env.local`, or the host's build settings). To build without the key, wrap the bot in a function and call it on the first request: `let bot; export const getBot = () => (bot ??= makeBot());`.

`thread.post` takes a string, `{ markdown }`, `{ raw }`, `{ ast }` or a card. SMS shows no formatting, so Markdown is sent as plain text and a link is written as `label (url)`. On WhatsApp `**bold**`, `_italic_` and `~~strike~~` become WhatsApp's `*bold*`, `_italic_` and `~strike~`. A plain string and `{ raw }` are sent as they are.

## Texting someone first

A thread is one number on one channel, and `openDM` builds its id:

```ts
const adapter = bot.getAdapter('sent');
const threadId = await adapter.openDM('+12125550142');             // SMS
const onWhatsApp = await adapter.openDM('whatsapp:+12125550142');  // WhatsApp
await bot.thread(threadId).post('Your visit is booked for 9:30.');
```

Numbers are normalized to E.164. A number without `+` or `00` needs `defaultCountry: 'US'` (or another country code) in the options, because a bare ten digit number belongs to a different country in every market.

Sent decides who may be texted. On SMS a free text needs a contact who has replied at least once, or an approved template sent in the last 7 days. Without either, Sent accepts the request and then ends the message as `BLOCKED` with `CONVERSATION_TEMPLATE_REQUIRED`. Send a template first, see [How do I use WhatsApp templates when the window is closed?](how-do-i-use-whatsapp-templates-when-the-window-is-closed.md).

## Long replies

A reply over 1600 characters on SMS (4096 on WhatsApp) is split into several messages. The cut goes after a blank line, a line break, the end of a sentence or a space, in that order, and never inside an emoji, a flag, an accented letter made of two code points or a surrogate pair. The limit counts UTF-16 code units, so an emoji counts 2 and no part is ever over the limit by any count. Change it with `smsMaxLength` and `whatsappMaxLength`.

`smsSegments(text)` tells how Sent bills an SMS: `{ encoding: 'gsm-7' | 'ucs-2', units, segments }`. One character outside GSM-7, such as an emoji or a curly quote, makes the whole message UCS-2, which holds 70 characters instead of 160.

## Sending once, however often you call

Each send carries an `Idempotency-Key`. Without one, every `thread.post` gets a new random key, so two posts are two messages. To make a repeated call send once, pass your own key on the adapter:

```ts
await adapter.postMessage(threadId, 'Pay by Friday', { idempotencyKey: `invoice-${invoice.id}` });
```

Sent returns the first answer again for 24 hours, so the second call returns the same message id. The parts of a long reply use the key with `-1`, `-2` and so on added, so a retry of a half sent reply sends only the parts that are missing. A key must be 1 to 240 letters, digits, hyphens or underscores: Sent ignores any other key and sends without idempotency, so the adapter refuses it.

## What the call returns, and what happens next

`postMessage` returns `{ id, threadId, raw }`. `raw.receipts` has one entry per part with the message id, the channel and the text. Delivery is asynchronous: Sent reports `QUEUED`, `ROUTED`, `SENT` and `DELIVERED`, or `FAILED`, `FILTERED` or `BLOCKED` with a code and a sentence, as webhook events. Read them with:

```ts
adapter.onMessageStatus((state, change) => console.log(state.id, change.status, state.reasonCode));
const state = await adapter.getMessageState(messageId);          // status, reason, history
await adapter.waitForStatus(messageId, (s) => s.status === 'DELIVERED', 30_000);
```

An event that arrives late (a `SENT` after a `DELIVERED`) is kept in the history with `applied: false` and does not move the status back.

## Errors

| Error | When |
| --- | --- |
| `ValidationError` | An empty text, a file, a bad number or key, or Sent's 400 and 422, with Sent's code in the message |
| `AuthenticationError`, `PermissionError`, `ResourceNotFoundError` | Sent's 401, 403 and 404 |
| `AdapterRateLimitError` | A 429 that did not clear after the retries, with `retryAfter` in seconds |
| `NetworkError` | No answer, or a 5xx after the retries |
| `SentOptedOutError`, `SentWindowClosedError` | The adapter refused before calling Sent, see the pages on STOP and on templates |

`sentErrorDetails(error)` returns the HTTP status, Sent's error code and the request id. A 429, a 5xx and a connection error are retried up to 3 times with the same idempotency key, after the time in `Retry-After` or 0.5 s, 1 s and 2 s with jitter. A `Retry-After` longer than `maxBackoffMs` (30 s) is not waited for.
