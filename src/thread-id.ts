import { ValidationError } from '@chat-adapter/shared';
import type { SentChannel, SentThreadId } from './types.js';

export const ADAPTER_NAME = 'sent';
export const CHANNELS: readonly SentChannel[] = ['sms', 'whatsapp', 'rcs'];

const DIGITS = /^[1-9]\d{6,14}$/;
const ACCOUNT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// One thread per phone number and channel, so a person who texts and writes on WhatsApp has two threads. A number that belongs to a
// sender profile carries the profile id as a third segment, so a reply goes out as that profile.
//
//   sent:sms:12125550100
//   sent:whatsapp:12125550100:7ba7b820-9dad-11d1-80b4-00c04fd430c8
export function encodeThreadId(data: SentThreadId): string {
  const digits = data.phone.replace(/^\+/, '');
  if (!DIGITS.test(digits)) throw new ValidationError(ADAPTER_NAME, `Invalid phone number in thread: ${data.phone}`);
  if (!CHANNELS.includes(data.channel)) throw new ValidationError(ADAPTER_NAME, `Invalid channel in thread: ${String(data.channel)}`);
  const base = `${ADAPTER_NAME}:${data.channel}:${digits}`;
  if (data.profileId === undefined) return base;
  const profile = data.profileId.toLowerCase();
  if (!ACCOUNT.test(profile)) throw new ValidationError(ADAPTER_NAME, 'A profile id in a thread must be a UUID');
  return `${base}:${profile}`;
}

export function decodeThreadId(threadId: string): SentThreadId {
  const parts = threadId.split(':');
  const [adapter, channel, digits, profile] = parts;
  if (adapter !== ADAPTER_NAME || parts.length < 3 || parts.length > 4) throw new ValidationError(ADAPTER_NAME, `Invalid Sent thread ID: ${threadId}`);
  if (!CHANNELS.includes(channel as SentChannel)) throw new ValidationError(ADAPTER_NAME, `Invalid Sent thread ID, unknown channel: ${threadId}`);
  if (!digits || !DIGITS.test(digits)) throw new ValidationError(ADAPTER_NAME, `Invalid Sent thread ID, bad phone number: ${threadId}`);
  if (profile !== undefined && !ACCOUNT.test(profile)) throw new ValidationError(ADAPTER_NAME, `Invalid Sent thread ID, bad profile id: ${threadId}`);
  return { channel: channel as SentChannel, phone: `+${digits}`, ...(profile !== undefined && { profileId: profile }) };
}

// A thread is its own channel: a text thread has no parent room.
export function channelIdFromThreadId(threadId: string): string {
  decodeThreadId(threadId);
  return threadId;
}
