import { AdapterError } from '@chat-adapter/shared';
import Sent, { APIConnectionError, APIError, RateLimitError } from '@sentdm/sentdm';
import type { Message as SdkMessage } from '@sentdm/sentdm/resources/messages';
import { mapSdkError, retryAfterSeconds } from './errors.js';
import { normalizePhone } from './phone.js';
import { ADAPTER_NAME } from './thread-id.js';
import type { SentApiMessage, SentChannel, SentSendReceipt, TemplateRef } from './types.js';

// The only file that imports the Sent SDK. The adapter talks to the `SentApi` interface below, so tests can hand it a fake, and the
// offline mock of Sent can stand in for the API by changing the base URL.
//
// Retries are made here and not by the SDK (maxRetries is 0 there), so that the number of attempts, the waits and the idempotency key are
// the adapter's own: every attempt of one send carries the same Idempotency-Key, so a retry after a timeout cannot send twice.

export interface SendRequest {
  to: string;
  channel: SentChannel;
  // A sender profile to send as (the x-profile-id header). Omitted for the account of the key.
  profileId?: string;
  idempotencyKey: string;
  text?: string;
  template?: TemplateRef & { parameters?: Record<string, string> };
}

export interface MessagePage {
  messages: SentApiMessage[];
  hasMore: boolean;
  // Messages of the page that could not be read, for example a number that is not E.164.
  skipped: number;
}

export interface SentApi {
  send(request: SendRequest): Promise<SentSendReceipt>;
  // The account behind the key, or behind the profile when one is given.
  me(profileId?: string): Promise<{ id: string; name: string | null }>;
  // One page of GET /v3/conversations: every message of the account, newest first.
  listMessages(page: number, pageSize: number, profileId?: string): Promise<MessagePage>;
  getMessage(id: string, profileId?: string): Promise<SentApiMessage | null>;
}

export interface SentApiOptions {
  apiKey: string;
  baseUrl?: string;
  sandbox?: boolean;
  fetch?: typeof fetch;
  // Attempts after the first one, for a 429, a 5xx and a connection error. Default 3.
  maxRetries?: number;
  // The longest wait between attempts. Default 30 seconds. A Retry-After above it is not waited for: the error is thrown instead.
  maxBackoffMs?: number;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  log?: (message: string, fields?: Record<string, unknown>) => void;
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export function normalizeMessage(raw: SdkMessage): SentApiMessage | null {
  const phone = normalizePhone(raw.phone);
  const created = raw.created_at ? new Date(raw.created_at) : null;
  if (!raw.id || !phone || !created || Number.isNaN(created.getTime())) return null;
  return {
    id: raw.id,
    phone,
    direction: (raw.direction ?? '').toUpperCase() === 'INBOUND' ? 'inbound' : 'outbound',
    channel: (raw.channel ?? 'auto').toLowerCase(),
    status: (raw.status ?? '').toUpperCase(),
    text: raw.message_body?.content ?? '',
    createdAt: created,
    customerId: raw.customer_id ?? null,
    contactId: raw.contact_id ?? null,
    templateName: raw.template_name ?? null,
    reasonCode: raw.reason_code ?? null,
    reason: raw.reason ?? null,
  };
}

export function createSentApi(options: SentApiOptions): SentApi {
  const client = new Sent({
    apiKey: options.apiKey,
    ...(options.baseUrl && { baseURL: options.baseUrl }),
    ...(options.fetch && { fetch: options.fetch }),
    ...(options.timeoutMs && { timeout: options.timeoutMs }),
    maxRetries: 0,
  });
  const maxRetries = options.maxRetries ?? 3;
  const maxBackoffMs = options.maxBackoffMs ?? 30_000;
  const sleep = options.sleep ?? wait;
  const random = options.random ?? Math.random;
  const sandbox = options.sandbox === true;
  const profile = (profileId?: string) => (profileId ? { 'x-profile-id': profileId } : {});

  // Runs `call` again after a 429, a 5xx or a connection error, waiting for Retry-After when Sent sends one and otherwise for 0.5 s, 1 s,
  // 2 s and so on with a little jitter, never more than maxBackoffMs. Any other error is thrown at once, mapped to an adapter error.
  async function withRetries<T>(action: string, call: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await call();
      } catch (error) {
        const retryable = error instanceof RateLimitError || error instanceof APIConnectionError || (error instanceof APIError && typeof error.status === 'number' && error.status >= 500);
        if (!retryable || attempt >= maxRetries) throw mapSdkError(error, action);
        const advised = error instanceof RateLimitError ? retryAfterSeconds(error.headers) : undefined;
        const delay = advised !== undefined ? advised * 1000 : Math.min(maxBackoffMs, 500 * 2 ** attempt * (0.75 + random() * 0.5));
        if (delay > maxBackoffMs) throw mapSdkError(error, action);
        options.log?.('Sent asked for a retry', { action, attempt: attempt + 1, delayMs: Math.round(delay) });
        await sleep(delay);
      }
    }
  }

  return {
    send: (request) =>
      withRetries('send a message', async () => {
        const response = await client.messages.send({
          to: [request.to],
          channel: [request.channel],
          ...(request.text !== undefined && { text: request.text }),
          ...(request.template && { template: { ...(request.template.id && { id: request.template.id }), ...(request.template.name && { name: request.template.name }), ...(request.template.parameters && { parameters: request.template.parameters }) } }),
          ...(sandbox && { sandbox: true }),
          'Idempotency-Key': request.idempotencyKey,
          ...profile(request.profileId),
        });
        const recipient = response.data?.recipients?.[0];
        const messageId = recipient?.message_id;
        if (!messageId && !sandbox) throw new AdapterError('Sent accepted the request but returned no message id', ADAPTER_NAME, 'NO_MESSAGE_ID');
        return { messageId: messageId ?? `sandbox-${request.idempotencyKey}`, channel: recipient?.channel ?? null, body: recipient?.body ?? null, simulated: sandbox };
      }),
    me: (profileId) =>
      withRetries('read the account', async () => {
        const response = await client.me.retrieve(profile(profileId));
        return { id: (response.data?.id ?? '').toLowerCase(), name: response.data?.name ?? null };
      }),
    listMessages: (page, pageSize, profileId) =>
      withRetries('read the message history', async () => {
        const result = await client.conversations.list({ page, page_size: pageSize, ...profile(profileId) });
        const raw = result.data.messages ?? [];
        const messages = raw.map(normalizeMessage).filter((message): message is SentApiMessage => message !== null);
        return { messages, hasMore: result.data.pagination?.has_more === true, skipped: raw.length - messages.length };
      }),
    getMessage: (id, profileId) =>
      withRetries('read a message', async () => {
        const response = await client.messages.retrieveStatus(id, profile(profileId));
        return response.data ? normalizeMessage(response.data) : null;
      }),
  };
}
