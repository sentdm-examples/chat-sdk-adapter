import type { AdapterPostableMessage, ChatInstance, RawMessage, StateAdapter, WebhookOptions } from 'chat';
import { DEFAULT_HELP_KEYWORDS, DEFAULT_OPT_IN_KEYWORDS, DEFAULT_OPT_OUT_KEYWORDS, SentAdapter, type SendOptions, type SentRawMessage, type SentTemplateMessage } from '../../src/index.ts';

export interface LogEntry {
  at: number;
  kind: 'inbound' | 'reply' | 'template' | 'status' | 'consent' | 'refused';
  threadId?: string;
  text: string;
}

export interface Line {
  id: string;
  direction: 'in' | 'out';
  text: string;
  at: number;
  template?: string;
}

const text = (message: AdapterPostableMessage): string => (typeof message === 'string' ? message : 'markdown' in message ? message.markdown : 'raw' in message ? message.raw : 'a formatted reply');
const said = (error: unknown): string => (error instanceof Error ? `${error.name}: ${error.message}` : String(error));

// The adapter of the console. The adapter keeps ids and statuses and not the words of a message, so this subclass writes down what the
// console shows next to the status Sent reports: what each contact wrote, what each handler posted, and what the adapter refused to send.
// Nothing in it changes how the adapter sends or receives.
const SHARED_TTL_MS = 7 * 24 * 3600 * 1000;

export class ObservedAdapter extends SentAdapter {
  readonly lines = new Map<string, Line[]>();
  readonly log: LogEntry[] = [];
  clock: () => number = Date.now;
  // When true, what the console shows is also written to the state adapter of the bot, so every instance of a deployed bot (for example the
  // functions of Vercel, which share no memory) shows the same threads and log. The adapter's own state already lives there.
  persist = false;
  private shared: StateAdapter | null = null;
  private writes = new Set<Promise<unknown>>();

  override async initialize(chat: ChatInstance): Promise<void> {
    await super.initialize(chat);
    if (this.persist) this.shared = chat.getState();
  }

  private share(key: string, value: unknown, maxLength: number): void {
    const state = this.shared;
    if (!state) return;
    const write = state.appendToList(key, value, { maxLength, ttlMs: SHARED_TTL_MS }).catch((error: unknown) => console.warn('The console could not write to the state adapter', error));
    this.writes.add(write);
    void write.finally(() => this.writes.delete(write));
  }

  // Resolves when every write to the state adapter has finished. The handlers below call it before they answer, because a function may stop right after.
  async flush(): Promise<void> {
    await Promise.allSettled([...this.writes]);
  }

  note(entry: Omit<LogEntry, 'at'>): void {
    const full: LogEntry = { at: this.clock(), ...entry };
    this.log.push(full);
    if (this.log.length > 200) this.log.shift();
    this.share('console:log', full, 200);
  }

  private addLine(threadId: string, line: Line): void {
    const lines = this.lines.get(threadId) ?? [];
    if (!lines.some((existing) => existing.id === line.id)) {
      lines.push(line);
      this.share(`console:lines:${threadId}`, line, 100);
      this.share('console:threads', threadId, 200);
    }
    this.lines.set(threadId, lines);
  }

  // The threads the console shows, with their lines: from the state adapter when persisting, else from memory.
  async allLines(): Promise<Map<string, Line[]>> {
    const state = this.shared;
    if (!state) return this.lines;
    const ids = [...new Set(await state.getList<string>('console:threads'))];
    const out = new Map<string, Line[]>();
    for (const id of ids) {
      const seen = new Set<string>();
      const lines = (await state.getList<Line>(`console:lines:${id}`)).filter((line) => !seen.has(line.id) && seen.add(line.id));
      out.set(id, lines);
    }
    return out;
  }

  async allLog(): Promise<LogEntry[]> {
    return this.shared ? (await this.shared.getList<LogEntry>('console:log')).sort((a, b) => a.at - b.at) : this.log;
  }

  // Writes down every contact message the adapter accepted, a compliance keyword included, which the adapter does not pass to the bot.
  override async handleWebhook(request: Request, options?: WebhookOptions): Promise<Response> {
    const copy = request.clone();
    const response = await super.handleWebhook(request, options);
    try {
      return await this.observe(copy, response);
    } finally {
      await this.flush();
    }
  }

  private async observe(copy: Request, response: Response): Promise<Response> {
    if (response.status !== 200) return response;
    const outcome = (await response
      .clone()
      .json()
      .catch(() => ({}))) as { ignored?: string; duplicate?: boolean };
    if (outcome.ignored || outcome.duplicate) return response;
    try {
      const body = JSON.parse(await copy.text()) as { event?: string; payload?: Record<string, unknown> };
      if (body.event === 'message.received') {
        const message = this.parseMessage({ kind: 'webhook', field: 'message', event: 'message.received', timestamp: new Date(this.clock()).toISOString(), payload: body.payload ?? {} });
        this.addLine(message.threadId, { id: message.id, direction: 'in', text: message.text, at: this.clock() });
        const keyword = [...DEFAULT_OPT_OUT_KEYWORDS, ...DEFAULT_OPT_IN_KEYWORDS, ...DEFAULT_HELP_KEYWORDS].includes(message.text.trim().toUpperCase());
        this.note({ kind: 'inbound', threadId: message.threadId, text: keyword ? 'Keyword text received. Sent answers it, so it is not passed to the bot' : 'Text received' });
      }
    } catch {
      // A body that does not parse was not a message.
    }
    return response;
  }

  override async postMessage(threadId: string, message: AdapterPostableMessage, options?: SendOptions): Promise<RawMessage<SentRawMessage>> {
    try {
      return await this.observePost(threadId, message, options);
    } finally {
      await this.flush();
    }
  }

  private async observePost(threadId: string, message: AdapterPostableMessage, options?: SendOptions): Promise<RawMessage<SentRawMessage>> {
    try {
      const result = await super.postMessage(threadId, message, options);
      if (result.raw.kind === 'send') {
        const template = result.raw.template;
        for (const receipt of result.raw.receipts) {
          this.addLine(threadId, { id: receipt.messageId, direction: 'out', text: receipt.body ?? text(message), at: this.clock(), ...(template && { template: template.name ?? template.id ?? '' }) });
        }
        const parts = result.raw.receipts.length;
        this.note({ kind: template ? 'template' : 'reply', threadId, text: template ? `The window is closed, so the template ${template.name ?? template.id} was sent` : parts > 1 ? `Reply sent in ${parts} parts` : 'Reply sent' });
      }
      return result;
    } catch (error) {
      this.note({ kind: 'refused', threadId, text: said(error) });
      throw error;
    }
  }

  override async postTemplate(threadId: string, message: SentTemplateMessage, options?: SendOptions): Promise<RawMessage<SentRawMessage>> {
    try {
      return await this.observeTemplate(threadId, message, options);
    } finally {
      await this.flush();
    }
  }

  private async observeTemplate(threadId: string, message: SentTemplateMessage, options?: SendOptions): Promise<RawMessage<SentRawMessage>> {
    try {
      const result = await super.postTemplate(threadId, message, options);
      const name = message.template.name ?? message.template.id ?? 'template';
      const first = result.raw.kind === 'send' ? result.raw.receipts[0] : undefined;
      this.addLine(threadId, { id: result.id, direction: 'out', text: first?.body ?? `Template ${name}`, at: this.clock(), template: name });
      this.note({ kind: 'template', threadId, text: `Template ${name} sent` });
      return result;
    } catch (error) {
      this.note({ kind: 'refused', threadId, text: said(error) });
      throw error;
    }
  }
}
