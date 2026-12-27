# How do I test a Chat SDK bot without a Sent account?

Run `npm run demo`. It starts a mock of Sent, the adapter, the example bot and a console page with a simulated customer phone in one process. It needs no account, no key and no `.env`, and it sends nothing.

## What is real and what is simulated

Real: the adapter, the Sent SDK it calls, the example bots, the signature check over raw bytes, the duplicate keys, the thread state and the console page.

Simulated: Sent. `scripts/mock-sent.ts` answers the v3 API shapes the adapter uses (`/v3/me`, `/v3/messages`, `/v3/conversations`, `/v3/templates`, `/v3/profiles`), enforces Sent's conversation rules (the WhatsApp 24 hour window, the SMS rule, opt outs), walks each accepted send through `QUEUED`, `ROUTED`, `SENT` and `DELIVERED`, and posts each event as a signed webhook. It posts each event once and does not retry. Nothing is delivered to a phone. The phone is a form on the page.

## A walk through

1. `npm run demo` prints the address. Open it. The page is the developer view, with the test controls used below. Add `?view=present` to the address for the clean view that the README images show: the business, the customer panel with STOP and START, the conversation and a thread card.
2. Send `What are your hours?` on SMS. The bot answers, and the reply goes from `QUEUED` to `DELIVERED`.
3. Send `SERVICES`. The answer is longer than 1600 characters, so it goes out as two texts.
4. Press Deliver the next text twice, and send a text. The customer's text shows once and the bot answers once.
5. Send on WhatsApp. It is a separate thread, from the sender profile of the mock, with an open window.
6. Press Skip 25 hours. The window turns to `Closed`. Press Send a follow up: it is a text from the business, sent through the adapter to the thread on screen. On WhatsApp with the window closed it goes out as the approved template, and the log says so. Or send a text on WhatsApp again, which opens the window.
7. Press Text STOP. The thread shows `Opted out: Yes`. Press Send a follow up: the adapter refuses it with `BUSINESS_004`, the page says so, and nothing reaches Sent. Text START to clear it.

## Using the mock in your own tests

```ts
import { startMock, MOCK_API_KEY } from './scripts/mock-sent.ts';
import { createSentAdapter } from 'chat-adapter-sent';

const secret = ['whsec', Buffer.from('a secret for the test').toString('base64')].join('_');
const mock = await startMock({ webhookSecret: secret, webhookUrl: 'http://127.0.0.1:3000/webhooks/sent' });
const adapter = createSentAdapter({ apiKey: MOCK_API_KEY, baseUrl: mock.url, webhookSecret: secret });

await mock.inbound({ from: '+12125550142', text: 'Hello' });     // a signed message.received event
await mock.settle();                                              // every status event has been posted
```

| Control route | Use |
| --- | --- |
| `POST /mock/inbound` | `{ from, text, channel, account, at, times }`: a text from a contact. `times: 3` posts the event three times, as a retry would. STOP and START change consent as Sent does |
| `POST /mock/status` | `{ messageId, status, reasonCode, reason }`: set a status and post its event, in any order |
| `POST /mock/faults` | `{ status, times, retryAfterSeconds, path }`: answer the next requests with an error, for example a 429 with `Retry-After` |
| `POST /mock/webhook` | `{ url, secret, version }`: where events go, and whether they are signed as version 1 or 2 |
| `POST /mock/clock` | `{ advanceMs }`: move the clock of the mock |
| `GET /mock/state` | Messages, contacts, deliveries and every request the adapter made |

In a unit test that does not need HTTP, pass `api` to `createSentAdapter` to replace the Sent API with your own object (`SentApi`), and post signed bodies to `bot.webhooks.sent` yourself with `signPayload` from the package. A signing secret is built at run time in the tests of this repository, so no file holds a literal that looks like a real one.

## Sandbox mode of Sent

`sandbox: true` (or `SENT_SANDBOX=true`) makes real Sent validate every send and deliver nothing. A simulated message id refers to no stored message, so the mode tests your key and your request shapes against the real API, and not the inbound path or the delivery receipts. Every simulated response carries the header `X-Sandbox: true`. See [Sent's guide to sandbox mode](https://docs.sent.dm/start/guides/testing-with-sandbox-mode).
