import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ValidationError } from '@chat-adapter/shared';
import { createSentAdapter, decodeThreadId, encodeThreadId, type SentThreadId } from '../src/index.ts';
import { PROFILE, quietLogger } from './helpers.ts';

describe('thread ids', () => {
  // The encoded strings are pinned here, apart from the encoder, so a change of the format fails a test.
  const pinned: [SentThreadId, string, string][] = [
    [{ channel: 'sms', phone: '+12125550142' }, 'sent:sms:12125550142', 'sent:sms:12125550142'],
    [{ channel: 'whatsapp', phone: '+12125550142' }, 'sent:whatsapp:12125550142', 'sent:whatsapp:12125550142'],
    [{ channel: 'rcs', phone: '+442079460958' }, 'sent:rcs:442079460958', 'sent:rcs:442079460958'],
    [{ channel: 'whatsapp', phone: '+12125550142', profileId: PROFILE }, `sent:whatsapp:12125550142:${PROFILE}`, `sent:whatsapp:12125550142:${PROFILE}`],
  ];
  for (const [data, encoded, channelId] of pinned) {
    test(`${encoded} round trips`, () => {
      assert.equal(encodeThreadId(data), encoded);
      assert.deepEqual(decodeThreadId(encoded), data);
      const adapter = createSentAdapter({ apiKey: 'k', logger: quietLogger() });
      assert.equal(adapter.channelIdFromThreadId(encoded), channelId);
      assert.equal(adapter.isDM(encoded), true);
    });
  }

  test('a profile id is stored in lower case', () => {
    assert.equal(encodeThreadId({ channel: 'sms', phone: '+12125550142', profileId: PROFILE.toUpperCase() }), `sent:sms:12125550142:${PROFILE}`);
  });

  test('one number on two channels is two threads', () => {
    assert.notEqual(encodeThreadId({ channel: 'sms', phone: '+12125550142' }), encodeThreadId({ channel: 'whatsapp', phone: '+12125550142' }));
  });

  const malformed = [
    '',
    'sent',
    'sent:sms',
    'sent:sms:',
    'sent:sms:abc',
    'sent:sms:+12125550142',
    'sent:sms:0125550142',
    'sent:fax:12125550142',
    'sent:SMS:12125550142',
    'sent:sms:12125550142:not-a-uuid',
    `sent:sms:12125550142:${PROFILE}:extra`,
    'other:C123ABC:1234567890.123456',
    'other:%2B12125550100:%2B12125550142',
  ];
  for (const id of malformed) {
    test(`refuses ${JSON.stringify(id)}`, () => {
      assert.throws(() => decodeThreadId(id), ValidationError);
    });
  }

  test('refuses to encode a bad number, channel or profile', () => {
    assert.throws(() => encodeThreadId({ channel: 'sms', phone: 'abc' }), ValidationError);
    assert.throws(() => encodeThreadId({ channel: 'fax' as never, phone: '+12125550142' }), ValidationError);
    assert.throws(() => encodeThreadId({ channel: 'sms', phone: '+12125550142', profileId: 'nope' }), ValidationError);
  });

  test('channelIdFromThreadId rejects an id of another platform', () => {
    const adapter = createSentAdapter({ apiKey: 'k', logger: quietLogger() });
    assert.throws(() => adapter.channelIdFromThreadId('other:C1:2'), ValidationError);
  });
});

describe('threadIdFor and openDM', () => {
  const adapter = createSentAdapter({ apiKey: 'k', defaultCountry: 'US', logger: quietLogger() });

  test('normalizes the number and defaults to SMS', () => {
    assert.equal(adapter.threadIdFor('(212) 555-0142'), 'sent:sms:12125550142');
  });

  test('takes a channel and a profile', () => {
    assert.equal(adapter.threadIdFor('+12125550142', 'whatsapp', PROFILE), `sent:whatsapp:12125550142:${PROFILE}`);
  });

  test('leaves out the profile of the adapter itself', () => {
    const own = createSentAdapter({ apiKey: 'k', profileId: PROFILE, logger: quietLogger() });
    assert.equal(own.threadIdFor('+12125550142', 'whatsapp', PROFILE), 'sent:whatsapp:12125550142');
  });

  test('openDM reads a channel prefix', async () => {
    assert.equal(await adapter.openDM('whatsapp:+12125550142'), 'sent:whatsapp:12125550142');
    assert.equal(await adapter.openDM('SMS:+12125550142'), 'sent:sms:12125550142');
    assert.equal(await adapter.openDM('+12125550142'), 'sent:sms:12125550142');
  });

  test('openDM uses the default channel of the adapter', async () => {
    const whatsapp = createSentAdapter({ apiKey: 'k', defaultChannel: 'whatsapp', logger: quietLogger() });
    assert.equal(await whatsapp.openDM('+12125550142'), 'sent:whatsapp:12125550142');
  });

  test('a bad number is a validation error', () => {
    assert.throws(() => adapter.threadIdFor('not a number'), ValidationError);
  });
});
