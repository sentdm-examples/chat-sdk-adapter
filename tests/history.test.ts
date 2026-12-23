import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ValidationError } from '@chat-adapter/shared';
import { PHONE, PHONE_2, PROFILE, makeRig, type Rig } from './helpers.ts';

async function withRig(run: (rig: Rig) => Promise<void>, options: Parameters<typeof makeRig>[0] = {}): Promise<void> {
  const rig = await makeRig(options);
  try {
    await run(rig);
  } finally {
    await rig.close();
  }
}

const SMS = 'sent:sms:12125550142';
const text = (m: { text: string }) => m.text;

// Fourteen messages of the contact on SMS, three of another number and four on WhatsApp, with times that put them in a known order.
async function fill(rig: Rig, account?: string): Promise<void> {
  const base = rig.clock.now() - 3600_000;
  for (let i = 1; i <= 14; i++) await rig.mock.inbound({ from: PHONE, text: i % 2 === 1 ? `customer ${i}` : `ignored ${i}`, channel: 'sms', at: base + i * 1000, deliver: false, ...(account && { account }) });
  for (let i = 1; i <= 3; i++) await rig.mock.inbound({ from: PHONE_2, text: `other number ${i}`, channel: 'sms', at: base + 500 + i * 1000, deliver: false });
  for (let i = 1; i <= 4; i++) await rig.mock.inbound({ from: PHONE, text: `on whatsapp ${i}`, channel: 'whatsapp', at: base + 250 + i * 1000, deliver: false, ...(account && { account }) });
}

describe('fetchMessages', () => {
  test('returns the thread, oldest first, with the author and the time', () =>
    withRig(async (rig) => {
      await fill(rig);
      const page = await rig.adapter.fetchMessages(SMS, { limit: 100 });
      assert.equal(page.messages.length, 14);
      assert.equal(page.nextCursor, undefined);
      assert.equal(page.messages[0]?.text, 'customer 1');
      assert.equal(page.messages.at(-1)?.text, 'ignored 14');
      const times = page.messages.map((m) => m.metadata.dateSent.getTime());
      assert.deepEqual(times, [...times].sort((a, b) => a - b));
      assert.ok(page.messages.every((m) => m.threadId === SMS && m.author.userId === PHONE && !m.author.isMe));
    }));

  test('keeps the number and the channel apart', () =>
    withRig(async (rig) => {
      await fill(rig);
      const sms = await rig.adapter.fetchMessages(SMS, { limit: 100 });
      assert.ok(sms.messages.every((m) => !m.text.startsWith('other number') && !m.text.startsWith('on whatsapp')));
      const wa = await rig.adapter.fetchMessages('sent:whatsapp:12125550142', { limit: 100 });
      assert.deepEqual(wa.messages.map(text), ['on whatsapp 1', 'on whatsapp 2', 'on whatsapp 3', 'on whatsapp 4']);
      const other = await rig.adapter.fetchMessages('sent:sms:12125550143', { limit: 100 });
      assert.equal(other.messages.length, 3);
    }));

  test('the bot\u2019s own messages are marked as its own, in the thread they were sent to', () =>
    withRig(async (rig) => {
      await rig.mock.inbound({ from: PHONE, text: 'Hi', deliver: false });
      rig.clock.advance(5000);
      await rig.adapter.postMessage(SMS, 'Hello back');
      await rig.idle();
      const page = await rig.adapter.fetchMessages(SMS);
      assert.deepEqual(page.messages.map((m) => [m.text, m.author.isMe, m.author.isBot]), [['Hi', false, false], ['Hello back', true, true]]);
      assert.equal(page.messages[1]?.raw.kind, 'history');
    }));

  test('walking the cursors back reads every message once, in order inside each page', () =>
    withRig(
      async (rig) => {
        await fill(rig);
        const seen: string[] = [];
        let cursor: string | undefined;
        let pages = 0;
        do {
          const page = await rig.adapter.fetchMessages(SMS, { limit: 4, ...(cursor && { cursor }) });
          pages += 1;
          assert.ok(page.messages.length <= 4);
          seen.unshift(...page.messages.map(text));
          cursor = page.nextCursor;
        } while (cursor && pages < 10);
        assert.equal(pages, 4);
        assert.equal(seen.length, 14);
        assert.equal(new Set(seen).size, 14);
        assert.equal(seen[0], 'customer 1');
        assert.equal(seen.at(-1), 'ignored 14');
      },
      { adapter: { historyPageSize: 5 } },
    ));

  test('the first page of a backward read is the newest', () =>
    withRig(async (rig) => {
      await fill(rig);
      const page = await rig.adapter.fetchMessages(SMS, { limit: 3 });
      assert.deepEqual(page.messages.map(text), ['ignored 12', 'customer 13', 'ignored 14']);
      assert.ok(page.nextCursor);
    }));

  test('a forward read is oldest first and pages by offset', () =>
    withRig(async (rig) => {
      await fill(rig);
      const one = await rig.adapter.fetchMessages(SMS, { limit: 5, direction: 'forward' });
      assert.deepEqual(one.messages.map(text), ['customer 1', 'ignored 2', 'customer 3', 'ignored 4', 'customer 5']);
      const two = await rig.adapter.fetchMessages(SMS, { limit: 5, direction: 'forward', ...(one.nextCursor && { cursor: one.nextCursor }) });
      assert.equal(two.messages[0]?.text, 'ignored 6');
      const three = await rig.adapter.fetchMessages(SMS, { limit: 5, direction: 'forward', ...(two.nextCursor && { cursor: two.nextCursor }) });
      assert.equal(three.messages.length, 4);
      assert.equal(three.nextCursor, undefined);
    }));

  test('a cursor of the other direction, or one that was made up, is a validation error', () =>
    withRig(async (rig) => {
      await fill(rig);
      const back = await rig.adapter.fetchMessages(SMS, { limit: 3 });
      await assert.rejects(rig.adapter.fetchMessages(SMS, { direction: 'forward', ...(back.nextCursor && { cursor: back.nextCursor }) }), ValidationError);
      await assert.rejects(rig.adapter.fetchMessages(SMS, { cursor: 'not-a-cursor' }), ValidationError);
      await assert.rejects(rig.adapter.fetchMessages(SMS, { cursor: Buffer.from('{"dir":"b","page":0,"skip":0}').toString('base64url') }), ValidationError);
    }));

  test('stops after historyMaxPages, with a cursor to go on', () =>
    withRig(
      async (rig) => {
        await fill(rig);
        const page = await rig.adapter.fetchMessages(SMS, { limit: 50 });
        assert.ok(page.messages.length < 14);
        assert.ok(page.nextCursor);
        const reads = rig.mock.state.requests.filter((r) => r.path === '/v3/conversations').length;
        assert.equal(reads, 2);
      },
      { adapter: { historyPageSize: 3, historyMaxPages: 2 } },
    ));

  test('singleNativePage reads one page of the account and no more', () =>
    withRig(
      async (rig) => {
        await fill(rig);
        await rig.adapter.fetchMessages(SMS, { limit: 50, singleNativePage: true } as never);
        assert.equal(rig.mock.state.requests.filter((r) => r.path === '/v3/conversations').length, 1);
      },
      { adapter: { historyPageSize: 3 } },
    ));

  test('a thread of a sender profile is read as that profile', () =>
    withRig(
      async (rig) => {
        await fill(rig, PROFILE);
        const page = await rig.adapter.fetchMessages(`sent:whatsapp:12125550142:${PROFILE}`);
        assert.equal(page.messages.length, 4);
        assert.ok(rig.mock.state.requests.filter((r) => r.path === '/v3/conversations').every((r) => r.profileId === PROFILE));
        const org = await rig.adapter.fetchMessages('sent:whatsapp:12125550142');
        assert.equal(org.messages.length, 0);
      },
      { adapter: { acceptProfileEvents: true } },
    ));

  test('history is the same as what the message states hold, by id', () =>
    withRig(async (rig) => {
      await rig.mock.inbound({ from: PHONE, text: 'Hello' });
      const sent = await rig.adapter.postMessage(SMS, 'Reply one');
      await rig.idle();
      const page = await rig.adapter.fetchMessages(SMS);
      assert.ok(page.messages.some((m) => m.id === sent.id && m.text === 'Reply one'));
      assert.equal((await rig.adapter.getMessageState(sent.id))?.status, 'DELIVERED');
    }));
});

describe('fetchMessage, fetchThread and getUser', () => {
  test('fetchMessage reads one message of the thread, and answers null for another number\u2019s or an unknown id', () =>
    withRig(async (rig) => {
      await rig.mock.inbound({ from: PHONE, text: 'Hello', deliver: false });
      await rig.mock.inbound({ from: PHONE_2, text: 'Not yours', deliver: false });
      const [mine, theirs] = rig.mock.state.messages;
      assert.equal((await rig.adapter.fetchMessage(SMS, mine?.id ?? ''))?.text, 'Hello');
      assert.equal(await rig.adapter.fetchMessage(SMS, theirs?.id ?? ''), null);
      assert.equal(await rig.adapter.fetchMessage(SMS, '00000000-0000-4000-8000-000000000000'), null);
    }));

  test('fetchThread describes a thread as a direct message with its state', () =>
    withRig(async (rig) => {
      await rig.mock.inbound({ from: PHONE, text: 'STOP' });
      await rig.idle();
      const info = await rig.adapter.fetchThread(SMS);
      assert.equal(info.id, SMS);
      assert.equal(info.channelId, SMS);
      assert.equal(info.isDM, true);
      assert.equal(info.metadata.optedOut, true);
      assert.equal(info.metadata.phone, PHONE);
      assert.equal(info.metadata.channel, 'sms');
    }));

  test('getUser reads a number', async () => {
    const rig = await makeRig();
    try {
      assert.deepEqual(await rig.adapter.getUser('+1 212 555 0142'), { userId: PHONE, userName: PHONE, fullName: PHONE, isBot: false });
      assert.equal(await rig.adapter.getUser('nobody'), null);
    } finally {
      await rig.close();
    }
  });
});
