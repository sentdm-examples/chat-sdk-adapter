import { createHash } from 'node:crypto';
import { normalizePhone } from './phone.js';
import type { SentChannel, SentMessageStatus } from './types.js';

// Reads the body of a Sent webhook into the few shapes this adapter acts on. Field names are from https://docs.sent.dm/start/webhooks/event-types.

export const STATUS_EVENTS: Readonly<Record<string, SentMessageStatus>> = {
  'message.queued': 'QUEUED',
  'message.routed': 'ROUTED',
  'message.sent': 'SENT',
  'message.delivered': 'DELIVERED',
  'message.read': 'READ',
  'message.failed': 'FAILED',
  'message.scheduled': 'SCHEDULED',
  'message.cancelled': 'CANCELLED',
  'message.filtered': 'FILTERED',
  'message.blocked': 'BLOCKED',
};

export interface Envelope {
  field: string;
  event: string;
  timestamp: string;
  payload: Record<string, unknown>;
}

export interface InboundEvent {
  kind: 'inbound';
  envelope: Envelope;
  accountId: string | null;
  messageId: string;
  // The contact.
  phone: string;
  // The number of the account that received the message.
  to: string | null;
  text: string;
  channel: SentChannel;
  receivedAt: Date;
  media: { url: string; mimeType: string | null }[];
}

export interface StatusEvent {
  kind: 'status';
  envelope: Envelope;
  accountId: string | null;
  messageId: string;
  // The recipient, which is the contact.
  phone: string;
  status: SentMessageStatus;
  channel: string | null;
  body: string | null;
  reasonCode: string | null;
  reason: string | null;
  at: Date;
}

export interface ConsentEvent {
  kind: 'consent';
  envelope: Envelope;
  accountId: string | null;
  contactId: string | null;
  phone: string;
  optedOut: boolean;
  at: Date;
  source: string | null;
  messageId: string | null;
}

export type ParsedEvent = InboundEvent | StatusEvent | ConsentEvent | { kind: 'ignored'; envelope: Envelope | null; reason: string };

export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
const lower = (value: string | null): string | null => (value === null ? null : value.toLowerCase());

function time(value: unknown): Date | null {
  if (typeof value !== 'string') return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

// mms is a text with a picture, and belongs to the thread of the number's SMS.
export function threadChannelOf(channel: unknown): SentChannel | null {
  const value = typeof channel === 'string' ? channel.toLowerCase() : '';
  if (value === 'sms' || value === 'mms') return 'sms';
  if (value === 'whatsapp') return 'whatsapp';
  if (value === 'rcs') return 'rcs';
  return null;
}

export function parseEvent(body: unknown, receivedAt: Date): ParsedEvent {
  if (!isRecord(body)) return { kind: 'ignored', envelope: null, reason: 'not an object' };
  const field = text(body.field);
  const event = text(body.event);
  const payload = isRecord(body.payload) ? body.payload : {};
  if (!field || !event) return { kind: 'ignored', envelope: null, reason: 'no field or event' };
  const stamp = time(body.timestamp) ?? receivedAt;
  const envelope: Envelope = { field, event, timestamp: stamp.toISOString(), payload };
  const accountId = lower(text(payload.account_id));

  if (field === 'contact') {
    if (event !== 'contact.opt_out' && event !== 'contact.opt_in') return { kind: 'ignored', envelope, reason: 'contact event without a consent change' };
    const phone = normalizePhone(payload.from);
    if (!phone) return { kind: 'ignored', envelope, reason: 'no contact number' };
    return {
      kind: 'consent',
      envelope,
      accountId,
      contactId: text(payload.contact_id),
      phone,
      optedOut: typeof payload.opt_out === 'boolean' ? payload.opt_out : event === 'contact.opt_out',
      at: stamp,
      source: text(payload.source),
      messageId: text(payload.message_id),
    };
  }

  if (field !== 'message') return { kind: 'ignored', envelope, reason: `${field} events are not used` };
  const messageId = text(payload.message_id);
  if (!messageId) return { kind: 'ignored', envelope, reason: 'no message id' };

  if (event === 'message.received') {
    const phone = normalizePhone(payload.inbound_number);
    const channel = threadChannelOf(payload.channel);
    if (!phone) return { kind: 'ignored', envelope, reason: 'no sender number' };
    if (!channel) return { kind: 'ignored', envelope, reason: 'unknown channel' };
    const media = Array.isArray(payload.media)
      ? payload.media.flatMap((item) => (isRecord(item) && text(item.url) ? [{ url: text(item.url) as string, mimeType: text(item.mime_type) }] : []))
      : [];
    return {
      kind: 'inbound',
      envelope,
      accountId,
      messageId,
      phone,
      to: text(payload.outbound_number),
      text: typeof payload.text === 'string' ? payload.text : '',
      channel,
      receivedAt: time(payload.received_at) ?? time(payload.updated_at) ?? stamp,
      media,
    };
  }

  const status = STATUS_EVENTS[event];
  if (!status) return { kind: 'ignored', envelope, reason: `${event} is not used` };
  // On a status event `outbound_number` is the recipient, which is the contact.
  const phone = normalizePhone(payload.outbound_number);
  if (!phone) return { kind: 'ignored', envelope, reason: 'no recipient number' };
  return {
    kind: 'status',
    envelope,
    accountId,
    messageId,
    phone,
    status,
    channel: text(payload.channel),
    body: typeof payload.body === 'string' ? payload.body : null,
    reasonCode: text(payload.reason_code),
    reason: text(payload.reason),
    at: time(payload.updated_at) ?? stamp,
  };
}

// The key that makes a delivery a duplicate. It is built from fields inside the signed body, so a copy of a delivery cannot change it with
// a header that the signature does not cover. An inbound message has an id of its own. A status event is one transition of one message.
// A consent event is one signal of one contact at one time. Anything else falls back to the hash of the signed bytes.
export function dedupeKey(event: ParsedEvent, rawBody: Uint8Array): string {
  if (event.kind === 'inbound') return `in:${event.messageId}`;
  if (event.kind === 'status') return `msg:${event.messageId}:${event.status}:${event.envelope.event === 'message.scheduled' ? event.at.toISOString() : ''}`;
  if (event.kind === 'consent') return `contact:${event.envelope.event}:${event.contactId ?? event.phone}:${event.messageId ?? ''}:${event.envelope.timestamp}`;
  return `raw:${createHash('sha256').update(rawBody).digest('hex')}`;
}
