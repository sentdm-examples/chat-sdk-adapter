import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { SentApi } from '../src/index.ts';
import { inboundBody, makeRig, makeSecret, ORG, PHONE, PROFILE, type Rig } from './helpers.ts';

async function withRig(run: (rig: Rig) => Promise<void>, options: Parameters<typeof makeRig>[0] = {}): Promise<void> {
  const rig = await makeRig({ noMockWebhook: true, ...options });
  try {
    await run(rig);
  } finally {
    await rig.close();
  }
}

const bodyOf = async (response: Response) => (await response.json().catch(() => null)) as Record<string, unknown> | null;

describe('refusing a request that is not signed by Sent', () => {
  const body = () => inboundBody({ id: 'm-forged' });

  test('a GET is a 405 and nothing is read', () =>
    withRig(async (rig) => {
      const response = await fetch(rig.url);
      assert.equal(response.status, 405);
      assert.equal(response.headers.get('allow'), 'POST');
    }));

  test('no signature headers: 401', () =>
    withRig(async (rig) => {
      const response = await rig.post(body(), { omit: ['webhook-id', 'webhook-timestamp', 'webhook-signature'] });
      assert.equal(response.status, 401);
      await rig.idle();
      assert.equal(rig.seen.length, 0);
    }));

  test('a signature header alone: 401', () =>
    withRig(async (rig) => {
      assert.equal((await rig.post(body(), { omit: ['webhook-id', 'webhook-timestamp'] })).status, 401);
    }));

  test('a wrong signature: 401', () =>
    withRig(async (rig) => {
      assert.equal((await rig.post(body(), { headers: { 'webhook-signature': 'v1,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=' } })).status, 401);
      await rig.idle();
      assert.equal(rig.seen.length, 0);
    }));

  test('another secret: 401', () =>
    withRig(async (rig) => {
      assert.equal((await rig.post(body(), { secret: makeSecret() })).status, 401);
    }));

  test('a body changed after signing: 401', () =>
    withRig(async (rig) => {
      const signed = JSON.stringify(body());
      const response = await rig.post(null, { raw: signed, headers: {} });
      assert.equal(response.status, 200);
      // Same headers, other bytes: build them by hand.
      const { signPayload } = await import('../src/signature.ts');
      const timestamp = String(Math.floor(rig.clock.now() / 1000));
      const tampered = signed.replace('hello', 'HELLO');
      const forged = await fetch(rig.url, { method: 'POST', headers: { 'webhook-id': 'x', 'webhook-timestamp': timestamp, 'webhook-signature': signPayload(signed, 'x', timestamp, rig.secret) }, body: tampered });
      assert.equal(forged.status, 401);
    }));

  test('a correctly signed request that is 15 minutes old: 401', () =>
    withRig(async (rig) => {
      const response = await rig.post(body(), { timestamp: rig.clock.now() - 15 * 60 * 1000 });
      assert.equal(response.status, 401);
      await rig.idle();
      assert.equal(rig.seen.length, 0);
    }));

  test('the window is five minutes: 4 minutes 59 seconds passes and 5 minutes 1 second does not', () =>
    withRig(async (rig) => {
      assert.equal((await rig.post(inboundBody({ id: 'edge-1' }), { timestamp: rig.clock.now() - 299_000 })).status, 200);
      assert.equal((await rig.post(inboundBody({ id: 'edge-2' }), { timestamp: rig.clock.now() - 301_000 })).status, 401);
      assert.equal((await rig.post(inboundBody({ id: 'edge-3' }), { timestamp: rig.clock.now() + 301_000 })).status, 401);
    }));

  test('every refusal has the same body, so a forger learns nothing from it', () =>
    withRig(async (rig) => {
      const texts = new Set<string>();
      for (const options of [{ omit: ['webhook-id'] }, { headers: { 'webhook-signature': 'v1,AAAA' } }, { timestamp: 0 }]) texts.add(await (await rig.post(body(), options)).text());
      assert.equal(texts.size, 1);
    }));

  test('an adapter without a webhook secret refuses everything with 503', () =>
    withRig(
      async (rig) => {
        assert.equal((await rig.post(body())).status, 503);
      },
      { adapter: { webhookSecret: [] } },
    ));

  test('a body over one megabyte is a 413', () =>
    withRig(async (rig) => {
      const response = await rig.post(null, { raw: JSON.stringify({ field: 'message', event: 'x', payload: { pad: 'a'.repeat(1_100_000) } }) });
      assert.equal(response.status, 413);
    }));
});

describe('accepting a signed request', () => {
  test('a version 2 webhook is delivered to the bot', () =>
    withRig(async (rig) => {
      const response = await rig.post(inboundBody({ id: 'm-v2', text: 'Hello' }));
      assert.equal(response.status, 200);
      await rig.idle();
      assert.deepEqual(rig.seen.map((s) => s.text), ['Hello']);
    }));

  test('a version 1 webhook, with the x-webhook headers, is delivered too', () =>
    withRig(async (rig) => {
      const response = await rig.post(inboundBody({ id: 'm-v1', text: 'From version one' }), { version: 1 });
      assert.equal(response.status, 200);
      await rig.idle();
      assert.deepEqual(rig.seen.map((s) => s.text), ['From version one']);
    }));

  test('a rotated secret: either of two configured secrets is accepted, and a third is not', () => {
    const first = makeSecret();
    const second = makeSecret();
    return withRig(
      async (rig) => {
        assert.equal((await rig.post(inboundBody({ id: 'old' }), { secret: first })).status, 200);
        assert.equal((await rig.post(inboundBody({ id: 'new' }), { secret: second })).status, 200);
        assert.equal((await rig.post(inboundBody({ id: 'third' }))).status, 401);
      },
      { adapter: { webhookSecret: [first, second] } },
    );
  });

  test('a signed body that is not JSON is acknowledged and ignored', () =>
    withRig(async (rig) => {
      const response = await rig.post(null, { raw: 'this is not json' });
      assert.equal(response.status, 200);
      assert.equal((await bodyOf(response))?.ignored, 'not json');
    }));

  test('events the adapter does not use are acknowledged, so Sent does not retry them', () =>
    withRig(async (rig) => {
      for (const body of [
        { field: 'templates', event: 'templates.approved', timestamp: new Date().toISOString(), payload: { account_id: ORG } },
        { field: 'channel', event: 'channel.activated', timestamp: new Date().toISOString(), payload: { account_id: ORG } },
        { field: 'message', event: 'message.charged', timestamp: new Date().toISOString(), payload: { account_id: ORG, message_id: 'x', outbound_number: PHONE } },
      ]) {
        const response = await rig.post(body);
        assert.equal(response.status, 200);
        assert.ok((await bodyOf(response))?.ignored);
      }
    }));
});

describe('duplicates', () => {
  test('the same event delivered twice reaches the bot once', () =>
    withRig(async (rig) => {
      const body = inboundBody({ id: 'm-dup', text: 'Once' });
      assert.equal((await bodyOf(await rig.post(body)))?.ok, true);
      const second = await bodyOf(await rig.post(body));
      assert.equal(second?.duplicate, true);
      await rig.idle();
      assert.equal(rig.seen.length, 1);
    }));

  test('a retry that carries another webhook id is still a duplicate, because the key is built from the signed body', () =>
    withRig(async (rig) => {
      const body = inboundBody({ id: 'm-dup2' });
      await rig.post(body, { id: 'attempt-1' });
      assert.equal((await bodyOf(await rig.post(body, { id: 'attempt-2' })))?.duplicate, true);
    }));

  test('a version 1 retry with another x-webhook-event-id header is a duplicate, since that header is not signed', () =>
    withRig(async (rig) => {
      const body = inboundBody({ id: 'm-dup3' });
      await rig.post(body, { version: 1, headers: { 'x-webhook-event-id': 'e1' } });
      assert.equal((await bodyOf(await rig.post(body, { version: 1, headers: { 'x-webhook-event-id': 'e2' } })))?.duplicate, true);
    }));

  test('the mock posts the same event three times: the bot answers once and Sent gets one reply', () =>
    withRig(
      async (rig) => {
        await fetch(`${rig.mock.url}/mock/webhook`, { method: 'POST', body: JSON.stringify({ url: rig.url }) });
        rig.onMessage.current = async (thread) => {
          await thread.post('Got it');
        };
        await rig.mock.inbound({ from: PHONE, text: 'Please call me', times: 3 });
        await rig.idle();
        await rig.idle();
        assert.equal(rig.seen.length, 1);
        assert.equal(rig.mock.state.messages.filter((m) => m.direction === 'OUTBOUND').length, 1);
        assert.deepEqual(rig.mock.state.deliveries.filter((d) => d.event === 'message.received').map((d) => d.status), [200, 200, 200]);
      },
      { noMockWebhook: false },
    ));

  test('when applying an event fails, the claim is released: Sent gets a 500 and its retry is applied', () =>
    withRig(async (rig) => {
      const state = rig.chat.getState();
      const original = state.set.bind(state);
      let failed = 0;
      state.set = async (key: string, value: unknown, ttl?: number) => {
        if (key.startsWith('sent:inbound:') && failed === 0) {
          failed += 1;
          throw new Error('the state store is down');
        }
        return original(key, value, ttl);
      };
      const body = inboundBody({ id: 'm-retry', text: 'Retry me' });
      assert.equal((await rig.post(body)).status, 500);
      assert.equal((await rig.post(body)).status, 200);
      await rig.idle();
      assert.equal(rig.seen.length, 1);
      assert.equal((await bodyOf(await rig.post(body)))?.duplicate, true);
    }));
});

describe('whose event it is', () => {
  test('an event of another account is acknowledged and not answered', () =>
    withRig(async (rig) => {
      const response = await rig.post(inboundBody({ account: '11111111-2222-4333-8444-555555555555' }));
      assert.equal((await bodyOf(response))?.ignored, 'the event belongs to another account');
      await rig.idle();
      assert.equal(rig.seen.length, 0);
    }));

  test('an event without an account is ignored', () =>
    withRig(async (rig) => {
      const body = inboundBody();
      delete (body.payload as Record<string, unknown>).account_id;
      assert.equal((await bodyOf(await rig.post(body)))?.ignored, 'the event names no account');
    }));

  test('the event of a sender profile is ignored unless profiles are accepted', () =>
    withRig(async (rig) => {
      assert.equal((await bodyOf(await rig.post(inboundBody({ account: PROFILE, channel: 'whatsapp' }))))?.ignored, 'the event belongs to another account');
      await rig.idle();
      assert.equal(rig.seen.length, 0);
    }));

  test('an inheritable webhook delivers a profile: accepted with acceptProfileEvents, in a thread that carries the profile', () =>
    withRig(
      async (rig) => {
        await rig.post(inboundBody({ account: PROFILE, channel: 'whatsapp', text: 'Hello on WhatsApp' }));
        await rig.idle();
        assert.equal(rig.seen[0]?.threadId, `sent:whatsapp:12125550142:${PROFILE}`);
      },
      { adapter: { acceptProfileEvents: [PROFILE] } },
    ));

  test('acceptProfileEvents names the profiles: another profile is still ignored', () =>
    withRig(
      async (rig) => {
        const other = '99999999-8888-4777-8666-555555555555';
        assert.ok((await bodyOf(await rig.post(inboundBody({ account: other }))))?.ignored);
        assert.equal((await bodyOf(await rig.post(inboundBody({ account: PROFILE }))))?.ok, true);
      },
      { adapter: { acceptProfileEvents: [PROFILE] } },
    ));

  test('a bot that is the profile itself hears the events of that profile in a plain thread', () =>
    withRig(
      async (rig) => {
        await rig.post(inboundBody({ account: PROFILE, channel: 'whatsapp' }));
        await rig.idle();
        assert.equal(rig.seen[0]?.threadId, 'sent:whatsapp:12125550142');
        assert.ok((await bodyOf(await rig.post(inboundBody({ account: ORG }))))?.ignored);
      },
      { adapter: { profileId: PROFILE } },
    ));

  test('while the account behind the key cannot be read, the answer is 503 so that Sent retries, and the next try is applied', () => {
    let reads = 0;
    const api: SentApi = {
      me: async () => {
        reads += 1;
        if (reads <= 2) throw new Error('Sent is down');
        return { id: ORG, name: null };
      },
      send: async () => {
        throw new Error('not used');
      },
      listMessages: async () => ({ messages: [], hasMore: false, skipped: 0 }),
      getMessage: async () => null,
    };
    return withRig(
      async (rig) => {
        const body = inboundBody({ id: 'm-me' });
        assert.equal((await rig.post(body)).status, 503);
        assert.equal((await rig.post(body)).status, 200);
        await rig.idle();
        assert.equal(rig.seen.length, 1);
      },
      { adapter: { api } },
    );
  });
});

describe('what the bot sees', () => {
  test('the sender is the author, the thread is the number on the channel, and the text is plain', () =>
    withRig(async (rig) => {
      let seen: { author: string; threadId: string; isMe: boolean; text: string; formatted: string } | null = null;
      rig.onMessage.current = async (thread, message) => {
        seen = { author: message.author.userId, threadId: thread.id, isMe: message.author.isMe, text: message.text, formatted: JSON.stringify(message.formatted).slice(0, 80) };
      };
      await rig.post(inboundBody({ id: 'm-author', text: '*not bold* and _not italic_' }));
      await rig.idle();
      assert.ok(seen);
      const got = seen as { author: string; threadId: string; isMe: boolean; text: string };
      assert.equal(got.author, PHONE);
      assert.equal(got.threadId, 'sent:sms:12125550142');
      assert.equal(got.isMe, false);
      assert.equal(got.text, '*not bold* and _not italic_');
    }));

  test('a text to the number is a mention, so onNewMention runs, and the next one reaches onSubscribedMessage', () =>
    withRig(async (rig) => {
      rig.onMessage.current = async (thread, _message, subscribed) => {
        if (!subscribed) await thread.subscribe();
      };
      await rig.post(inboundBody({ id: 'a', text: 'first' }));
      await rig.idle();
      await rig.post(inboundBody({ id: 'b', text: 'second' }));
      await rig.idle();
      assert.deepEqual(rig.seen.map((s) => [s.text, s.subscribed]), [['first', false], ['second', true]]);
    }));

  test('two numbers are two threads', () =>
    withRig(async (rig) => {
      await rig.post(inboundBody({ id: 'x', from: PHONE }));
      await rig.post(inboundBody({ id: 'y', from: '+12125550143' }));
      await rig.idle();
      assert.deepEqual(new Set(rig.seen.map((s) => s.threadId)), new Set(['sent:sms:12125550142', 'sent:sms:12125550143']));
    }));

  test('one number on SMS and on WhatsApp is two threads', () =>
    withRig(
      async (rig) => {
        await rig.post(inboundBody({ id: 'x', channel: 'sms' }));
        await rig.post(inboundBody({ id: 'y', channel: 'whatsapp', account: PROFILE }));
        await rig.idle();
        assert.equal(new Set(rig.seen.map((s) => s.threadId)).size, 2);
      },
      { adapter: { acceptProfileEvents: true } },
    ));

  test('an MMS picture becomes an attachment of the message', () =>
    withRig(async (rig) => {
      let attachments: { type: string; url?: string; mimeType?: string }[] = [];
      rig.onMessage.current = async (_thread, message) => {
        attachments = message.attachments.map((a) => ({ type: a.type, ...(a.url && { url: a.url }), ...(a.mimeType && { mimeType: a.mimeType }) }));
      };
      const body = inboundBody({ id: 'm-mms', channel: 'mms', text: '' });
      (body.payload as Record<string, unknown>).media = [{ url: 'https://example.com/photo.jpg', mime_type: 'image/jpeg' }, { url: 'https://example.com/clip.mp4', mime_type: 'video/mp4' }, { url: 'https://example.com/a.pdf' }];
      await rig.post(body);
      await rig.idle();
      assert.deepEqual(attachments, [
        { type: 'image', url: 'https://example.com/photo.jpg', mimeType: 'image/jpeg' },
        { type: 'video', url: 'https://example.com/clip.mp4', mimeType: 'video/mp4' },
        { type: 'file', url: 'https://example.com/a.pdf' },
      ]);
    }));

  test('a handler that throws does not turn the webhook into an error', () =>
    withRig(async (rig) => {
      rig.onMessage.current = async () => {
        throw new Error('the bot crashed');
      };
      assert.equal((await rig.post(inboundBody({ id: 'm-boom' }))).status, 200);
      await rig.idle();
      assert.equal(rig.seen.length, 1);
    }));
});
