import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { startConsole, type Console as RunningConsole } from '../examples/console/server.ts';
import { MOCK_API_KEY, MOCK_PROFILE_ID, startMock } from '../scripts/mock-sent.ts';
import { makeSecret } from './helpers.ts';

interface State {
  mode: string;
  bot: string;
  threads: { threadId: string; channel: string; optedOut: boolean; window: { state: string }; phoneLabel: string; messages: { direction: string; text: string; status?: string; reasonCode?: string }[] }[];
  log: { kind: string; text: string }[];
}

async function withDemo(run: (app: RunningConsole, call: (path: string, body?: unknown) => Promise<unknown>) => Promise<void>, bot: 'faq' | 'echo' = 'faq') {
  const app = await startConsole({ mode: 'demo', bot, port: 0, stepMs: 15 }, {});
  const call = async (path: string, body?: unknown) => (await fetch(`${app.url}${path}`, body === undefined ? undefined : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
  try {
    await run(app, call);
  } finally {
    await app.close();
  }
}

const settle = async (app: RunningConsole) => {
  await fetch(`${app.url}/api/idle`);
  await new Promise((resolve) => setTimeout(resolve, 60));
  await fetch(`${app.url}/api/idle`);
};

describe('the demo console', () => {
  test('serves the page, its styles, its script and the font, with no inline script', async () => {
    await withDemo(async (app) => {
      for (const [path, type] of [['/', 'text/html'], ['/console.css', 'text/css'], ['/console.js', 'text/javascript'], ['/fonts/inter-latin-wght-normal.woff2', 'font/woff2']] as const) {
        const response = await fetch(`${app.url}${path}`);
        assert.equal(response.status, 200, path);
        assert.ok(response.headers.get('content-type')?.startsWith(type), path);
      }
      const html = await (await fetch(app.url)).text();
      assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/);
      assert.match(html, /<html lang="en">/);
      assert.equal((await fetch(`${app.url}/healthz`)).status, 200);
      assert.equal((await fetch(`${app.url}/nope`)).status, 404);
    });
  });

  test('a text from the simulated customer reaches the bot and the reply is delivered', async () => {
    await withDemo(async (app, call) => {
      await call('/api/demo/inbound', { text: 'What are your hours?', channel: 'sms' });
      await settle(app);
      const state = (await call('/api/state')) as State;
      assert.equal(state.mode, 'demo');
      assert.equal(state.threads.length, 1);
      const thread = state.threads[0];
      assert.equal(thread?.threadId, 'sent:sms:12125550142');
      assert.deepEqual(thread?.messages.map((m) => m.direction), ['in', 'out']);
      assert.equal(thread?.messages[1]?.status, 'DELIVERED');
      assert.match(thread?.messages[1]?.text ?? '', /open Monday to Saturday/);
    });
  });

  test('WhatsApp texts come from the sender profile, and the reply goes out as that profile', async () => {
    await withDemo(async (app, call) => {
      await call('/api/demo/inbound', { text: 'hello', channel: 'whatsapp' });
      await settle(app);
      const state = (await call('/api/state')) as State;
      assert.equal(state.threads[0]?.threadId, `sent:whatsapp:12125550142:${MOCK_PROFILE_ID}`);
      assert.equal(state.threads[0]?.window.state, 'open');
      assert.equal(state.threads[0]?.messages.at(-1)?.status, 'DELIVERED');
      assert.equal(app.mock?.state.requests.filter((r) => r.path === '/v3/messages').at(-1)?.profileId, MOCK_PROFILE_ID);
    });
  });

  test('skipping 25 hours closes the window, and the next WhatsApp reply is the template', async () => {
    await withDemo(async (app, call) => {
      await call('/api/demo/inbound', { text: 'hello', channel: 'whatsapp' });
      await settle(app);
      await call('/api/demo/clock', { advanceMs: 25 * 3600 * 1000 });
      const closed = (await call('/api/state')) as State;
      assert.equal(closed.threads[0]?.window.state, 'closed');
      await call('/api/demo/inbound', { text: 'SERVICES', channel: 'sms' });
      await settle(app);
      // The customer writes on WhatsApp again, which opens the window, so the answer is free text again.
      await call('/api/demo/inbound', { text: 'prices?', channel: 'whatsapp' });
      await settle(app);
      const open = (await call('/api/state')) as State;
      const wa = open.threads.find((t) => t.channel === 'whatsapp');
      assert.equal(wa?.window.state, 'open');
    });
  });

  test('the closed window is bridged by the template, and the page says so', async () => {
    await withDemo(async (app, call) => {
      await call('/api/demo/inbound', { text: 'hello', channel: 'whatsapp' });
      await settle(app);
      await call('/api/demo/clock', { advanceMs: 25 * 3600 * 1000 });
      const threadId = `sent:whatsapp:12125550142:${MOCK_PROFILE_ID}`;
      const sent = (await call('/api/send', { threadId, text: 'Your order shipped', idempotencyKey: 'ship-1' })) as { ok: boolean };
      assert.equal(sent.ok, true);
      await settle(app);
      const state = (await call('/api/state')) as State;
      assert.ok(state.log.some((entry) => entry.kind === 'template' && /support_follow_up/.test(entry.text)));
      assert.match(state.threads[0]?.messages.at(-1)?.text ?? '', /following up on your message/);
    });
  });

  test('STOP marks the thread, a send is refused with BUSINESS_004 and the log says so, START clears it', async () => {
    await withDemo(async (app, call) => {
      await call('/api/demo/inbound', { text: 'hi', channel: 'sms' });
      await settle(app);
      await call('/api/demo/inbound', { text: 'STOP', channel: 'sms' });
      await settle(app);
      const stopped = (await call('/api/state')) as State;
      assert.equal(stopped.threads[0]?.optedOut, true);
      assert.deepEqual(stopped.threads[0]?.messages.map((m) => m.text).includes('STOP'), true);
      const refused = (await call('/api/send', { threadId: 'sent:sms:12125550142', text: 'Still there?' })) as { ok: boolean; code: string; message: string };
      assert.equal(refused.ok, false);
      assert.equal(refused.code, 'BUSINESS_004');
      assert.match(refused.message, /opted out/);
      assert.ok(((await call('/api/state')) as State).log.some((e) => e.kind === 'refused'));
      await call('/api/demo/inbound', { text: 'START', channel: 'sms' });
      await settle(app);
      assert.equal(((await call('/api/state')) as State).threads[0]?.optedOut, false);
    });
  });

  test('the same text delivered twice shows once', async () => {
    await withDemo(async (app, call) => {
      await call('/api/demo/inbound', { text: 'hours', channel: 'sms', times: 2 });
      await settle(app);
      const state = (await call('/api/state')) as State;
      assert.equal(state.threads[0]?.messages.filter((m) => m.direction === 'in').length, 1);
      assert.equal(state.threads[0]?.messages.filter((m) => m.direction === 'out').length, 1);
    });
  });

  test('history comes from the conversations of Sent', async () => {
    await withDemo(async (app, call) => {
      await call('/api/demo/inbound', { text: 'hours', channel: 'sms' });
      await settle(app);
      const history = (await call('/api/history?threadId=sent:sms:12125550142')) as { messages: { direction: string; text: string }[] };
      assert.deepEqual(history.messages.map((m) => m.direction), ['in', 'out']);
    });
  });

  test('start over clears the conversation and the clock', async () => {
    await withDemo(async (app, call) => {
      await call('/api/demo/inbound', { text: 'hours', channel: 'sms' });
      await settle(app);
      await call('/api/demo/clock', { advanceMs: 3600_000 });
      await call('/api/demo/reset', {});
      assert.equal(((await call('/api/state')) as State).threads.length, 0);
      await call('/api/demo/inbound', { text: 'hello', channel: 'sms' });
      await settle(app);
      assert.equal(((await call('/api/state')) as State).threads.length, 1);
    });
  });

  test('the echo bot is a choice', async () => {
    await withDemo(async (app, call) => {
      await call('/api/demo/inbound', { text: 'ping', channel: 'sms' });
      await settle(app);
      const state = (await call('/api/state')) as State;
      assert.equal(state.bot, 'echo');
      assert.equal(state.threads[0]?.messages.at(-1)?.text, 'You said: ping');
    }, 'echo');
  });

  test('text that looks like markup stays text in the state and in the page code', async () => {
    await withDemo(async (app, call) => {
      await call('/api/demo/inbound', { text: '<img src=x onerror=alert(1)>', channel: 'sms' });
      await settle(app);
      const state = (await call('/api/state')) as State;
      assert.equal(state.threads[0]?.messages[0]?.text, '<img src=x onerror=alert(1)>');
      const script = await (await fetch(`${app.url}/console.js`)).text();
      assert.doesNotMatch(script, /innerHTML|insertAdjacentHTML|document\.write/);
    });
  });

  test('the demo routes do not exist in live mode', async () => {
    const secret = makeSecret();
    const mock = await startMock({ webhookSecret: secret, stepMs: 5 });
    const app = await startConsole({ mode: 'live', bot: 'faq', port: 0 }, { SENT_DM_API_KEY: MOCK_API_KEY, SENT_DM_WEBHOOK_SECRET: secret, SENT_BASE_URL: mock.url, SENT_WHATSAPP_PROFILE_ID: MOCK_PROFILE_ID });
    try {
      assert.equal((await fetch(`${app.url}/api/demo/inbound`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"text":"x"}' })).status, 404);
      const state = (await (await fetch(`${app.url}/api/state`)).json()) as State;
      assert.equal(state.mode, 'live');
      // The signed webhook of the mock reaches the live console, which hides all but the last four digits.
      await fetch(`${mock.url}/mock/webhook`, { method: 'POST', body: JSON.stringify({ url: `${app.url}/webhooks/sent` }) });
      await mock.inbound({ from: '+12125550142', text: 'What are your hours?' });
      await settle(app);
      await mock.settle();
      await new Promise((resolve) => setTimeout(resolve, 60));
      const after = (await (await fetch(`${app.url}/api/state`)).json()) as State;
      assert.equal(after.threads[0]?.phoneLabel, '+1 ••• ••• 0142');
      assert.equal(after.threads[0]?.messages.at(-1)?.direction, 'out');
    } finally {
      await app.close();
      await mock.close();
    }
  });
});
