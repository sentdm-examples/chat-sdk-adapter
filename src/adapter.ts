import { randomUUID } from 'node:crypto';
import { downloadAttachment, extractFiles, ValidationError } from '@chat-adapter/shared';
import type {
  Adapter,
  AdapterPostableMessage,
  Attachment,
  ChatInstance,
  FetchOptions,
  FetchResult,
  FormattedContent,
  Logger,
  QueueEntry,
  RawMessage,
  SerializedMessage,
  ThreadInfo,
  UserInfo,
  WebhookOptions,
} from 'chat';
import { ConsoleLogger, Message, NotImplementedError } from 'chat';
import { type ResolvedConfig, resolveConfig, type SentAdapterConfig } from './config.js';
import { isTemplateNotFound, OPT_OUT_CODE, SentOptedOutError, SentTemplateNotFoundError, SentWindowClosedError, sentErrorDetails } from './errors.js';
import { type ConsentEvent, dedupeKey, type InboundEvent, parseEvent, type StatusEvent, threadChannelOf } from './events.js';
import { SentFormatConverter } from './format.js';
import { findLastInbound, readHistory } from './history.js';
import { classifyKeyword, type KeywordSets, keywordSets } from './keywords.js';
import { normalizePhone } from './phone.js';
import { createSentApi, type SentApi } from './sent-client.js';
import { verifyWebhook } from './signature.js';
import { SMS_PART_LIMIT, splitText, WHATSAPP_PART_LIMIT } from './split.js';
import { SentStore } from './state.js';
import { ADAPTER_NAME, CHANNELS, channelIdFromThreadId, decodeThreadId, encodeThreadId } from './thread-id.js';
import type {
  ConsentChange,
  ConsentListener,
  SendOptions,
  SentApiMessage,
  SentChannel,
  SentMessageState,
  SentRawMessage,
  SentSendReceipt,
  SentTemplateMessage,
  SentThreadId,
  SentThreadStatus,
  StatusListener,
  TemplateRef,
} from './types.js';
import { windowOf as computeWindow } from './window.js';

const MAX_BODY_BYTES = 1024 * 1024;
const DEFAULT_DEDUPE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const THREAD_STATE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const NO_HISTORY_MS = 5 * 60 * 1000;
const REMEMBERED_SENDS = 1000;
const KEY_PATTERN = /^[A-Za-z0-9_-]{1,255}$/;
const DEFAULT_QUEUE_RECOVERY_MS = 20_000;
const RECOVERY_LOCK_TTL_MS = 10_000;

const reply = (status: number, body: string | Record<string, unknown>, headers: Record<string, string> = {}): Response =>
  typeof body === 'string' ? new Response(body, { status, headers: { 'content-type': 'text/plain; charset=utf-8', ...headers } }) : Response.json(body, { status, headers });

// Whose event it is. `account` keys the consent and window records. A profile's event gets a thread id with the profile in it.
type Scope = { kind: 'own'; account: string } | { kind: 'profile'; account: string } | { kind: 'foreign'; reason: string };
type Mine = Exclude<Scope, { kind: 'foreign' }>;

export class SentAdapter implements Adapter<SentThreadId, SentRawMessage> {
  readonly name = ADAPTER_NAME;
  readonly lockScope = 'thread' as const;
  // Chat SDK keeps the messages it sees in its state adapter, so a handler reads the thread without a call to Sent.
  readonly persistThreadHistory = true;
  readonly userName: string;

  private chat: ChatInstance | null = null;
  private logger: Logger;
  private store: SentStore | null = null;
  private readonly config: ResolvedConfig;
  private readonly api: SentApi;
  private readonly sets: KeywordSets;
  private readonly converters: Record<SentChannel, SentFormatConverter> = {
    sms: new SentFormatConverter('sms'),
    rcs: new SentFormatConverter('sms'),
    whatsapp: new SentFormatConverter('whatsapp'),
  };
  private readonly statusListeners = new Set<StatusListener>();
  private readonly consentListeners = new Set<ConsentListener>();
  private readonly now: () => number;
  private ownAccount: string | null;
  private ownAccountLookup: Promise<string | null> | null = null;
  // Threads where Sent's history showed no inbound message at all, remembered for five minutes so that a bot that replies often does not
  // read the history for each reply.
  private readonly noHistory = new Map<string, number>();
  // The thread of each message this process sent, for the history of a message Sent still lists on a pseudo channel.
  private readonly sentToThread = new Map<string, string>();

  constructor(config: SentAdapterConfig = {}, env: Record<string, string | undefined> = process.env) {
    this.config = resolveConfig(config, env);
    this.userName = this.config.userName;
    this.logger = config.logger ?? new ConsoleLogger('info').child(ADAPTER_NAME);
    this.now = config.now ?? Date.now;
    this.sets = keywordSets(config.keywords);
    this.ownAccount = this.config.accountId ?? this.config.profileId ?? null;
    this.api =
      config.api ??
      createSentApi({
        apiKey: this.config.apiKey as string,
        ...(this.config.baseUrl && { baseUrl: this.config.baseUrl }),
        sandbox: this.config.sandbox === true,
        ...(config.fetch && { fetch: config.fetch }),
        ...(config.maxRetries !== undefined && { maxRetries: config.maxRetries }),
        ...(config.maxBackoffMs !== undefined && { maxBackoffMs: config.maxBackoffMs }),
        ...(config.sleep && { sleep: config.sleep }),
        log: (message, fields) => this.logger.warn(message, fields),
      });
  }

  async initialize(chat: ChatInstance): Promise<void> {
    this.chat = chat;
    this.logger = this.config.logger ?? chat.getLogger(ADAPTER_NAME);
    this.store = new SentStore(chat.getState(), this.now);
    if (this.config.webhookSecrets.length === 0) this.logger.warn('No webhook secret is set, so this adapter refuses every webhook. Set SENT_DM_WEBHOOK_SECRET to receive messages.');
    try {
      await this.ownAccountId();
    } catch (error) {
      this.logger.warn('Could not read the account behind the key. It is read again at the first webhook.', { error: String(error) });
    }
  }

  async disconnect(): Promise<void> {
    this.statusListeners.clear();
    this.consentListeners.clear();
  }

  // --- Observers

  // Called for every status event of a message, in the order the events arrive. `change.applied` is false for an event that came late.
  onMessageStatus(listener: StatusListener): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  // Called when a contact opts out or back in, and when Sent filters a message because the contact had opted out.
  onConsentChange(listener: ConsentListener): () => void {
    this.consentListeners.add(listener);
    return () => this.consentListeners.delete(listener);
  }

  getMessageState(messageId: string): Promise<SentMessageState | null> {
    return this.requireStore().getMessage(messageId);
  }

  // Resolves when the message reaches a state that `until` accepts, or rejects after `timeoutMs`.
  async waitForStatus(messageId: string, until: (state: SentMessageState) => boolean, timeoutMs = 30_000): Promise<SentMessageState> {
    const first = await this.getMessageState(messageId);
    if (first && until(first)) return first;
    return new Promise<SentMessageState>((resolve, reject) => {
      const stop = this.onMessageStatus((state) => {
        if (state.id === messageId && until(state)) {
          clearTimeout(timer);
          stop();
          resolve(state);
        }
      });
      const timer = setTimeout(() => {
        stop();
        reject(new Error(`Message ${messageId} did not reach the wanted status in ${timeoutMs} ms`));
      }, timeoutMs);
    });
  }

  // What the adapter knows about the person behind a thread: whether they opted out, and for WhatsApp whether the 24 hour window is open.
  async getThreadStatus(threadId: string): Promise<SentThreadStatus> {
    const thread = decodeThreadId(threadId);
    const account = await this.accountFor(thread);
    const store = this.requireStore();
    const contact = account ? await store.getContact(account, thread.phone) : null;
    const last = account ? await store.lastInbound(account, thread.phone, thread.channel) : null;
    return {
      threadId,
      optedOut: contact?.optedOut === true,
      optedOutAt: contact?.optedOut ? contact.at : null,
      window: computeWindow(thread.channel, last, false, this.now()),
      lastInboundAt: last,
    };
  }

  // --- Thread ids

  encodeThreadId(data: SentThreadId): string {
    return encodeThreadId(data);
  }

  decodeThreadId(threadId: string): SentThreadId {
    return decodeThreadId(threadId);
  }

  channelIdFromThreadId(threadId: string): string {
    return channelIdFromThreadId(threadId);
  }

  isDM(_threadId: string): boolean {
    return true;
  }

  // The thread of one number on one channel. `phone` is normalized to E.164, and a profile id other than the adapter's own is carried in the id.
  threadIdFor(phone: string, channel: SentChannel = this.config.defaultChannel ?? 'sms', profileId?: string): string {
    const e164 = normalizePhone(phone, this.config.defaultCountry);
    if (!e164) throw new ValidationError(ADAPTER_NAME, `Not a phone number in E.164 form: ${phone}`);
    const other = profileId?.toLowerCase();
    return encodeThreadId({ channel, phone: e164, ...(other && other !== this.config.profileId && { profileId: other }) });
  }

  // `+12125550100`, or `whatsapp:+12125550100`, `sms:+12125550100`, `rcs:+12125550100`.
  async openDM(userId: string): Promise<string> {
    const match = /^(sms|whatsapp|rcs):(.*)$/i.exec(userId.trim());
    return this.threadIdFor(match ? (match[2] as string) : userId, match ? ((match[1] as string).toLowerCase() as SentChannel) : undefined);
  }

  // --- Inbound

  async handleWebhook(request: Request, options?: WebhookOptions): Promise<Response> {
    if (request.method !== 'POST') return reply(405, 'Use POST', { allow: 'POST' });
    if (this.config.webhookSecrets.length === 0) return reply(503, 'The webhook secret is not configured');
    const store = this.requireStore();
    const chat = this.chat as ChatInstance;
    if (Number(request.headers.get('content-length') ?? '0') > MAX_BODY_BYTES) return reply(413, 'Body too large');
    const raw = new Uint8Array(await request.arrayBuffer());
    if (raw.byteLength > MAX_BODY_BYTES) return reply(413, 'Body too large');

    // Only a request signed with a secret of this adapter is read. A missing header, a bad signature and an old timestamp get the same answer.
    const verdict = verifyWebhook(raw, request.headers, this.config.webhookSecrets, {
      nowSeconds: this.now() / 1000,
      ...(this.config.replayToleranceSeconds !== undefined && { toleranceSeconds: this.config.replayToleranceSeconds }),
    });
    if (!verdict.ok) {
      this.logger.warn('Webhook refused', { reason: verdict.reason });
      return reply(401, 'Invalid signature');
    }

    let body: unknown;
    try {
      body = JSON.parse(new TextDecoder().decode(raw));
    } catch {
      return reply(200, { ok: true, ignored: 'not json' });
    }
    const event = parseEvent(body, new Date(this.now()));
    if (event.kind === 'ignored') return reply(200, { ok: true, ignored: event.reason });

    let scope: Scope;
    try {
      scope = await this.scopeOf(event.accountId);
    } catch (error) {
      // The account behind the key is not known yet, so the event cannot be attributed. Sent retries a 5xx.
      this.logger.error('Could not tell whose event this is', { error: String(error) });
      return reply(503, 'The account of this adapter is not known yet');
    }
    if (scope.kind === 'foreign') return reply(200, { ok: true, ignored: scope.reason });

    const key = dedupeKey(event, raw);
    if (!(await store.claim(key, this.config.dedupeTtlMs ?? DEFAULT_DEDUPE_TTL_MS))) return reply(200, { ok: true, duplicate: true });
    try {
      if (event.kind === 'inbound') await this.onInbound(chat, event, scope, options);
      else if (event.kind === 'status') await this.onStatus(chat, event, scope);
      else await this.onConsent(chat, event, scope);
    } catch (error) {
      // Nothing was applied, or only part of it: let Sent deliver the event again.
      await store.release(key).catch(() => undefined);
      this.logger.error('Could not apply a webhook event', { event: event.envelope.event, error: String(error) });
      return reply(500, 'Could not apply the event');
    }
    return reply(200, { ok: true });
  }

  private async scopeOf(accountId: string | null): Promise<Scope> {
    if (!accountId) return { kind: 'foreign', reason: 'the event names no account' };
    const own = await this.ownAccountId();
    if (own === null) throw new Error('unknown account');
    if (accountId === own) return { kind: 'own', account: own };
    const accept = this.config.acceptProfiles;
    if (accept === true || (accept !== false && accept.has(accountId))) return { kind: 'profile', account: accountId };
    return { kind: 'foreign', reason: 'the event belongs to another account' };
  }

  // The account whose events are the adapter's own: the configured account or profile, else the account behind the key.
  private ownAccountId(): Promise<string | null> {
    if (this.ownAccount) return Promise.resolve(this.ownAccount);
    this.ownAccountLookup ??= this.api.me().then(
      (me) => {
        this.ownAccount = me.id || null;
        this.ownAccountLookup = null;
        return this.ownAccount;
      },
      (error: unknown) => {
        this.ownAccountLookup = null;
        throw error;
      },
    );
    return this.ownAccountLookup;
  }

  // The account a thread belongs to, which keys its consent and window records. Null when the adapter does not know its own account.
  private async accountFor(thread: SentThreadId): Promise<string | null> {
    if (thread.profileId) return thread.profileId;
    try {
      return await this.ownAccountId();
    } catch (error) {
      this.logger.warn('The account behind the key is not known, so consent and window checks are skipped', { error: String(error) });
      return null;
    }
  }

  private profileHeader(thread: SentThreadId): string | undefined {
    return thread.profileId ?? this.config.profileId;
  }

  private threadOf(channel: SentChannel, phone: string, scope: Mine): string {
    return encodeThreadId({ channel, phone, ...(scope.kind === 'profile' && { profileId: scope.account }) });
  }

  private async onInbound(chat: ChatInstance, event: InboundEvent, scope: Mine, options?: WebhookOptions): Promise<void> {
    const store = this.requireStore();
    const threadId = this.threadOf(event.channel, event.phone, scope);
    const keyword = classifyKeyword(event.text, this.sets);
    const at = event.receivedAt.toISOString();

    // Only an opt out keyword is not a reply. START and HELP count, as they do for Sent's own window.
    if (keyword !== 'opt_out') await store.noteInbound(scope.account, event.phone, event.channel, at);
    if (keyword === 'opt_out' || keyword === 'opt_in') {
      const optedOut = keyword === 'opt_out';
      const { applied, changed } = await store.setConsent(scope.account, event.phone, { optedOut, at, contactId: null, source: 'keyword', reason: null });
      if (applied && changed) await this.announceConsent(chat, scope, event.phone, { optedOut, at, source: 'keyword' });
    }
    if (keyword !== null && this.config.forwardKeywords !== true) {
      this.logger.debug('A compliance keyword was handled by Sent and is not passed to the bot', { threadId, keyword });
      return;
    }
    const task = chat.processMessage(this, threadId, this.buildInbound(event, threadId), options);
    task.catch((error: unknown) => this.logger.error('A handler failed', { threadId, error: String(error) }));
    // Chat SDK's `queue` strategy parks a text that arrives while the thread's handler runs, and the handler takes it after it answers. A text that is
    // parked just after the handler's last look at the queue has nobody to take it, so it waits for the next text. This is what makes sure it is answered.
    const recovery = task.then(
      () => this.recoverQueue(chat, threadId, options),
      () => this.recoverQueue(chat, threadId, options),
    );
    options?.waitUntil?.(recovery.catch((error: unknown) => this.logger.warn('Could not check the queue of the thread', { threadId, error: String(error) })));
  }

  // Waits while another handler holds the thread, and takes the texts that are parked in its queue when no handler does. They are given to Chat SDK
  // again one by one, in order, so each runs as the handler of the thread and is answered. Gives up after `queueRecoveryMs` (0 switches it off).
  private async recoverQueue(chat: ChatInstance, threadId: string, options?: WebhookOptions): Promise<void> {
    const budget = this.config.queueRecoveryMs ?? DEFAULT_QUEUE_RECOVERY_MS;
    const state = chat.getState();
    const deadline = Date.now() + budget;
    let pause = 50;
    while (budget > 0 && Date.now() < deadline) {
      if ((await state.queueDepth(threadId)) === 0) return;
      const lock = await state.acquireLock(threadId, RECOVERY_LOCK_TTL_MS);
      if (!lock) {
        await new Promise((resolve) => setTimeout(resolve, pause));
        pause = Math.min(pause * 2, 1000);
        continue;
      }
      const parked: QueueEntry[] = [];
      try {
        for (let entry = await state.dequeue(threadId); entry; entry = await state.dequeue(threadId)) parked.push(entry);
      } finally {
        await state.releaseLock(lock);
      }
      for (const entry of parked) {
        if (Date.now() > entry.expiresAt) continue;
        // After the round trip through the state adapter the message is a plain object, which `Message.fromJSON` turns back into a message.
        const stored: unknown = entry.message;
        const message = stored instanceof Message ? stored : Message.fromJSON(stored as SerializedMessage);
        this.logger.info('A text was parked with no handler to take it, so it is handled now', { threadId, messageId: message.id });
        await chat.processMessage(this, message.threadId, message, { ...options, deduplicate: false }).catch((error: unknown) => this.logger.error('A handler failed', { threadId, error: String(error) }));
      }
      pause = 50;
    }
  }

  private async onStatus(chat: ChatInstance, event: StatusEvent, scope: Mine): Promise<void> {
    const store = this.requireStore();
    const channel = threadChannelOf(event.channel);
    const at = event.at.toISOString();
    const { state, change } = await store.applyStatus({
      id: event.messageId,
      phone: event.phone,
      accountId: scope.account,
      channel: event.channel,
      threadId: channel ? this.threadOf(channel, event.phone, scope) : null,
      status: event.status,
      at,
      reasonCode: event.reasonCode,
      reason: event.reason,
    });
    for (const listener of this.statusListeners) this.safely(() => listener(state, change));
    // Sent reports an opted out recipient as a FILTERED message with BUSINESS_004, which is as good as a STOP the adapter missed.
    if (event.status === 'FILTERED' && event.reasonCode === OPT_OUT_CODE && change.applied) {
      const { applied, changed } = await store.setConsent(scope.account, event.phone, { optedOut: true, at, contactId: null, source: 'filtered', reason: event.reason });
      if (applied && changed) await this.announceConsent(chat, scope, event.phone, { optedOut: true, at, source: 'filtered', reasonCode: event.reasonCode, ...(event.reason && { reason: event.reason }) });
    }
  }

  private async onConsent(chat: ChatInstance, event: ConsentEvent, scope: Mine): Promise<void> {
    const at = event.at.toISOString();
    const { applied, changed } = await this.requireStore().setConsent(scope.account, event.phone, { optedOut: event.optedOut, at, contactId: event.contactId, source: event.source ?? 'event', reason: null });
    if (applied && changed) await this.announceConsent(chat, scope, event.phone, { optedOut: event.optedOut, at, source: 'event' });
  }

  // Marks every thread of the number in the thread state of Chat SDK, where a handler reads it as `thread.state`, and tells the listeners.
  private async announceConsent(chat: ChatInstance, scope: Mine, phone: string, what: Pick<ConsentChange, 'optedOut' | 'at' | 'source' | 'reasonCode' | 'reason'>): Promise<void> {
    const threadIds = CHANNELS.map((channel) => this.threadOf(channel, phone, scope));
    const state = chat.getState();
    for (const threadId of threadIds) {
      const key = `thread-state:${threadId}`;
      const existing = (await state.get<Record<string, unknown>>(key)) ?? {};
      await state.set(key, { ...existing, optedOut: what.optedOut, optedOutAt: what.optedOut ? what.at : null }, THREAD_STATE_TTL_MS);
    }
    const change: ConsentChange = { threadIds, phone, accountId: scope.account, ...what };
    for (const listener of this.consentListeners) this.safely(() => listener(change));
  }

  private safely(call: () => void): void {
    try {
      call();
    } catch (error) {
      this.logger.error('A listener threw', { error: String(error) });
    }
  }

  private buildInbound(event: InboundEvent, threadId: string): Message<SentRawMessage> {
    const parsed = this.converters[event.channel].parseIncoming(event.text);
    return new Message<SentRawMessage>({
      id: event.messageId,
      threadId,
      text: parsed.text,
      formatted: parsed.formatted,
      raw: { kind: 'webhook', field: event.envelope.field, event: event.envelope.event, timestamp: event.envelope.timestamp, payload: event.envelope.payload },
      author: { userId: event.phone, userName: event.phone, fullName: event.phone, isBot: false, isMe: false },
      metadata: { dateSent: event.receivedAt, edited: false },
      attachments: event.media.map((media) => this.attachmentOf(media.url, media.mimeType)),
    });
  }

  // A carrier's link for a picture is public and expires, so it is downloaded with the guarded downloader of Chat SDK adapters: https only,
  // no private addresses, a size limit.
  private attachmentOf(url: string, mimeType: string | null): Attachment {
    const type = mimeType?.startsWith('image/') ? 'image' : mimeType?.startsWith('video/') ? 'video' : mimeType?.startsWith('audio/') ? 'audio' : 'file';
    return { type, url, ...(mimeType && { mimeType }), fetchData: () => downloadAttachment(url, { adapter: ADAPTER_NAME }) };
  }

  parseMessage(raw: SentRawMessage): Message<SentRawMessage> {
    if (raw.kind === 'history') return this.buildHistoryMessage(raw.message, encodeThreadId({ channel: threadChannelOf(raw.message.channel) ?? 'sms', phone: raw.message.phone }));
    if (raw.kind === 'webhook') {
      const event = parseEvent({ field: raw.field, event: raw.event, timestamp: raw.timestamp, payload: raw.payload }, new Date(this.now()));
      if (event.kind !== 'inbound') throw new ValidationError(ADAPTER_NAME, `Only a message.received event is a message, not ${raw.event}`);
      const own = this.config.profileId ?? this.config.accountId ?? this.ownAccount;
      const profileId = event.accountId && event.accountId !== own ? event.accountId : undefined;
      return this.buildInbound(event, encodeThreadId({ channel: event.channel, phone: event.phone, ...(profileId && { profileId }) }));
    }
    throw new ValidationError(ADAPTER_NAME, 'The receipt of a send is not a message');
  }

  private buildHistoryMessage(message: SentApiMessage, threadId: string): Message<SentRawMessage> {
    const isMe = message.direction === 'outbound';
    const parsed = this.converters[decodeThreadId(threadId).channel].parseIncoming(message.text);
    return new Message<SentRawMessage>({
      id: message.id,
      threadId,
      text: parsed.text,
      formatted: parsed.formatted,
      raw: { kind: 'history', message },
      author: isMe
        ? { userId: this.userName, userName: this.userName, fullName: this.userName, isBot: true, isMe: true }
        : { userId: message.phone, userName: message.phone, fullName: message.phone, isBot: false, isMe: false },
      metadata: { dateSent: message.createdAt, edited: false },
      attachments: [],
    });
  }

  // --- Outbound

  // Posts text. A reply over the limit of the channel is split into several messages, a whole sentence or word at a time. Pass an
  // idempotency key to make a repeated call send once: Sent returns the first answer again for a repeated key for 24 hours. The parts of a
  // reply use the key with -2, -3 and so on added, so a retry of a half sent reply sends only the parts that are missing.
  async postMessage(threadId: string, message: AdapterPostableMessage, options: SendOptions = {}): Promise<RawMessage<SentRawMessage>> {
    const thread = decodeThreadId(threadId);
    if (extractFiles(message).length > 0) throw new ValidationError(ADAPTER_NAME, 'This adapter sends text only. Files and pictures are not sent.');
    const text = this.converters[thread.channel].renderPostable(message).trim();
    if (text === '') throw new ValidationError(ADAPTER_NAME, 'A message cannot be empty');
    const key = this.keyFor(options.idempotencyKey);
    await this.assertNotOptedOut(thread);

    if (thread.channel === 'whatsapp') {
      const window = await this.windowOf(thread);
      if (window.state === 'closed') {
        const fallback = this.config.windowFallback;
        if (!fallback) throw new SentWindowClosedError(window.closesAt);
        const parameters = typeof fallback.parameters === 'function' ? fallback.parameters({ threadId, phone: thread.phone, text }) : fallback.parameters;
        return this.sendTemplate(threadId, thread, { template: fallback.template, ...(parameters && { parameters }) }, key);
      }
    }

    const limit = thread.channel === 'whatsapp' ? (this.config.whatsappMaxLength ?? WHATSAPP_PART_LIMIT) : (this.config.smsMaxLength ?? SMS_PART_LIMIT);
    const parts = splitText(text, limit);
    const receipts: SentSendReceipt[] = [];
    for (const [index, part] of parts.entries()) {
      const partKey = parts.length === 1 ? key : `${key}-${index + 1}`;
      const sent = await this.api.send({ to: thread.phone, channel: thread.channel, ...this.header(thread), idempotencyKey: partKey, text: part });
      const receipt = { ...sent, body: sent.body ?? part };
      await this.recordSend(thread, threadId, receipt, partKey);
      receipts.push(receipt);
    }
    return { id: (receipts[0] as SentSendReceipt).messageId, threadId, raw: { kind: 'send', receipts, template: null } };
  }

  // Sends an approved template: the only message WhatsApp accepts outside the 24 hour window, and a way to open a conversation on SMS with
  // a contact who has not replied. Name the template by id or by name, and give a value for every variable it declares.
  async postTemplate(threadId: string, message: SentTemplateMessage, options: SendOptions = {}): Promise<RawMessage<SentRawMessage>> {
    const thread = decodeThreadId(threadId);
    const key = this.keyFor(options.idempotencyKey);
    await this.assertNotOptedOut(thread);
    return this.sendTemplate(threadId, thread, message, key);
  }

  private async sendTemplate(threadId: string, thread: SentThreadId, message: SentTemplateMessage, key: string): Promise<RawMessage<SentRawMessage>> {
    const { id, name } = message.template;
    if ((id ? 1 : 0) + (name ? 1 : 0) !== 1) throw new ValidationError(ADAPTER_NAME, 'Name the template by id or by name, one of the two');
    for (const [variable, value] of Object.entries(message.parameters ?? {})) {
      if (typeof value !== 'string') throw new ValidationError(ADAPTER_NAME, `The value of the template variable ${variable} must be a string`);
    }
    const template: TemplateRef = { ...(id && { id }), ...(name && { name }) };
    const request = { to: thread.phone, channel: thread.channel, idempotencyKey: key, template: { ...template, ...(message.parameters && { parameters: message.parameters }) } };
    const profileId = this.profileHeader(thread);
    let receipt: SentSendReceipt;
    try {
      receipt = await this.api.send({ ...request, ...(profileId && { profileId }) });
    } catch (error) {
      if (!isTemplateNotFound(error)) throw error;
      // A sender profile sees only its own templates. The organization may have it, and the option says whether to send it as the organization.
      if (!profileId || this.config.templateScope !== 'organization') throw new SentTemplateNotFoundError(template, profileId ?? null, error as Error);
      this.logger.warn('The profile does not have the template, so it is sent as the organization (templateScope)', { template, profileId });
      try {
        receipt = await this.api.send(request);
      } catch (again) {
        throw isTemplateNotFound(again) ? new SentTemplateNotFoundError(template, null, again as Error) : again;
      }
    }
    await this.recordSend(thread, threadId, receipt, key);
    return { id: receipt.messageId, threadId, raw: { kind: 'send', receipts: [receipt], template } };
  }

  private header(thread: SentThreadId): { profileId?: string } {
    const profileId = this.profileHeader(thread);
    return profileId ? { profileId } : {};
  }

  private keyFor(given: string | undefined): string {
    if (given === undefined) return `chat-${randomUUID()}`;
    // Sent ignores a key that does not follow its rule and sends without idempotency, which is the opposite of what a caller who gave one wants.
    if (!KEY_PATTERN.test(given)) throw new ValidationError(ADAPTER_NAME, 'An idempotency key is 1 to 255 letters, digits, hyphens or underscores');
    if (given.length > 240) throw new ValidationError(ADAPTER_NAME, 'An idempotency key is at most 240 characters here, so that the keys of the parts of a long reply fit');
    return given;
  }

  private async recordSend(thread: SentThreadId, threadId: string, receipt: SentSendReceipt, key: string): Promise<void> {
    this.sentToThread.set(receipt.messageId, threadId);
    if (this.sentToThread.size > REMEMBERED_SENDS) this.sentToThread.delete(this.sentToThread.keys().next().value as string);
    const { state, change } = await this.requireStore().applyStatus({
      id: receipt.messageId,
      phone: thread.phone,
      accountId: await this.accountFor(thread),
      channel: thread.channel,
      threadId,
      status: 'QUEUED',
      at: new Date(this.now()).toISOString(),
      reasonCode: null,
      reason: null,
      idempotencyKey: key,
    });
    for (const listener of this.statusListeners) this.safely(() => listener(state, change));
  }

  private async assertNotOptedOut(thread: SentThreadId): Promise<void> {
    if (this.config.refuseWhenOptedOut === false) return;
    const account = await this.accountFor(thread);
    if (!account) return;
    const contact = await this.requireStore().getContact(account, thread.phone);
    if (contact?.optedOut) throw new SentOptedOutError(contact.reason ?? undefined, contact.at);
  }

  // Whether free text may go out on a WhatsApp thread now. The answer comes from the last inbound message this adapter saw, and when it saw
  // none (a restart, a state adapter that was cleared) from Sent's history, so a restart does not close every window.
  private async windowOf(thread: SentThreadId): Promise<SentThreadStatus['window']> {
    const account = await this.accountFor(thread);
    if (!account) return { state: 'unknown', closesAt: null };
    const store = this.requireStore();
    const known = await store.lastInbound(account, thread.phone, thread.channel);
    if (known) return computeWindow(thread.channel, known, true, this.now());
    const memo = `${account}:${thread.phone}`;
    if ((this.noHistory.get(memo) ?? 0) > this.now()) return computeWindow(thread.channel, null, true, this.now());
    const profileId = this.profileHeader(thread);
    let found: { at: Date | null; complete: boolean };
    try {
      found = await findLastInbound({
        api: this.api,
        ...(profileId && { profileId }),
        counts: (message) => message.direction === 'inbound' && message.phone === thread.phone && threadChannelOf(message.channel) === thread.channel && classifyKeyword(message.text, this.sets) !== 'opt_out',
        pageSize: this.config.historyPageSize ?? 100,
        maxPages: this.config.historyMaxPages ?? 5,
      });
    } catch (error) {
      this.logger.warn('Could not read the history to decide about the WhatsApp window, so Sent decides', { error: String(error) });
      return { state: 'unknown', closesAt: null };
    }
    if (found.at) {
      await store.noteInbound(account, thread.phone, thread.channel, found.at.toISOString());
      return computeWindow(thread.channel, found.at.toISOString(), true, this.now());
    }
    if (found.complete) this.noHistory.set(memo, this.now() + NO_HISTORY_MS);
    return computeWindow(thread.channel, null, found.complete, this.now());
  }

  // --- History

  async fetchMessages(threadId: string, options: FetchOptions = {}): Promise<FetchResult<SentRawMessage>> {
    const thread = decodeThreadId(threadId);
    const profileId = this.profileHeader(thread);
    const read = await readHistory({
      api: this.api,
      ...(profileId && { profileId }),
      belongs: (message) => this.belongsTo(thread, threadId, message),
      limit: options.limit ?? 50,
      ...(options.cursor && { cursor: options.cursor }),
      direction: options.direction ?? 'backward',
      // Added in a later release of Chat SDK than the one this adapter is built against, so it is read loosely.
      singleNativePage: 'singleNativePage' in options && options.singleNativePage === true,
      pageSize: this.config.historyPageSize ?? 100,
      maxPages: this.config.historyMaxPages ?? 5,
    });
    return { messages: read.messages.map((message) => this.buildHistoryMessage(message, threadId)), ...(read.nextCursor && { nextCursor: read.nextCursor }) };
  }

  private belongsTo(thread: SentThreadId, threadId: string, message: SentApiMessage): boolean {
    if (message.phone !== thread.phone) return false;
    const channel = threadChannelOf(message.channel);
    if (channel) return channel === thread.channel;
    // Before routing picks a channel Sent reports a pseudo channel. A message this process sent says which thread it was for.
    return message.direction === 'outbound' && this.sentToThread.get(message.id) === threadId;
  }

  async fetchMessage(threadId: string, messageId: string): Promise<Message<SentRawMessage> | null> {
    const thread = decodeThreadId(threadId);
    try {
      const found = await this.api.getMessage(messageId, this.profileHeader(thread));
      return found && found.phone === thread.phone ? this.buildHistoryMessage(found, threadId) : null;
    } catch (error) {
      if (sentErrorDetails(error)?.status === 404) return null;
      throw error;
    }
  }

  async fetchThread(threadId: string): Promise<ThreadInfo> {
    const thread = decodeThreadId(threadId);
    const status = await this.getThreadStatus(threadId);
    return {
      id: threadId,
      channelId: this.channelIdFromThreadId(threadId),
      channelName: `${thread.channel} ${thread.phone}`,
      isDM: true,
      metadata: {
        channel: thread.channel,
        phone: thread.phone,
        ...(thread.profileId && { profileId: thread.profileId }),
        optedOut: status.optedOut,
        window: status.window,
        lastInboundAt: status.lastInboundAt,
      },
    };
  }

  async getUser(userId: string): Promise<UserInfo | null> {
    const phone = normalizePhone(userId, this.config.defaultCountry);
    return phone ? { userId: phone, userName: phone, fullName: phone, isBot: false } : null;
  }

  // --- What a text message cannot do

  async startTyping(): Promise<void> {}

  async editMessage(): Promise<RawMessage<SentRawMessage>> {
    throw new NotImplementedError('A sent text message cannot be edited', 'editMessage');
  }

  async deleteMessage(): Promise<void> {
    throw new NotImplementedError('A sent text message cannot be deleted', 'deleteMessage');
  }

  async addReaction(): Promise<void> {
    throw new NotImplementedError('Texts have no reactions', 'addReaction');
  }

  async removeReaction(): Promise<void> {
    throw new NotImplementedError('Texts have no reactions', 'removeReaction');
  }

  renderFormatted(content: FormattedContent): string {
    return this.converters.sms.fromAst(content);
  }

  private requireStore(): SentStore {
    if (!this.store) throw new Error('The adapter is not initialized. Create the Chat instance first, or call chat.initialize().');
    return this.store;
  }
}

export function createSentAdapter(config: SentAdapterConfig = {}): SentAdapter {
  return new SentAdapter(config);
}
