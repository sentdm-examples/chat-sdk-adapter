import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';
import { createMemoryState } from '@chat-adapter/state-memory';
import { SentStore, supersedes } from '../src/state.ts';
import type { SentMessageStatus } from '../src/types.ts';
import { PHONE, makeClock } from './helpers.ts';

const ALL: SentMessageStatus[] = ['SCHEDULED', 'QUEUED', 'ROUTED', 'SENT', 'DELIVERED', 'READ', 'FAILED', 'FILTERED', 'BLOCKED', 'CANCELLED'];
const at = (n: number) => new Date(Date.parse('2026-12-23T10:00:00Z') + n * 1000).toISOString();

describe('supersedes', () => {
  test('a later stage replaces an earlier one, whatever the times say', () => {
    const order: SentMessageStatus[] = ['SCHEDULED', 'QUEUED', 'ROUTED', 'SENT', 'DELIVERED', 'READ'];
    for (const [i, earlier] of order.entries()) {
      for (const later of order.slice(i + 1)) {
        assert.equal(supersedes({ status: later, at: at(0) }, { status: earlier, at: at(9) }), true, `${later} over ${earlier}`);
        assert.equal(supersedes({ status: earlier, at: at(9) }, { status: later, at: at(0) }), false, `${earlier} under ${later}`);
      }
    }
  });

  test('a refusal replaces any positive status', () => {
    for (const refusal of ['FAILED', 'FILTERED', 'BLOCKED', 'CANCELLED'] as const) {
      for (const positive of ['QUEUED', 'ROUTED', 'SENT', 'DELIVERED', 'READ'] as const) assert.equal(supersedes({ status: refusal, at: at(0) }, { status: positive, at: at(5) }), true, `${refusal} over ${positive}`);
    }
  });

  test('a positive status never replaces a refusal', () => {
    for (const positive of ['QUEUED', 'SENT', 'DELIVERED'] as const) assert.equal(supersedes({ status: positive, at: at(9) }, { status: 'FAILED', at: at(0) }), false);
  });

  test('one refusal replaces another only when it is not older', () => {
    assert.equal(supersedes({ status: 'BLOCKED', at: at(2) }, { status: 'FAILED', at: at(1) }), true);
    assert.equal(supersedes({ status: 'BLOCKED', at: at(1) }, { status: 'FAILED', at: at(2) }), false);
  });

  test('the same status again changes nothing unless it is newer', () => {
    for (const status of ALL) {
      assert.equal(supersedes({ status, at: at(1) }, { status, at: at(1) }), false, status);
      assert.equal(supersedes({ status, at: at(0) }, { status, at: at(1) }), false, status);
    }
  });
});

describe('the store', () => {
  let store: SentStore;
  const clock = makeClock();
  beforeEach(async () => {
    const state = createMemoryState();
    await state.connect();
    store = new SentStore(state, clock.now);
  });

  const input = (status: SentMessageStatus, n: number, extra: Record<string, unknown> = {}) => ({ id: 'm1', phone: PHONE, accountId: 'a', channel: 'sms', threadId: 'sent:sms:12125550142', status, at: at(n), reasonCode: null, reason: null, ...extra });

  test('a delivery is claimed once, and can be released for a retry', async () => {
    assert.equal(await store.claim('in:1', 1000), true);
    assert.equal(await store.claim('in:1', 1000), false);
    await store.release('in:1');
    assert.equal(await store.claim('in:1', 1000), true);
  });

  test('statuses that arrive in order move forward', async () => {
    for (const [i, status] of (['QUEUED', 'ROUTED', 'SENT', 'DELIVERED'] as const).entries()) await store.applyStatus(input(status, i));
    const state = await store.getMessage('m1');
    assert.equal(state?.status, 'DELIVERED');
    assert.deepEqual(state?.history.map((h) => [h.status, h.applied]), [['QUEUED', true], ['ROUTED', true], ['SENT', true], ['DELIVERED', true]]);
  });

  test('statuses that arrive out of order keep the later stage and record the late event', async () => {
    await store.applyStatus(input('DELIVERED', 3));
    const late = await store.applyStatus(input('SENT', 2));
    assert.equal(late.change.applied, false);
    assert.equal(late.state.status, 'DELIVERED');
    assert.equal(late.state.statusAt, at(3));
    await store.applyStatus(input('QUEUED', 0));
    const state = await store.getMessage('m1');
    assert.deepEqual(state?.history.map((h) => [h.status, h.applied]), [['DELIVERED', true], ['SENT', false], ['QUEUED', false]]);
  });

  test('a failure after SENT wins, and a late SENT after a failure does not undo it', async () => {
    await store.applyStatus(input('SENT', 1));
    await store.applyStatus(input('FAILED', 2, { reasonCode: 'DELIVERY_003', reason: 'Unreachable' }));
    const after = await store.applyStatus(input('SENT', 3));
    assert.equal(after.change.applied, false);
    assert.equal(after.state.status, 'FAILED');
    assert.equal(after.state.reasonCode, 'DELIVERY_003');
    assert.equal(after.state.reason, 'Unreachable');
  });

  test('an event can arrive before the send is recorded', async () => {
    await store.applyStatus(input('DELIVERED', 5, { threadId: null }));
    const sent = await store.applyStatus(input('QUEUED', 0, { idempotencyKey: 'k1' }));
    assert.equal(sent.state.status, 'DELIVERED');
    assert.equal(sent.state.idempotencyKey, 'k1');
    assert.equal(sent.state.threadId, 'sent:sms:12125550142');
    assert.equal(sent.state.createdAt, at(0));
  });

  test('a pseudo channel is replaced by the real one when it is known', async () => {
    await store.applyStatus(input('QUEUED', 0, { channel: 'sent' }));
    const next = await store.applyStatus(input('ROUTED', 1, { channel: 'whatsapp' }));
    assert.equal(next.state.channel, 'whatsapp');
  });

  test('two events at the same moment are both kept, one record per message', async () => {
    await Promise.all([store.applyStatus(input('ROUTED', 1)), store.applyStatus(input('SENT', 1)), store.applyStatus(input('DELIVERED', 1)), store.applyStatus(input('QUEUED', 1))]);
    const state = await store.getMessage('m1');
    assert.equal(state?.status, 'DELIVERED');
    assert.equal(state?.history.length, 4);
  });

  test('keeps at most twenty entries of history', async () => {
    for (let i = 0; i < 30; i++) await store.applyStatus(input('SCHEDULED', i));
    assert.equal((await store.getMessage('m1'))?.history.length, 20);
  });

  describe('consent', () => {
    test('stores the latest signal and says whether it changed anything', async () => {
      assert.deepEqual(await store.setConsent('a', PHONE, { optedOut: true, at: at(1), contactId: 'c', source: 'event' }), { applied: true, changed: true });
      assert.deepEqual(await store.setConsent('a', PHONE, { optedOut: true, at: at(2), contactId: null, source: 'keyword' }), { applied: true, changed: false });
      assert.equal((await store.getContact('a', PHONE))?.contactId, 'c');
    });

    test('an older signal that arrives late is ignored', async () => {
      await store.setConsent('a', PHONE, { optedOut: false, at: at(5), contactId: null, source: 'event' });
      assert.deepEqual(await store.setConsent('a', PHONE, { optedOut: true, at: at(4), contactId: null, source: 'event' }), { applied: false, changed: false });
      assert.equal((await store.getContact('a', PHONE))?.optedOut, false);
    });

    test('a signal in the same second as the stored one wins, because it arrived later', async () => {
      await store.setConsent('a', PHONE, { optedOut: true, at: at(5), contactId: null, source: 'event' });
      const result = await store.setConsent('a', PHONE, { optedOut: false, at: at(5), contactId: null, source: 'event' });
      assert.deepEqual(result, { applied: true, changed: true });
    });

    test('is kept per account', async () => {
      await store.setConsent('a', PHONE, { optedOut: true, at: at(1), contactId: null, source: 'event' });
      assert.equal(await store.getContact('b', PHONE), null);
    });
  });

  describe('the window', () => {
    test('keeps the newest inbound time per channel, and ignores an older one', async () => {
      await store.noteInbound('a', PHONE, 'whatsapp', at(10));
      await store.noteInbound('a', PHONE, 'whatsapp', at(5));
      assert.equal(await store.lastInbound('a', PHONE, 'whatsapp'), at(10));
      assert.equal(await store.lastInbound('a', PHONE, 'sms'), null);
    });
  });
});
