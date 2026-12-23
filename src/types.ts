import type { Logger } from 'chat';
import type { CountryCode } from './phone.js';

export type SentChannel = 'sms' | 'whatsapp' | 'rcs';

// What a thread id holds: one phone number on one channel, and for a number of a sender profile the profile id.
export interface SentThreadId {
  channel: SentChannel;
  // E.164, with the leading +.
  phone: string;
  profileId?: string;
}

// The statuses Sent reports for an outbound message, as the `message_status` field of a status event.
export type SentMessageStatus = 'QUEUED' | 'ROUTED' | 'SENT' | 'DELIVERED' | 'READ' | 'FAILED' | 'SCHEDULED' | 'CANCELLED' | 'FILTERED' | 'BLOCKED';

// One message of GET /v3/conversations, with the fields this adapter uses.
export interface SentApiMessage {
  id: string;
  phone: string;
  direction: 'inbound' | 'outbound';
  // sms, mms, whatsapp, rcs, or auto for the pseudo channel Sent reports before a channel was picked.
  channel: string;
  status: string;
  text: string;
  createdAt: Date;
  customerId: string | null;
  contactId: string | null;
  templateName: string | null;
  reasonCode: string | null;
  reason: string | null;
}

export interface SentStatusChange {
  status: SentMessageStatus;
  at: string;
  reasonCode?: string;
  // False for an event that arrived late and did not change the state, for example `message.sent` after `message.delivered`.
  applied: boolean;
}

// What the adapter knows about one outbound message, from the send and from the status events.
export interface SentMessageState {
  id: string;
  phone: string;
  accountId: string | null;
  channel: string | null;
  threadId: string | null;
  status: SentMessageStatus;
  statusAt: string;
  reasonCode: string | null;
  // Sent's sentence for the reason code.
  reason: string | null;
  idempotencyKey: string | null;
  createdAt: string;
  history: SentStatusChange[];
}

// What the adapter knows about the person behind a thread.
export interface SentThreadStatus {
  threadId: string;
  optedOut: boolean;
  optedOutAt: string | null;
  // WhatsApp only. `open` while the contact wrote on WhatsApp in the last 24 hours, `closed` when the last message is older or there is none,
  // `unknown` when neither this process nor Sent's history has the answer. `not_applicable` on SMS and RCS, where Sent applies its own rule.
  window: { state: 'open' | 'closed' | 'unknown' | 'not_applicable'; closesAt: string | null };
  lastInboundAt: string | null;
}

export type ConsentChange = { threadIds: string[]; phone: string; accountId: string; optedOut: boolean; at: string; source: 'event' | 'keyword' | 'filtered'; reasonCode?: string; reason?: string };
export type StatusListener = (state: SentMessageState, change: SentStatusChange) => void;
export type ConsentListener = (change: ConsentChange) => void;

export interface TemplateRef {
  id?: string;
  name?: string;
}

export interface SentTemplateMessage {
  // The approved template, by id or by name.
  template: TemplateRef;
  // Values of the variables the template declares.
  parameters?: Record<string, string>;
}

export interface SendOptions {
  // Sent returns the first answer again for a repeated key, for 24 hours, so a retried call sends once. Letters, digits, - and _ up to 255.
  idempotencyKey?: string;
}

export interface WindowFallbackContext {
  threadId: string;
  phone: string;
  text: string;
}

// What to send when a WhatsApp reply cannot go out as free text because the 24 hour window is closed.
export interface WindowFallback {
  template: TemplateRef;
  parameters?: Record<string, string> | ((context: WindowFallbackContext) => Record<string, string>);
}

export interface SentSendReceipt {
  messageId: string;
  channel: string | null;
  // The text of the part, or of the template when Sent resolved it.
  body: string | null;
  simulated: boolean;
}

// The `raw` of the messages an adapter returns.
export type SentRawMessage =
  | { kind: 'webhook'; field: string; event: string; timestamp: string; payload: Record<string, unknown> }
  | { kind: 'send'; receipts: SentSendReceipt[]; template: TemplateRef | null }
  | { kind: 'history'; message: SentApiMessage };

export interface SentLogger extends Logger {}

export interface SentAdapterOptionsShared {
  defaultCountry?: CountryCode;
}
