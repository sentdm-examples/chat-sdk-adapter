import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { SentOptedOutError } from '../src/index.ts';
import { makeRig, ORG, PHONE, PROFILE, type Rig } from './helpers.ts';

async function withRig(run: (rig: Rig) => Promise<void>, options: Parameters<typeof makeRig>[0] = {}): Promise<void> {
  const rig = await makeRig(options);
  try {
    await run(rig);
  } finally {
    await rig.close();
  }
}

const THREAD = 'sent:sms:12125550142';

const contactEvent = (event: 'contact.opt_out' | 'contact.opt_in', at: string, extra: Record<string, unknown> = {}) => ({
  field: 'contact',
  event,
  timestamp: at,
  payload: { account_id: ORG, contact_id: 'c1', from: PHONE, to: '+12125550100', opt_out: event === 'contact.opt_out', source: 'PROVIDER_SIGNAL', channel: 'sms', text: null, message_id: null, template_id: null, ...extra },
});

describe('STOP and START', () => {
  test('STOP marks the thread opted out, START clears it, and neither text reaches the bot', () =>
    withRig(async (rig) => {
      await rig.mock.inbound({ from: PHONE, text: 'Hello' });
      await rig.idle();
      await rig.mock.inbound({ from: PHONE, text: 'STOP' });
      await rig.idle();
      assert.equal((await rig.adapter.getThreadStatus(THREAD)).optedOut, true);
      await rig.mock.inbound({ from: PHONE, text: 'start' });
      await rig.idle();
      assert.equal((await rig.adapter.getThreadStatus(THREAD)).optedOut, false);
      assert.deepEqual(rig.seen.map((s) => s.text), ['Hello']);
    }));

  test('every default keyword is handled: STOP CANCEL UNSUBSCRIBE QUIT END out, START UNSTOP SUBSCRIBE back in', () =>
    withRig(async (rig) => {
      const text = (id: string, word: string) =>
        rig.post({ field: 'message', event: 'message.received', timestamp: new Date().toISOString(), payload: { message_id: id, account_id: ORG, inbound_number: PHONE, text: word, channel: 'sms', received_at: new Date(rig.clock.now()).toISOString() } });
      const ins = ['START', 'unstop', ' Subscribe '];
      for (const [i, word] of ['STOP', 'cancel', ' Unsubscribe ', 'Quit', 'END'].entries()) {
        await text(`out-${i}`, word);
        assert.equal((await rig.adapter.getThreadStatus(THREAD)).optedOut, true, word);
        rig.clock.advance(1000);
        const back = ins[i % ins.length] as string;
        await text(`in-${i}`, back);
        assert.equal((await rig.adapter.getThreadStatus(THREAD)).optedOut, false, back);
        rig.clock.advance(1000);
      }
      await rig.idle();
      assert.equal(rig.seen.length, 0);
    }));

  test('only a whole text is a keyword: a sentence with STOP in it is a message for the bot', () =>
    withRig(async (rig) => {
      await rig.mock.inbound({ from: PHONE, text: 'Please do not stop the repair' });
      await rig.mock.inbound({ from: PHONE, text: 'STOP IT NOW' });
      await rig.idle();
      assert.equal(rig.seen.length, 2);
      assert.equal((await rig.adapter.getThreadStatus(THREAD)).optedOut, false);
    }));

  test('HELP is handled by Sent too and is not passed to the bot', () =>
    withRig(async (rig) => {
      await rig.mock.inbound({ from: PHONE, text: 'HELP' });
      await rig.idle();
      assert.equal(rig.seen.length, 0);
    }));

  test('forwardKeywords passes the keyword texts to the bot as well', () =>
    withRig(
      async (rig) => {
        await rig.mock.inbound({ from: PHONE, text: 'STOP' });
        await rig.idle();
        assert.deepEqual(rig.seen.map((s) => s.text), ['STOP']);
        assert.equal((await rig.adapter.getThreadStatus(THREAD)).optedOut, true);
      },
      { adapter: { forwardKeywords: true } },
    ));

  test('keywords set in the Sent dashboard are added to the defaults', () =>
    withRig(
      async (rig) => {
        await rig.mock.inbound({ from: PHONE, text: 'Arret' });
        await rig.idle();
        assert.equal(rig.seen.length, 0);
        assert.equal((await rig.adapter.getThreadStatus(THREAD)).optedOut, true);
      },
      { adapter: { keywords: { optOut: ['arret'] } } },
    ));

  test('the thread state a handler reads says the contact opted out', () =>
    withRig(async (rig) => {
      await rig.mock.inbound({ from: PHONE, text: 'STOP' });
      await rig.idle();
      let state: unknown = null;
      rig.onMessage.current = async (thread) => {
        state = await thread.state;
      };
      await rig.mock.inbound({ from: PHONE, text: 'Hello again' });
      await rig.idle();
      assert.equal((state as { optedOut?: boolean } | null)?.optedOut, true);
      await rig.mock.inbound({ from: PHONE, text: 'START' });
      await rig.mock.inbound({ from: PHONE, text: 'Back' });
      await rig.idle();
      assert.equal((state as { optedOut?: boolean } | null)?.optedOut, false);
    }));

  test('STOP marks the SMS and the WhatsApp thread of the number, because consent belongs to the contact', () =>
    withRig(async (rig) => {
      await rig.mock.inbound({ from: PHONE, text: 'STOP' });
      await rig.idle();
      const state = rig.chat.getState();
      for (const id of ['sent:sms:12125550142', 'sent:whatsapp:12125550142', 'sent:rcs:12125550142']) assert.equal((await state.get<{ optedOut: boolean }>(`thread-state:${id}`))?.optedOut, true, id);
    }));
});

describe('contact.opt_out and contact.opt_in events', () => {
  test('a signal from the network, with no text, opts the contact out', () =>
    withRig(async (rig) => {
      const response = await rig.post(contactEvent('contact.opt_out', new Date(rig.clock.now()).toISOString()));
      assert.equal(response.status, 200);
      assert.equal((await rig.adapter.getThreadStatus(THREAD)).optedOut, true);
    }));

  test('two signals that arrive out of order: the later one by its time wins', () =>
    withRig(async (rig) => {
      const t = rig.clock.now();
      await rig.post(contactEvent('contact.opt_in', new Date(t + 5000).toISOString()));
      await rig.post(contactEvent('contact.opt_out', new Date(t + 1000).toISOString()));
      assert.equal((await rig.adapter.getThreadStatus(THREAD)).optedOut, false);
    }));

  test('listeners hear a change once, with the threads it marks', () =>
    withRig(async (rig) => {
      const changes: { optedOut: boolean; source: string; threadIds: string[] }[] = [];
      rig.adapter.onConsentChange((change) => changes.push({ optedOut: change.optedOut, source: change.source, threadIds: change.threadIds }));
      await rig.mock.inbound({ from: PHONE, text: 'STOP' });
      await rig.idle();
      await rig.mock.inbound({ from: PHONE, text: 'STOP' });
      await rig.idle();
      // The keyword and the event say the same: one change, whichever arrives first.
      assert.equal(changes.length, 1);
      assert.equal(changes[0]?.optedOut, true);
      assert.ok(changes[0]?.threadIds.includes(THREAD));
    }));

  test('an event of a sender profile marks the threads of the profile only', () =>
    withRig(
      async (rig) => {
        await rig.post({ ...contactEvent('contact.opt_out', new Date(rig.clock.now()).toISOString()), payload: { ...contactEvent('contact.opt_out', '').payload, account_id: PROFILE } });
        assert.equal((await rig.adapter.getThreadStatus(`sent:whatsapp:12125550142:${PROFILE}`)).optedOut, true);
        assert.equal((await rig.adapter.getThreadStatus('sent:whatsapp:12125550142')).optedOut, false);
      },
      { adapter: { acceptProfileEvents: true } },
    ));
});

describe('sending to a contact who opted out', () => {
  test('the adapter refuses with Sent\u2019s code and does not call Sent', () =>
    withRig(async (rig) => {
      await rig.mock.inbound({ from: PHONE, text: 'STOP' });
      await rig.idle();
      const before = rig.mock.state.requests.filter((r) => r.method === 'POST').length;
      await assert.rejects(rig.adapter.postMessage(THREAD, 'Are you there?'), (error: unknown) => {
        assert.ok(error instanceof SentOptedOutError);
        assert.equal(error.code, 'BUSINESS_004');
        assert.match(error.message, /^BUSINESS_004: .*opted out/);
        assert.ok(error.optedOutAt);
        return true;
      });
      assert.equal(rig.mock.state.requests.filter((r) => r.method === 'POST').length, before);
      assert.equal(rig.mock.state.messages.filter((m) => m.direction === 'OUTBOUND' && m.message_body.content === 'Are you there?').length, 0);
    }));

  test('a template is refused too', () =>
    withRig(async (rig) => {
      await rig.mock.inbound({ from: PHONE, text: 'STOP' });
      await rig.idle();
      await assert.rejects(rig.adapter.postTemplate(THREAD, { template: { name: 'support_follow_up' }, parameters: { customer_name: 'Maya', business_name: 'Juniper' } }), SentOptedOutError);
    }));

  test('after START a send goes out again', () =>
    withRig(async (rig) => {
      await rig.mock.inbound({ from: PHONE, text: 'Hello' });
      await rig.mock.inbound({ from: PHONE, text: 'STOP' });
      await rig.idle();
      await rig.mock.inbound({ from: PHONE, text: 'START' });
      await rig.idle();
      const sent = await rig.adapter.postMessage(THREAD, 'Welcome back');
      assert.ok(sent.id);
    }));

  test('a handler that posts to an opted out contact gets the error, and nothing is sent', () =>
    withRig(async (rig) => {
      await rig.mock.inbound({ from: PHONE, text: 'STOP' });
      await rig.idle();
      let caught: unknown = null;
      rig.onMessage.current = async (thread) => {
        try {
          await thread.post('Still there?');
        } catch (error) {
          caught = error;
        }
      };
      await rig.mock.inbound({ from: PHONE, text: 'Hello' });
      await rig.idle();
      assert.ok(caught instanceof SentOptedOutError);
    }));

  test('with refuseWhenOptedOut false the send goes to Sent, which filters it, and the adapter learns the contact is opted out', () =>
    withRig(
      async (rig) => {
        // The adapter missed the STOP: the mock opts the contact out without telling it.
        await rig.mock.inbound({ from: PHONE, text: 'Hello', deliver: false });
        const contact = rig.mock.state.contacts[0];
        assert.ok(contact);
        contact.optOut = true;
        const sent = await rig.adapter.postMessage(THREAD, 'Anybody?');
        const state = await rig.adapter.waitForStatus(sent.id, (s) => s.status === 'FILTERED');
        assert.equal(state.reasonCode, 'BUSINESS_004');
        assert.ok(state.reason);
        assert.equal((await rig.adapter.getThreadStatus(THREAD)).optedOut, true);
        await rig.adapter.postMessage(THREAD, 'Sent still decides, so the adapter does not refuse');
      },
      { adapter: { refuseWhenOptedOut: false } },
    ));

  test('a filtered message teaches the adapter, so the next send is refused locally with Sent\u2019s own sentence', () =>
    withRig(async (rig) => {
      await rig.mock.inbound({ from: PHONE, text: 'Hello', deliver: false });
      const contact = rig.mock.state.contacts[0];
      assert.ok(contact);
      contact.optOut = true;
      const first = await rig.adapter.postMessage(THREAD, 'Anybody?');
      await rig.adapter.waitForStatus(first.id, (s) => s.status === 'FILTERED');
      await assert.rejects(rig.adapter.postMessage(THREAD, 'Again'), (error: unknown) => error instanceof SentOptedOutError && /The contact has opted out of messages/.test(error.reason));
    }));
});
