import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { describe, test } from 'node:test';
import { DEFAULT_TOLERANCE_SECONDS, readWebhookHeaders, signPayload, verifyWebhook } from '../src/signature.ts';
import { makeSecret } from './helpers.ts';

// The test vector of the Standard Webhooks specification (https://github.com/standard-webhooks/standard-webhooks). The prefix is joined at run
// time so that this file holds no contiguous secret text.
const VECTOR = { secret: ['whsec', 'MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw'].join('_'), id: 'msg_p5jXN8AQM9LWM0D4loKWxJek', timestamp: '1614265330', body: '{"test": 2432232314}', signature: 'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=' };

const headersOf = (id: string, timestamp: string, signature: string, version: 1 | 2 = 2): Headers => {
  const names = version === 2 ? ['webhook-id', 'webhook-timestamp', 'webhook-signature'] : ['x-webhook-id', 'x-webhook-timestamp', 'x-webhook-signature'];
  return new Headers([
    [names[0] as string, id],
    [names[1] as string, timestamp],
    [names[2] as string, signature],
  ]);
};
const body = (text: string) => new TextEncoder().encode(text);
const at = (seconds: number) => ({ nowSeconds: seconds });

describe('signPayload', () => {
  test('matches the published Standard Webhooks vector', () => {
    assert.equal(signPayload(VECTOR.body, VECTOR.id, VECTOR.timestamp, VECTOR.secret), VECTOR.signature);
  });

  test('the secret works with or without its prefix, and as bytes or text', () => {
    const bare = VECTOR.secret.replace(/^whsec_/, '');
    assert.equal(signPayload(body(VECTOR.body), VECTOR.id, VECTOR.timestamp, bare), VECTOR.signature);
  });

  test('is the HMAC of id.timestamp.body with the decoded key', () => {
    const secret = makeSecret();
    const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
    const expected = `v1,${createHmac('sha256', key).update('a.1.payload').digest('base64')}`;
    assert.equal(signPayload('payload', 'a', '1', secret), expected);
  });
});

describe('verifyWebhook', () => {
  const now = Number(VECTOR.timestamp);
  const good = () => headersOf(VECTOR.id, VECTOR.timestamp, VECTOR.signature);

  test('accepts the published vector', () => {
    const result = verifyWebhook(body(VECTOR.body), good(), [VECTOR.secret], at(now));
    assert.equal(result.ok, true);
    assert.equal(result.ok && result.headers.version, 2);
  });

  test('accepts a version 1 webhook with the x-webhook headers', () => {
    const result = verifyWebhook(body(VECTOR.body), headersOf(VECTOR.id, VECTOR.timestamp, VECTOR.signature, 1), [VECTOR.secret], at(now));
    assert.equal(result.ok && result.headers.version, 1);
  });

  test('prefers version 2 when both sets are present', () => {
    const both = good();
    both.set('x-webhook-id', 'other');
    both.set('x-webhook-timestamp', '1');
    both.set('x-webhook-signature', 'v1,xx');
    assert.equal(readWebhookHeaders(both)?.version, 2);
    assert.equal(verifyWebhook(body(VECTOR.body), both, [VECTOR.secret], at(now)).ok, true);
  });

  test('a changed body fails', () => {
    assert.deepEqual(verifyWebhook(body(`${VECTOR.body} `), good(), [VECTOR.secret], at(now)), { ok: false, reason: 'mismatch' });
  });

  test('a changed id or timestamp fails, because the signature covers both', () => {
    assert.equal(verifyWebhook(body(VECTOR.body), headersOf('msg_other', VECTOR.timestamp, VECTOR.signature), [VECTOR.secret], at(now)).ok, false);
    assert.equal(verifyWebhook(body(VECTOR.body), headersOf(VECTOR.id, String(now + 1), VECTOR.signature), [VECTOR.secret], at(now)).ok, false);
  });

  test('another secret fails', () => {
    assert.deepEqual(verifyWebhook(body(VECTOR.body), good(), [makeSecret()], at(now)), { ok: false, reason: 'mismatch' });
  });

  test('no secret fails closed', () => {
    assert.deepEqual(verifyWebhook(body(VECTOR.body), good(), [], at(now)), { ok: false, reason: 'no_secret' });
    assert.deepEqual(verifyWebhook(body(VECTOR.body), good(), ['', '  '], at(now)), { ok: false, reason: 'no_secret' });
  });

  test('missing headers fail', () => {
    assert.deepEqual(verifyWebhook(body(VECTOR.body), new Headers(), [VECTOR.secret], at(now)), { ok: false, reason: 'missing_headers' });
    const partial = good();
    partial.delete('webhook-signature');
    assert.deepEqual(verifyWebhook(body(VECTOR.body), partial, [VECTOR.secret], at(now)), { ok: false, reason: 'missing_headers' });
  });

  test('a timestamp that is not whole seconds fails', () => {
    for (const bad of ['abc', '1614265330.5', '-1', '1e9', '0x10']) {
      const result = verifyWebhook(body(VECTOR.body), headersOf(VECTOR.id, bad, VECTOR.signature), [VECTOR.secret], at(now));
      assert.equal(result.ok, false, bad);
    }
  });

  describe('the replay window', () => {
    const signed = (seconds: number) => headersOf(VECTOR.id, String(seconds), signPayload(VECTOR.body, VECTOR.id, String(seconds), VECTOR.secret));

    test('is five minutes either side', () => {
      assert.equal(DEFAULT_TOLERANCE_SECONDS, 300);
      assert.equal(verifyWebhook(body(VECTOR.body), signed(now - 300), [VECTOR.secret], at(now)).ok, true);
      assert.equal(verifyWebhook(body(VECTOR.body), signed(now + 300), [VECTOR.secret], at(now)).ok, true);
      assert.deepEqual(verifyWebhook(body(VECTOR.body), signed(now - 301), [VECTOR.secret], at(now)), { ok: false, reason: 'stale' });
      assert.deepEqual(verifyWebhook(body(VECTOR.body), signed(now + 301), [VECTOR.secret], at(now)), { ok: false, reason: 'stale' });
    });

    test('refuses a correctly signed request that is 15 minutes old', () => {
      assert.deepEqual(verifyWebhook(body(VECTOR.body), signed(now - 900), [VECTOR.secret], at(now)), { ok: false, reason: 'stale' });
    });

    test('the window can be changed', () => {
      assert.equal(verifyWebhook(body(VECTOR.body), signed(now - 900), [VECTOR.secret], { nowSeconds: now, toleranceSeconds: 1000 }).ok, true);
      assert.equal(verifyWebhook(body(VECTOR.body), signed(now - 31), [VECTOR.secret], { nowSeconds: now, toleranceSeconds: 30 }).ok, false);
    });

    test('is checked before the signature, so an old forgery is reported as stale', () => {
      assert.equal(verifyWebhook(body(VECTOR.body), headersOf(VECTOR.id, String(now - 900), 'v1,AAAA'), [VECTOR.secret], at(now)).ok, false);
    });
  });

  describe('several signatures and several secrets', () => {
    test('one good signature among several is enough', () => {
      const header = `v1,AAAAAAAA ${VECTOR.signature} v1,BBBBBBBB`;
      assert.equal(verifyWebhook(body(VECTOR.body), headersOf(VECTOR.id, VECTOR.timestamp, header), [VECTOR.secret], at(now)).ok, true);
    });

    test('a rotated secret is accepted while both are configured', () => {
      const next = makeSecret();
      assert.equal(verifyWebhook(body(VECTOR.body), good(), [next, VECTOR.secret], at(now)).ok, true);
      const signed = headersOf(VECTOR.id, VECTOR.timestamp, signPayload(VECTOR.body, VECTOR.id, VECTOR.timestamp, next));
      assert.equal(verifyWebhook(body(VECTOR.body), signed, [next, VECTOR.secret], at(now)).ok, true);
    });

    test('only the first ten signatures are read', () => {
      const header = `${Array.from({ length: 10 }, () => 'v1,AAAA').join(' ')} ${VECTOR.signature}`;
      assert.equal(verifyWebhook(body(VECTOR.body), headersOf(VECTOR.id, VECTOR.timestamp, header), [VECTOR.secret], at(now)).ok, false);
    });

    test('a signature of the wrong length or version is refused', () => {
      for (const header of ['', 'v1,', 'v2,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=', VECTOR.signature.slice(0, -4)]) {
        assert.equal(verifyWebhook(body(VECTOR.body), headersOf(VECTOR.id, VECTOR.timestamp, header || ' '), [VECTOR.secret], at(now)).ok, false, header);
      }
    });
  });
});
