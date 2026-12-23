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
