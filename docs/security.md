# Security

What the code checks, and where.

## The webhook

| Check | Where | Result |
| --- | --- | --- |
| The method is POST | `handleWebhook` | 405 with `Allow: POST` |
| A signing secret is configured | `handleWebhook` | 503. The adapter never accepts an unsigned request because a secret is missing |
| The body is at most 1 MiB | `handleWebhook` | 413 |
| The signature headers are complete, the timestamp is whole seconds within 300 seconds of the clock, and the HMAC-SHA256 of `id.timestamp.body` over the raw bytes matches a secret | `verifyWebhook` in `src/signature.ts` | 401 with the same body for every failure |
| The signature is compared in constant time, against every configured secret and every candidate, up to 10 | `verifyWebhook` | The time taken does not say which secret matched |
| Nothing is parsed before the signature is verified | `handleWebhook` | A forged body never reaches `JSON.parse` |
| The event belongs to an account of this adapter | `scopeOf` | Another account: 200 `ignored`, nothing is applied |
| The event is new | `dedupeKey` and `SentStore.claim` | A duplicate: 200 `duplicate` |

The duplicate key is built from the signed body. In a version 1 webhook the `x-webhook-event-id` header is not covered by the signature, so a copy of a captured request could carry another one and be applied twice if the header were the key. It is not used.

## Text from contacts

A contact's text is plain text. It is parsed with a converter that does not read Markdown, so a `*` or an `_` stays what the person typed. In the console page every contact text is written with `textContent`, and a test sends `<img onerror>` and checks that nothing runs. Pictures of an MMS are downloaded with `downloadAttachment` of `@chat-adapter/shared`: https only, no private addresses, a size limit.

## Secrets

The key and the signing secret come from the options or the environment and are never written to a log, an error message or a page. `.env` is ignored by git and by the Docker context. A test fails when the tree holds a signing secret literal, a key, or a phone number outside the fictional range.

## Sending

- Every send has an idempotency key, the same on every retry. A key that Sent would ignore is refused before the send.
- A contact who opted out is never sent to while the adapter knows about it, and the adapter learns from the events and from a filtered message.
- A reply goes out on the channel of the thread. A WhatsApp thread cannot send an SMS and the reverse.
- A reply to a contact of a sender profile carries that profile's id, so a message cannot leave from the organization's number by mistake.

## The console

`examples/console` binds to 127.0.0.1 by default. It has no sign in, because it is a development tool: it shows texts, and in live mode it can send through `/api/send`. Do not expose it. The Docker image runs the FAQ bot, which serves `/webhooks/sent` and `/healthz` only.

A page that is open in the browser of the person who runs the console cannot drive it. A request that changes something must be JSON, which a form on another site cannot send, and its `Origin` must be the console itself. A request whose `Host` is not `localhost`, `127.0.0.1` or `[::1]` is refused, so a name rebound to the machine gets nothing. Every answer carries `X-Content-Type-Options`, `Referrer-Policy` and a `Content-Security-Policy` that allows the console's own script, styles and font only, with no inline script or style. In live mode the state the page reads holds the number masked, in the thread label, the phone and the log, and a thread is named by a handle that is not the number.

On Vercel the page is static and public, so `/api/state` is locked with `SENT_CONSOLE_TOKEN` (see [going live](going-live.md#vercel)): the token is compared in constant time, without it the console is off, and `vercel.json` sends the same headers. The webhook route is not locked, because its signature is its lock.
