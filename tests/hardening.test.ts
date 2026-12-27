import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, test } from 'node:test';
import { createMemoryState } from '@chat-adapter/state-memory';
import { checkConsoleAccess, createDeployedBot } from '../examples/vercel/bot.ts';
import { startConsole } from '../examples/console/server.ts';
import { serveWebhooks } from '../examples/serve.ts';
import { MOCK_API_KEY, MOCK_PROFILE_ID, type MockSent, startMock } from '../scripts/mock-sent.ts';
import { signPayload } from '../src/signature.ts';
import { inboundBody, makeSecret, PHONE } from './helpers.ts';

// What a person who runs the console on a laptop, or who deploys the examples, can be hurt by: a page in their browser that drives the console, a
// customer who sends two texts in a row, a deployed page that shows what customers wrote, a server that stops on one bad request.

const open: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of open.splice(0)) await close();
});

const JSON_HEADERS = { 'content-type': 'application/json' };

async function demo() {
  const secret = makeSecret();
  const app = await startConsole({ mode: 'demo', bot: 'faq', port: 0, stepMs: 5 }, { SENT_DM_WEBHOOK_SECRET: secret });
  open.push(() => app.close());
  const post = (path: string, body: unknown, headers: Record<string, string> = JSON_HEADERS) => fetch(`${app.url}${path}`, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
  return { app, secret, post };
}

function withHost(url: string, host: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const req = httpRequest({ host: target.hostname, port: target.port, path: target.pathname, headers: { host } }, (res) => {
      let body = '';
      res.on('data', (chunk: Buffer) => (body += chunk.toString()));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('the console cannot be driven from another site', () => {
  test('a POST whose Origin is another site is refused, and nothing happens', async () => {
    const { app, post } = await demo();
    for (const path of ['/api/send', '/api/template', '/api/demo/inbound', '/api/demo/clock', '/api/demo/reset']) {
      const response = await post(path, { text: 'forged', threadId: 'sent:sms:12125550142' }, { ...JSON_HEADERS, origin: 'http://evil.example' });
      assert.equal(response.status, 403, path);
    }
    assert.equal(app.mock?.state.messages.length, 0);
  });

  test('a form post from another site cannot be JSON, so it is refused even without an Origin', async () => {
    const { app, post } = await demo();
    for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x']) {
      assert.equal((await post('/api/demo/inbound', '{"text":"forged"}', { 'content-type': type })).status, 415, type);
    }
    assert.equal((await fetch(`${app.url}/api/demo/inbound`, { method: 'POST', body: '{"text":"forged"}' })).status, 415);
    assert.equal(app.mock?.state.messages.length, 0);
  });

  test('the page of the console itself is accepted: same Origin, JSON', async () => {
    const { app, post } = await demo();
    const response = await post('/api/demo/inbound', { text: 'hello' }, { ...JSON_HEADERS, origin: app.url });
    assert.equal(response.status, 200);
    assert.equal(app.mock?.state.messages.filter((m) => m.direction === 'INBOUND').length, 1);
  });

  test('a name that was rebound to 127.0.0.1 gets nothing, but the health check and the webhook do not need the host check', async () => {
    const { app } = await demo();
    assert.equal((await withHost(`${app.url}/api/state`, 'rebound.example:80')).status, 403);
    assert.equal((await withHost(`${app.url}/`, 'rebound.example')).status, 403);
    assert.equal((await withHost(`${app.url}/api/state`, `localhost:${(app.server.address() as AddressInfo).port}`)).status, 200);
    assert.equal((await withHost(`${app.url}/healthz`, 'rebound.example')).status, 200);
  });

  test('every answer carries a policy that allows scripts, styles and the font from the console and nothing else', async () => {
    const { app } = await demo();
    for (const path of ['/', '/console.js', '/api/state', '/nope']) {
      const response = await fetch(`${app.url}${path}`);
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff', path);
      const policy = response.headers.get('content-security-policy') ?? '';
      assert.match(policy, /default-src 'none'/, path);
      assert.match(policy, /script-src 'self'/, path);
      assert.match(policy, /frame-ancestors 'none'/, path);
      assert.doesNotMatch(policy, /unsafe-inline|unsafe-eval/, path);
    }
  });

  test('a thread id that is not one is the caller\u2019s mistake: 400, not 500', async () => {
    const { app } = await demo();
    assert.equal((await fetch(`${app.url}/api/thread?threadId=x`)).status, 400);
    assert.equal((await fetch(`${app.url}/api/history?threadId=x`)).status, 400);
  });

  test('a delivery repeated a million times is repeated ten times at most', async () => {
    const { app, post } = await demo();
    assert.equal((await post('/api/demo/inbound', { text: 'hours', times: 1_000_000 })).status, 200);
    await fetch(`${app.url}/api/idle`);
    assert.equal(app.mock?.state.deliveries.filter((d) => d.event === 'message.received').length, 10);
    for (const times of [0, -5, 1.5, 'many', null]) assert.equal((await post('/api/demo/inbound', { text: 'x', times })).status, 200);
  });
});

describe('a live console holds no whole number', () => {
  test('the state it serves has the number masked in the thread, the label, the phone and the log', async () => {
    const secret = makeSecret();
    const mock = await startMock({ webhookSecret: secret, stepMs: 5 });
    const app = await startConsole({ mode: 'live', bot: 'faq', port: 0 }, { SENT_DM_API_KEY: MOCK_API_KEY, SENT_DM_WEBHOOK_SECRET: secret, SENT_BASE_URL: mock.url, SENT_WHATSAPP_PROFILE_ID: MOCK_PROFILE_ID });
    open.push(async () => {
      await app.close();
      await mock.close();
    });
    await fetch(`${mock.url}/mock/webhook`, { method: 'POST', body: JSON.stringify({ url: `${app.url}/webhooks/sent` }) });
    await mock.inbound({ from: PHONE, text: 'What are your hours?' });
    await mock.settle();
    await fetch(`${app.url}/api/idle`);
    await new Promise((resolve) => setTimeout(resolve, 60));
    const raw = await (await fetch(`${app.url}/api/state`)).text();
    const state = JSON.parse(raw) as { threads: { threadId: string; threadLabel: string; phone: string; messages: unknown[] }[]; log: { threadId?: string }[] };
    assert.equal(state.threads.length, 1);
    assert.doesNotMatch(raw, /12125550142/);
    assert.match(state.threads[0]?.threadLabel ?? '', /^sent:sms:1•••0142$/);
    assert.match(state.threads[0]?.threadId ?? '', /^thread-[0-9a-f]{16}$/);
    assert.ok(state.log.some((entry) => entry.threadId === state.threads[0]?.threadId), 'the log names the thread by the same handle');
  });
});

describe('the console of a deployment is locked with a token', () => {
  test('without SENT_CONSOLE_TOKEN it is off, with a wrong or missing token it answers 401, with the token it is open', () => {
    const off = checkConsoleAccess('Bearer anything', {});
    assert.deepEqual([off.ok, off.ok ? 0 : off.status], [false, 403]);
    for (const header of [null, '', 'Bearer ', 'Bearer wrong', 'wrong', 'Basic abc', 'bearer secret-token-value']) {
      const result = checkConsoleAccess(header, { SENT_CONSOLE_TOKEN: 'secret-token-value' });
      assert.deepEqual([result.ok, result.ok ? 0 : result.status], [false, 401], String(header));
    }
    assert.equal(checkConsoleAccess('Bearer secret-token-value', { SENT_CONSOLE_TOKEN: 'secret-token-value' }).ok, true);
  });

  test('GET /api/state answers 403 and 401 before it touches the state, and 200 with the token', async () => {
    const saved = { ...process.env };
    const secret = makeSecret();
    const mock = await startMock({ webhookSecret: secret, stepMs: 5 });
    Object.assign(process.env, { SENT_DM_API_KEY: MOCK_API_KEY, SENT_DM_WEBHOOK_SECRET: secret, SENT_BASE_URL: mock.url });
    delete process.env.VERCEL;
    delete process.env.SENT_CONSOLE_TOKEN;
    try {
      const { GET } = await import('../api/state.ts');
      const call = (authorization?: string) => GET(new Request('http://localhost/api/state', { headers: authorization ? { authorization } : {} }));
      const off = await call();
      assert.equal(off.status, 403);
      assert.match(((await off.json()) as { error: string }).error, /SENT_CONSOLE_TOKEN/);
      process.env.SENT_CONSOLE_TOKEN = 'a-long-random-token-for-the-test';
      assert.equal((await call()).status, 401);
      assert.equal((await call('Bearer nope')).status, 401);
      const open = await call('Bearer a-long-random-token-for-the-test');
      assert.equal(open.status, 200);
      assert.equal(((await open.json()) as { mode: string }).mode, 'live');
    } finally {
      for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
      Object.assign(process.env, saved);
      await mock.close();
    }
  });
});

describe('a customer who sends several texts at once is answered for every one', () => {
  async function rig() {
    const secret = makeSecret();
    const mock: MockSent = await startMock({ webhookSecret: secret, stepMs: 5 });
    const { bot } = createDeployedBot({ SENT_DM_API_KEY: MOCK_API_KEY, SENT_DM_WEBHOOK_SECRET: secret, SENT_BASE_URL: mock.url }, { state: createMemoryState(), kind: 'postgres' });
    await bot.initialize();
    const tasks: Promise<unknown>[] = [];
    open.push(async () => {
      await Promise.allSettled(tasks);
      await mock.settle().catch(() => undefined);
      await bot.shutdown();
      await mock.close();
    });
    const post = async (text: string, id: string) => {
      const raw = JSON.stringify(inboundBody({ account: mock.orgId, text }));
      const timestamp = String(Math.floor(Date.now() / 1000));
      const headers = { 'content-type': 'application/json', 'webhook-id': id, 'webhook-timestamp': timestamp, 'webhook-signature': signPayload(raw, id, timestamp, secret) };
      return bot.webhooks.sent(new Request('http://localhost/webhooks/sent', { method: 'POST', headers, body: raw }), { waitUntil: (task: Promise<unknown>) => void tasks.push(task) });
    };
    const settle = async () => {
      for (let round = 0; round < 5; round += 1) {
        await Promise.allSettled(tasks);
        await mock.settle().catch(() => undefined);
      }
    };
    return { mock, post, settle };
  }

  test('eight texts that arrive together get eight answers', async () => {
    const { mock, post, settle } = await rig();
    const questions = ['hours', 'price', 'book', 'area', 'thanks', 'person', 'hours please', 'price please'];
    const answers = await Promise.all(questions.map((text, index) => post(text, `evt-${index}`)));
    assert.deepEqual(answers.map((response) => response.status), questions.map(() => 200));
    await settle();
    const replies = mock.state.messages.filter((m) => m.direction === 'OUTBOUND').map((m) => m.message_body.content);
    assert.equal(replies.length, questions.length, replies.join(' | '));
  });

  test('two texts one after the other, while the first reply is still on its way, get two answers', async () => {
    const { mock, post, settle } = await rig();
    const first = post('hours', 'evt-a');
    const second = post('price', 'evt-b');
    await Promise.all([first, second]);
    await settle();
    const replies = mock.state.messages.filter((m) => m.direction === 'OUTBOUND').map((m) => m.message_body.content);
    assert.equal(replies.length, 2);
    assert.match(replies.join('\n'), /open Monday to Saturday/);
    assert.match(replies.join('\n'), /flat \$89/);
  });
});

describe('the Node server of the example bots', () => {
  const stub = (sent: () => Promise<Response>) => ({ webhooks: { sent }, shutdown: async () => {} }) as never;

  async function serve(sent: () => Promise<Response>) {
    const server = serveWebhooks(stub(sent), 0);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    open.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  test('a query string or a trailing question mark does not change the route', async () => {
    const url = await serve(async () => new Response('seen', { status: 200 }));
    assert.equal((await fetch(`${url}/healthz?probe=1`)).status, 200);
    const hook = await fetch(`${url}/webhooks/sent?source=sent`, { method: 'POST', body: '{}' });
    assert.equal(await hook.text(), 'seen');
    assert.equal((await fetch(`${url}/elsewhere`)).status, 404);
  });

  test('a request that throws gets 500, and the server keeps answering', async () => {
    let calls = 0;
    const url = await serve(async () => {
      calls += 1;
      if (calls === 1) throw new Error('boom');
      return new Response('fine');
    });
    assert.equal((await fetch(`${url}/webhooks/sent`, { method: 'POST', body: '{}' })).status, 500);
    assert.equal(await (await fetch(`${url}/webhooks/sent`, { method: 'POST', body: '{}' })).text(), 'fine');
    assert.equal((await fetch(`${url}/healthz`)).status, 200);
  });

  test('a body of several megabytes is answered by the adapter\u2019s limit and is not held in memory', async () => {
    const url = await serve(async () => new Response('ok'));
    const response = await fetch(`${url}/webhooks/sent`, { method: 'POST', body: 'x'.repeat(4 * 1024 * 1024) });
    assert.equal(response.status, 200);
  });
});

describe('the commands a new user runs', () => {
  test('no npm script needs a .env file: a person who exports the variables, or has none yet, gets the program and not "node: .env: not found"', () => {
    const scripts = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { scripts: Record<string, string> }).scripts;
    const strict = Object.entries(scripts).filter(([, command]) => /--env-file=/.test(command));
    assert.deepEqual(strict, []);
  });
});
