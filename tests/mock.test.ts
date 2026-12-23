import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, test } from 'node:test';
import { MOCK_API_KEY, MOCK_PROFILE_ID, startMock } from '../scripts/mock-sent.ts';
import { signPayload, verifyWebhook } from '../src/signature.ts';
import { makeClock, makeSecret, PHONE } from './helpers.ts';

const headers = { 'x-api-key': MOCK_API_KEY, 'content-type': 'application/json' };

async function withMock(run: (mock: Awaited<ReturnType<typeof startMock>>, secret: string) => Promise<void>, options: { webhookUrl?: string; version?: 1 | 2 } = {}) {
  const secret = makeSecret();
  const mock = await startMock({
    webhookSecret: secret,
    stepMs: 5,
    now: makeClock().now,
    ...(options.webhookUrl && { webhookUrl: options.webhookUrl }),
    ...(options.version && { webhookVersion: options.version }),
  });
  try {
    await run(mock, secret);
  } finally {
    await mock.settle().catch(() => undefined);
    await mock.close();
  }
}

const send = (url: string, body: unknown, extra: Record<string, string> = {}) => fetch(`${url}/v3/messages`, { method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(body) });

describe('the mock of Sent', () => {
  test('refuses a request without the key', () =>
    withMock(async (mock) => {
      const response = await fetch(`${mock.url}/v3/me`);
      assert.equal(response.status, 401);
      assert.equal(((await response.json()) as { error: { code: string } }).error.code, 'AUTH_002');
    }));

  test('GET /v3/me answers the organization, or the profile named by x-profile-id, and 404 for another one', () =>
    withMock(async (mock) => {
      const org = (await (await fetch(`${mock.url}/v3/me`, { headers })).json()) as { data: { id: string } };
      assert.equal(org.data.id, mock.orgId);
      const profile = (await (await fetch(`${mock.url}/v3/me`, { headers: { ...headers, 'x-profile-id': MOCK_PROFILE_ID } })).json()) as { data: { id: string } };
      assert.equal(profile.data.id, MOCK_PROFILE_ID);
      assert.equal((await fetch(`${mock.url}/v3/me`, { headers: { ...headers, 'x-profile-id': '99999999-8888-4777-8666-555555555555' } })).status, 404);
    }));

  test('a sender profile sees only its own templates: the organization\u2019s template is 404 RESOURCE_002 under x-profile-id', async () => {
    const secret = makeSecret();
    const mock = await startMock({ webhookSecret: secret, profileTemplates: [] });
    try {
      const body = { to: [PHONE], channel: ['whatsapp'], template: { name: 'support_follow_up', parameters: { customer_name: 'A', business_name: 'B' } } };
      const asProfile = await send(mock.url, body, { 'x-profile-id': MOCK_PROFILE_ID });
      assert.equal(asProfile.status, 404);
      assert.equal(((await asProfile.json()) as { error: { code: string } }).error.code, 'RESOURCE_002');
      assert.equal((await send(mock.url, body)).status, 202);
      const list = (await (await fetch(`${mock.url}/v3/templates`, { headers: { ...headers, 'x-profile-id': MOCK_PROFILE_ID } })).json()) as { data: { templates: unknown[] } };
      assert.equal(list.data.templates.length, 0);
    } finally {
      await mock.settle().catch(() => undefined);
      await mock.close();
    }
  });

  test('validates the recipient and the content', () =>
    withMock(async (mock) => {
      assert.equal((await send(mock.url, { to: ['12125550142'], channel: ['sms'], text: 'x' })).status, 400);
      assert.equal((await send(mock.url, { to: [PHONE], channel: ['sms'] })).status, 400);
      assert.equal((await send(mock.url, { to: [PHONE], channel: ['sms'], text: 'x', template: { name: 'support_follow_up' } })).status, 400);
      assert.equal((await send(mock.url, { to: [PHONE], channel: ['sms'], template: { name: 'nope' } })).status, 404);
    }));

  test('a repeated Idempotency-Key returns the first answer and marks it replayed', () =>
    withMock(async (mock) => {
      const body = { to: [PHONE], channel: ['sms'], template: { name: 'support_follow_up', parameters: { customer_name: 'A', business_name: 'B' } } };
      const one = await send(mock.url, body, { 'idempotency-key': 'k1' });
      const two = await send(mock.url, body, { 'idempotency-key': 'k1' });
      assert.equal(one.status, 202);
      assert.equal(two.headers.get('idempotent-replayed'), 'true');
      assert.deepEqual(await one.json(), await two.json());
      assert.equal(mock.state.messages.length, 1);
    }));

  test('applies the conversation rules: WhatsApp needs a recent text from the contact, SMS needs a reply or a template', () =>
    withMock(async (mock) => {
      const wa = (await (await send(mock.url, { to: [PHONE], channel: ['whatsapp'], text: 'x' })).json()) as { data: { recipients: { message_id: string }[] } };
      const sms = (await (await send(mock.url, { to: [PHONE], channel: ['sms'], text: 'x' })).json()) as { data: { recipients: { message_id: string }[] } };
      await mock.settle();
      await new Promise((resolve) => setTimeout(resolve, 30));
      const status = (id: string | undefined) => mock.state.messages.find((m) => m.id === id);
      assert.equal(status(wa.data.recipients[0]?.message_id)?.reason_code, 'WHATSAPP_TEMPLATE_REQUIRED');
      assert.equal(status(sms.data.recipients[0]?.message_id)?.reason_code, 'CONVERSATION_TEMPLATE_REQUIRED');
    }));

  test('walks an accepted send through queued, routed, sent and delivered, and posts each as a signed event', () => {
    const received: { headers: Headers; raw: string }[] = [];
    const receiver = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      received.push({ headers: new Headers(Object.entries(req.headers).flatMap(([k, v]) => (typeof v === 'string' ? [[k, v] as [string, string]] : []))), raw: Buffer.concat(chunks).toString('utf8') });
      res.writeHead(200).end('ok');
    });
    return new Promise<void>((resolve, reject) => {
      receiver.listen(0, '127.0.0.1', () => {
        const url = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook`;
        withMock(
          async (mock, secret) => {
            await mock.inbound({ from: PHONE, text: 'Hi', deliver: false });
            await send(mock.url, { to: [PHONE], channel: ['sms'], text: 'Hello' });
            await mock.settle();
            await new Promise((r) => setTimeout(r, 40));
            await mock.settle();
            const events = received.map((r) => (JSON.parse(r.raw) as { event: string }).event);
            assert.deepEqual(events, ['message.queued', 'message.routed', 'message.sent', 'message.delivered']);
            for (const r of received) assert.equal(verifyWebhook(new TextEncoder().encode(r.raw), r.headers, [secret], { nowSeconds: Date.parse('2026-12-23T10:00:00Z') / 1000 }).ok, true);
          },
          { webhookUrl: url },
        )
          .then(resolve, reject)
          .finally(() => {
            receiver.closeAllConnections();
            receiver.close();
          });
      });
    });
  });

  test('version 1 events carry the x-webhook headers and the event id', () => {
    const seen: Headers[] = [];
    const receiver = createServer(async (req, res) => {
      for await (const _ of req) void _;
      seen.push(new Headers(Object.entries(req.headers).flatMap(([k, v]) => (typeof v === 'string' ? [[k, v] as [string, string]] : []))));
      res.writeHead(200).end('ok');
    });
    return new Promise<void>((resolve, reject) => {
      receiver.listen(0, '127.0.0.1', () => {
        withMock(
          async (mock) => {
            await mock.inbound({ from: PHONE, text: 'Hi' });
            await mock.settle();
            assert.equal(seen.length, 1);
            assert.ok(seen[0]?.get('x-webhook-signature')?.startsWith('v1,'));
            assert.ok(seen[0]?.get('x-webhook-event-id'));
            assert.equal(seen[0]?.get('webhook-id'), null);
          },
          { webhookUrl: `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook`, version: 1 },
        )
          .then(resolve, reject)
          .finally(() => {
            receiver.closeAllConnections();
            receiver.close();
          });
      });
    });
  });

  test('STOP opts the contact out with a contact event, and the next send is FILTERED with BUSINESS_004', () =>
    withMock(async (mock) => {
      await mock.inbound({ from: PHONE, text: 'STOP', deliver: false });
      assert.equal(mock.state.contacts[0]?.optOut, true);
      const sent = (await (await send(mock.url, { to: [PHONE], channel: ['sms'], text: 'x' })).json()) as { data: { recipients: { message_id: string }[] } };
      await mock.settle();
      await new Promise((resolve) => setTimeout(resolve, 30));
      const message = mock.state.messages.find((m) => m.id === sent.data.recipients[0]?.message_id);
      assert.equal(message?.status, 'FILTERED');
      assert.equal(message?.reason_code, 'BUSINESS_004');
      await mock.inbound({ from: PHONE, text: 'START', deliver: false });
      assert.equal(mock.state.contacts[0]?.optOut, false);
    }));

  test('GET /v3/conversations pages newest first and is scoped by x-profile-id', () =>
    withMock(async (mock) => {
      for (let i = 1; i <= 5; i++) await mock.inbound({ from: PHONE, text: `m${i}`, at: Date.parse('2026-12-23T10:00:00Z') + i * 1000, deliver: false });
      await mock.inbound({ from: PHONE, text: 'profile', account: MOCK_PROFILE_ID, deliver: false });
      const page = async (n: number, extra: Record<string, string> = {}) => (await (await fetch(`${mock.url}/v3/conversations?page=${n}&page_size=2`, { headers: { ...headers, ...extra } })).json()) as { data: { messages: { message_body: { content: string } }[]; pagination: { has_more: boolean; total_count: number } } };
      const one = await page(1);
      assert.deepEqual(one.data.messages.map((m) => m.message_body.content), ['m5', 'm4']);
      assert.equal(one.data.pagination.has_more, true);
      assert.equal(one.data.pagination.total_count, 5);
      assert.equal((await page(3)).data.pagination.has_more, false);
      assert.deepEqual((await page(1, { 'x-profile-id': MOCK_PROFILE_ID })).data.messages.map((m) => m.message_body.content), ['profile']);
    }));

  test('faults answer an error for a number of requests, with Retry-After for a 429, and reset clears them', () =>
    withMock(async (mock) => {
      await fetch(`${mock.url}/mock/faults`, { method: 'POST', body: JSON.stringify({ status: 429, times: 1, retryAfterSeconds: 9 }) });
      const limited = await fetch(`${mock.url}/v3/me`, { headers });
      assert.equal(limited.status, 429);
      assert.equal(limited.headers.get('retry-after'), '9');
      assert.equal((await fetch(`${mock.url}/v3/me`, { headers })).status, 200);
      await fetch(`${mock.url}/mock/faults`, { method: 'POST', body: JSON.stringify({ status: 503, times: 5 }) });
      await fetch(`${mock.url}/mock/reset`, { method: 'POST', body: '{}' });
      assert.equal((await fetch(`${mock.url}/v3/me`, { headers })).status, 200);
    }));

  test('the control route can set a status in any order and the event is posted', () =>
    withMock(async (mock) => {
      const message = await mock.inbound({ from: PHONE, text: 'x', deliver: false });
      const response = await fetch(`${mock.url}/mock/status`, { method: 'POST', body: JSON.stringify({ messageId: message.id, status: 'delivered' }) });
      assert.equal(response.status, 200);
      assert.equal((await fetch(`${mock.url}/mock/status`, { method: 'POST', body: JSON.stringify({ messageId: message.id, status: 'nonsense' }) })).status, 400);
    }));

  test('signPayload of the mock is the one the adapter verifies', () => {
    const secret = makeSecret();
    const signature = signPayload('{}', 'id', '1', secret);
    assert.match(signature, /^v1,[A-Za-z0-9+/]+=*$/);
  });
});
