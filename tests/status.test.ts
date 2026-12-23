import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ORG, PHONE, PROFILE, makeRig, type Rig } from './helpers.ts';

async function withRig(run: (rig: Rig) => Promise<void>, options: Parameters<typeof makeRig>[0] = {}): Promise<void> {
  const rig = await makeRig({ noMockWebhook: true, ...options });
  try {
    await run(rig);
  } finally {
    await rig.close();
  }
}

const event = (name: string, id: string, at: number, extra: Record<string, unknown> = {}, account = ORG, channel = 'sms') => ({
  field: 'message',
  event: name,
  timestamp: new Date(at).toISOString(),
  payload: { message_id: id, updated_at: new Date(at).toISOString(), account_id: account, template_id: null, outbound_number: PHONE, message_status: name.slice(8).toUpperCase(), channel, body: 'Hi', ...extra },
});

describe('status events', () => {
  test('queued, routed, sent and delivered update the state of the message, whichever order they arrive in', () =>
    withRig(async (rig) => {
      const t = rig.clock.now();
      for (const name of ['message.delivered', 'message.queued', 'message.sent', 'message.routed']) {
        assert.equal((await rig.post(event(name, 'm-order', t + { 'message.queued': 0, 'message.routed': 1000, 'message.sent': 2000, 'message.delivered': 3000 }[name as string]!))).status, 200);
      }
      const state = await rig.adapter.getMessageState('m-order');
      assert.equal(state?.status, 'DELIVERED');
      assert.equal(state?.statusAt, new Date(t + 3000).toISOString());
      assert.deepEqual(state?.history.map((h) => [h.status, h.applied]), [['DELIVERED', true], ['QUEUED', false], ['SENT', false], ['ROUTED', false]]);
      assert.equal(state?.phone, PHONE);
      assert.equal(state?.accountId, ORG);
    }));

  test('in order, every event is applied', () =>
    withRig(async (rig) => {
      const t = rig.clock.now();
      const changes: string[] = [];
      rig.adapter.onMessageStatus((state, change) => changes.push(`${state.status}:${change.status}:${change.applied}`));
      for (const [i, name] of ['message.queued', 'message.routed', 'message.sent', 'message.delivered', 'message.read'].entries()) await rig.post(event(name, 'm-fwd', t + i * 1000));
      assert.deepEqual(changes, ['QUEUED:QUEUED:true', 'ROUTED:ROUTED:true', 'SENT:SENT:true', 'DELIVERED:DELIVERED:true', 'READ:READ:true']);
    }));

  test('a failure carries Sent\u2019s code and sentence, and a late delivered does not undo it', () =>
    withRig(async (rig) => {
      const t = rig.clock.now();
      await rig.post(event('message.sent', 'm-fail', t));
      await rig.post(event('message.failed', 'm-fail', t + 1000, { reason_code: 'WHATSAPP_TEMPLATE_REQUIRED', reason: 'Only a template can be sent outside the window' }, ORG, 'whatsapp'));
      await rig.post(event('message.delivered', 'm-fail', t + 2000));
      const state = await rig.adapter.getMessageState('m-fail');
      assert.equal(state?.status, 'FAILED');
      assert.equal(state?.reasonCode, 'WHATSAPP_TEMPLATE_REQUIRED');
      assert.equal(state?.reason, 'Only a template can be sent outside the window');
      assert.equal(state?.history.at(-1)?.applied, false);
    }));

  test('blocked, filtered, cancelled and scheduled are recorded with their reason', () =>
    withRig(async (rig) => {
      const t = rig.clock.now();
      await rig.post(event('message.blocked', 'm-b', t, { reason_code: 'BUSINESS_003', reason: 'Insufficient balance' }));
      await rig.post(event('message.cancelled', 'm-c', t));
      await rig.post(event('message.scheduled', 'm-s', t, { scheduled_at: new Date(t + 3600_000).toISOString() }));
      assert.deepEqual(
        await Promise.all(['m-b', 'm-c', 'm-s'].map(async (id) => (await rig.adapter.getMessageState(id))?.status)),
        ['BLOCKED', 'CANCELLED', 'SCHEDULED'],
      );
      assert.equal((await rig.adapter.getMessageState('m-b'))?.reasonCode, 'BUSINESS_003');
    }));

  test('the same transition delivered twice changes nothing and is one claim', () =>
    withRig(async (rig) => {
      const t = rig.clock.now();
      const changes: string[] = [];
      rig.adapter.onMessageStatus((_s, change) => changes.push(change.status));
      await rig.post(event('message.delivered', 'm-twice', t), { id: 'a' });
      await rig.post(event('message.delivered', 'm-twice', t), { id: 'b' });
      assert.deepEqual(changes, ['DELIVERED']);
    }));

  test('a status event for the sender profile is ignored by an adapter that does not accept profiles', () =>
    withRig(async (rig) => {
      await rig.post(event('message.delivered', 'm-profile', rig.clock.now(), {}, PROFILE, 'whatsapp'));
      assert.equal(await rig.adapter.getMessageState('m-profile'), null);
    }));

  test('the status of a profile\u2019s message is kept when profiles are accepted, and its thread carries the profile', () =>
    withRig(
      async (rig) => {
        await rig.post(event('message.delivered', 'm-profile2', rig.clock.now(), {}, PROFILE, 'whatsapp'));
        const state = await rig.adapter.getMessageState('m-profile2');
        assert.equal(state?.accountId, PROFILE);
        assert.equal(state?.threadId, `sent:whatsapp:12125550142:${PROFILE}`);
      },
      { adapter: { acceptProfileEvents: true } },
    ));

  test('a message that is still on the pseudo channel has no thread yet', () =>
    withRig(async (rig) => {
      await rig.post(event('message.queued', 'm-auto', rig.clock.now(), {}, ORG, 'sent'));
      assert.equal((await rig.adapter.getMessageState('m-auto'))?.threadId, null);
      await rig.post(event('message.routed', 'm-auto', rig.clock.now() + 1000, {}, ORG, 'sms'));
      const state = await rig.adapter.getMessageState('m-auto');
      assert.equal(state?.threadId, 'sent:sms:12125550142');
      assert.equal(state?.channel, 'sms');
    }));

  test('a listener that throws does not stop the others or fail the webhook', () =>
    withRig(async (rig) => {
      const heard: string[] = [];
      rig.adapter.onMessageStatus(() => {
        throw new Error('listener bug');
      });
      rig.adapter.onMessageStatus((_s, change) => heard.push(change.status));
      assert.equal((await rig.post(event('message.sent', 'm-listener', rig.clock.now()))).status, 200);
      assert.deepEqual(heard, ['SENT']);
    }));

  test('a listener can be removed', () =>
    withRig(async (rig) => {
      const heard: string[] = [];
      const stop = rig.adapter.onMessageStatus((_s, change) => heard.push(change.status));
      await rig.post(event('message.sent', 'm-1', rig.clock.now()));
      stop();
      await rig.post(event('message.sent', 'm-2', rig.clock.now()));
      assert.equal(heard.length, 1);
    }));
});
