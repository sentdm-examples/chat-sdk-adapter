import type { SentChannel, SentThreadStatus } from './types.js';

export const WHATSAPP_WINDOW_MS = 24 * 60 * 60 * 1000;

// Meta's customer service window, which Sent passes on for a send pinned to WhatsApp: free text is allowed for 24 hours after the contact's
// last WhatsApp message, and only a message from the contact opens or renews it. A template does not.
// https://docs.sent.dm/start/guides/two-way-conversations#whatsapps-24-hour-window
//
// `lastInboundAt` is the time of that message, null when the adapter knows none, and `known` says whether "none" is a fact (the history
// was read) or only a gap in what this process has seen. SMS and RCS follow Sent's own rule (a contact who ever replied, else 7 days after a
// template), which Sent decides at send time, so no window is computed for them.
export function windowOf(channel: SentChannel, lastInboundAt: string | null, known: boolean, now: number): SentThreadStatus['window'] {
  if (channel !== 'whatsapp') return { state: 'not_applicable', closesAt: null };
  if (!lastInboundAt) return known ? { state: 'closed', closesAt: null } : { state: 'unknown', closesAt: null };
  const closes = Date.parse(lastInboundAt) + WHATSAPP_WINDOW_MS;
  return { state: closes > now ? 'open' : 'closed', closesAt: new Date(closes).toISOString() };
}
