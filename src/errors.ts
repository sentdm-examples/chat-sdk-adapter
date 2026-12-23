import {
  AdapterError,
  AdapterRateLimitError,
  AuthenticationError,
  NetworkError,
  PermissionError,
  ResourceNotFoundError,
  ValidationError,
} from '@chat-adapter/shared';
import { APIConnectionError, APIError } from '@sentdm/sentdm';
import { ADAPTER_NAME } from './thread-id.js';

// Sent's reason for an opted out recipient. The sentence is the one of the error catalog (BUSINESS_004).
export const OPT_OUT_CODE = 'BUSINESS_004';
export const OPT_OUT_REASON = 'The contact has opted out of messages. Sent delivers nothing to them on any channel until they send START.';
export const TEMPLATE_REQUIRED_CODE = 'WHATSAPP_TEMPLATE_REQUIRED';
export const TEMPLATE_REQUIRED_REASON = 'Free-form WhatsApp messages can only be sent within 24 hours of the contact\u2019s last WhatsApp message. Send an approved template instead.';

// Thrown instead of a send when the thread's contact has opted out. `code` is Sent's code for it.
export class SentOptedOutError extends AdapterError {
  readonly reason: string;
  readonly optedOutAt: string | null;
  constructor(reason: string = OPT_OUT_REASON, optedOutAt: string | null = null) {
    super(`${OPT_OUT_CODE}: ${reason}`, ADAPTER_NAME, OPT_OUT_CODE);
    this.name = 'SentOptedOutError';
    this.reason = reason;
    this.optedOutAt = optedOutAt;
  }
}

// Thrown instead of a send when a WhatsApp thread has no open 24 hour window. Send a template with `postTemplate`, or set `windowFallback`.
export class SentWindowClosedError extends AdapterError {
  readonly closedAt: string | null;
  constructor(closedAt: string | null) {
    super(`${TEMPLATE_REQUIRED_CODE}: ${TEMPLATE_REQUIRED_REASON}`, ADAPTER_NAME, TEMPLATE_REQUIRED_CODE);
    this.name = 'SentWindowClosedError';
    this.closedAt = closedAt;
  }
}

export interface SentErrorDetails {
  status: number | null;
  // Sent's error code, for example VALIDATION_002 or BUSINESS_002.
  sentCode: string | null;
  requestId: string | null;
}

const details = new WeakMap<Error, SentErrorDetails>();

// The HTTP status, Sent's error code and the request id behind an error thrown by this adapter, when there is one.
export function sentErrorDetails(error: unknown): SentErrorDetails | null {
  return error instanceof Error ? (details.get(error) ?? null) : null;
}

const asRecord = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {});

// Seconds from a Retry-After header: a number of seconds, or an HTTP date.
export function retryAfterSeconds(headers: Headers | undefined, now = Date.now()): number | undefined {
  const value = headers?.get('retry-after')?.trim();
  if (!value) return undefined;
  if (/^\d+$/.test(value)) return Number(value) > 0 ? Number(value) : undefined;
  const at = Date.parse(value);
  const seconds = Math.ceil((at - now) / 1000);
  return Number.isNaN(at) || seconds <= 0 ? undefined : seconds;
}

// Turns what the Sent SDK throws into the error classes of Chat SDK adapters. The message carries Sent's own code and sentence, and
// `sentErrorDetails(error)` returns the status, the code and the request id.
export function mapSdkError(error: unknown, action: string): Error {
  if (error instanceof AdapterError) return error;
  if (!(error instanceof APIError)) {
    const wrapped = new NetworkError(ADAPTER_NAME, `Could not ${action}: ${error instanceof Error ? error.message : String(error)}`, error instanceof Error ? error : undefined);
    details.set(wrapped, { status: null, sentCode: null, requestId: null });
    return wrapped;
  }
  const body = asRecord(error.error);
  const inner = asRecord(body.error);
  const sentCode = typeof inner.code === 'string' ? inner.code : typeof body.code === 'string' ? body.code : null;
  const sentence = typeof inner.message === 'string' ? inner.message : typeof body.message === 'string' ? body.message : error.message;
  const meta = asRecord(body.meta);
  const requestId = typeof meta.request_id === 'string' ? meta.request_id : (error.headers?.get('x-request-id') ?? null);
  const status = error.status ?? null;
  const said = sentCode ? `${sentCode}: ${sentence}` : sentence;
  let mapped: Error;
  if (error instanceof APIConnectionError || status === undefined || status === null) {
    mapped = new NetworkError(ADAPTER_NAME, `Could not ${action}, Sent did not answer: ${error.message}`, error);
  } else if (status === 429) {
    mapped = new AdapterRateLimitError(ADAPTER_NAME, retryAfterSeconds(error.headers));
  } else if (status === 401) {
    mapped = new AuthenticationError(ADAPTER_NAME, `Sent refused the API key (${said})`);
  } else if (status === 403) {
    mapped = new PermissionError(ADAPTER_NAME, action, said);
  } else if (status === 404) {
    mapped = new ResourceNotFoundError(ADAPTER_NAME, 'resource', undefined);
    mapped.message = `Sent could not find it: ${said}`;
  } else if (status === 409) {
    mapped = new AdapterError(`Sent refused the request as a conflict: ${said}`, ADAPTER_NAME, sentCode ?? 'CONFLICT');
  } else if (status >= 400 && status < 500) {
    mapped = new ValidationError(ADAPTER_NAME, `Sent rejected the request: ${said}`);
  } else {
    mapped = new NetworkError(ADAPTER_NAME, `Could not ${action}, Sent answered ${status}: ${said}`, error);
  }
  details.set(mapped, { status, sentCode, requestId });
  return mapped;
}
