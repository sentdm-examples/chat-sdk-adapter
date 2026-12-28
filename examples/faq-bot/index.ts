import { Chat } from 'chat';
import { createSentAdapter } from '../../src/index.ts';
import { serveWebhooks } from '../serve.ts';
import { chooseState } from '../state.ts';
import { addFaqHandlers } from './bot.ts';

// A WhatsApp reply outside the 24 hour window goes out as an approved template, when SENT_WINDOW_TEMPLATE names one.
const template = process.env.SENT_WINDOW_TEMPLATE;
const bot = new Chat({
  userName: 'faq-bot',
  adapters: {
    sent: createSentAdapter({
      ...(template && { windowFallback: { template: { name: template }, parameters: () => ({ customer_name: 'there', business_name: 'Juniper Home Services' }) } }),
    }),
  },
  state: chooseState().state,
  concurrency: { strategy: 'queue', maxQueueSize: 50 },
});
addFaqHandlers(bot);
serveWebhooks(bot, Number(process.env.PORT ?? 3000));
