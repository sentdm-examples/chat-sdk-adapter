# How do I receive replies in a Chat SDK bot?

Point a Sent webhook at the route that calls `bot.webhooks.sent(request)`. The adapter verifies the signature, drops duplicates, and hands each `message.received` event to your handlers as a message in a thread.

## The route

```ts
// Next.js: app/api/webhooks/[platform]/route.ts
import { after } from 'next/server';
import { bot } from '@/lib/bot';

export async function POST(request: Request, context: { params: Promise<{ platform: string }> }) {
  const { platform } = await context.params;
  const handler = bot.webhooks[platform as 'sent'];
  if (!handler) return new Response('Unknown platform', { status: 404 });
  return handler(request, { waitUntil: (task) => after(() => task) });
}
```

Any framework that gives you a web `Request` works the same way. `examples/serve.ts` shows the same thing on Node's `http` module. Register the address with Sent as described in [How do I register the webhook and use a sender profile?](how-do-i-register-the-webhook-and-use-a-sender-profile.md).

## What the adapter checks, in order

1. The method is POST, and a signing secret is configured. Without a secret the answer is 503.
2. The body is under 1 MiB and is read as bytes.
3. The signature headers are present (`webhook-id`, `webhook-timestamp`, `webhook-signature` for a version 2 webhook, `x-webhook-*` for version 1), the timestamp is within 5 minutes of the clock, and the HMAC-SHA256 of `id.timestamp.body` matches one of the configured secrets. Anything else is a 401 with one fixed body, so a forger learns nothing from it.
4. The event names an account the adapter owns. An inheritable webhook also delivers the events of sender profiles, and an event of another account is acknowledged with 200 and ignored.
5. The event is new. The duplicate key is built from fields inside the signed body: `in:<message_id>` for an inbound message, `msg:<message_id>:<status>` for a status event, and the contact, event and time for a consent signal. The `x-webhook-event-id` header of a version 1 webhook is not signed, so it is not used.
6. The event is applied. If that fails, the claim is released and the answer is 500, so Sent's retry is applied.

## What your handler sees

```ts
bot.onNewMention(async (thread, message) => {
  message.author.userId;   // '+12125550142', the contact
  thread.id;               // 'sent:sms:12125550142'
  message.text;            // plain text, not read as Markdown
  message.attachments;     // pictures of an MMS, downloaded with the guarded downloader
});
```

A text thread is a direct message, so every text is a mention: the first one reaches `onNewMention`, and after `thread.subscribe()` the next ones reach `onSubscribedMessage`. A thread is one number on one channel, so a person who texts and also writes on WhatsApp has two threads. A number of a sender profile has the profile id as a third part of the thread id.

STOP, START and HELP, and the keywords you set in the Sent dashboard, are answered by Sent's consent engine. The adapter does not pass them to your handlers unless you set `forwardKeywords: true`. See [How do I handle STOP and START?](how-do-i-handle-stop-and-start.md).

## Reading the history

`thread.messages`, `thread.allMessages` and `adapter.fetchMessages(threadId, { limit, cursor, direction })` read `GET /v3/conversations`. Sent lists every message of the account, newest first, so the adapter pages through the account and keeps the messages of the thread's number and channel. One read goes through at most `historyMaxPages` pages (5) of `historyPageSize` messages (100) and returns a cursor to go on. A message the bot sent is marked `author.isMe`.
