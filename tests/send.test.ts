import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { AdapterError, AdapterRateLimitError, AuthenticationError, NetworkError, ResourceNotFoundError, ValidationError } from '@chat-adapter/shared';
import { NotImplementedError } from 'chat';
import { sentErrorDetails, SentTemplateNotFoundError, SentWindowClosedError } from '../src/index.ts';
import { resolveConfig } from '../src/config.ts';
import { inboundBody, makeRig, PHONE, PROFILE, type Rig } from './helpers.ts';

async function withRig(run: (rig: Rig) => Promise<void>, options: Parameters<typeof makeRig>[0] = {}): Promise<void> {
  const rig = await makeRig(options);
  try {
    await run(rig);
  } finally {
    await rig.close();
  }
}

const SMS = 'sent:sms:12125550142';
const WA = 'sent:whatsapp:12125550142';
const outbound = (rig: Rig) => rig.mock.state.messages.filter((m) => m.direction === 'OUTBOUND');
const lastBody = <T>(rig: Rig): T => (posts(rig).at(-1) as { body: T }).body;
const posts = (rig: Rig) => rig.mock.state.requests.filter((r) => r.method === 'POST' && r.path === '/v3/messages');
const fault = (rig: Rig, fields: Record<string, unknown>) => fetch(`${rig.mock.url}/mock/faults`, { method: 'POST', body: JSON.stringify(fields) });
// A contact who has written on SMS, so that free text is allowed there.
const replied = async (rig: Rig, channel: 'sms' | 'whatsapp' = 'sms', account?: string) => {
  await rig.mock.inbound({ from: PHONE, text: 'Hello', channel, ...(account && { account }) });
  await rig.idle();
};

describe('posting text', () => {
  test('sends one message to the number of the thread, pinned to the channel of the thread', () =>
    withRig(async (rig) => {
      await replied(rig);
      const result = await rig.adapter.postMessage(SMS, 'Your visit is booked');
      assert.equal(result.threadId, SMS);
      const sent = outbound(rig).filter((m) => m.template_name === null);
      assert.equal(sent.length, 1);
      assert.equal(sent[0]?.phone, PHONE);
      assert.equal(sent[0]?.channel, 'sms');
      assert.equal(sent[0]?.message_body.content, 'Your visit is booked');
      const body = posts(rig).at(-1)?.body as { to: string[]; channel: string[]; text: string };
      assert.deepEqual(body.to, [PHONE]);
      assert.deepEqual(body.channel, ['sms']);
      assert.equal(result.id, sent[0]?.id);
    }));

  test('the result carries the receipt: the id, the channel and the text of the part', () =>
    withRig(async (rig) => {
      await replied(rig);
      const result = await rig.adapter.postMessage(SMS, 'Hi');
      assert.equal(result.raw.kind, 'send');
      if (result.raw.kind !== 'send') return;
      assert.equal(result.raw.receipts.length, 1);
      assert.equal(result.raw.receipts[0]?.messageId, result.id);
      assert.equal(result.raw.receipts[0]?.body, 'Hi');
      assert.equal(result.raw.template, null);
    }));

  test('the status of the message follows the events: queued, routed, sent, delivered', () =>
    withRig(async (rig) => {
      await replied(rig);
      const seen: string[] = [];
      rig.adapter.onMessageStatus((_state, change) => seen.push(`${change.status}${change.applied ? '' : '!'}`));
      const sent = await rig.adapter.postMessage(SMS, 'Status please');
      const done = await rig.adapter.waitForStatus(sent.id, (s) => s.status === 'DELIVERED');
      assert.deepEqual(seen, ['QUEUED', 'QUEUED!', 'ROUTED', 'SENT', 'DELIVERED']);
      assert.equal(done.threadId, SMS);
      assert.equal(done.accountId, rig.mock.orgId);
    }));

  test('waitForStatus rejects when the status does not come in time', () =>
    withRig(async (rig) => {
      await replied(rig);
      const sent = await rig.adapter.postMessage(SMS, 'Hi');
      await assert.rejects(rig.adapter.waitForStatus(sent.id, (s) => s.status === 'READ', 150), /did not reach/);
    }));

  test('a card is sent as its text', () =>
    withRig(async (rig) => {
      await replied(rig);
      await rig.adapter.postMessage(SMS, { card: { type: 'card', title: 'Order 42', children: [{ type: 'text', content: 'Ready for pickup' }] }, fallbackText: 'Order 42: ready for pickup' });
      assert.equal(outbound(rig).at(-1)?.message_body.content, 'Order 42: ready for pickup');
    }));

  test('empty text, a file and an unknown thread are validation errors, and nothing is sent', () =>
    withRig(async (rig) => {
      await replied(rig);
      const before = posts(rig).length;
      await assert.rejects(rig.adapter.postMessage(SMS, '   '), ValidationError);
      await assert.rejects(rig.adapter.postMessage(SMS, { raw: 'with a file', files: [{ filename: 'a.txt', data: Buffer.from('x') }] }), /text only/);
      await assert.rejects(rig.adapter.postMessage('other:C1:2', 'Hi'), ValidationError);
      assert.equal(posts(rig).length, before);
    }));

  test('a message cannot be edited, deleted or reacted to', () =>
    withRig(async (rig) => {
      await assert.rejects(rig.adapter.editMessage(), NotImplementedError);
      await assert.rejects(rig.adapter.deleteMessage(), NotImplementedError);
      await assert.rejects(rig.adapter.addReaction(), NotImplementedError);
      await assert.rejects(rig.adapter.removeReaction(), NotImplementedError);
      await rig.adapter.startTyping();
    }));
});

describe('formatting', () => {
  test('SMS gets plain text: Markdown marks are removed and a link shows its address', () =>
    withRig(async (rig) => {
      await replied(rig);
      await rig.adapter.postMessage(SMS, { markdown: 'Your **booking** is _set_. See [the details](https://example.com/b/42).\n\n- one\n- two' });
      assert.equal(outbound(rig).at(-1)?.message_body.content, 'Your booking is set. See the details (https://example.com/b/42).\n\n\u2022 one\n\u2022 two');
    }));

  test('WhatsApp gets its own marks: *bold*, _italic_ and ~strike~', () =>
    withRig(
      async (rig) => {
        await replied(rig, 'whatsapp', PROFILE);
        await rig.adapter.postMessage(`${WA}:${PROFILE}`, { markdown: 'A **bold** and _soft_ and ~~old~~ word, and `code`' });
        assert.equal(outbound(rig).at(-1)?.message_body.content, 'A *bold* and _soft_ and ~old~ word, and `code`');
      },
      { adapter: { acceptProfileEvents: true } },
    ));

  test('a plain string and a raw message are sent as they are', () =>
    withRig(async (rig) => {
      await replied(rig);
      await rig.adapter.postMessage(SMS, '**not parsed** as a string');
      await rig.adapter.postMessage(SMS, { raw: '*raw*' });
      assert.deepEqual(outbound(rig).filter((m) => m.template_name === null).slice(-2).map((m) => m.message_body.content), ['**not parsed** as a string', '*raw*']);
    }));
});

describe('long text', () => {
  test('3500 characters become three messages of at most 1600, sent in order', () =>
    withRig(async (rig) => {
      await replied(rig);
      const sentence = 'We answer every text within one business hour. ';
      const text = sentence.repeat(80).slice(0, 3500).trim();
      const result = await rig.adapter.postMessage(SMS, text, { idempotencyKey: 'long-1' });
      const parts = outbound(rig).filter((m) => m.template_name === null);
      assert.equal(parts.length, 3);
      for (const part of parts) assert.ok(part.message_body.content.length <= 1600);
      assert.equal(parts.map((p) => p.message_body.content).join(' ').replace(/\s/g, ''), text.replace(/\s/g, ''));
      assert.deepEqual(posts(rig).slice(-3).map((r) => r.idempotencyKey), ['long-1-1', 'long-1-2', 'long-1-3']);
      assert.equal(result.raw.kind === 'send' && result.raw.receipts.length, 3);
      assert.equal(result.id, parts[0]?.id);
    }));

  test('a text with emoji at the cut is not broken', () =>
    withRig(async (rig) => {
      await replied(rig);
      const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
      const text = `${'a'.repeat(1596)}${family}${'b'.repeat(100)}`;
      await rig.adapter.postMessage(SMS, text);
      const parts = outbound(rig).filter((m) => m.template_name === null).map((m) => m.message_body.content);
      assert.equal(parts.length, 2);
      assert.ok(parts[1]?.startsWith(family));
      assert.ok(parts.every((p) => !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(p)));
    }));

  test('the limit of SMS parts is an option', () =>
    withRig(
      async (rig) => {
        await replied(rig);
        await rig.adapter.postMessage(SMS, 'one two three four five six seven eight nine ten eleven twelve');
        assert.ok(outbound(rig).filter((m) => m.template_name === null).length > 1);
        for (const m of outbound(rig)) assert.ok(m.message_body.content.length <= 20);
      },
      { adapter: { smsMaxLength: 20 } },
    ));

  test('WhatsApp parts are up to 4096 long, so 3000 characters stay one message', () =>
    withRig(async (rig) => {
      await replied(rig, 'whatsapp');
      await rig.adapter.postMessage(WA, 'word '.repeat(600).trim());
      assert.equal(outbound(rig).length, 1);
      await rig.adapter.postMessage(WA, 'word '.repeat(1000).trim());
      assert.equal(outbound(rig).length, 3);
    }));

  test('a retry of a long reply with the same key sends only the part that is missing', () => {
    let posted = 0;
    // The second part meets a 503 and, with retries off, the call fails after the first part went out.
    const flaky: typeof fetch = async (input, init) => {
      if (init?.method === 'POST' && String(input).endsWith('/v3/messages')) posted += 1;
      if (posted === 2 && init?.method === 'POST') return new Response(JSON.stringify({ success: false, error: { code: 'INTERNAL_001', message: 'down' } }), { status: 503, headers: { 'content-type': 'application/json' } });
      return fetch(input, init);
    };
    return withRig(
      async (rig) => {
        await replied(rig);
        const text = 'Sentence number one. '.repeat(120).trim();
        await assert.rejects(rig.adapter.postMessage(SMS, text, { idempotencyKey: 'half-sent' }), NetworkError);
        assert.equal(outbound(rig).filter((m) => m.template_name === null).length, 1);
        const again = await rig.adapter.postMessage(SMS, text, { idempotencyKey: 'half-sent' });
        const parts = outbound(rig).filter((m) => m.template_name === null);
        assert.equal(parts.length, 2);
        assert.equal(again.id, parts[0]?.id);
        assert.deepEqual(posts(rig).map((r) => [r.idempotencyKey, r.replayed]), [['half-sent-1', false], ['half-sent-1', true], ['half-sent-2', false]]);
      },
      { adapter: { fetch: flaky, maxRetries: 0 } },
    );
  });
});

describe('idempotency', () => {
  test('the same key twice is one message at Sent, and the second call gets the same id', () =>
    withRig(async (rig) => {
      await replied(rig);
      const first = await rig.adapter.postMessage(SMS, 'Pay by Friday', { idempotencyKey: 'invoice-42' });
      const second = await rig.adapter.postMessage(SMS, 'Pay by Friday', { idempotencyKey: 'invoice-42' });
      assert.equal(second.id, first.id);
      assert.equal(outbound(rig).filter((m) => m.template_name === null).length, 1);
      const requests = posts(rig).slice(-2);
      assert.deepEqual(requests.map((r) => r.idempotencyKey), ['invoice-42', 'invoice-42']);
      assert.deepEqual(requests.map((r) => r.replayed), [false, true]);
    }));

  test('without a key every call has its own, so two posts are two messages', () =>
    withRig(async (rig) => {
      await replied(rig);
      await rig.adapter.postMessage(SMS, 'Same words');
      await rig.adapter.postMessage(SMS, 'Same words');
      const keys = posts(rig).map((r) => r.idempotencyKey);
      assert.equal(new Set(keys).size, 2);
      assert.ok(keys.every((k) => /^chat-[0-9a-f-]{36}$/.test(k ?? '')));
      assert.equal(outbound(rig).filter((m) => m.template_name === null).length, 2);
    }));

  test('a key that Sent would ignore is refused, and so is one too long for the parts of a reply', () =>
    withRig(async (rig) => {
      await replied(rig);
      for (const key of ['', 'has space', 'semi;colon', 'caf\u00e9', 'a'.repeat(241)]) await assert.rejects(rig.adapter.postMessage(SMS, 'Hi', { idempotencyKey: key }), ValidationError, JSON.stringify(key));
      await rig.adapter.postMessage(SMS, 'Hi', { idempotencyKey: 'a'.repeat(240) });
      await rig.adapter.postMessage(SMS, 'Hi', { idempotencyKey: 'Order_42-confirm' });
    }));

  test('the same key on templates is one message too', () =>
    withRig(async (rig) => {
      const args = { template: { name: 'support_follow_up' }, parameters: { customer_name: 'Maya', business_name: 'Juniper' } };
      const one = await rig.adapter.postTemplate(SMS, args, { idempotencyKey: 'tpl-1' });
      const two = await rig.adapter.postTemplate(SMS, args, { idempotencyKey: 'tpl-1' });
      assert.equal(one.id, two.id);
      assert.equal(outbound(rig).length, 1);
    }));
});

describe('the WhatsApp 24 hour window', () => {
  const profile = { adapter: { acceptProfileEvents: true as const } };
  const thread = `${WA}:${PROFILE}`;

  test('free text is refused when the contact never wrote on WhatsApp, and Sent is not asked', () =>
    withRig(async (rig) => {
      await assert.rejects(rig.adapter.postMessage(WA, 'Hello'), (error: unknown) => {
        assert.ok(error instanceof SentWindowClosedError);
        assert.equal(error.code, 'WHATSAPP_TEMPLATE_REQUIRED');
        return true;
      });
      assert.equal(posts(rig).length, 0);
    }));

  test('free text goes out while the window is open, and not after 24 hours', () =>
    withRig(async (rig) => {
      await replied(rig, 'whatsapp');
      await rig.adapter.postMessage(WA, 'Inside the window');
      assert.equal(outbound(rig).at(-1)?.channel, 'whatsapp');
      rig.clock.advance(24 * 3600 * 1000 - 1000);
      await rig.adapter.postMessage(WA, 'Still inside');
      rig.clock.advance(2000);
      await assert.rejects(rig.adapter.postMessage(WA, 'Too late'), SentWindowClosedError);
      assert.equal(outbound(rig).length, 2);
    }));

  test('a new text from the contact opens the window again', () =>
    withRig(async (rig) => {
      await replied(rig, 'whatsapp');
      rig.clock.advance(30 * 3600 * 1000);
      await assert.rejects(rig.adapter.postMessage(WA, 'Late'), SentWindowClosedError);
      await replied(rig, 'whatsapp');
      await rig.adapter.postMessage(WA, 'On time');
    }));

  test('a text on SMS does not open the WhatsApp window', () =>
    withRig(async (rig) => {
      await replied(rig, 'sms');
      await assert.rejects(rig.adapter.postMessage(WA, 'Hello on WhatsApp?'), SentWindowClosedError);
    }));

  test('a STOP on WhatsApp does not open the window', () =>
    withRig(async (rig) => {
      await rig.mock.inbound({ from: PHONE, text: 'STOP', channel: 'whatsapp' });
      await rig.mock.inbound({ from: PHONE, text: 'START', channel: 'sms' });
      await rig.idle();
      await assert.rejects(rig.adapter.postMessage(WA, 'Hi'), SentWindowClosedError);
    }));

  test('the thread status shows the window and when it closes', () =>
    withRig(async (rig) => {
      assert.equal((await rig.adapter.getThreadStatus(SMS)).window.state, 'not_applicable');
      assert.equal((await rig.adapter.getThreadStatus(WA)).window.state, 'unknown');
      await replied(rig, 'whatsapp');
      const status = await rig.adapter.getThreadStatus(WA);
      assert.equal(status.window.state, 'open');
      assert.equal(status.window.closesAt, new Date(rig.clock.now() + 24 * 3600 * 1000).toISOString());
      rig.clock.advance(25 * 3600 * 1000);
      assert.equal((await rig.adapter.getThreadStatus(WA)).window.state, 'closed');
    }));

  test('after a restart the window is read from Sent\u2019s history, so an open window stays open', () =>
    withRig(async (rig) => {
      // The contact wrote on WhatsApp before this process knew anything: the message is in Sent's history only.
      await rig.mock.inbound({ from: PHONE, text: 'Written before the restart', channel: 'whatsapp', deliver: false, at: rig.clock.now() - 3600 * 1000 });
      await rig.adapter.postMessage(WA, 'Welcome back');
      assert.equal(outbound(rig).at(-1)?.message_body.content, 'Welcome back');
      assert.equal((await rig.adapter.getThreadStatus(WA)).window.state, 'open');
    }));

  test('and a window that closed before the restart is known to be closed, with one read of the history', () =>
    withRig(async (rig) => {
      await rig.mock.inbound({ from: PHONE, text: 'Two days ago', channel: 'whatsapp', deliver: false, at: rig.clock.now() - 48 * 3600 * 1000 });
      await assert.rejects(rig.adapter.postMessage(WA, 'Hi'), SentWindowClosedError);
      await assert.rejects(rig.adapter.postMessage(WA, 'Hi again'), SentWindowClosedError);
      assert.equal(posts(rig).length, 0);
    }));

  test('when the history cannot be read Sent decides, and a refusal shows up as the status FAILED with its reason', () =>
    withRig(async (rig) => {
      await fault(rig, { status: 500, times: 99, path: '/v3/conversations' });
      const sent = await rig.adapter.postMessage(WA, 'Trying anyway');
      const state = await rig.adapter.waitForStatus(sent.id, (s) => s.status === 'FAILED');
      assert.equal(state.reasonCode, 'WHATSAPP_TEMPLATE_REQUIRED');
      assert.match(state.reason ?? '', /24 hours/);
    }, { adapter: { maxRetries: 0 } }));

  test('with windowFallback a closed window sends the template instead, with parameters built from the thread', () =>
    withRig(
      async (rig) => {
        const sent = await rig.adapter.postMessage(WA, 'Your order shipped', { idempotencyKey: 'ship-1' });
        const message = outbound(rig).at(-1);
        assert.equal(message?.template_name, 'support_follow_up');
        assert.equal(message?.message_body.content, 'Hi Customer 12125550142, this is Juniper. We are following up on your message. Reply here and a person will answer.');
        assert.equal(sent.raw.kind === 'send' && sent.raw.template?.name, 'support_follow_up');
        assert.equal(posts(rig).at(-1)?.idempotencyKey, 'ship-1');
      },
      { adapter: { windowFallback: { template: { name: 'support_follow_up' }, parameters: ({ phone }) => ({ customer_name: `Customer ${phone.slice(1)}`, business_name: 'Juniper' }) } } },
    ));

  test('windowFallback is not used while the window is open', () =>
    withRig(
      async (rig) => {
        await replied(rig, 'whatsapp');
        await rig.adapter.postMessage(WA, 'Free text');
        assert.equal(outbound(rig).at(-1)?.template_name, null);
      },
      { adapter: { windowFallback: { template: { name: 'support_follow_up' }, parameters: { customer_name: 'x', business_name: 'y' } } } },
    ));

  test('a profile\u2019s thread uses the window of that profile and sends as that profile', () =>
    withRig(async (rig) => {
      await replied(rig, 'whatsapp', PROFILE);
      await rig.adapter.postMessage(thread, 'As the profile');
      assert.equal(posts(rig).at(-1)?.profileId, PROFILE);
      assert.equal(rig.mock.state.messages.filter((m) => m.direction === 'OUTBOUND').at(-1)?.customer_id, PROFILE);
      // The organization's thread for the same number has no window of its own.
      await assert.rejects(rig.adapter.postMessage(WA, 'Org thread'), SentWindowClosedError);
    }, profile));
});

describe('templates', () => {
  const args = { template: { name: 'support_follow_up' }, parameters: { customer_name: 'Maya', business_name: 'Juniper Home Services' } };

  test('postTemplate sends by name with the variables, pinned to the channel of the thread', () =>
    withRig(async (rig) => {
      const result = await rig.adapter.postTemplate(WA, args);
      const body = posts(rig).at(-1)?.body as { template: { name: string; parameters: Record<string, string> }; channel: string[]; text?: string };
      assert.deepEqual(body.template, { name: 'support_follow_up', parameters: args.parameters });
      assert.deepEqual(body.channel, ['whatsapp']);
      assert.equal(body.text, undefined);
      assert.equal(outbound(rig).at(-1)?.message_body.content, 'Hi Maya, this is Juniper Home Services. We are following up on your message. Reply here and a person will answer.');
      assert.equal(result.raw.kind === 'send' && result.raw.template?.name, 'support_follow_up');
    }));

  test('a template needs no open window and opens an SMS conversation', () =>
    withRig(async (rig) => {
      await assert.rejects(rig.adapter.postMessage(WA, 'free'), SentWindowClosedError);
      await rig.adapter.postTemplate(WA, args);
      const sent = await rig.adapter.postMessage(SMS, 'Free text after a template on SMS');
      const state = await rig.adapter.waitForStatus(sent.id, (s) => s.status === 'DELIVERED' || s.status === 'BLOCKED');
      assert.equal(state.status, 'DELIVERED');
    }));

  test('by id works too, and naming both or neither is refused before Sent is asked', () =>
    withRig(async (rig) => {
      const id = '6f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e4f';
      await rig.adapter.postTemplate(SMS, { template: { id }, parameters: args.parameters });
      assert.equal(lastBody<{ template: { id: string } }>(rig).template.id, id);
      const before = posts(rig).length;
      await assert.rejects(rig.adapter.postTemplate(SMS, { template: { id, name: 'x' } }), ValidationError);
      await assert.rejects(rig.adapter.postTemplate(SMS, { template: {} }), ValidationError);
      await assert.rejects(rig.adapter.postTemplate(SMS, { template: { name: 'x' }, parameters: { a: 1 as unknown as string } }), ValidationError);
      assert.equal(posts(rig).length, before);
    }));

  test('a missing variable is Sent\u2019s validation error, with its code, and nothing is sent', () =>
    withRig(async (rig) => {
      await assert.rejects(rig.adapter.postTemplate(SMS, { template: { name: 'support_follow_up' }, parameters: { customer_name: 'Maya' } }), (error: unknown) => {
        assert.ok(error instanceof ValidationError);
        assert.match(error.message, /VALIDATION_001.*business_name/);
        assert.equal(sentErrorDetails(error)?.status, 400);
        assert.equal(sentErrorDetails(error)?.sentCode, 'VALIDATION_001');
        return true;
      });
      assert.equal(outbound(rig).length, 0);
    }));

  test('an unknown template is a not found error', () =>
    withRig(async (rig) => {
      await assert.rejects(rig.adapter.postTemplate(SMS, { template: { name: 'nope' }, parameters: {} }), (error: unknown) => error instanceof ResourceNotFoundError && sentErrorDetails(error)?.status === 404);
    }));
});

describe('templates and sender profiles', () => {
  const args = { template: { name: 'support_follow_up' }, parameters: { customer_name: 'Maya', business_name: 'Juniper Home Services' } };
  const WA_PROFILE = `${WA}:${PROFILE}`;
  // A profile that has no template of its own: support_follow_up belongs to the organization, as on a real account.
  const noProfileTemplates = { mock: { profileTemplates: [] as string[] } };

  test('a profile sees only its own templates: the send is a SentTemplateNotFoundError that says what to do, after one request', () =>
    withRig(
      async (rig) => {
        await assert.rejects(rig.adapter.postTemplate(WA, args), (error: unknown) => {
          assert.ok(error instanceof SentTemplateNotFoundError);
          assert.ok(error instanceof ResourceNotFoundError);
          assert.equal(error.code, 'RESOURCE_002');
          assert.equal(error.profileId, PROFILE);
          assert.deepEqual(error.template, { name: 'support_follow_up' });
          assert.match(error.message, /RESOURCE_002: Template "support_follow_up" was not found for the sender profile/);
          assert.match(error.message, /create the template in the profile/);
          assert.match(error.message, /templateScope: 'organization'/);
          assert.equal(sentErrorDetails(error)?.status, 404);
          assert.equal(sentErrorDetails(error)?.sentCode, 'RESOURCE_002');
          return true;
        });
        const attempts = posts(rig);
        assert.equal(attempts.length, 1);
        assert.equal(attempts[0]?.profileId, PROFILE);
        assert.equal(outbound(rig).length, 0);
      },
      { ...noProfileTemplates, adapter: { profileId: PROFILE } },
    ));

  test('with templateScope organization the send is made again as the organization, with the same key, and one message goes out', () =>
    withRig(
      async (rig) => {
        const result = await rig.adapter.postTemplate(WA, args, { idempotencyKey: 'scope-1' });
        const attempts = posts(rig);
        assert.deepEqual(attempts.map((r) => [r.profileId, r.idempotencyKey]), [[PROFILE, 'scope-1'], [null, 'scope-1']]);
        assert.equal(outbound(rig).length, 1);
        assert.equal(outbound(rig)[0]?.customer_id, rig.mock.orgId);
        assert.equal(outbound(rig)[0]?.template_name, 'support_follow_up');
        assert.equal(result.id, outbound(rig)[0]?.id);
        assert.equal(result.raw.kind === 'send' && result.raw.template?.name, 'support_follow_up');
      },
      { ...noProfileTemplates, adapter: { profileId: PROFILE, templateScope: 'organization' } },
    ));

  test('the organization scope is not used when the profile has the template', () =>
    withRig(
      async (rig) => {
        await rig.adapter.postTemplate(WA, args);
        assert.deepEqual(posts(rig).map((r) => r.profileId), [PROFILE]);
        assert.equal(outbound(rig)[0]?.customer_id, PROFILE);
      },
      { adapter: { profileId: PROFILE, templateScope: 'organization' } },
    ));

  test('if the organization does not have the template either, the error names no profile', () =>
    withRig(
      async (rig) => {
        await assert.rejects(rig.adapter.postTemplate(WA, { template: { name: 'nobody_has_this' } }), (error: unknown) => error instanceof SentTemplateNotFoundError && error.profileId === null && /Check its name or id/.test(error.message));
        assert.equal(posts(rig).length, 2);
      },
      { ...noProfileTemplates, adapter: { profileId: PROFILE, templateScope: 'organization' } },
    ));

  test('without a profile an unknown template is the same typed error, with advice about the name, and no second request', () =>
    withRig(async (rig) => {
      await assert.rejects(rig.adapter.postTemplate(SMS, { template: { name: 'nope' }, parameters: {} }), (error: unknown) => error instanceof SentTemplateNotFoundError && error.profileId === null && /GET \/v3\/templates/.test(error.message));
      assert.equal(posts(rig).length, 1);
    }));

  test('a profile thread of an organization bot is treated the same way', () =>
    withRig(
      async (rig) => {
        await assert.rejects(rig.adapter.postTemplate(WA_PROFILE, args), (error: unknown) => error instanceof SentTemplateNotFoundError && error.profileId === PROFILE);
        assert.equal(posts(rig).at(-1)?.profileId, PROFILE);
      },
      { ...noProfileTemplates, adapter: { acceptProfileEvents: true } },
    ));

  const fallback = { template: { name: 'support_follow_up' }, parameters: { customer_name: 'there', business_name: 'Juniper' } };

  test('windowFallback on a closed window meets the same error when the profile has no such template', () =>
    withRig(
      async (rig) => {
        await assert.rejects(rig.adapter.postMessage(WA, 'Your order shipped'), SentTemplateNotFoundError);
        assert.equal(outbound(rig).length, 0);
      },
      { ...noProfileTemplates, adapter: { profileId: PROFILE, windowFallback: fallback } },
    ));

  test('and with templateScope organization the closed window is bridged by the organization\u2019s template', () =>
    withRig(
      async (rig) => {
        const sent = await rig.adapter.postMessage(WA, 'Your order shipped');
        assert.equal(sent.raw.kind === 'send' && sent.raw.template?.name, 'support_follow_up');
        assert.equal(outbound(rig).at(-1)?.template_name, 'support_follow_up');
        assert.equal(outbound(rig).at(-1)?.customer_id, rig.mock.orgId);
      },
      { ...noProfileTemplates, adapter: { profileId: PROFILE, templateScope: 'organization', windowFallback: fallback } },
    ));

  test('the setting is read from SENT_TEMPLATE_SCOPE and checked', () => {
    assert.equal(resolveConfig({ apiKey: 'k' }, {}).templateScope, 'profile');
    assert.equal(resolveConfig({ apiKey: 'k' }, { SENT_TEMPLATE_SCOPE: 'Organization' }).templateScope, 'organization');
    assert.equal(resolveConfig({ apiKey: 'k', templateScope: 'profile' }, { SENT_TEMPLATE_SCOPE: 'organization' }).templateScope, 'profile');
    assert.throws(() => resolveConfig({ apiKey: 'k' }, { SENT_TEMPLATE_SCOPE: 'everywhere' }), ValidationError);
  });
});

describe('the profile header', () => {
  test('a configured profile is sent as x-profile-id on every request, and its messages belong to it', () =>
    withRig(
      async (rig) => {
        await rig.mock.inbound({ from: PHONE, text: 'Hello', channel: 'whatsapp', account: PROFILE });
        await rig.idle();
        await rig.adapter.postMessage(WA, 'Hello from the profile');
        assert.equal(posts(rig).at(-1)?.profileId, PROFILE);
        assert.ok(rig.mock.state.requests.filter((r) => r.profileId !== PROFILE && r.path.startsWith('/v3/')).every((r) => r.path === '/v3/me'));
        assert.equal(outbound(rig).at(-1)?.customer_id, PROFILE);
      },
      { adapter: { profileId: PROFILE } },
    ));

  test('without a profile no header is sent', () =>
    withRig(async (rig) => {
      await replied(rig);
      await rig.adapter.postMessage(SMS, 'Hi');
      assert.equal(posts(rig).at(-1)?.profileId, null);
    }));

  test('a profile that is not the organization\u2019s is a not found error from Sent', () =>
    withRig(
      async (rig) => {
        await assert.rejects(rig.adapter.postMessage(SMS, 'Hi'), ResourceNotFoundError);
      },
      { adapter: { profileId: '99999999-8888-4777-8666-555555555555' } },
    ));

  test('sandbox mode sends the sandbox flag and reports the send as simulated', () =>
    withRig(
      async (rig) => {
        await replied(rig);
        const result = await rig.adapter.postMessage(SMS, 'Test');
        assert.equal(lastBody<{ sandbox?: boolean }>(rig).sandbox, true);
        assert.equal(result.raw.kind === 'send' && result.raw.receipts[0]?.simulated, true);
      },
      { adapter: { sandbox: true } },
    ));
});

describe('errors', () => {
  test('a wrong API key is an authentication error', () =>
    withRig(
      async (rig) => {
        await assert.rejects(rig.adapter.postMessage(SMS, 'Hi'), (error: unknown) => error instanceof AuthenticationError && sentErrorDetails(error)?.sentCode === 'AUTH_002');
      },
      { adapter: { apiKey: 'wrong-key' } },
    ));

  test('an error keeps the request id of Sent for the support desk', () =>
    withRig(async (rig) => {
      await assert.rejects(rig.adapter.postTemplate(SMS, { template: { name: 'nope' } }), (error: unknown) => /^req_[0-9a-f]{10}$/.test(sentErrorDetails(error)?.requestId ?? ''));
    }));

  test('Sent down for good is a network error after the retries, with the same key on every attempt', () =>
    withRig(async (rig) => {
      await replied(rig);
      await fault(rig, { status: 503, times: 10 });
      await assert.rejects(rig.adapter.postMessage(SMS, 'Hi', { idempotencyKey: 'down-1' }), (error: unknown) => error instanceof NetworkError && sentErrorDetails(error)?.status === 503);
      const attempts = posts(rig).filter((r) => r.idempotencyKey === 'down-1');
      assert.equal(attempts.length, 4);
      assert.equal(outbound(rig).filter((m) => m.template_name === null).length, 0);
    }));

  test('a 503 that clears is retried and sends one message', () =>
    withRig(async (rig) => {
      await replied(rig);
      await fault(rig, { status: 503, times: 2 });
      await rig.adapter.postMessage(SMS, 'Hi', { idempotencyKey: 'blip-1' });
      assert.equal(outbound(rig).filter((m) => m.template_name === null).length, 1);
      assert.equal(posts(rig).filter((r) => r.idempotencyKey === 'blip-1').length, 3);
    }));

  test('a connection that cannot be made is a network error', () =>
    withRig(
      async (rig) => {
        await assert.rejects(rig.adapter.postMessage(SMS, 'Hi'), NetworkError);
      },
      { adapter: { baseUrl: 'http://127.0.0.1:1', maxRetries: 1 } },
    ));

  test('a gateway page instead of JSON is a network error with its status, not a crash', () =>
    withRig(
      async (rig) => {
        await replied(rig);
        await assert.rejects(rig.adapter.postMessage(SMS, 'Hi'), (error: unknown) => error instanceof NetworkError && sentErrorDetails(error)?.status === 502);
      },
      { adapter: { maxRetries: 0, fetch: async (input, init) => (init?.method === 'POST' ? new Response('<html>Bad gateway</html>', { status: 502 }) : fetch(input, init)) } },
    ));

  test('a 202 without a message id is an error and not a message that was never sent', () =>
    withRig(
      async (rig) => {
        await replied(rig);
        await assert.rejects(rig.adapter.postMessage(SMS, 'Hi'), (error: unknown) => error instanceof AdapterError && error.code === 'NO_MESSAGE_ID');
      },
      { adapter: { fetch: async (input, init) => (init?.method === 'POST' ? new Response(JSON.stringify({ success: true, data: { recipients: [] } }), { status: 202, headers: { 'content-type': 'application/json' } }) : fetch(input, init)) } },
    ));

  test('every adapter error is an AdapterError of the sent adapter', () =>
    withRig(async (rig) => {
      await assert.rejects(rig.adapter.postMessage(SMS, '  '), (error: unknown) => error instanceof AdapterError && error.adapter === 'sent');
    }));
});

describe('rate limits', () => {
  test('a 429 with Retry-After is waited for, as long as Sent says, and then the same send goes through', () => {
    const waits: number[] = [];
    return withRig(
      async (rig) => {
        await replied(rig);
        await fault(rig, { status: 429, times: 2, retryAfterSeconds: 3 });
        await rig.adapter.postMessage(SMS, 'Hi', { idempotencyKey: 'busy-1' });
        assert.deepEqual(waits, [3000, 3000]);
        assert.equal(outbound(rig).filter((m) => m.template_name === null).length, 1);
        assert.deepEqual(posts(rig).filter((r) => r.idempotencyKey === 'busy-1').length, 3);
      },
      { adapter: { sleep: async (ms: number) => void waits.push(ms) } },
    );
  });

  test('a 429 without Retry-After backs off 0.5 s, 1 s, 2 s with a little jitter', () => {
    const waits: number[] = [];
    return withRig(
      async (rig) => {
        await replied(rig);
        await fault(rig, { status: 429, times: 3 });
        await rig.adapter.postMessage(SMS, 'Hi');
        assert.equal(waits.length, 3);
        waits.forEach((wait, i) => {
          const base = 500 * 2 ** i;
          assert.ok(wait >= base * 0.75 && wait <= base * 1.25, `${wait} is not near ${base}`);
        });
      },
      { adapter: { sleep: async (ms: number) => void waits.push(ms) } },
    );
  });

  test('when the limit does not clear it is a rate limit error that says how long to wait', () =>
    withRig(async (rig) => {
      await replied(rig);
      await fault(rig, { status: 429, times: 10, retryAfterSeconds: 7 });
      await assert.rejects(rig.adapter.postMessage(SMS, 'Hi'), (error: unknown) => error instanceof AdapterRateLimitError && error.retryAfter === 7 && sentErrorDetails(error)?.status === 429);
      assert.equal(posts(rig).length, 4);
    }));

  test('a Retry-After longer than maxBackoffMs is not waited for', () => {
    const waits: number[] = [];
    return withRig(
      async (rig) => {
        await replied(rig);
        await fault(rig, { status: 429, times: 10, retryAfterSeconds: 60 });
        await assert.rejects(rig.adapter.postMessage(SMS, 'Hi'), (error: unknown) => error instanceof AdapterRateLimitError && error.retryAfter === 60);
        assert.deepEqual(waits, []);
        assert.equal(posts(rig).length, 1);
      },
      { adapter: { maxBackoffMs: 5000, sleep: async (ms: number) => void waits.push(ms) } },
    );
  });

  test('maxRetries 0 turns retries off', () =>
    withRig(
      async (rig) => {
        await replied(rig);
        await fault(rig, { status: 429, times: 1, retryAfterSeconds: 1 });
        await assert.rejects(rig.adapter.postMessage(SMS, 'Hi'), AdapterRateLimitError);
        assert.equal(posts(rig).length, 1);
      },
      { adapter: { maxRetries: 0 } },
    ));
});

describe('Sent decides about SMS free text', () => {
  test('a contact who never replied and got no template: the message ends BLOCKED with Sent\u2019s code', () =>
    withRig(async (rig) => {
      const sent = await rig.adapter.postMessage(SMS, 'Cold text');
      const state = await rig.adapter.waitForStatus(sent.id, (s) => s.status === 'BLOCKED');
      assert.equal(state.reasonCode, 'CONVERSATION_TEMPLATE_REQUIRED');
      assert.ok(state.reason);
    }));

  test('the status event of another account for the same message id is not mixed in', () =>
    withRig(async (rig) => {
      await rig.post(inboundBody({ id: 'other', account: '11111111-2222-4333-8444-555555555555' }));
      assert.equal(await rig.adapter.getMessageState('other'), null);
    }));
});
