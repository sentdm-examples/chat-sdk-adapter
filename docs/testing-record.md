# Testing record

What ran, when, and with what result. Counts are what the runners printed.

## What the suites are

- `npm test` runs `tests/*.test.ts` with Node's test runner. It covers the signature check against the published Standard Webhooks vector, replay and duplicates, version 1 and version 2 headers, event parsing, message states and consent, thread ids, E.164, splitting and SMS segments, formatting, sending (idempotency, templates, the WhatsApp window, opt outs, profile header, error mapping, 429 and 5xx backoff), history and cursors, the example bots, the console server, the mock of Sent, the setup script, and guards over the tree. The adapter runs with the real `chat` package, the real `@sentdm/sentdm` SDK over http, and a mock of Sent that signs its webhooks.
- `npm run e2e` runs Playwright against `npm run demo`: the console, the FAQ bot, the adapter and the mock of Sent in one process. Chrome runs the full suite at desktop width, and the specs named `*.phone.spec.ts` at 390 by 844 with touch. Firefox, WebKit and WebKit with an iPhone 13 profile run the smoke subset (`E2E_GROUP=engines`).
- Everything above is simulated at the edge: Sent is a mock, and the phone is a form on a page. None of it calls Sent.

## Research

| Date | What | Result |
| --- | --- | --- |
| 2026-12-23 | Chat SDK on npm | `chat` 4.49.0 and `@chat-adapter/shared` 4.49.0, published 2026-12-14. The adapter is written against those. Community adapters are published as `chat-adapter-<platform>` or `@scope/chat-adapter-<platform>`, and `chat-adapter-sent` is free on npm |
| 2026-12-23 | The Chat SDK repository, `packages/chat` and the building and testing guides for adapters | The `Adapter` interface, the thread id rule `{adapter}:{channel}:{thread}`, `processMessage` with `waitUntil`, the state adapter API. The head of the repository is newer than the npm release: `PlainTextFormatConverter` and `singleNativePage` are not in 4.49.0, so the adapter does not use them |
| 2026-12-23 | Sent docs: webhook events, signature verification, handling retries, two way conversations, idempotency, rate limits, SMS encoding, opt outs, sender profiles | Field names, the version 2 and version 1 headers, `payload.message_id` and `message_status` as the duplicate keys, the 24 hour WhatsApp window, `BUSINESS_004` as an accepted then filtered send, `Retry-After` on a 429, the inheritable webhook for profile events |

## Runs

| Date | Run | Result |
| --- | --- | --- |
| 2026-12-23 | `npm test` locally | 446 tests passed, 0 failed |
| 2026-12-23 | `npm run e2e` locally, Chrome, no retries: 29 at desktop width, 2 at 390 by 844 with touch | 31 passed, 0 failed |
| 2026-12-23 | `E2E_GROUP=engines`, WebKit and WebKit with an iPhone 13 profile | 5 passed on each |
| 2026-12-23 | The live harness `t13live.mjs` offline selftest | Every check passed. They cover one recipient, the send cap, the profile header only for the chosen profile, no other writes, the tap, the lock file, the redaction, and the template sends of phase h |
| 2026-12-23 | The live harness against the offline mock of Sent (`--dry-run`), headless and with windows, and against the pushed branch | 45 passed, 0 failed. Phase h alone: 12 passed, 0 failed |
| 2026-12-23 | CI on the pull request | `build`, `e2e (chrome)`, `e2e (firefox and webkit smoke)`, `docker (amd64)`, `CodeQL`, `analyze` and `Dependency review` passed. Chrome: 31 passed. Firefox, WebKit and WebKit with an iPhone 13 profile: 5 passed on each, no retries. Code scanning: 0 open alerts |
| 2026-12-23 | Live session, `t13live.mjs --go`, head 408fa2c, one handset. Setup, phase b, phase f, phase g and the final checks | One inheritable webhook was created, and Sent's own test delivery reached the tunnel with a valid signature. Phase b: two `POST /api/send` with one idempotency key returned the same message id, one send counted, the adapter's message state followed `message.queued`, `routed`, `sent` and `delivered` in that order, and the page showed one bubble with `DELIVERED`. Phase f: the history of the adapter, the console and Sent's list were the same for the SMS thread. Phase g: a wrong signature, no signature, another secret and a request 15 minutes old were each answered 401, a signed duplicate was answered 200 `duplicate`, other numbers and an unknown account were dropped at the tap, only `/webhooks/sent` was reachable, and nothing was sent |
| 2026-12-23 | Live session, `t13live.mjs --go`, head 614680a, one handset, the owner present: phases a, b, c, d, f and g and the final checks | Phase a: the SMS `Hello from my phone` reached the console through Sent's signed webhook (channel sms, organization account), the FAQ bot answered, one SMS send was accepted at organization level, the statuses were `QUEUED`, `SENT`, `DELIVERED` (a late `QUEUED` and `ROUTED` were kept and ignored), the page and the adapter agreed, `GET /v3/conversations` listed the text and the reply, and the owner confirmed the reply arrived. Phase b: two POSTs with one idempotency key gave one message id and one counted send, Sent listed exactly one message, the statuses followed queued, routed, sent, delivered, and the owner received exactly one text. Phase c: STOP arrived as a signed `contact.opt_out`, the thread was marked opted out, a send while opted out was refused by the adapter with `SentOptedOutError` `BUSINESS_004` and the guard saw no POST, and the owner received only Sent's own STOP text. START arrived as `contact.opt_in`, the mark cleared, and a send went out and was delivered (`Welcome back, texts are on again.`, confirmed). Phase d: the handset's WhatsApp text arrived with `payload.account_id` of the profile through the inheritable webhook, the bot answered with free text on WhatsApp with `x-profile-id`, the statuses reached `DELIVERED`, `GET /v3/conversations` with the profile header listed the text and the reply while the organization level list did not show the WhatsApp text, the window was open for 24 hours from the text, and the owner confirmed the reply in WhatsApp. Phases f and g and the final checks passed again: the history agreed, every forged delivery was refused, the webhook list was back to 7 and the contact was opted in |

## What the browser tests assert

- A question is answered, and the reply goes from queued to delivered. A long answer goes out as two texts, each with its own status. The same text delivered twice is shown and answered once.
- The first text greets and subscribes the thread, and the next ones are answered without another mention.
- A WhatsApp text is its own thread, from the sender profile, with an open window. After 25 hours the window is closed and a reply is the approved template. A new WhatsApp text opens it again.
- STOP marks the thread and the bot says nothing. A send is refused with `BUSINESS_004`, and START clears the mark.
- Markup in a contact's text is shown as characters and runs nothing, and the page makes no request to another site.
- Every state passes axe (WCAG 2 A and AA with best practices, no rule switched off) at 1280 and 390 pixels, and in the dark theme. The keyboard reaches every control, the skip link works, and every control has a name.

## Defects the tests found

- A profile id in upper case was refused when a thread id was built. It is lowered first.
- The splitter cut at the last space inside the window and ignored a space right after it, and did not return a short text unchanged. Both are fixed, and a property test over random text with emoji, flags and accents checks the parts.
- The message history was sorted by clock time, so the send's own `QUEUED` could sort after `DELIVERED` when the clocks of Sent and the process differed. It is kept in arrival order.
- The scrolling regions of the console could not be reached by keyboard. They are focusable and named.
- After the demo clock jumped 25 hours, webhook events that were still in flight carried the old time and were refused as stale. The jump waits for them first.
- The thread view stayed on the old thread when a text arrived on the other channel. It follows the newest activity until a thread is picked by hand.

## Found in the live runs

- **A template as a sender profile.** The send of `support_follow_up` as the profile of the WhatsApp number answered `404 RESOURCE_002: Template not found`, although the template is approved at the organization level. Read only calls showed the cause: with `x-profile-id`, `GET /v3/templates` lists only the templates the profile made (one of its own and the three auto replies), and the profile fields `inherit_templates` and `allow_template_sharing` read `false`. Sent's guide to sender profiles says contacts and templates are never inherited or shared, and that the two flags are accepted and ignored. The adapter now throws `SentTemplateNotFoundError` with the advice to create the template in the profile, and has the option `templateScope: 'organization'`, which sends the same request again as the organization. The mock of Sent applies the same rule.
- **A check that listed 0 messages.** The harness filtered Sent's list with the time it started the send. The message was listed, but its `created_at` was a few hundred milliseconds before the harness's clock, so the filter dropped it. The filter now allows a minute of difference between the clocks.
- **A page check of phase d.** The check compared the page with the text as the harness matched it (case and a closing mark ignored) and printed only two of its four parts. The page now names the profile in the account line (`Sender profile` and the first 8 characters of its id), the check compares the page with the text as it arrived, requires the account line to hold the first 8 characters of the profile id and the window to read `Open for N h N min`, and prints every part in its note.
- **A start without the owner.** The harness now prints the four texts the owner will send and the texts the owner will receive before it starts, and waits for the owner to press `g` before any phase begins.
