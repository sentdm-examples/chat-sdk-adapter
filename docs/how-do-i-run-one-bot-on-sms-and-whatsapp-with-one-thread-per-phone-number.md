# How do I run one bot on SMS and WhatsApp with one thread per phone number?

Register one adapter and write your handlers once. Each phone number on each channel is its own Chat SDK thread, with the id `sent:<channel>:<digits>`, so a person who texts and also writes on WhatsApp has two threads, and a reply always goes out on the channel of the thread it is posted in.

## One adapter, two channels

```ts
import { createMemoryState } from '@chat-adapter/state-memory';
import { Chat } from 'chat';
import { createSentAdapter, decodeThreadId } from 'chat-adapter-sent';

const bot = new Chat({
  userName: 'my-bot',
  adapters: { sent: createSentAdapter() },
  state: createMemoryState(),
  concurrency: 'queue',
});

bot.onNewMention(async (thread, message) => {
  await thread.subscribe();
  const { channel, phone } = decodeThreadId(thread.id); // 'sms' or 'whatsapp'
  await thread.post(`Hi ${phone}, you wrote on ${channel}: ${message.text}`);
});
```

`bot.webhooks.sent` is the one route for both channels. Sent posts each inbound text to it, and the adapter builds the thread from the number and the channel of the event.

## The thread id

| Who writes | Thread id |
| --- | --- |
| A phone on SMS | `sent:sms:12125550142` |
| The same phone on WhatsApp | `sent:whatsapp:12125550142` |
| A number of a sender profile | `sent:whatsapp:12125550142:<profile id>` |

`encodeThreadId({ channel: 'sms', phone: '+12125550142' })` builds the first one, and `decodeThreadId` reads one back. The profile id is the third part, so a reply to a sender profile's number goes out as that profile.

## What stays apart

The state is kept per thread. The WhatsApp 24 hour window is read for the WhatsApp thread only, and a reply on one channel never moves to the other. If you want the same person on both channels to be one customer in your own data, key your records by the phone number in `decodeThreadId(thread.id).phone`.

## Try it

```bash
npm run demo
```

The console shows an SMS thread and a WhatsApp thread of one simulated customer, each with its own state. [Architecture](architecture.md) lists which file builds the thread, and [How do I receive replies in a Chat SDK bot?](how-do-i-receive-replies-in-a-chat-sdk-bot.md) shows the route.
