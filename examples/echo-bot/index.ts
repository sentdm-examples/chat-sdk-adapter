import { createMemoryState } from '@chat-adapter/state-memory';
import { Chat } from 'chat';
import { createSentAdapter } from '../../src/index.ts';
import { serveWebhooks } from '../serve.ts';
import { addEchoHandlers } from './bot.ts';

// Reads SENT_DM_API_KEY and SENT_DM_WEBHOOK_SECRET from the environment. Point a Sent webhook at https://<your host>/webhooks/sent.
const bot = new Chat({ userName: 'echo-bot', adapters: { sent: createSentAdapter() }, state: createMemoryState(), concurrency: { strategy: 'queue', maxQueueSize: 50 } });
addEchoHandlers(bot);
serveWebhooks(bot, Number(process.env.PORT ?? 3000));
