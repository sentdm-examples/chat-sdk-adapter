import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';
import { createMemoryState } from '@chat-adapter/state-memory';
import { createDeployedBot } from '../examples/vercel/bot.ts';
import { MOCK_API_KEY, startMock } from '../scripts/mock-sent.ts';
import { signPayload } from '../src/signature.ts';
import { inboundBody, makeSecret, PHONE } from './helpers.ts';

// Chat SDK's `queue` strategy parks a text that arrives while the handler of its thread is running, and the handler takes parked texts after it
// answers. A text that is parked after the handler's last look at the queue, and before it lets go of the thread, has nobody to take it. These tests
// force that moment, which a real deployment meets once in a few hundred bursts, and check that the text is answered all the same.

const open: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of open.splice(0)) await close();
});

async function rig() {
  const secret = makeSecret();
  const mock = await startMock({ webhookSecret: secret, stepMs: 5 });
  const state = createMemoryState();
  const { bot } = createDeployedBot({ SENT_DM_API_KEY: MOCK_API_KEY, SENT_DM_WEBHOOK_SECRET: secret, SENT_BASE_URL: mock.url }, { state, kind: 'postgres' });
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
  // Every task of the webhooks so far has ended, including the ones that were added while waiting.
  const settle = async () => {
    for (let seen = -1; seen !== tasks.length; ) {
      seen = tasks.length;
      await Promise.allSettled(tasks);
    }
    await mock.settle().catch(() => undefined);
  };
  const replies = () => mock.state.messages.filter((m) => m.direction === 'OUTBOUND').map((m) => m.message_body.content);
  return { mock, state, post, settle, replies, thread: `sent:sms:${PHONE.slice(1)}` };
}

describe('a text parked just after the handler looked at the queue for the last time', () => {
  test('is answered, and not left until the next text', async () => {
    const { mock, state, post, settle, replies, thread } = await rig();
    await mock.inbound({ from: PHONE, text: 'seed', deliver: false });
    const dequeue = state.dequeue.bind(state);
    let injected = false;
    state.dequeue = async (key: string) => {
      const entry = await dequeue(key);
      if (entry || injected) return entry;
      // The handler found the queue empty. Before it lets go of the thread, a second text arrives and is parked.
      injected = true;
      await post('What are your prices?', 'evt-second');
      while ((await state.queueDepth(thread)) === 0) await new Promise((resolve) => setTimeout(resolve, 2));
      return null;
    };
    await post('What are your hours?', 'evt-first');
    await settle();
    assert.equal(injected, true, 'the moment was forced');
    assert.equal(await state.queueDepth(thread), 0, 'nothing is left in the queue');
    const said = replies().join('\n');
    assert.match(said, /open Monday to Saturday/);
    assert.match(said, /flat \$89/, `the second text was not answered: ${said}`);
    assert.equal(replies().length, 2);
  });

  test('two texts parked that way are answered in the order they came', async () => {
    const { mock, state, post, settle, replies, thread } = await rig();
    await mock.inbound({ from: PHONE, text: 'seed', deliver: false });
    const dequeue = state.dequeue.bind(state);
    let injected = false;
    state.dequeue = async (key: string) => {
      const entry = await dequeue(key);
      if (entry || injected) return entry;
      injected = true;
      await post('What are your prices?', 'evt-second');
      while ((await state.queueDepth(thread)) < 1) await new Promise((resolve) => setTimeout(resolve, 2));
      await post('Can I book an appointment?', 'evt-third');
      while ((await state.queueDepth(thread)) < 2) await new Promise((resolve) => setTimeout(resolve, 2));
      return null;
    };
    await post('What are your hours?', 'evt-first');
    await settle();
    const said = replies();
    assert.equal(said.length, 3, said.join(' | '));
    assert.match(said[0] ?? '', /open Monday to Saturday/);
    assert.match(said[1] ?? '', /flat \$89/);
    assert.match(said[2] ?? '', /next open slot/);
  });

  test('nothing is parked and nothing is waited for in the ordinary case', async () => {
    const { mock, post, settle, replies } = await rig();
    await mock.inbound({ from: PHONE, text: 'seed', deliver: false });
    const started = Date.now();
    await post('What are your hours?', 'evt-only');
    await settle();
    assert.equal(replies().length, 1);
    assert.ok(Date.now() - started < 3000, 'the check of the queue does not hold the function');
  });
});
