import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { addEchoHandlers } from '../examples/echo-bot/bot.ts';
import { addFaqHandlers, answerFor, BUSINESS, GREETING } from '../examples/faq-bot/bot.ts';
import { makeRig, PHONE, PROFILE, type Rig } from './helpers.ts';

async function withBot(kind: 'faq' | 'echo', run: (rig: Rig) => Promise<void>, options: Parameters<typeof makeRig>[0] = {}): Promise<void> {
  const rig = await makeRig(options);
  // The rig has its own recording handlers. The example bot is added next to them, as an app would add its handlers.
  (kind === 'faq' ? addFaqHandlers : addEchoHandlers)(rig.chat);
  try {
    await run(rig);
  } finally {
    await rig.close();
  }
}

const replies = (rig: Rig, channel = 'sms') => rig.mock.state.messages.filter((m) => m.direction === 'OUTBOUND' && m.channel === channel && m.template_name === null).map((m) => m.message_body.content);

describe('the FAQ bot over the adapter', () => {
  test('the first text is a mention: a greeting, and the thread is subscribed', () =>
    withBot('faq', async (rig) => {
      await rig.mock.inbound({ from: PHONE, text: 'hello' });
      await rig.idle();
      assert.deepEqual(replies(rig), [GREETING]);
      assert.equal(await rig.chat.getState().isSubscribed('sent:sms:12125550142'), true);
    }));

  test('a question in the first text is answered straight away', () =>
    withBot('faq', async (rig) => {
      await rig.mock.inbound({ from: PHONE, text: 'What are your hours?' });
      await rig.idle();
      assert.match(replies(rig)[0] ?? '', /open Monday to Saturday/);
    }));

  test('the next texts reach onSubscribedMessage without another mention', () =>
    withBot('faq', async (rig) => {
      await rig.mock.inbound({ from: PHONE, text: 'hi' });
      await rig.idle();
      rig.clock.advance(1000);
      await rig.mock.inbound({ from: PHONE, text: 'How much is a visit?' });
      await rig.idle();
      assert.deepEqual(rig.seen.map((s) => s.subscribed), [false, true]);
      assert.match(replies(rig)[1] ?? '', /\$89/);
    }));

  test('the services answer is longer than one text, so it goes out in parts of at most 1600 characters', () =>
    withBot('faq', async (rig) => {
      await rig.mock.inbound({ from: PHONE, text: 'SERVICES' });
      await rig.idle();
      const parts = replies(rig);
      assert.ok(parts.length >= 2, `${parts.length} parts`);
      assert.ok(parts.every((p) => p.length <= 1600));
      assert.equal(parts.join(' ').replace(/\s/g, ''), answerFor('services').replace(/\s/g, ''));
    }));

  test('an unknown question gets the help text', () =>
    withBot('faq', async (rig) => {
      await rig.mock.inbound({ from: PHONE, text: 'hi' });
      await rig.idle();
      await rig.mock.inbound({ from: PHONE, text: 'xyzzy' });
      await rig.idle();
      assert.match(replies(rig)[1] ?? '', /I did not catch that/);
    }));

  test('STOP is not answered by the bot, only by Sent', () =>
    withBot('faq', async (rig) => {
      await rig.mock.inbound({ from: PHONE, text: 'STOP' });
      await rig.idle();
      assert.deepEqual(replies(rig), []);
      assert.ok(rig.mock.state.messages.some((m) => m.template_name === 'sent_opt_out_reply'));
    }));

  test('a conversation on WhatsApp as the sender profile gets its reply on WhatsApp, as the profile', () =>
    withBot(
      'faq',
      async (rig) => {
        await rig.mock.inbound({ from: PHONE, text: 'What are your hours?', channel: 'whatsapp', account: PROFILE });
        await rig.idle();
        const reply = rig.mock.state.messages.find((m) => m.direction === 'OUTBOUND');
        assert.equal(reply?.channel, 'whatsapp');
        assert.equal(reply?.customer_id, PROFILE);
        assert.equal(rig.mock.state.requests.filter((r) => r.path === '/v3/messages').at(-1)?.profileId, PROFILE);
      },
      { adapter: { acceptProfileEvents: true } },
    ));

  test('SMS and WhatsApp are two conversations of one person', () =>
    withBot(
      'faq',
      async (rig) => {
        await rig.mock.inbound({ from: PHONE, text: 'hi' });
        await rig.mock.inbound({ from: PHONE, text: 'hi', channel: 'whatsapp', account: PROFILE });
        await rig.idle();
        assert.deepEqual(new Set(rig.seen.map((s) => s.threadId)), new Set(['sent:sms:12125550142', `sent:whatsapp:12125550142:${PROFILE}`]));
        assert.equal(replies(rig, 'sms').length, 1);
        assert.equal(replies(rig, 'whatsapp').length, 1);
      },
      { adapter: { acceptProfileEvents: true } },
    ));

  test('the same text delivered three times is answered once', () =>
    withBot('faq', async (rig) => {
      await rig.mock.inbound({ from: PHONE, text: 'hours', times: 3 });
      await rig.idle();
      assert.equal(replies(rig).length, 1);
    }));

  test('answerFor knows the topics', () => {
    assert.match(answerFor('what time do you close'), new RegExp(BUSINESS));
    assert.match(answerFor('Do you serve my zip code?'), /county/);
    assert.match(answerFor('thanks!'), /welcome/);
    assert.match(answerFor('let me talk to a person'), /office/);
    assert.match(answerFor('zzz'), /did not catch/);
  });
});

describe('the echo bot over the adapter', () => {
  test('echoes the text, and keeps echoing the thread', () =>
    withBot('echo', async (rig) => {
      await rig.mock.inbound({ from: PHONE, text: 'Hello from my phone' });
      await rig.idle();
      rig.clock.advance(1000);
      await rig.mock.inbound({ from: PHONE, text: 'Again' });
      await rig.idle();
      assert.deepEqual(replies(rig), ['You said: Hello from my phone', 'You said: Again']);
    }));
});
