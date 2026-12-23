# Architecture

Which file decides what, and the steps of a text in each direction.

## Files

| File | Decides |
| --- | --- |
| `src/adapter.ts` | `SentAdapter`, the object Chat SDK holds. Webhook handling, posting, templates, history, thread status, listeners |
| `src/sent-client.ts` | The only file that imports the Sent SDK. `send`, `me`, `listMessages` and `getMessage` behind the `SentApi` interface, with the retries and the backoff |
| `src/signature.ts` | The HMAC check of a webhook, the replay window, version 1 and version 2 headers, rotation with several secrets |
| `src/events.ts` | Reads a webhook body into an inbound message, a status event or a consent signal, and builds the duplicate key from the signed body |
| `src/state.ts` | What the adapter keeps in the state adapter of Chat SDK: claims, message states, consent, the last text of each contact |
| `src/window.ts` | The WhatsApp 24 hour window as `open`, `closed` or `unknown` |
| `src/thread-id.ts` | `sent:<channel>:<digits>` and the profile part. The only place that builds or reads a thread id |
| `src/split.ts` | Splitting a long reply at 1600 or 4096 code units, never inside a character, and counting SMS segments |
| `src/format.ts` | Markdown to plain text for SMS and to WhatsApp marks, and a contact's text to an AST |
| `src/history.ts` | Paging `GET /v3/conversations` for the messages of one thread, with cursors |
| `src/keywords.ts` | The opt out, opt in and help keywords |
| `src/phone.ts` | E.164 normalization |
| `src/errors.ts` | Sent's errors as Chat SDK adapter errors, with Sent's code and request id |
| `src/config.ts` | The options and the environment variables, checked when the adapter is made |
| `scripts/mock-sent.ts` | The offline stand in for Sent, used by the demo, the tests and the browser suite |
| `examples/` | The echo bot, the FAQ bot, and the console page that shows the adapter working |

## A text from a contact

1. The contact texts a number of the account. Sent POSTs `message.received` to the webhook, signed.
2. `handleWebhook` checks the method, the secret and the size, then the headers, the five minute window and the HMAC over the raw bytes. Any failure is a 401 with one body.
3. `parseEvent` reads the body. The account in `payload.account_id` is compared with the adapter's own account and the profiles it accepts. Another account is acknowledged and ignored.
4. `dedupeKey` builds `in:<message_id>`, and `SentStore.claim` takes it with `setIfNotExists`. A second delivery answers `{ ok: true, duplicate: true }`.
5. A compliance keyword sets the consent and stops here. Any other text updates the last text time of the contact on that channel, which is the WhatsApp window, and goes to `chat.processMessage` as a `Message` in the thread `sent:<channel>:<digits>`.
6. The webhook answers 200 at once. Chat SDK acquires the thread lock, routes to `onNewMention` or `onSubscribedMessage`, and runs your handler in the background (`waitUntil`).

## A reply from the bot

1. `thread.post(...)` calls `postMessage(threadId, message)`.
2. The thread id is decoded. Files are refused. The message is rendered for the channel and checked for emptiness. The idempotency key is made or checked.
3. Consent is read. A contact who opted out is refused with `SentOptedOutError`.
4. On WhatsApp the window is read. A closed window is refused with `SentWindowClosedError`, or the fallback template is sent in place of the text.
5. The text is split into parts that fit the channel. Each part is sent with `messages.send`, pinned to the channel, with its own key and with `x-profile-id` when the thread or the options name a profile.
6. Each receipt is recorded as `QUEUED` in the message state. The status events that follow move the state forward and are never allowed to move it back.

## Where the state lives

Everything the adapter remembers is in the `StateAdapter` of the `Chat` instance (`sent:seen:*`, `sent:msg:*`, `sent:contact:*`, `sent:inbound:*`), so every instance of a deployment sees the same thing and the state survives a restart with Redis or Postgres. With the memory state a restart forgets it. The window is then read again from Sent's history, and consent is learned again from the next STOP, event or filtered message. Read and write of one record is done under a lock of the state adapter, so two events of one message that arrive together are both kept.

On Vercel the functions share no memory, so the deployed bot (`examples/vercel/bot.ts`, behind `api/webhooks/sent.ts`) takes its state from `createPostgresState` of `@chat-adapter/state-pg`, which reads `POSTGRES_URL`. The console wraps the adapter as `ObservedAdapter`, and with `persist` set it also writes each customer line, bot line and log entry to that state with `appendToList`, so `api/state.ts` on any instance shows what another instance handled. Without a database the route answers 503 instead of answering a retried webhook twice.

The adapter also writes `optedOut` and `optedOutAt` into `thread-state:<threadId>`, the key Chat SDK uses for `thread.state`, so a handler can read them.
