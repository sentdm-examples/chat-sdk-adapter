import { ValidationError } from '@chat-adapter/shared';
import type { Logger } from 'chat';
import type { KeywordOptions } from './keywords.js';
import type { CountryCode } from './phone.js';
import type { SentApi } from './sent-client.js';
import { ADAPTER_NAME } from './thread-id.js';
import type { SentChannel, WindowFallback } from './types.js';

export interface SentAdapterConfig {
  // The Sent API key. Default: SENT_DM_API_KEY.
  apiKey?: string;
  // The signing secret of the webhook, or several while one is rotated. Default: SENT_DM_WEBHOOK_SECRET, comma separated.
  webhookSecret?: string | readonly string[];
  // Send as this sender profile (the x-profile-id header). The events of the profile are the adapter's own. Default: SENT_PROFILE_ID.
  profileId?: string;
  // The account whose events are the adapter's own. Default: the profile id, else the account behind the key, read with GET /v3/me.
  // Default: SENT_ACCOUNT_ID.
  accountId?: string;
  // An inheritable webhook of the organization also delivers the events of its sender profiles. true accepts every profile, a list accepts
  // those profiles. Replies to a profile's contact go out as that profile. Default: false, so only the adapter's own account is heard.
  acceptProfileEvents?: boolean | readonly string[];
  // Default: SENT_BASE_URL, else https://api.sent.dm.
  baseUrl?: string;
  // true: Sent validates every send and delivers nothing. Default: SENT_SANDBOX.
  sandbox?: boolean;
  // The bot's name in Chat SDK. Default: sent-bot.
  userName?: string;
  // The channel of a thread opened with `openDM` for a bare number. Default: sms.
  defaultChannel?: Exclude<SentChannel, 'rcs'>;
  // Where a number without + is dialled from, for example US. Without it a number must start with + or 00.
  defaultCountry?: CountryCode;
  // The most UTF-16 code units of one message. A longer reply is split. Default: 1600 on SMS and RCS, 4096 on WhatsApp.
  smsMaxLength?: number;
  whatsappMaxLength?: number;
  // What to send when a WhatsApp reply meets a closed 24 hour window. Without it `postMessage` throws SentWindowClosedError.
  windowFallback?: WindowFallback;
  // With Chat SDK's `queue` strategy, how long (in ms) a webhook waits for a text that was parked in the queue of its thread when no handler was left to
  // take it, and answers it. Default 20000. 0 switches the check off.
  queueRecoveryMs?: number;
  // Where a template is looked up when the adapter sends as a sender profile. 'profile' (default): in the profile only, because a profile sees only its
  // own templates, and a template that is not there is a SentTemplateNotFoundError. 'organization': the send is made again as the organization when the
  // profile does not have the template. Default: SENT_TEMPLATE_SCOPE.
  templateScope?: 'profile' | 'organization';
  // Refuse to send to a contact who opted out. Default: true. false leaves the decision to Sent, which filters the message.
  refuseWhenOptedOut?: boolean;
  // Pass STOP, START and HELP texts to the handlers of the bot. Default: false, because Sent's consent engine answers them.
  forwardKeywords?: boolean;
  // Keywords set in the Sent dashboard, besides the defaults.
  keywords?: KeywordOptions;
  // How far a webhook timestamp may be from the clock. Default 300 seconds.
  replayToleranceSeconds?: number;
  // How long an event id is remembered. Default 7 days, longer than Sent keeps retrying.
  dedupeTtlMs?: number;
  // Attempts after the first for a send that met a 429, a 5xx or a connection error. Default 3.
  maxRetries?: number;
  // The longest wait between attempts. Default 30000.
  maxBackoffMs?: number;
  // Message history: messages per request and requests per read. Defaults 100 and 5.
  historyPageSize?: number;
  historyMaxPages?: number;
  logger?: Logger;
  fetch?: typeof fetch;
  // A replacement for the Sent API, for tests.
  api?: SentApi;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface ResolvedConfig extends Omit<SentAdapterConfig, 'webhookSecret' | 'acceptProfileEvents' | 'templateScope'> {
  templateScope: 'profile' | 'organization';
  webhookSecrets: string[];
  acceptProfiles: boolean | ReadonlySet<string>;
  userName: string;
}

const list = (value: string | readonly string[] | undefined): string[] =>
  (typeof value === 'string' ? value.split(',') : [...(value ?? [])]).map((item) => item.trim()).filter((item) => item !== '');

const bool = (value: string | undefined): boolean => ['1', 'true', 'yes'].includes((value ?? '').trim().toLowerCase());

// The settings with the environment filled in, and the checks that stop a bad setup when the adapter is made and not at the first message.
export function resolveConfig(config: SentAdapterConfig = {}, env: Record<string, string | undefined> = process.env): ResolvedConfig {
  const apiKey = config.apiKey ?? env.SENT_DM_API_KEY;
  if (!config.api && !apiKey) throw new ValidationError(ADAPTER_NAME, 'The Sent API key is required. Pass apiKey or set SENT_DM_API_KEY.');
  const profileId = (config.profileId ?? env.SENT_PROFILE_ID)?.trim().toLowerCase() || undefined;
  const accountId = (config.accountId ?? env.SENT_ACCOUNT_ID)?.trim().toLowerCase() || undefined;
  const accept = config.acceptProfileEvents;
  for (const [name, value] of [
    ['smsMaxLength', config.smsMaxLength],
    ['whatsappMaxLength', config.whatsappMaxLength],
    ['historyPageSize', config.historyPageSize],
    ['historyMaxPages', config.historyMaxPages],
  ] as const) {
    if (value !== undefined && (!Number.isInteger(value) || value < 2)) throw new ValidationError(ADAPTER_NAME, `${name} must be an integer of at least 2`);
  }
  if (config.historyPageSize !== undefined && config.historyPageSize > 100) throw new ValidationError(ADAPTER_NAME, 'historyPageSize is at most 100, the page size Sent allows');
  const templateScope = config.templateScope ?? env.SENT_TEMPLATE_SCOPE?.trim().toLowerCase() ?? 'profile';
  if (templateScope !== 'profile' && templateScope !== 'organization') throw new ValidationError(ADAPTER_NAME, "templateScope is 'profile' or 'organization'");
  return {
    ...config,
    templateScope,
    ...(apiKey !== undefined && { apiKey }),
    ...(profileId !== undefined && { profileId }),
    ...(accountId !== undefined && { accountId }),
    ...((config.baseUrl ?? env.SENT_BASE_URL) && { baseUrl: (config.baseUrl ?? env.SENT_BASE_URL) as string }),
    sandbox: config.sandbox ?? bool(env.SENT_SANDBOX),
    webhookSecrets: list(config.webhookSecret ?? env.SENT_DM_WEBHOOK_SECRET),
    acceptProfiles: Array.isArray(accept) ? new Set(accept.map((id) => String(id).toLowerCase())) : accept === true,
    userName: config.userName ?? 'sent-bot',
  };
}
