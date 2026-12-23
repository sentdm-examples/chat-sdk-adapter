import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { pathToFileURL } from 'node:url';
import { signPayload } from '../src/signature.ts';

// A local stand in for the Sent API, for development and tests only. It is not Sent: nothing is delivered to a phone, the answers are sample
// data and the state lives in memory until the process stops. It serves what the adapter calls, with the v3 envelopes and message shapes of
// the Sent docs, and posts signed webhooks to the address it was given.
//
//   GET  /v3/me                       the account behind the key, or the sender profile named by x-profile-id
//   POST /v3/messages                 202, then QUEUED, ROUTED, SENT and DELIVERED events, or a FILTERED, BLOCKED or FAILED outcome
//   GET  /v3/messages/:id
//   GET  /v3/conversations            every message of the account, newest first (page, page_size)
//   GET  /v3/templates, GET /v3/webhooks
//
// MOCK_PROFILE_TEMPLATES (names, comma separated, empty for none) sets the templates the sender profiles have of their own when it runs alone.
//
// Control routes (not part of Sent):
//   POST /mock/inbound   a text from a contact: {from, text, channel, account, at, times}. STOP and START change consent as Sent does, and
//                        Sent's own reply to the keyword is recorded. `times` posts the event again, as a retry would.
//   POST /mock/status    {messageId, status, reasonCode, reason, at}: set a status and post its event, in any order
//   POST /mock/faults    {status, times, retryAfterSeconds, path}: answer the next requests with an error
//   POST /mock/webhook   {url, secret, version}: where events go, and how they are signed (version 1 or 2)
//   POST /mock/clock     {advanceMs}
//   POST /mock/reset, GET /mock/state, GET /mock/health
//
// Conversation rules (https://docs.sent.dm/start/guides/two-way-conversations): a send pinned to WhatsApp needs a message from the contact on
// WhatsApp in the last 24 hours, else it ends FAILED with WHATSAPP_TEMPLATE_REQUIRED. A free text on SMS needs a contact who ever replied, or a
// template in the last 7 days, else it ends BLOCKED with CONVERSATION_TEMPLATE_REQUIRED. An opted out contact ends FILTERED with BUSINESS_004.
// Where it differs from Sent on purpose: webhooks are posted once and not retried, and prices are not modelled.

export const MOCK_API_KEY = 'mock-api-key-for-the-offline-demo';
export const MOCK_ORG_ID = '0d6b1f3e-5a2c-4e8b-9c47-3f1a2b6d8e10';
export const MOCK_PROFILE_ID = '5b7e9c21-84d3-4a06-b1f8-6c2d0e9a4f37';
export const MOCK_SMS_NUMBER = '+12125550100';
export const MOCK_WHATSAPP_NUMBER = '+12125550101';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const E164 = /^\+[1-9]\d{6,14}$/;
const OPT_OUT = new Set(['STOP', 'CANCEL', 'UNSUBSCRIBE', 'QUIT', 'END']);
const OPT_IN = new Set(['START', 'UNSTOP', 'SUBSCRIBE']);
const STATUSES = new Set(['QUEUED', 'ROUTED', 'SENT', 'DELIVERED', 'READ', 'FAILED', 'SCHEDULED', 'CANCELLED', 'FILTERED', 'BLOCKED']);

export interface MockMessage {
  id: string;
  customer_id: string;
  contact_id: string;
  phone: string;
  phone_international: string;
  region_code: string;
  channel: string;
  message_body: { content: string };
  status: string;
  direction: 'INBOUND' | 'OUTBOUND';
  created_at: string;
  template_id: string | null;
  template_name: string | null;
  price: number | null;
  reason_code?: string;
  reason?: string;
}

export interface MockContact {
  id: string;
  account: string;
  phone: string;
  optOut: boolean;
}

export interface MockDelivery {
  eventId: string;
  event: string;
  status: number;
  body: Record<string, unknown>;
}

export interface MockRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  profileId: string | null;
  idempotencyKey: string | null;
  replayed: boolean;
  body: unknown;
}

export interface MockOptions {
  // 0 picks any free port.
  port?: number;
  webhookUrl?: string;
  webhookSecret: string;
  webhookVersion?: 1 | 2;
  apiKey?: string;
  orgId?: string;
  // Sender profiles of the organization. Default: one.
  profiles?: { id: string; name: string }[];
  // The names of the templates that the sender profiles have of their own. A profile sees only its own templates, as on Sent: the others belong to
  // the organization and answer 404 RESOURCE_002 under x-profile-id. Default: support_follow_up.
  profileTemplates?: string[];
  now?: () => number;
  // The time between two statuses of an accepted send. Default 120 ms.
  stepMs?: number;
}

export interface MockSent {
  server: Server;
  url: string;
  port: number;
  orgId: string;
  state: { messages: MockMessage[]; contacts: MockContact[]; deliveries: MockDelivery[]; requests: MockRequest[] };
  // Posts a text from a contact, as the control route does.
  inbound(input: InboundInput): Promise<MockMessage>;
  // Resolves when every status the mock was going to post has been posted.
  settle(): Promise<void>;
  close(): Promise<void>;
}

export interface InboundInput {
  from: string;
  text: string;
  channel?: 'sms' | 'whatsapp' | 'rcs';
  // The organization (default) or the id of one of its sender profiles.
  account?: string;
  at?: number;
  // How many times the event is posted. More than one makes duplicates.
  times?: number;
  // false records the message without posting its event.
  deliver?: boolean;
}

const meta = () => ({ request_id: `req_${randomBytes(5).toString('hex')}`, timestamp: new Date().toISOString(), version: 'v3' });
const envelope = (data: unknown) => ({ success: true, data, error: null, meta: meta() });
const failure = (status: number, code: string, message: string) => ({
  status,
  body: { success: false, status, error: { code, message, doc_url: 'https://docs.sent.dm/reference/api/error-catalog' }, meta: meta() },
});

const record = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const secondsIso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString('utf8');
  try {
    return text.trim() ? record(JSON.parse(text)) : {};
  } catch {
    return {};
  }
}

export function createMock(options: MockOptions): MockSent {
  const apiKey = options.apiKey ?? MOCK_API_KEY;
  const orgId = options.orgId ?? MOCK_ORG_ID;
  const profiles = options.profiles ?? [{ id: MOCK_PROFILE_ID, name: "Kevin's Donuts LLC" }];
  const stepMs = options.stepMs ?? 120;
  const profileTemplates = new Set(options.profileTemplates ?? ['support_follow_up']);
  let offset = 0;
  const clock = () => (options.now ? options.now() : Date.now() + offset);
  const hook = { url: options.webhookUrl ?? '', secret: options.webhookSecret, version: options.webhookVersion ?? 2 };
  const state: MockSent['state'] = { messages: [], contacts: [], deliveries: [], requests: [] };
  const idempotent = new Map<string, unknown>();
  const faults: { status: number; times: number; retryAfterSeconds: number | null; path: string | null }[] = [];
  const templates = [
    { id: '6f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e4f', name: 'support_follow_up', variables: ['customer_name', 'business_name'], body: 'Hi {customer_name}, this is {business_name}. We are following up on your message. Reply here and a person will answer.' },
  ];
  let chain: Promise<void> = Promise.resolve();
  let pending = 0;

  const accountOf = (profileId: string | null): string | null => (profileId === null ? orgId : profiles.some((p) => p.id === profileId.toLowerCase()) ? profileId.toLowerCase() : null);

  function contactOf(account: string, phone: string): MockContact {
    let found = state.contacts.find((c) => c.account === account && c.phone === phone);
    if (!found) {
      found = { id: randomUUID(), account, phone, optOut: false };
      state.contacts.push(found);
    }
    return found;
  }

  function deliver(eventId: string, event: string, body: Record<string, unknown>): void {
    if (!hook.url) return;
    pending += 1;
    chain = chain.then(async () => {
      const raw = JSON.stringify(body);
      const timestamp = String(Math.floor(clock() / 1000));
      const names = hook.version === 2 ? { id: 'webhook-id', timestamp: 'webhook-timestamp', signature: 'webhook-signature' } : { id: 'x-webhook-id', timestamp: 'x-webhook-timestamp', signature: 'x-webhook-signature' };
      const signedId = hook.version === 2 ? eventId : 'endpoint-of-the-mock';
      let status = 0;
      try {
        const res = await fetch(hook.url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            [names.id]: signedId,
            [names.timestamp]: timestamp,
            [names.signature]: signPayload(raw, signedId, timestamp, hook.secret),
            ...(hook.version === 1 && { 'x-webhook-event-id': eventId, 'x-webhook-event-type': event }),
          },
          body: raw,
          signal: AbortSignal.timeout(5000),
        });
        status = res.status;
        await res.arrayBuffer();
      } catch {
        status = 0;
      }
      state.deliveries.push({ eventId, event, status, body });
      pending -= 1;
    });
  }

  function emit(field: 'message' | 'contact', event: string, payload: Record<string, unknown>, eventId: string = randomUUID(), times = 1, at = clock()): void {
    const body = { field, event, timestamp: secondsIso(at), payload };
    for (let i = 0; i < times; i += 1) deliver(eventId, event, body);
  }

  function emitStatus(message: MockMessage, at = clock()): void {
    emit(
      'message',
      `message.${message.status.toLowerCase()}`,
      {
        updated_at: secondsIso(at),
        account_id: message.customer_id,
        message_id: message.id,
        template_id: message.template_id,
        ...(message.template_name && { template_name: message.template_name }),
        outbound_number: message.phone,
        message_status: message.status,
        channel: message.channel,
        body: message.message_body.content,
        ...(message.reason_code && { reason_code: message.reason_code }),
        ...(message.reason && { reason: message.reason }),
      },
      randomUUID(),
      1,
      at,
    );
  }

  function newMessage(account: string, contact: MockContact, fields: { direction: 'INBOUND' | 'OUTBOUND'; channel: string; text: string; status: string; at: number; templateName?: string | null; templateId?: string | null; reasonCode?: string; reason?: string }): MockMessage {
    const message: MockMessage = {
      id: randomUUID(),
      customer_id: account,
      contact_id: contact.id,
      phone: contact.phone,
      phone_international: contact.phone,
      region_code: 'US',
      channel: fields.channel,
      message_body: { content: fields.text },
      status: fields.status,
      direction: fields.direction,
      created_at: new Date(fields.at).toISOString(),
      template_id: fields.templateId ?? null,
      template_name: fields.templateName ?? null,
      price: null,
      ...(fields.reasonCode && { reason_code: fields.reasonCode }),
      ...(fields.reason && { reason: fields.reason }),
    };
    state.messages.push(message);
    return message;
  }

  const createdAt = (m: MockMessage) => Date.parse(m.created_at);

  // The conversation rules of Sent for a free text, and the opt out rule for everything.
  function decide(account: string, contact: MockContact, channel: string, isTemplate: boolean, now: number): { status: string; reasonCode?: string; reason?: string } {
    if (contact.optOut) return { status: 'FILTERED', reasonCode: 'BUSINESS_004', reason: 'The contact has opted out of messages' };
    if (isTemplate) return { status: 'QUEUED' };
    const mine = state.messages.filter((m) => m.customer_id === account && m.phone === contact.phone);
    const replies = mine.filter((m) => m.direction === 'INBOUND' && !OPT_OUT.has(m.message_body.content.trim().toUpperCase()));
    if (channel === 'whatsapp') {
      const open = replies.some((m) => m.channel === 'whatsapp' && now - createdAt(m) <= DAY);
      return open ? { status: 'QUEUED' } : { status: 'FAILED', reasonCode: 'WHATSAPP_TEMPLATE_REQUIRED', reason: 'Free-form WhatsApp messages can only be sent within 24 hours of the contact’s last WhatsApp message' };
    }
    const template = mine.some((m) => m.direction === 'OUTBOUND' && m.template_name !== null && !['FAILED', 'BLOCKED', 'FILTERED'].includes(m.status) && now - createdAt(m) <= 7 * DAY);
    if (replies.length === 0 && !template) return { status: 'BLOCKED', reasonCode: 'CONVERSATION_TEMPLATE_REQUIRED', reason: 'No open conversation with this contact. Send an approved template first.' };
    return { status: 'QUEUED' };
  }

  function advance(message: MockMessage, steps: string[]): void {
    const [next, ...rest] = steps;
    if (!next) return;
    pending += 1;
    setTimeout(() => {
      pending -= 1;
      if (message.status !== 'FAILED' && message.status !== 'BLOCKED' && message.status !== 'FILTERED') {
        message.status = next;
        emitStatus(message);
      }
      advance(message, rest);
    }, stepMs);
  }

  function place(account: string, to: string, channel: string, source: { text: string } | { template: (typeof templates)[number]; parameters: Record<string, string> }): MockMessage {
    const now = clock();
    const contact = contactOf(account, to);
    const isTemplate = 'template' in source;
    const text = isTemplate ? source.template.body.replace(/\{(\w+)\}/g, (_m, name: string) => source.parameters[name] ?? '') : source.text;
    const outcome = decide(account, contact, channel, isTemplate, now);
    const message = newMessage(account, contact, {
      direction: 'OUTBOUND',
      channel,
      text,
      status: 'QUEUED',
      at: now,
      ...(isTemplate && { templateName: source.template.name, templateId: source.template.id }),
    });
    emitStatus(message, now);
    if (outcome.status === 'QUEUED') {
      advance(message, ['ROUTED', 'SENT', 'DELIVERED']);
    } else {
      pending += 1;
      setTimeout(() => {
        pending -= 1;
        message.status = outcome.status;
        if (outcome.reasonCode) message.reason_code = outcome.reasonCode;
        if (outcome.reason) message.reason = outcome.reason;
        emitStatus(message);
      }, stepMs);
    }
    return message;
  }

  async function inbound(input: InboundInput): Promise<MockMessage> {
    const account = input.account && input.account !== 'org' ? input.account.toLowerCase() : orgId;
    const channel = input.channel ?? 'sms';
    const at = input.at ?? clock();
    const contact = contactOf(account, input.from);
    const message = newMessage(account, contact, { direction: 'INBOUND', channel, text: input.text, status: 'RECEIVED', at });
    if (input.deliver !== false) {
      emit(
        'message',
        'message.received',
        {
          message_id: message.id,
          updated_at: secondsIso(at),
          account_id: account,
          inbound_number: input.from,
          outbound_number: channel === 'whatsapp' ? MOCK_WHATSAPP_NUMBER : MOCK_SMS_NUMBER,
          text: input.text,
          channel,
          received_at: secondsIso(at),
        },
        randomUUID(),
        input.times ?? 1,
        at,
      );
    }
    const keyword = input.text.trim().toUpperCase();
    const change = OPT_OUT.has(keyword) ? true : OPT_IN.has(keyword) ? false : null;
    if (change !== null) {
      contact.optOut = change;
      emit(
        'contact',
        change ? 'contact.opt_out' : 'contact.opt_in',
        { account_id: account, contact_id: contact.id, from: input.from, to: MOCK_SMS_NUMBER, opt_out: change, source: 'INBOUND_KEYWORD', channel, text: input.text, message_id: message.id, template_id: null },
        randomUUID(),
        1,
        at,
      );
      // Sent answers a keyword with its own text, which is a message of the account.
      const answer = newMessage(account, contact, {
        direction: 'OUTBOUND',
        channel,
        text: change ? 'You have been unsubscribed. Reply START to subscribe again.' : 'You are subscribed again. Reply STOP to unsubscribe.',
        status: 'DELIVERED',
        at: at + 500,
        templateName: change ? 'sent_opt_out_reply' : 'sent_opt_in_reply',
      });
      answer.created_at = new Date(at + 500).toISOString();
    }
    return message;
  }

  function page(account: string, query: URLSearchParams) {
    const size = Math.min(100, Math.max(1, Number(query.get('page_size') ?? 20)));
    const number = Math.max(1, Number(query.get('page') ?? 1));
    const mine = state.messages.filter((m) => m.customer_id === account).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
    const slice = mine.slice((number - 1) * size, number * size);
    return { messages: slice, pagination: { page: number, page_size: size, total_count: mine.length, total_pages: Math.ceil(mine.length / size), has_more: number * size < mine.length } };
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://mock');
    const path = url.pathname;
    const method = req.method ?? 'GET';
    const body = method === 'GET' ? {} : await readJson(req);
    const profileHeader = req.headers['x-profile-id'];
    const profileId = typeof profileHeader === 'string' && profileHeader !== '' ? profileHeader : null;
    const key = typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : null;
    const query = Object.fromEntries(url.searchParams);
    const send = (status: number, payload: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(payload));
    };
    const log = (replayed = false) => state.requests.push({ method, path, query, profileId, idempotencyKey: key, replayed, body });

    if (path.startsWith('/mock/')) {
      if (path === '/mock/health') return send(200, { ok: true });
      if (path === '/mock/state') return send(200, { ...state, templates, profiles, orgId, webhook: { url: hook.url, version: hook.version } });
      if (path === '/mock/reset') {
        state.messages.length = 0;
        state.contacts.length = 0;
        state.deliveries.length = 0;
        state.requests.length = 0;
        idempotent.clear();
        faults.length = 0;
        return send(200, { ok: true });
      }
      if (path === '/mock/clock') {
        offset += Number(body.advanceMs ?? 0);
        return send(200, { now: clock() });
      }
      if (path === '/mock/webhook') {
        if (typeof body.url === 'string') hook.url = body.url;
        if (typeof body.secret === 'string') hook.secret = body.secret;
        if (body.version === 1 || body.version === 2) hook.version = body.version;
        return send(200, { ok: true });
      }
      if (path === '/mock/faults') {
        faults.push({ status: Number(body.status ?? 503), times: Number(body.times ?? 1), retryAfterSeconds: typeof body.retryAfterSeconds === 'number' ? body.retryAfterSeconds : null, path: typeof body.path === 'string' ? body.path : null });
        return send(200, { ok: true });
      }
      if (path === '/mock/inbound') {
        const phone = typeof body.from === 'string' ? body.from : '';
        if (!E164.test(phone) || typeof body.text !== 'string') return send(400, { error: 'from must be E.164 and text a string' });
        const m = await inbound({
          from: phone,
          text: body.text,
          ...(typeof body.channel === 'string' && { channel: body.channel as 'sms' | 'whatsapp' | 'rcs' }),
          ...(typeof body.account === 'string' && { account: body.account }),
          ...(typeof body.at === 'number' && { at: body.at }),
          ...(typeof body.times === 'number' && { times: body.times }),
          ...(body.deliver === false && { deliver: false }),
        });
        return send(200, { id: m.id });
      }
      if (path === '/mock/status') {
        const message = state.messages.find((m) => m.id === body.messageId);
        const status = typeof body.status === 'string' ? body.status.toUpperCase() : '';
        if (!message || !STATUSES.has(status)) return send(400, { error: 'unknown message or status' });
        message.status = status;
        if (typeof body.reasonCode === 'string') message.reason_code = body.reasonCode;
        if (typeof body.reason === 'string') message.reason = body.reason;
        emitStatus(message, typeof body.at === 'number' ? body.at : clock());
        return send(200, { ok: true });
      }
      return send(404, { error: 'unknown control route' });
    }

    if (req.headers['x-api-key'] !== apiKey) {
      log();
      const f = failure(401, 'AUTH_002', 'Invalid or missing API key');
      return send(f.status, f.body);
    }
    const account = accountOf(profileId);
    if (account === null) {
      log();
      const f = failure(404, 'RESOURCE_001', 'The profile does not belong to this organization');
      return send(f.status, f.body);
    }
    const fault = faults.find((entry) => entry.times > 0 && (entry.path === null || path.startsWith(entry.path)));
    if (fault) {
      fault.times -= 1;
      log();
      const f = failure(fault.status, fault.status === 429 ? 'BUSINESS_002' : 'INTERNAL_001', fault.status === 429 ? 'Rate limit exceeded' : 'Temporary failure');
      return send(f.status, f.body, fault.retryAfterSeconds !== null ? { 'retry-after': String(fault.retryAfterSeconds) } : {});
    }

    if (method === 'GET' && path === '/v3/me') {
      log();
      const profile = profiles.find((p) => p.id === account);
      return send(200, envelope({ id: account, name: profile ? profile.name : 'Maple Street Dental', profiles: profiles.map((p) => ({ id: p.id, name: p.name })) }));
    }
    if (method === 'GET' && path === '/v3/conversations') {
      log();
      return send(200, envelope(page(account, url.searchParams)));
    }
    if (method === 'GET' && path.startsWith('/v3/messages/')) {
      log();
      const found = state.messages.find((m) => m.id === path.slice('/v3/messages/'.length) && m.customer_id === account);
      if (!found) {
        const f = failure(404, 'RESOURCE_001', 'Message not found');
        return send(f.status, f.body);
      }
      return send(200, envelope(found));
    }
    if (method === 'GET' && path === '/v3/profiles') {
      log();
      return send(200, envelope({ profiles: profiles.map((p) => ({ id: p.id, name: p.name })), pagination: { page: 1, page_size: 100, has_more: false } }));
    }
    if (method === 'GET' && path === '/v3/templates') {
      log();
      return send(200, envelope({ templates: templates.filter((t) => account === orgId || profileTemplates.has(t.name)).map((t) => ({ id: t.id, name: t.name, status: 'APPROVED', variables: t.variables })), pagination: { page: 1, page_size: 100, has_more: false } }));
    }
    if (method === 'GET' && path === '/v3/webhooks') {
      log();
      return send(200, envelope({ webhooks: hook.url ? [{ id: 'hook-1', endpoint_url: hook.url, is_active: true, is_inheritable: true, event_types: ['message', 'contact'] }] : [] }));
    }
    if (method === 'POST' && path === '/v3/messages') {
      const cacheKey = key ? `${account}:${key}` : null;
      if (cacheKey && idempotent.has(cacheKey)) {
        log(true);
        return send(202, idempotent.get(cacheKey), { 'idempotent-replayed': 'true' });
      }
      log();
      const to = Array.isArray(body.to) ? body.to : [];
      if (to.length === 0 || to.some((n) => typeof n !== 'string' || !E164.test(n))) {
        const f = failure(400, 'VALIDATION_002', 'Invalid phone number format');
        return send(f.status, f.body);
      }
      const channel = Array.isArray(body.channel) && typeof body.channel[0] === 'string' ? body.channel[0] : 'sent';
      const templateRef = record(body.template);
      const text = typeof body.text === 'string' ? body.text : null;
      const template = templates.find((t) => (t.id === templateRef.id || t.name === templateRef.name) && (account === orgId || profileTemplates.has(t.name)));
      if ((text === null) === (Object.keys(templateRef).length === 0) || (text === null && !template) || (text !== null && text.trim() === '')) {
        const unknown = text === null && Object.keys(templateRef).length > 0;
        const f = unknown ? failure(404, 'RESOURCE_002', 'Template not found') : failure(400, 'VALIDATION_001', 'Send either text or a known template');
        return send(f.status, f.body);
      }
      if (template) {
        const parameters = record(templateRef.parameters) as Record<string, string>;
        const missing = template.variables.filter((v) => typeof parameters[v] !== 'string');
        if (missing.length > 0) {
          const f = failure(400, 'VALIDATION_001', `Missing template variables: ${missing.join(', ')}`);
          return send(f.status, f.body);
        }
      }
      const placed = to.map((number: string) => place(account, number, channel, template ? { template, parameters: record(templateRef.parameters) as Record<string, string> } : { text: text as string }));
      const response = envelope({
        recipients: placed.map((m) => ({ message_id: m.id, to: m.phone, channel: m.channel, body: m.message_body.content })),
        status: 'QUEUED',
        ...(template && { template_id: template.id, template_name: template.name }),
      });
      if (cacheKey) idempotent.set(cacheKey, response);
      return send(202, response);
    }
    log();
    const f = failure(404, 'RESOURCE_001', 'No such route in the mock');
    return send(f.status, f.body);
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: { code: 'INTERNAL_001', message: String(error) } }));
    });
  });

  const mock: MockSent = {
    server,
    url: '',
    port: 0,
    orgId,
    state,
    inbound,
    async settle() {
      for (let i = 0; i < 400; i += 1) {
        await chain;
        if (pending === 0) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error('The mock still had events to post after four seconds');
    },
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
  return mock;
}

export async function startMock(options: MockOptions): Promise<MockSent> {
  const mock = createMock(options);
  await new Promise<void>((resolve) => mock.server.listen(options.port ?? 0, '127.0.0.1', resolve));
  mock.port = (mock.server.address() as AddressInfo).port;
  mock.url = `http://127.0.0.1:${mock.port}`;
  return mock;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const secret = process.env.MOCK_WEBHOOK_SECRET ?? Buffer.from('mock-webhook-secret-for-the-demo').toString('base64');
  const mock = await startMock({ port: Number(process.env.MOCK_PORT ?? 4010), webhookUrl: process.env.MOCK_WEBHOOK_URL ?? 'http://127.0.0.1:3000/webhooks/sent', webhookSecret: secret, ...(process.env.MOCK_PROFILE_TEMPLATES !== undefined && { profileTemplates: process.env.MOCK_PROFILE_TEMPLATES.split(',').filter((name) => name !== '') }) });
  console.log(`Mock of Sent on ${mock.url} (key ${MOCK_API_KEY}), posting to ${process.env.MOCK_WEBHOOK_URL ?? 'http://127.0.0.1:3000/webhooks/sent'}`);
}
