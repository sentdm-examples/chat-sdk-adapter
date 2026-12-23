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
  const bot = new Chat({ userName: 'faq-bot', adapters: { sent: adapter }, state: state.state, logger: 'warn' });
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
