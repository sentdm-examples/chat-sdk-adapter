# FAQ

**What does the adapter give a Chat SDK bot?**

A bot that works over SMS and WhatsApp on Sent. Texts arrive as messages in threads, `thread.post` sends texts, and the adapter handles the signed webhook, duplicates, STOP, the WhatsApp window and long replies.

**What is a thread?**

One phone number on one channel: `sent:sms:12125550142` or `sent:whatsapp:12125550142`. A number of a sender profile adds the profile id at the end.

**Does every text reach `onNewMention`?**

The first one does, because a text thread is a direct message. After `thread.subscribe()` the next ones reach `onSubscribedMessage`. STOP, START and HELP are answered by Sent and are not passed to your handlers.

**Why did my WhatsApp reply throw `SentWindowClosedError`?**

The contact has not written on WhatsApp in the last 24 hours. Send an approved template with `postTemplate`, or set `windowFallback`. See [How do I use WhatsApp templates when the window is closed?](how-do-i-use-whatsapp-templates-when-the-window-is-closed.md).

**Why does a template send say Template not found for a profile?**

A sender profile sees only its own templates, so a template of the organization is not found under `x-profile-id`. Create it in the profile, or set `templateScope: 'organization'`. See [Why does my template send say Template not found for a sender profile?](why-does-my-template-send-say-template-not-found-for-a-sender-profile.md).

**Why do I get nothing for texts to the WhatsApp number?**

On many accounts the WhatsApp number belongs to a sender profile, and the events of a profile reach an organization webhook only when the webhook is inheritable. See [How do I register the webhook and use a sender profile?](how-do-i-register-the-webhook-and-use-a-sender-profile.md).

**How do I send once when my code retries?**

Pass `idempotencyKey` to `adapter.postMessage`. Sent returns the first answer again for 24 hours.

**What happens when Sent is busy?**

A 429, a 5xx and a connection error are retried up to 3 times with the same idempotency key, after the `Retry-After` of Sent or 0.5 s, 1 s and 2 s. If it does not clear, the call throws `AdapterRateLimitError` or `NetworkError`.

**Is the adapter published on npm?**

The package name is `chat-adapter-sent`, the pattern Chat SDK sets for community adapters. Install it from this repository with `npm install github:sentdm-examples/chat-sdk-adapter`. The build runs on install.

**Can I run it without an account?**

Yes. `npm run demo` runs the console, the bot, the adapter and a mock of Sent. See [How do I test a Chat SDK bot without a Sent account?](how-do-i-test-a-chat-sdk-bot-without-a-sent-account.md).

**Which Node and which `chat`?**

Node 22.13 or newer. `chat` 4.49 or newer in the 4.x line, a peer dependency.

**How are inbound webhooks verified, and what are Standard Webhooks?**

Standard Webhooks is an open signing scheme: an HMAC-SHA256 over `id.timestamp.body` with a base64 secret. Sent signs its webhooks that way, and the adapter checks the signature over the raw bytes and a five minute window before it reads the body. See [How do I verify a Standard Webhooks signature in TypeScript?](how-do-i-verify-a-standard-webhooks-signature-in-typescript.md).

**How long can a text be, and how does the adapter split it?**

A reply over 1600 characters on SMS, or 4096 on WhatsApp, is split into parts that never cut an emoji in half. See [How do I split a long SMS into 1600 character parts without breaking emoji?](how-do-i-split-a-long-sms-into-1600-character-parts-without-breaking-emoji.md).

**Can one bot answer on SMS and on WhatsApp?**

Yes. One adapter serves both, and each number on each channel is its own thread. See [How do I run one bot on SMS and WhatsApp with one thread per phone number?](how-do-i-run-one-bot-on-sms-and-whatsapp-with-one-thread-per-phone-number.md).

**Are there other Chat SDK adapters for SMS and WhatsApp?**

Yes, community adapters are listed on [chat-sdk.dev](https://chat-sdk.dev). This one is for teams that use Sent as the provider and want one adapter for both channels, with an offline mock. It does not send files, cards or buttons, see [Limitations](limitations.md).
