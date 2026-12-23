import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { dedupeKey, parseEvent, STATUS_EVENTS } from '../src/events.ts';
import { ORG, PHONE } from './helpers.ts';

const AT = new Date('2026-12-23T10:00:00Z');
const raw = (text = '{}') => new TextEncoder().encode(text);

const received = (overrides: Record<string, unknown> = {}) => ({
  field: 'message',
  event: 'message.received',
  timestamp: '2026-12-23T10:00:01Z',
  payload: { message_id: 'm1', updated_at: '2026-12-23T10:00:00Z', account_id: ORG, inbound_number: PHONE, outbound_number: '+12125550100', text: 'Hello', channel: 'sms', received_at: '2026-12-23T09:59:59Z', ...overrides },
});

const status = (event: string, overrides: Record<string, unknown> = {}) => ({
  field: 'message',
  event,
  timestamp: '2026-12-23T10:00:05Z',
  payload: { message_id: 'm2', updated_at: '2026-12-23T10:00:04Z', account_id: ORG, outbound_number: PHONE, message_status: event.slice(8).toUpperCase(), channel: 'sms', body: 'Hi', ...overrides },
});

describe('parseEvent: message.received', () => {
  test('reads the contact, the text, the channel and the time the provider received it', () => {
    const event = parseEvent(received(), AT);
    assert.equal(event.kind, 'inbound');
    if (event.kind !== 'inbound') return;
    assert.equal(event.messageId, 'm1');
    assert.equal(event.phone, PHONE);
    assert.equal(event.to, '+12125550100');
    assert.equal(event.text, 'Hello');
    assert.equal(event.channel, 'sms');
    assert.equal(event.accountId, ORG);
    assert.equal(event.receivedAt.toISOString(), '2026-12-23T09:59:59.000Z');
  });

  test('inbound_number is the contact and outbound_number is the account number, not the other way round', () => {
    const event = parseEvent(received({ inbound_number: '+12125550143', outbound_number: '+12125550100' }), AT);
    assert.equal(event.kind === 'inbound' && event.phone, '+12125550143');
  });

  test('an MMS belongs to the SMS thread, and a null text is an empty text', () => {
    const event = parseEvent(received({ channel: 'MMS', text: null, media: [{ url: 'https://example.com/a.jpg', mime_type: 'image/jpeg' }, { nope: 1 }] }), AT);
    assert.equal(event.kind === 'inbound' && event.channel, 'sms');
    assert.equal(event.kind === 'inbound' && event.text, '');
    assert.deepEqual(event.kind === 'inbound' && event.media, [{ url: 'https://example.com/a.jpg', mimeType: 'image/jpeg' }]);
  });

  test('WhatsApp and RCS keep their own channel', () => {
    assert.equal(parseEvent(received({ channel: 'whatsapp' }), AT).kind === 'inbound' && (parseEvent(received({ channel: 'whatsapp' }), AT) as { channel: string }).channel, 'whatsapp');
    const rcs = parseEvent(received({ channel: 'rcs' }), AT);
    assert.equal(rcs.kind === 'inbound' && rcs.channel, 'rcs');
  });

  test('account ids are compared in lower case', () => {
    const event = parseEvent(received({ account_id: ORG.toUpperCase() }), AT);
    assert.equal(event.kind === 'inbound' && event.accountId, ORG);
  });

  test('falls back to the time of the envelope, then to the time of arrival', () => {
    const noReceived = parseEvent(received({ received_at: undefined, updated_at: undefined }), AT);
    assert.equal(noReceived.kind === 'inbound' && noReceived.receivedAt.toISOString(), '2026-12-23T10:00:01.000Z');
    const none = parseEvent({ ...received({ received_at: undefined, updated_at: undefined }), timestamp: 'garbage' }, AT);
    assert.equal(none.kind === 'inbound' && none.receivedAt.toISOString(), AT.toISOString());
  });

  const ignored: [string, unknown][] = [
    ['not an object', 'text'],
    ['an array', []],
    ['no field or event', {}],
    ['no message id', received({ message_id: undefined })],
    ['a sender that is not E.164', received({ inbound_number: 'call me' })],
    ['an unknown channel', received({ channel: 'pager' })],
    ['the pseudo channel', received({ channel: 'sent' })],
  ];
  for (const [name, body] of ignored) test(`ignores ${name}`, () => assert.equal(parseEvent(body, AT).kind, 'ignored'));
});

describe('parseEvent: status events', () => {
  for (const [event, expected] of Object.entries(STATUS_EVENTS)) {
    test(`${event} is ${expected}`, () => {
      const parsed = parseEvent(status(event), AT);
      assert.equal(parsed.kind, 'status');
      assert.equal(parsed.kind === 'status' && parsed.status, expected);
    });
  }

  test('the recipient is outbound_number, and the reason is read when there is one', () => {
    const parsed = parseEvent(status('message.failed', { reason_code: 'WHATSAPP_TEMPLATE_REQUIRED', reason: 'Free-form WhatsApp messages need an open window' }), AT);
    assert.equal(parsed.kind === 'status' && parsed.phone, PHONE);
    assert.equal(parsed.kind === 'status' && parsed.reasonCode, 'WHATSAPP_TEMPLATE_REQUIRED');
    assert.equal(parsed.kind === 'status' && parsed.reason, 'Free-form WhatsApp messages need an open window');
    assert.equal(parsed.kind === 'status' && parsed.at.toISOString(), '2026-12-23T10:00:04.000Z');
  });

  test('a channel that is still the pseudo channel is kept as reported', () => {
    const parsed = parseEvent(status('message.queued', { channel: 'sent' }), AT);
    assert.equal(parsed.kind === 'status' && parsed.channel, 'sent');
  });

  test('events the adapter does not use are ignored, with a reason', () => {
    for (const body of [status('message.charged'), { field: 'templates', event: 'templates.approved', payload: {} }, { field: 'call', event: 'call.completed', payload: {} }]) {
      const parsed = parseEvent(body, AT);
      assert.equal(parsed.kind, 'ignored');
    }
  });
});

describe('parseEvent: contact events', () => {
  const contact = (event: string, overrides: Record<string, unknown> = {}) => ({
    field: 'contact',
    event,
    timestamp: '2026-12-23T10:00:00Z',
    payload: { account_id: ORG, contact_id: 'c1', from: PHONE, to: '+12125550100', opt_out: event === 'contact.opt_out', source: 'INBOUND_KEYWORD', channel: 'sms', text: 'STOP', message_id: 'm1', template_id: null, ...overrides },
  });

  test('contact.opt_out and contact.opt_in change consent, for the number in `from`', () => {
    const out = parseEvent(contact('contact.opt_out'), AT);
    assert.equal(out.kind === 'consent' && out.optedOut, true);
    assert.equal(out.kind === 'consent' && out.phone, PHONE);
    assert.equal(out.kind === 'consent' && out.contactId, 'c1');
    const back = parseEvent(contact('contact.opt_in'), AT);
    assert.equal(back.kind === 'consent' && back.optedOut, false);
  });

  test('`to` is the number of the account, never the contact', () => {
    const out = parseEvent(contact('contact.opt_out', { to: '+12125550100' }), AT);
    assert.equal(out.kind === 'consent' && out.phone, PHONE);
  });

  test('the opt_out field wins over the event name when they disagree', () => {
    const out = parseEvent(contact('contact.opt_out', { opt_out: false }), AT);
    assert.equal(out.kind === 'consent' && out.optedOut, false);
  });

  test('help and custom keywords do not change consent, and a signal without a number is ignored', () => {
    assert.equal(parseEvent(contact('contact.help'), AT).kind, 'ignored');
    assert.equal(parseEvent(contact('contact.custom_keyword'), AT).kind, 'ignored');
    assert.equal(parseEvent(contact('contact.opt_out', { from: null }), AT).kind, 'ignored');
  });

  test('a signal from the network has no message id and no text', () => {
    const out = parseEvent(contact('contact.opt_out', { source: 'PROVIDER_SIGNAL', message_id: null, text: null }), AT);
    assert.equal(out.kind === 'consent' && out.messageId, null);
    assert.equal(out.kind === 'consent' && out.source, 'PROVIDER_SIGNAL');
  });
});

describe('dedupeKey', () => {
  const key = (body: unknown, bytes = raw()) => dedupeKey(parseEvent(body, AT), bytes);

  test('an inbound message is one key, whatever the retry looks like', () => {
    assert.equal(key(received()), 'in:m1');
    assert.equal(key(received({ text: 'edited in transit' })), 'in:m1');
  });

  test('a status event is one transition of one message', () => {
    assert.notEqual(key(status('message.sent')), key(status('message.delivered')));
    assert.equal(key(status('message.sent')), key(status('message.sent', { updated_at: '2026-12-23T11:00:00Z' })));
    assert.notEqual(key(status('message.sent')), key(status('message.sent', { message_id: 'other' })));
  });

  test('a scheduled message that is held again for quiet hours is a new event', () => {
    assert.notEqual(key(status('message.scheduled')), key(status('message.scheduled', { updated_at: '2026-12-24T09:00:00Z' })));
  });

  test('a consent signal is one signal of one contact at one time', () => {
    const a = { field: 'contact', event: 'contact.opt_out', timestamp: '2026-12-23T10:00:00Z', payload: { contact_id: 'c1', from: PHONE, message_id: 'm1' } };
    assert.equal(key(a), key({ ...a }));
    assert.notEqual(key(a), key({ ...a, timestamp: '2026-12-23T10:00:07Z' }));
    assert.notEqual(key(a), key({ ...a, event: 'contact.opt_in' }));
  });

  test('anything else is the hash of the signed bytes', () => {
    const one = dedupeKey({ kind: 'ignored', envelope: null, reason: 'x' }, raw('{"a":1}'));
    const two = dedupeKey({ kind: 'ignored', envelope: null, reason: 'x' }, raw('{"a":2}'));
    assert.match(one, /^raw:[0-9a-f]{64}$/);
    assert.notEqual(one, two);
    assert.equal(one, dedupeKey({ kind: 'ignored', envelope: null, reason: 'x' }, raw('{"a":1}')));
  });
});
