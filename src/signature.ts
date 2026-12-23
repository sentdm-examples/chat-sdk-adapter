import { createHmac, timingSafeEqual } from 'node:crypto';

// Sent signs webhooks as Standard Webhooks does: HMAC-SHA256 over `{id}.{timestamp}.{raw body}` with the base64 decoded secret (without
// its whsec_ prefix), sent as `v1,{base64}`. A version 2 webhook carries the headers webhook-id, webhook-timestamp and webhook-signature.
// A version 1 webhook carries x-webhook-id, x-webhook-timestamp and x-webhook-signature.

export const DEFAULT_TOLERANCE_SECONDS = 300;
const MAX_CANDIDATES = 10;
const PREFIX = /^whsec_/;

export interface WebhookHeaders {
  version: 1 | 2;
  // The value the signature covers.
  signedId: string;
  timestamp: string;
  signature: string;
}

export type VerifyFailure = 'no_secret' | 'missing_headers' | 'bad_timestamp' | 'stale' | 'mismatch';
export type VerifyResult = { ok: true; headers: WebhookHeaders } | { ok: false; reason: VerifyFailure };

const read = (headers: Headers, name: string): string => headers.get(name)?.trim() ?? '';

// The signature headers of a request. Version 2 is read first, then version 1. Null when neither set is complete.
export function readWebhookHeaders(headers: Headers): WebhookHeaders | null {
  const v2 = { signedId: read(headers, 'webhook-id'), timestamp: read(headers, 'webhook-timestamp'), signature: read(headers, 'webhook-signature') };
  if (v2.signedId && v2.timestamp && v2.signature) return { version: 2, ...v2 };
  const v1 = { signedId: read(headers, 'x-webhook-id'), timestamp: read(headers, 'x-webhook-timestamp'), signature: read(headers, 'x-webhook-signature') };
  if (v1.signedId && v1.timestamp && v1.signature) return { version: 1, ...v1 };
  return null;
}

const keyOf = (secret: string): Buffer => Buffer.from(secret.trim().replace(PREFIX, ''), 'base64');

export function signPayload(rawBody: Uint8Array | string, signedId: string, timestamp: string, secret: string): string {
  const body = typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : rawBody;
  return `v1,${createHmac('sha256', keyOf(secret)).update(`${signedId}.${timestamp}.`).update(body).digest('base64')}`;
}

// Checks the headers, the replay window and the signature over the bytes that arrived. Several secrets may be given so that a secret can
// be rotated without refusing deliveries: the request is valid when one of them matches one of the space separated signatures. Every
// secret and every candidate is compared, so the time taken does not say which one matched.
export function verifyWebhook(rawBody: Uint8Array, headers: Headers, secrets: readonly string[], options: { nowSeconds?: number; toleranceSeconds?: number } = {}): VerifyResult {
  const list = secrets.map((secret) => secret.trim()).filter((secret) => secret !== '');
  if (list.length === 0) return { ok: false, reason: 'no_secret' };
  const found = readWebhookHeaders(headers);
  if (!found) return { ok: false, reason: 'missing_headers' };
  if (!/^\d{1,12}$/.test(found.timestamp)) return { ok: false, reason: 'bad_timestamp' };
  const now = options.nowSeconds ?? Date.now() / 1000;
  if (Math.abs(now - Number(found.timestamp)) > (options.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS)) return { ok: false, reason: 'stale' };
  const candidates = found.signature.split(/\s+/).slice(0, MAX_CANDIDATES);
  let matched = false;
  for (const secret of list) {
    const expected = Buffer.from(signPayload(rawBody, found.signedId, found.timestamp, secret));
    for (const candidate of candidates) {
      const received = Buffer.from(candidate);
      if (received.length === expected.length && timingSafeEqual(received, expected)) matched = true;
    }
  }
  return matched ? { ok: true, headers: found } : { ok: false, reason: 'mismatch' };
}
