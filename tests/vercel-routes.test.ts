import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { afterEach, describe, test } from 'node:test';
import { createMemoryState } from '@chat-adapter/state-memory';
import { buildSnapshot } from '../examples/console/snapshot.ts';
import { createDeployedBot, type DeployedBot, StateRequiredError } from '../examples/vercel/bot.ts';
import { MOCK_API_KEY, type MockSent, startMock } from '../scripts/mock-sent.ts';
import { signPayload } from '../src/signature.ts';
import { inboundBody, makeSecret, PHONE } from './helpers.ts';

// The deployed bot of api/webhooks/sent.ts runs on Vercel as functions that share no memory. These tests run two instances of it that share one state,
// the way two function instances share Postgres, against the offline mock of Sent.

const open: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of open.splice(0)) await close();
});

async function rig() {
  const secret = makeSecret();
  const mock: MockSent = await startMock({ webhookSecret: secret, stepMs: 5 });
  const env = { SENT_DM_API_KEY: MOCK_API_KEY, SENT_DM_WEBHOOK_SECRET: secret, SENT_BASE_URL: mock.url };
  const shared = { state: createMemoryState(), kind: 'postgres' as const };
  const a = createDeployedBot(env, shared);
  const b = createDeployedBot(env, shared);
  await a.bot.initialize();
  await b.bot.initialize();
  open.push(async () => {
    await mock.settle().catch(() => undefined);
    await a.bot.shutdown();
    await b.bot.shutdown();
    await mock.close();
  });
  const post = (target: DeployedBot, body: unknown, options: { secret?: string; id?: string; omit?: boolean } = {}) => {
    const raw = JSON.stringify(body);
    const id = options.id ?? `msg_${randomBytes(6).toString('hex')}`;
    const timestamp = String(Math.floor(Date.now() / 1000));
    const headers: Record<string, string> = { 'content-type': 'application/json', 'webhook-id': id, 'webhook-timestamp': timestamp, 'webhook-signature': signPayload(raw, id, timestamp, options.secret ?? secret) };
    if (options.omit) for (const name of ['webhook-id', 'webhook-timestamp', 'webhook-signature']) delete headers[name];
    const tasks: Promise<unknown>[] = [];
    return target.bot.webhooks.sent(new Request('http://localhost/webhooks/sent', { method: 'POST', headers, body: raw }), { waitUntil: (task: Promise<unknown>) => void tasks.push(task) }).then(async (response) => {
      await Promise.allSettled(tasks);
      return response;
    });
  };
  const account = ((await (await fetch(`${mock.url}/v3/me`, { headers: { 'x-api-key': MOCK_API_KEY } })).json()) as { data: { organization_id?: string; account_id?: string; id?: string } }).data;
  const orgId = account.organization_id ?? account.account_id ?? account.id ?? '';
  const sent = async () => ((await (await fetch(`${mock.url}/mock/messages`)).json()) as { messages?: { direction: string }[] }).messages ?? [];
  return { mock, a, b, post, orgId, secret, sent };
}

describe('the deployed bot on shared state', () => {
  test('a signed text is answered by the bot and a forged one is refused with 401', async () => {
    const { a, post, orgId, mock } = await rig();
    await mock.inbound({ from: PHONE, text: 'What are your hours?', channel: 'sms', account: 'org', at: Date.now(), times: 0 }).catch(() => undefined);
    const ok = await post(a, inboundBody({ account: orgId, text: 'What are your hours?' }));
    assert.equal(ok.status, 200);
    assert.equal((await post(a, inboundBody({ account: orgId }), { secret: makeSecret() })).status, 401);
    assert.equal((await post(a, inboundBody({ account: orgId }), { omit: true })).status, 401);
  });

  test('the same event id sent to two instances is handled once, and both show the one thread', async () => {
    const { a, b, post, orgId, mock } = await rig();
    await mock.inbound({ from: PHONE, text: 'hello', channel: 'sms', account: 'org', at: Date.now(), times: 0 }).catch(() => undefined);
    const body = inboundBody({ account: orgId, text: 'What are your hours?' });
    const first = await post(a, body, { id: 'msg_same_event' });
    const second = await post(b, body, { id: 'msg_same_event' });
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal(((await second.json()) as { duplicate?: boolean }).duplicate, true);
    await a.adapter.flush();
    const seenByB = await buildSnapshot(b.adapter, { mode: 'live', bot: 'faq', now: Date.now() });
    assert.equal(seenByB.threads.length, 1);
    const lines = seenByB.threads[0]?.messages ?? [];
    assert.equal(lines.filter((line) => line.direction === 'in').length, 1, 'one customer line');
    assert.equal(lines.filter((line) => line.direction === 'out').length, 1, 'one bot answer');
    assert.match(lines.find((line) => line.direction === 'out')?.text ?? '', /open Monday to Saturday/);
    assert.ok(seenByB.log.some((entry) => entry.kind === 'reply'), 'the log of instance A is read by instance B');
  });

  test('STOP handled by one instance is known to the other', async () => {
    const { a, b, post, orgId } = await rig();
    await post(a, { field: 'contact', event: 'contact.opt_out', timestamp: new Date().toISOString(), payload: { account_id: orgId, contact_id: 'c1', from: PHONE, to: '+12125550100', opt_out: true, source: 'PROVIDER_SIGNAL', channel: 'sms', text: null, message_id: null, template_id: null } });
    const status = await b.adapter.getThreadStatus(`sent:sms:${PHONE.slice(1)}`);
    assert.equal(status.optedOut, true);
  });
});

describe('the routes', () => {
  test('on Vercel without a database the bot refuses to start and says why', () => {
    assert.throws(() => createDeployedBot({ VERCEL: '1', SENT_DM_API_KEY: 'x', SENT_DM_WEBHOOK_SECRET: 'y' }, { state: createMemoryState(), kind: 'memory' }), StateRequiredError);
  });

  test('off Vercel the memory state is allowed', () => {
    assert.doesNotThrow(() => createDeployedBot({ SENT_DM_API_KEY: 'x', SENT_DM_WEBHOOK_SECRET: 'y' }, { state: createMemoryState(), kind: 'memory' }));
  });

  test('POST /webhooks/sent answers 503 with the reason when Vercel has no database', async () => {
    const saved = { ...process.env };
    process.env.VERCEL = '1';
    delete process.env.POSTGRES_URL;
    delete process.env.DATABASE_URL;
    process.env.SENT_DM_API_KEY = 'x';
    process.env.SENT_DM_WEBHOOK_SECRET = 'y';
    try {
      const { POST } = await import('../api/webhooks/sent.ts');
      const response = await POST(new Request('http://localhost/webhooks/sent', { method: 'POST', body: '{}' }));
      assert.equal(response.status, 503);
      assert.match(await response.text(), /Postgres/);
    } finally {
      for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
      Object.assign(process.env, saved);
    }
  });

  test('GET /healthz answers ok', async () => {
    const { GET } = await import('../api/healthz.ts');
    const response = GET();
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'ok');
  });
});
