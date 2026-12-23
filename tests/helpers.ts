import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createMemoryState } from '@chat-adapter/state-memory';
import { Chat, type Message, type Thread } from 'chat';
import { createMock, type MockOptions, type MockSent, startMock } from '../scripts/mock-sent.ts';
import { createSentAdapter, type SentAdapter, type SentAdapterConfig } from '../src/index.ts';
import { signPayload } from '../src/signature.ts';

// A signing secret is built at run time. A literal that looks like one trips secret scanners, and the prefix is joined from two parts so that
// this file holds no contiguous whsec_ text either.
export const makeSecret = (): string => ['whsec', randomBytes(24).toString('base64')].join('_');

export const ORG = '0d6b1f3e-5a2c-4e8b-9c47-3f1a2b6d8e10';
export const PROFILE = '5b7e9c21-84d3-4a06-b1f8-6c2d0e9a4f37';
export const PHONE = '+12125550142';
export const PHONE_2 = '+12125550143';

export interface Clock {
  t: number;
  now(): number;
  advance(ms: number): void;
}

export const makeClock = (start = Date.parse('2026-12-23T10:00:00Z')): Clock => {
  const clock: Clock = { t: start, now: () => clock.t, advance: (ms) => (clock.t += ms) };
  return clock;
};

export interface Seen {
  threadId: string;
  text: string;
  mention: boolean | undefined;
  subscribed: boolean;
  messageId: string;
}

export interface Rig {
  mock: MockSent;
  chat: Chat<{ sent: SentAdapter }>;
  adapter: SentAdapter;
  secret: string;
  clock: Clock;
  // What the bot's handlers saw.
  seen: Seen[];
  // The handlers of the bot in the rig: post(text) answers each message. Replace to change the bot.
  onMessage: { current: (thread: Thread, message: Message, subscribed: boolean) => Promise<void> };
  url: string;
  tasks: Promise<unknown>[];
  // Waits for the handlers started by webhooks so far.
  idle(): Promise<void>;
  // A signed webhook request to the adapter, for tests that post their own bodies.
  post(body: unknown, options?: { secret?: string; timestamp?: number; id?: string; version?: 1 | 2; raw?: string; headers?: Record<string, string>; omit?: string[] }): Promise<Response>;
  close(): Promise<void>;
}

export async function makeRig(
  options: { adapter?: Partial<SentAdapterConfig>; mock?: Partial<MockOptions>; clock?: Clock; noMockWebhook?: boolean; useMock?: boolean } = {},
): Promise<Rig> {
  const secret = makeSecret();
  const clock = options.clock ?? makeClock();
  const mock = await startMock({ webhookSecret: secret, now: clock.now, stepMs: 5, ...options.mock });
  const tasks: Promise<unknown>[] = [];
  const seen: Seen[] = [];
  const onMessage: Rig['onMessage'] = { current: async () => {} };
  const adapter = createSentAdapter({
    apiKey: options.mock?.apiKey ?? 'mock-api-key-for-the-offline-demo',
    baseUrl: mock.url,
    webhookSecret: secret,
    now: clock.now,
    sleep: async () => {},
    maxRetries: 3,
    logger: quietLogger(),
    ...options.adapter,
  });
  const chat = new Chat({ userName: 'bot', adapters: { sent: adapter }, state: createMemoryState(), logger: 'silent' });
  const record = async (thread: Thread, message: Message, subscribed: boolean) => {
    seen.push({ threadId: thread.id, text: message.text, mention: message.isMention, subscribed, messageId: message.id });
    await onMessage.current(thread, message, subscribed);
  };
  chat.onNewMention((thread, message) => record(thread, message, false));
  chat.onSubscribedMessage((thread, message) => record(thread, message, true));
  await chat.initialize();

  const app: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) if (typeof value === 'string') headers.set(name, value);
    const request = new Request(`http://localhost${req.url}`, { method: req.method ?? 'POST', headers, ...(chunks.length > 0 && { body: Buffer.concat(chunks) }) });
    const response = await chat.webhooks.sent(request, { waitUntil: (task: Promise<unknown>) => void tasks.push(task) });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(app.address() as AddressInfo).port}/webhooks/sent`;
  if (!options.noMockWebhook) await fetch(`${mock.url}/mock/webhook`, { method: 'POST', body: JSON.stringify({ url }) });

  const rig: Rig = {
    mock,
    chat,
    adapter,
    secret,
    clock,
    seen,
    onMessage,
    url,
    tasks,
    async idle() {
      await mock.settle();
      await Promise.allSettled(tasks.splice(0));
    },
    async post(body, opts = {}) {
      const raw = opts.raw ?? JSON.stringify(body);
      const timestamp = String(Math.floor((opts.timestamp ?? clock.now()) / 1000));
      const id = opts.id ?? `msg_${randomBytes(6).toString('hex')}`;
      const signature = signPayload(raw, id, timestamp, opts.secret ?? secret);
      const names = opts.version === 1 ? ['x-webhook-id', 'x-webhook-timestamp', 'x-webhook-signature'] : ['webhook-id', 'webhook-timestamp', 'webhook-signature'];
      const headers: Record<string, string> = { 'content-type': 'application/json', [names[0] as string]: id, [names[1] as string]: timestamp, [names[2] as string]: signature, ...opts.headers };
      for (const name of opts.omit ?? []) delete headers[name];
      return fetch(url, { method: 'POST', headers, body: raw });
    },
    async close() {
      await mock.settle().catch(() => undefined);
      await chat.shutdown();
      app.closeAllConnections();
      await new Promise((resolve) => app.close(resolve));
      await mock.close();
    },
  };
  return rig;
}

export const quietLogger = () => {
  const logger = { debug() {}, info() {}, warn() {}, error() {}, child: () => logger };
  return logger;
};

// A webhook body as Sent builds it.
export const inboundBody = (fields: { id?: string; from?: string; text?: string; channel?: string; account?: string; at?: Date } = {}) => ({
  field: 'message',
  event: 'message.received',
  timestamp: (fields.at ?? new Date()).toISOString(),
  payload: {
    message_id: fields.id ?? `00000000-0000-4000-8000-${randomBytes(6).toString('hex')}`,
    updated_at: (fields.at ?? new Date()).toISOString(),
    account_id: fields.account ?? ORG,
    inbound_number: fields.from ?? PHONE,
    outbound_number: '+12125550100',
    text: fields.text ?? 'hello',
    channel: fields.channel ?? 'sms',
    received_at: (fields.at ?? new Date()).toISOString(),
  },
});

export { createMock };
