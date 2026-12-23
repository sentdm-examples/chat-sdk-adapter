import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PHONE, makeRig } from './helpers.ts';

test('a text reaches the bot and the reply is sent and delivered', async () => {
  const rig = await makeRig();
  try {
    rig.onMessage.current = async (thread, message) => {
      await thread.post(`You said: ${message.text}`);
    };
    await rig.mock.inbound({ from: PHONE, text: 'Hello from my phone' });
    await rig.idle();
    assert.equal(rig.seen.length, 1);
    assert.equal(rig.seen[0]?.text, 'Hello from my phone');
    await rig.mock.settle();
    const sent = rig.mock.state.messages.filter((m) => m.direction === 'OUTBOUND');
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.message_body.content, 'You said: Hello from my phone');
    await rig.idle();
    const state = await rig.adapter.getMessageState(sent[0]?.id ?? '');
    assert.equal(state?.status, 'DELIVERED');
  } finally {
    await rig.close();
  }
});
