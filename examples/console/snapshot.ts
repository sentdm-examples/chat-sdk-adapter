import { BUSINESS } from '../faq-bot/bot.ts';
import type { ObservedAdapter } from './observed.ts';

export const DEMO_CUSTOMER = '+12125550142';
const maskPhone = (phone: string): string => `${phone.slice(0, 2)} ••• ••• ${phone.slice(-4)}`;

// What the console page draws: the threads the adapter knows with their lines and message states, and the log. It reads the adapter, so it works
// in the demo, in the console against real Sent, and in a deployed function that shares its state through a database.
export async function buildSnapshot(adapter: ObservedAdapter, context: { mode: 'demo' | 'live'; bot: 'faq' | 'echo'; now: number }) {
  const demo = context.mode === 'demo';
  const threads = [];
  for (const [threadId, lines] of await adapter.allLines()) {
    const thread = adapter.decodeThreadId(threadId);
    const status = await adapter.getThreadStatus(threadId);
    const messages = [];
    for (const line of lines) {
      const state = line.direction === 'out' ? await adapter.getMessageState(line.id) : null;
      messages.push({
        ...line,
        ...(state && { status: state.status, history: state.history.map((h) => ({ status: h.status, applied: h.applied })), reasonCode: state.reasonCode, reason: state.reason }),
      });
    }
    threads.push({
      threadId,
      phone: thread.phone,
      phoneLabel: demo ? thread.phone : maskPhone(thread.phone),
      channel: thread.channel,
      profileId: thread.profileId ?? null,
      optedOut: status.optedOut,
      optedOutAt: status.optedOutAt,
      window: status.window,
      lastInboundAt: status.lastInboundAt,
      messages,
    });
  }
  threads.sort((a, b) => (b.messages.at(-1)?.at ?? 0) - (a.messages.at(-1)?.at ?? 0));
  return { mode: context.mode, bot: context.bot, business: BUSINESS, now: context.now, customer: demo ? DEMO_CUSTOMER : null, threads, log: (await adapter.allLog()).slice(-60) };
}
