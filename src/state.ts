import type { StateAdapter } from 'chat';
import type { SentMessageState, SentMessageStatus, SentStatusChange } from './types.js';

// What the adapter keeps in the state adapter of the Chat instance, so that every instance of a deployment sees the same thing and the
// state survives a restart when the state adapter is Redis or Postgres. Keys start with `sent:`.

const DAY_MS = 86_400_000;
const MESSAGE_TTL_MS = 30 * DAY_MS;
const CONTACT_TTL_MS = 400 * DAY_MS;
const WINDOW_TTL_MS = 2 * DAY_MS;
const MAX_HISTORY = 20;

// Where a status stands in the life of a message. A positive status only replaces a lower one. A status that ends the message
// without delivering it (FAILED, FILTERED, BLOCKED, CANCELLED) replaces any positive one, and nothing replaces it but another of that kind.
const RANK: Readonly<Record<SentMessageStatus, number>> = { SCHEDULED: 0, QUEUED: 1, ROUTED: 2, SENT: 3, DELIVERED: 4, READ: 5, FAILED: 10, FILTERED: 10, BLOCKED: 10, CANCELLED: 10 };
const isRefusal = (status: SentMessageStatus): boolean => RANK[status] >= 10;

// Whether `next` may replace `current`: a later stage replaces an earlier one, and a refusal replaces anything but another refusal, which
// only a later one replaces. An event that is older than the state, or of an earlier stage, is kept in the history and changes nothing.
export function supersedes(next: { status: SentMessageStatus; at: string }, current: { status: SentMessageStatus; at: string }): boolean {
  if (next.status === current.status) return next.at > current.at;
  if (isRefusal(current.status)) return isRefusal(next.status) && next.at >= current.at;
  if (isRefusal(next.status)) return true;
  return RANK[next.status] > RANK[current.status];
}

export interface ContactRecord {
  optedOut: boolean;
  at: string;
  contactId: string | null;
  source: string;
  // Sent's sentence when the signal was a filtered message.
  reason?: string | null;
}

export interface StatusInput {
  id: string;
  phone: string;
  accountId: string | null;
  channel: string | null;
  threadId: string | null;
  status: SentMessageStatus;
  at: string;
  reasonCode: string | null;
  reason: string | null;
  idempotencyKey?: string | null;
}

export class SentStore {
  constructor(
    private readonly state: StateAdapter,
    private readonly now: () => number,
  ) {}

  // Claims a delivery. False when the key was claimed before. A claim is released with `release` when handling the delivery failed, so that
  // Sent's retry is handled.
  claim(key: string, ttlMs: number): Promise<boolean> {
    return this.state.setIfNotExists(`sent:seen:${key}`, this.now(), ttlMs);
  }

  release(key: string): Promise<void> {
    return this.state.delete(`sent:seen:${key}`);
  }

  private async locked<T>(key: string, work: () => Promise<T>): Promise<T> {
    const deadline = this.now() + 5000;
    for (;;) {
      const lock = await this.state.acquireLock(`sent:lock:${key}`, 5000);
      if (lock) {
        try {
          return await work();
        } finally {
          await this.state.releaseLock(lock);
        }
      }
      if (this.now() > deadline) return work();
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
  }

  // --- Consent: one record per account and number, for every channel of the number.

  private contactKey(accountId: string, phone: string): string {
    return `sent:contact:${accountId}:${phone.slice(1)}`;
  }

  getContact(accountId: string, phone: string): Promise<ContactRecord | null> {
    return this.state.get<ContactRecord>(this.contactKey(accountId, phone));
  }

  // Applies a consent signal unless a later one is stored. Two signals can arrive out of order, so the time of the signal decides, and a
  // signal at the same second as the stored one wins because it arrived after it. Returns whether the state changed.
  async setConsent(accountId: string, phone: string, record: ContactRecord): Promise<{ applied: boolean; changed: boolean }> {
    return this.locked(this.contactKey(accountId, phone), async () => {
      const current = await this.getContact(accountId, phone);
      if (current && current.at > record.at) return { applied: false, changed: false };
      await this.state.set(this.contactKey(accountId, phone), { ...record, contactId: record.contactId ?? current?.contactId ?? null }, CONTACT_TTL_MS);
      return { applied: true, changed: current?.optedOut !== record.optedOut };
    });
  }

  // --- The WhatsApp window: the time of the last message the contact wrote on a channel, an opt out keyword aside.

  private windowKey(accountId: string, phone: string, channel: string): string {
    return `sent:inbound:${accountId}:${phone.slice(1)}:${channel}`;
  }

  async lastInbound(accountId: string, phone: string, channel: string): Promise<string | null> {
    return (await this.state.get<string>(this.windowKey(accountId, phone, channel))) ?? null;
  }

  async noteInbound(accountId: string, phone: string, channel: string, at: string): Promise<void> {
    await this.locked(this.windowKey(accountId, phone, channel), async () => {
      const current = await this.lastInbound(accountId, phone, channel);
      if (!current || current < at) await this.state.set(this.windowKey(accountId, phone, channel), at, WINDOW_TTL_MS);
    });
  }

  // --- Messages.

  getMessage(id: string): Promise<SentMessageState | null> {
    return this.state.get<SentMessageState>(`sent:msg:${id}`);
  }

  // Records a status of a message, from a send or from an event, and returns the state with what this status did. Events of one message
  // arrive in any order and can arrive before the send returns, so the first one creates the record and the later ones are merged.
  async applyStatus(input: StatusInput): Promise<{ state: SentMessageState; change: SentStatusChange }> {
    return this.locked(`msg:${input.id}`, async () => {
      const current = await this.getMessage(input.id);
      const entry: SentStatusChange = { status: input.status, at: input.at, ...(input.reasonCode && { reasonCode: input.reasonCode }), applied: true };
      if (!current) {
        const created: SentMessageState = {
          id: input.id,
          phone: input.phone,
          accountId: input.accountId,
          channel: input.channel,
          threadId: input.threadId,
          status: input.status,
          statusAt: input.at,
          reasonCode: input.reasonCode,
          reason: input.reason,
          idempotencyKey: input.idempotencyKey ?? null,
          createdAt: input.at,
          history: [entry],
        };
        await this.state.set(`sent:msg:${input.id}`, created, MESSAGE_TTL_MS);
        return { state: created, change: entry };
      }
      const applied = supersedes({ status: input.status, at: input.at }, { status: current.status, at: current.statusAt });
      entry.applied = applied;
      // In the order the events arrived: a late event shows as late, and the clocks of Sent and of this process need not agree.
      const history = [...current.history, entry].slice(-MAX_HISTORY);
      const next: SentMessageState = {
        ...current,
        history,
        // Facts a later event or the send can add without changing the status.
        channel: current.channel && current.channel !== 'sent' && current.channel !== 'auto' ? current.channel : (input.channel ?? current.channel),
        threadId: current.threadId ?? input.threadId,
        accountId: current.accountId ?? input.accountId,
        idempotencyKey: current.idempotencyKey ?? input.idempotencyKey ?? null,
        createdAt: [current.createdAt, input.at].sort()[0] as string,
        ...(applied && { status: input.status, statusAt: input.at, reasonCode: input.reasonCode, reason: input.reason }),
      };
      await this.state.set(`sent:msg:${input.id}`, next, MESSAGE_TTL_MS);
      return { state: next, change: entry };
    });
  }
}
