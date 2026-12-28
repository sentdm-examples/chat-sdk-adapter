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
import { buildSnapshot, DEMO_CUSTOMER } from './snapshot.ts';

export { DEMO_CUSTOMER };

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

const ROOT = new URL('.', import.meta.url);
const FONT = new URL('../../public/fonts/inter-latin-wght-normal.woff2', import.meta.url);
const ASSETS: Record<string, { file: URL; type: string }> = {
  '/': { file: new URL('index.html', ROOT), type: 'text/html; charset=utf-8' },
  '/console.css': { file: new URL('console.css', ROOT), type: 'text/css; charset=utf-8' },
  '/console.js': { file: new URL('console.js', ROOT), type: 'text/javascript; charset=utf-8' },
  '/fonts/inter-latin-wght-normal.woff2': { file: FONT, type: 'font/woff2' },
};

// The page loads its script, styles and font from its own address and nothing else, so a text that got into the page could not run or send anything.
export const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...SECURITY_HEADERS }).end(JSON.stringify(body));
}

const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

// The console has no sign in, because it runs on the machine of the person who develops the bot. So a page open in that person's browser must not be
// able to drive it. A request from another site carries an Origin that is not this host, and a name that was rebound to 127.0.0.1 carries a Host that is
// not a loopback name. A request that changes something must also be JSON, which a form on another site cannot send without a preflight the console
// never grants.
function refusal(req: IncomingMessage, loopback: boolean): { status: number; message: string } | null {
  if (loopback && !LOOPBACK_HOST.test(req.headers.host ?? '')) return { status: 403, message: 'The console answers on localhost only' };
  if (req.method === 'GET' || req.method === 'HEAD') return null;
  const origin = req.headers.origin;
  if (origin !== undefined) {
    let same = false;
    try {
      same = new URL(origin).host === req.headers.host;
    } catch {
      same = false;
    }
    if (!same) return { status: 403, message: 'A request from another site is refused' };
  }
  if (!/^application\/json(\s*;|$)/i.test(req.headers['content-type'] ?? '')) return { status: 415, message: 'Send JSON with content-type application/json' };
  return null;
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
    const bot = new Chat({ userName: adapter.userName, adapters: { sent: adapter }, state: createMemoryState(), logger: 'warn', concurrency: { strategy: 'queue', maxQueueSize: 50 } });
    if (options.bot === 'faq') addFaqHandlers(bot);
    else addEchoHandlers(bot);
    adapter.onMessageStatus((state, change) => adapter.note({ kind: 'status', ...(state.threadId && { threadId: state.threadId }), text: `${change.status}${change.applied ? '' : ' (already known)'}${change.reasonCode ? ` ${change.reasonCode}` : ''}` }));
    adapter.onConsentChange((change) => adapter.note({ kind: 'consent', ...(change.threadIds[0] && { threadId: change.threadIds[0] }), text: change.optedOut ? 'Opted out' : 'Opted in again' }));
    return { bot, adapter };
  }

  const loopback = ['127.0.0.1', 'localhost', '::1'].includes(options.host ?? '127.0.0.1');
  const server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      if (res.headersSent) return void res.end();
      // A thread id or a text that Chat SDK refuses is the caller's mistake and not a failure of the console.
      const invalid = error instanceof Error && error.name === 'ValidationError';
      json(res, invalid ? 400 : 500, { error: String(error) });
    });
  });
  await new Promise<void>((resolve) => server.listen(options.port, options.host ?? '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const url = `http://127.0.0.1:${port}`;
  if (demo) mock = await startMock({ webhookUrl: `${url}/webhooks/sent`, webhookSecret: secret, now, stepMs: options.stepMs ?? 700 });
  current = build();
  await current.bot.initialize();

  const snapshot = () => buildSnapshot((current as NonNullable<typeof current>).adapter, { mode: options.mode, bot: options.bot, now: now() });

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
    const denied = refusal(req, loopback);
    if (denied) return json(res, denied.status, { error: denied.message });
    const asset = ASSETS[path];
    if (req.method === 'GET' && asset) {
      res.writeHead(200, { 'content-type': asset.type, 'cache-control': 'no-store', ...SECURITY_HEADERS }).end(await readFile(asset.file));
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
        // The simulated network repeats a delivery a few times, as Sent does when it retries.
        const times = typeof body.times === 'number' && Number.isInteger(body.times) ? Math.min(10, Math.max(1, body.times)) : 1;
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
    res.writeHead(404, { 'content-type': 'text/plain', ...SECURITY_HEADERS }).end('Not found');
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
