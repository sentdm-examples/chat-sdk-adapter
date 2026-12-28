# How do I verify a Standard Webhooks signature in TypeScript?

Compute an HMAC-SHA256 over `{webhook-id}.{webhook-timestamp}.{raw body}` with the base64 decoded signing secret, compare it in constant time with the `v1,` signatures of the `webhook-signature` header, and reject a timestamp that is more than five minutes from your clock. Sent signs its webhooks this way, which is the [Standard Webhooks](https://github.com/standard-webhooks/standard-webhooks) scheme, and `verifyWebhook` in this package does all of it.

## Verify a request

```ts
import { verifyWebhook } from 'chat-adapter-sent';

export async function POST(request: Request): Promise<Response> {
  const raw = new Uint8Array(await request.arrayBuffer()); // the bytes as they arrived, before any JSON.parse
  const result = verifyWebhook(raw, request.headers, [process.env.SENT_DM_WEBHOOK_SECRET ?? '']);
  if (!result.ok) return new Response('Unauthorized', { status: 401 });
  const event = JSON.parse(new TextDecoder().decode(raw));
  return Response.json({ received: event.type });
}
```

`result.reason` is `no_secret`, `missing_headers`, `bad_timestamp`, `stale` or `mismatch`. Log it, but answer every failure with the same 401, so a forger learns nothing. If you use the adapter with a bot, `bot.webhooks.sent(request)` already does this check, and you do not call `verifyWebhook` yourself.

## What is checked

| Header | Version 2 webhook | Version 1 webhook |
| --- | --- | --- |
| id | `webhook-id` | `x-webhook-id` |
| timestamp, whole seconds | `webhook-timestamp` | `x-webhook-timestamp` |
| signature, `v1,{base64}` | `webhook-signature` | `x-webhook-signature` |

The secret is the signing secret Sent shows once, when the webhook is created. The `whsec_` prefix is dropped and the rest is base64 decoded. Pass several secrets while one is rotated: the request is valid when any of them matches any of the space separated signatures in the header. Every secret and every signature is compared, so the time taken does not say which one matched.

## Why the raw body

The signature covers the bytes Sent sent. A body that was parsed and written out again can differ in a space or the order of keys, and then a genuine event fails. Read the bytes first, verify, and only then parse.

## Try it

```bash
npm install
npm test -- tests/signature.test.ts
```

The tests hold the published Standard Webhooks vector and more: a genuine request, a changed body, a stale timestamp, a missing header, two secrets, and a version 1 webhook. [Security](security.md) lists every check the webhook route makes, and [How do I receive replies in a Chat SDK bot?](how-do-i-receive-replies-in-a-chat-sdk-bot.md) shows the route.
