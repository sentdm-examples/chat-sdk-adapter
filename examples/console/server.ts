import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createMemoryState } from '@chat-adapter/state-memory';
import { Chat } from 'chat';
import { MOCK_API_KEY, MOCK_PROFILE_ID, type MockSent, startMock } from '../../scripts/mock-sent.ts';
import { type SentAdapterConfig, sentErrorDetails } from '../../src/index.ts';
import { addEchoHandlers } from '../echo-bot/bot.ts';
import { addFaqHandlers, BUSINESS } from '../faq-bot/bot.ts';
import { toRequest } from '../serve.ts';
import { ObservedAdapter } from './observed.ts';

// The console: one page that shows a bot and the adapter working. In demo mode it runs the offline mock of Sent in the same process and the page
// holds a simulated customer phone. In live mode it talks to the real Sent API with the key of the environment, and the page only shows what
// the adapter sees. Either way the bot is the one of examples/faq-bot or examples/echo-bot.

export interface ConsoleOptions {
  mode: 'demo' | 'live';
  bot: 'faq' | 'echo';
  port: number;
  host?: string;
  // Demo only: the time between two statuses of a reply in the mock of Sent. Default 700 ms, slow enough to watch.
  stepMs?: number;
}

export interface Console {
  url: string;
  server: Server;
  // The adapter of the running bot (it changes when the demo is reset).
  adapter(): ObservedAdapter;
  mock: MockSent | null;
  close(): Promise<void>;
}

export const DEMO_CUSTOMER = '+12125550142';
const ROOT = new URL('.', import.meta.url);
const FONT = new URL('../../public/fonts/inter-latin-wght-normal.woff2', import.meta.url);
const ASSETS: Record<string, { file: URL; type: string }> = {
  '/': { file: new URL('index.html', ROOT), type: 'text/html; charset=utf-8' },
  '/console.css': { file: new URL('console.css', ROOT), type: 'text/css; charset=utf-8' },
  '/console.js': { file: new URL('console.js', ROOT), type: 'text/javascript; charset=utf-8' },
  '/fonts/inter-latin-wght-normal.woff2': { file: FONT, type: 'font/woff2' },
};

const maskPhone = (phone: string): string => `${phone.slice(0, 2)} ••• ••• ${phone.slice(-4)}`;

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const request = await toRequest(req);
  try {
    const parsed: unknown = JSON.parse(await request.text());
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const str = (value: unknown): string => (typeof value === 'string' ? value : '');

export async function startConsole(options: ConsoleOptions, env: Record<string, string | undefined> = process.env): Promise<Console> {
  const demo = options.mode === 'demo';
  let offset = 0;
  const now = () => Date.now() + offset;
  const secret = env.SENT_DM_WEBHOOK_SECRET ?? ['whsec', randomBytes(24).toString('base64')].join('_');
  let mock: MockSent | null = null;
  let current: { bot: Chat<{ sent: ObservedAdapter }>; adapter: ObservedAdapter } | null = null;
  const tasks = new Set<Promise<unknown>>();

  const adapterConfig = (): SentAdapterConfig => {
    const template = env.SENT_WINDOW_TEMPLATE ?? (demo ? 'support_follow_up' : undefined);
    const profiles = (env.SENT_WHATSAPP_PROFILE_ID ?? '').split(',').filter((id) => id.trim() !== '');
    return {
      apiKey: demo ? MOCK_API_KEY : (env.SENT_DM_API_KEY ?? ''),
      webhookSecret: secret,
      ...(demo && mock && { baseUrl: mock.url, now }),
      ...(!demo && env.SENT_BASE_URL && { baseUrl: env.SENT_BASE_URL }),
      ...(env.SENT_PROFILE_ID && { profileId: env.SENT_PROFILE_ID }),
      acceptProfileEvents: demo ? true : profiles.length > 0 ? profiles : false,
      userName: options.bot === 'faq' ? 'faq-bot' : 'echo-bot',
      ...(template && { windowFallback: { template: { name: template }, parameters: () => ({ customer_name: 'there', business_name: BUSINESS }) } }),
    };
  };

  function build(): { bot: Chat<{ sent: ObservedAdapter }>; adapter: ObservedAdapter } {
    const adapter = new ObservedAdapter(adapterConfig(), env);
    adapter.clock = now;
    const bot = new Chat({ userName: adapter.userName, adapters: { sent: adapter }, state: createMemoryState(), logger: 'warn' });
    if (options.bot === 'faq') addFaqHandlers(bot);
    else addEchoHandlers(bot);
    adapter.onMessageStatus((state, change) => adapter.note({ kind: 'status', ...(state.threadId && { threadId: state.threadId }), text: `${change.status}${change.applied ? '' : ' (already known)'}${change.reasonCode ? ` ${change.reasonCode}` : ''}` }));
    adapter.onConsentChange((change) => adapter.note({ kind: 'consent', ...(change.threadIds[0] && { threadId: change.threadIds[0] }), text: change.optedOut ? 'Opted out' : 'Opted in again' }));
    return { bot, adapter };
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => json(res, 500, { error: String(error) }));
  });
  await new Promise<void>((resolve) => server.listen(options.port, options.host ?? '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const url = `http://127.0.0.1:${port}`;
  if (demo) mock = await startMock({ webhookUrl: `${url}/webhooks/sent`, webhookSecret: secret, now, stepMs: options.stepMs ?? 700 });
  current = build();
  await current.bot.initialize();

  async function snapshot() {
    const { adapter } = current as NonNullable<typeof current>;
    const threads = [];
    for (const [threadId, lines] of adapter.lines) {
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
    return { mode: options.mode, bot: options.bot, business: BUSINESS, now: now(), customer: demo ? DEMO_CUSTOMER : null, threads, log: adapter.log.slice(-60) };
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://console');
    const path = url.pathname;
    const { bot, adapter } = current as NonNullable<typeof current>;
    if (path === '/healthz') return void res.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
    if (path === '/webhooks/sent') {
      const response = await bot.webhooks.sent(await toRequest(req), {
        waitUntil: (task: Promise<unknown>) => {
          tasks.add(task);
          task.catch(console.error).finally(() => tasks.delete(task));
        },
      });
      res.writeHead(response.status, Object.fromEntries(response.headers)).end(Buffer.from(await response.arrayBuffer()));
      return;
    }
    const asset = ASSETS[path];
    if (req.method === 'GET' && asset) {
      res.writeHead(200, { 'content-type': asset.type, 'cache-control': 'no-store' }).end(await readFile(asset.file));
      return;
    }
    if (req.method === 'GET' && path === '/api/state') return json(res, 200, await snapshot());
    if (req.method === 'GET' && path === '/api/idle') {
      await mock?.settle().catch(() => undefined);
      await Promise.allSettled([...tasks]);
      return json(res, 200, { idle: true });
    }
    if (req.method === 'GET' && path === '/api/history') {
      const threadId = url.searchParams.get('threadId') ?? '';
      const page = await adapter.fetchMessages(threadId, { limit: Number(url.searchParams.get('limit') ?? 50) });
      return json(res, 200, { messages: page.messages.map((m) => ({ id: m.id, direction: m.author.isMe ? 'out' : 'in', text: m.text, at: m.metadata.dateSent.toISOString() })), nextCursor: page.nextCursor ?? null });
    }
    if (req.method === 'GET' && path === '/api/thread') return json(res, 200, await adapter.getThreadStatus(url.searchParams.get('threadId') ?? ''));
    if (req.method === 'GET' && path === '/api/message') return json(res, 200, (await adapter.getMessageState(url.searchParams.get('id') ?? '')) ?? null);

    if (req.method === 'POST' && (path === '/api/send' || path === '/api/template')) {
      const body = await readBody(req);
      const idempotencyKey = str(body.idempotencyKey) || undefined;
      try {
        const threadId = str(body.threadId);
        const result =
          path === '/api/send'
            ? await adapter.postMessage(threadId, str(body.text), { ...(idempotencyKey && { idempotencyKey }) })
            : await adapter.postTemplate(
                threadId,
                { template: { ...(str(body.template) && { name: str(body.template) }) }, parameters: (body.parameters ?? {}) as Record<string, string> },
                { ...(idempotencyKey && { idempotencyKey }) },
              );
        return json(res, 200, { ok: true, id: result.id });
      } catch (error) {
        const details = sentErrorDetails(error);
        return json(res, 200, { ok: false, error: error instanceof Error ? error.name : 'Error', code: (error as { code?: string }).code ?? details?.sentCode ?? null, message: error instanceof Error ? error.message : String(error) });
      }
    }

    if (demo && mock) {
      if (req.method === 'POST' && path === '/api/demo/inbound') {
        const body = await readBody(req);
        const channel = str(body.channel) === 'whatsapp' ? 'whatsapp' : 'sms';
        const times = typeof body.times === 'number' ? body.times : 1;
        // On this account the WhatsApp number belongs to a sender profile, so its texts come from the profile's account.
        await mock.inbound({ from: DEMO_CUSTOMER, text: str(body.text), channel, account: channel === 'whatsapp' ? MOCK_PROFILE_ID : 'org', at: now(), times });
        return json(res, 200, { ok: true });
      }
      if (req.method === 'POST' && path === '/api/demo/clock') {
        const body = await readBody(req);
        // Events the mock is still posting carry the old time. They are let through first, as they would be in the hours that pass.
        await mock.settle().catch(() => undefined);
        await Promise.allSettled([...tasks]);
        offset += Number(body.advanceMs ?? 0);
        return json(res, 200, { now: now() });
      }
      if (req.method === 'POST' && path === '/api/demo/reset') {
        await mock.settle().catch(() => undefined);
        await Promise.allSettled([...tasks]);
        await bot.shutdown();
        await fetch(`${mock.url}/mock/reset`, { method: 'POST', body: '{}' });
        offset = 0;
        current = build();
        await current.bot.initialize();
        return json(res, 200, { ok: true });
      }
    }
    res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
  }

  return {
    url,
    server,
    adapter: () => (current as NonNullable<typeof current>).adapter,
    mock,
    async close() {
      await Promise.allSettled([...tasks]);
      await current?.bot.shutdown();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await mock?.close();
    },
  };
}
