import { startConsole } from './server.ts';

// The console against the real Sent API: SENT_DM_API_KEY and SENT_DM_WEBHOOK_SECRET from the environment, and a Sent webhook that points at
// https://<your host>/webhooks/sent. For a profile's WhatsApp number add SENT_WHATSAPP_PROFILE_ID, and register the webhook as inheritable.
const bot = process.env.BOT === 'echo' ? 'echo' : 'faq';
const console_ = await startConsole({ mode: 'live', bot, port: Number(process.env.PORT ?? 3000), ...(process.env.HOST && { host: process.env.HOST }) });
console.log(`Console on ${console_.url}, webhook on ${console_.url}/webhooks/sent (${bot} bot, live Sent)`);
