import { createHash, timingSafeEqual } from 'node:crypto';
import { Chat } from 'chat';
import { ObservedAdapter } from '../console/observed.ts';
import { BUSINESS, addFaqHandlers } from '../faq-bot/bot.ts';
import { chooseState } from '../state.ts';

// The bot of the Vercel deployment: the FAQ bot behind `api/webhooks/sent.ts`, with the console's reads of `api/state.ts`. Functions share no memory, so
// the state is Postgres (POSTGRES_URL, which the Neon integration of Vercel sets). Without it the bot would answer a retried webhook twice and forget
// every message state, so on Vercel the route refuses to run and says why.

export class StateRequiredError extends Error {
  constructor() {
    super('Vercel functions share no memory. Add a Postgres database (POSTGRES_URL or DATABASE_URL), for example the Neon integration, so duplicates and message states are shared.');
    this.name = 'StateRequiredError';
  }
}

export interface DeployedBot {
  bot: Chat<{ sent: ObservedAdapter }>;
  adapter: ObservedAdapter;
}

export function createDeployedBot(env: Record<string, string | undefined> = process.env, state = chooseState(env)): DeployedBot {
  if (env.VERCEL && state.kind === 'memory') throw new StateRequiredError();
  const template = env.SENT_WINDOW_TEMPLATE;
  const profiles = (env.SENT_WHATSAPP_PROFILE_ID ?? '').split(',').filter((id) => id.trim() !== '');
  const adapter = new ObservedAdapter(
    {
      userName: 'faq-bot',
      acceptProfileEvents: profiles.length > 0 ? profiles : false,
      ...(env.SENT_PROFILE_ID && { profileId: env.SENT_PROFILE_ID }),
      ...(env.SENT_BASE_URL && { baseUrl: env.SENT_BASE_URL }),
      ...(template && { windowFallback: { template: { name: template }, parameters: () => ({ customer_name: 'there', business_name: BUSINESS }) } }),
    },
    env,
  );
  adapter.persist = true;
  const bot = new Chat({ userName: 'faq-bot', adapters: { sent: adapter }, state: state.state, logger: 'warn', concurrency: { strategy: 'queue', maxQueueSize: 50 } });
  addFaqHandlers(bot);
  adapter.onMessageStatus((message, change) => adapter.note({ kind: 'status', ...(message.threadId && { threadId: message.threadId }), text: `${change.status}${change.applied ? '' : ' (already known)'}${change.reasonCode ? ` ${change.reasonCode}` : ''}` }));
  adapter.onConsentChange((change) => adapter.note({ kind: 'consent', ...(change.threadIds[0] && { threadId: change.threadIds[0] }), text: change.optedOut ? 'Opted out' : 'Opted in again' }));
  return { bot, adapter };
}

// One bot per function instance, started on the first request.
let started: Promise<DeployedBot> | null = null;
export function deployedBot(): Promise<DeployedBot> {
  started ??= (async () => {
    const deployed = createDeployedBot();
    await deployed.bot.initialize();
    return deployed;
  })();
  started.catch(() => {
    started = null;
  });
  return started;
}

export type ConsoleAccess = { ok: true } | { ok: false; status: 401 | 403; message: string };

const digest = (value: string): Buffer => createHash('sha256').update(value).digest();

// The console page shows what customers wrote, and a deployed address is public, so `/api/state` answers only a request that carries the token of
// SENT_CONSOLE_TOKEN. Without the variable the console is off. The page takes the token from the address (`/#token=...`), which a server never sees.
export function checkConsoleAccess(authorization: string | null, env: Record<string, string | undefined> = process.env): ConsoleAccess {
  const token = env.SENT_CONSOLE_TOKEN ?? '';
  if (token === '') return { ok: false, status: 403, message: 'The console is off. Set SENT_CONSOLE_TOKEN to a long random value, deploy again, and open the page as /#token=<that value>.' };
  const given = /^Bearer (.+)$/.exec(authorization ?? '')?.[1] ?? '';
  if (!timingSafeEqual(digest(given), digest(token))) return { ok: false, status: 401, message: 'The token is missing or wrong. Open the page as /#token=<the value of SENT_CONSOLE_TOKEN>.' };
  return { ok: true };
}
