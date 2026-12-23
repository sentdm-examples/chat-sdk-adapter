import { ValidationError } from '@chat-adapter/shared';
import type { SentApi } from './sent-client.js';
import { ADAPTER_NAME } from './thread-id.js';
import type { SentApiMessage } from './types.js';

// Message history comes from GET /v3/conversations, which lists every message of the account, newest first, a page at a time. A thread is
// one number on one channel, so a read pages through the account and keeps the messages that belong to the thread.

type Cursor = { dir: 'b'; page: number; skip: number } | { dir: 'f'; offset: number };

export const encodeCursor = (cursor: Cursor): string => Buffer.from(JSON.stringify(cursor)).toString('base64url');

export function decodeCursor(text: string | undefined, dir: 'b' | 'f'): Cursor | null {
  if (!text) return null;
  try {
    const value = JSON.parse(Buffer.from(text, 'base64url').toString('utf8')) as Record<string, unknown>;
    if (dir === 'b' && value.dir === 'b' && Number.isInteger(value.page) && Number.isInteger(value.skip) && (value.page as number) >= 1 && (value.skip as number) >= 0) {
      return { dir: 'b', page: value.page as number, skip: value.skip as number };
    }
    if (dir === 'f' && value.dir === 'f' && Number.isInteger(value.offset) && (value.offset as number) >= 0) return { dir: 'f', offset: value.offset as number };
  } catch {
    // Falls through to the error below.
  }
  throw new ValidationError(ADAPTER_NAME, 'The history cursor is not one this adapter returned, or it belongs to the other direction');
}

export interface HistoryRead {
  // Oldest first.
  messages: SentApiMessage[];
  nextCursor?: string;
}

export interface HistoryArgs {
  api: SentApi;
  profileId?: string;
  belongs: (message: SentApiMessage) => boolean;
  limit: number;
  cursor?: string;
  direction: 'backward' | 'forward';
  // Read the first page of the account and no more.
  singleNativePage: boolean;
  pageSize: number;
  maxPages: number;
}

export async function readHistory(args: HistoryArgs): Promise<HistoryRead> {
  const pages = args.singleNativePage ? 1 : args.maxPages;
  if (args.direction === 'forward') {
    // Sent lists newest first, so the oldest messages are on the last page: read what the page budget covers, newest to oldest, and serve
    // it oldest first.
    const start = decodeCursor(args.cursor, 'f');
    const all: SentApiMessage[] = [];
    for (let page = 1, more = true; more && page <= pages; page++) {
      const read = await args.api.listMessages(page, args.pageSize, args.profileId);
      all.push(...read.messages.filter(args.belongs));
      more = read.hasMore;
    }
    all.reverse();
    const offset = start?.dir === 'f' ? start.offset : 0;
    const slice = all.slice(offset, offset + args.limit);
    return { messages: slice, ...(offset + args.limit < all.length && { nextCursor: encodeCursor({ dir: 'f', offset: offset + args.limit }) }) };
  }

  const start = decodeCursor(args.cursor, 'b');
  let page = start?.dir === 'b' ? start.page : 1;
  let skip = start?.dir === 'b' ? start.skip : 0;
  const collected: SentApiMessage[] = [];
  let scanned = 0;
  let nextCursor: string | undefined;
  while (scanned < pages) {
    const read = await args.api.listMessages(page, args.pageSize, args.profileId);
    scanned += 1;
    const fresh = read.messages.filter(args.belongs).slice(skip);
    const take = fresh.slice(0, args.limit - collected.length);
    collected.push(...take);
    if (take.length < fresh.length) {
      nextCursor = encodeCursor({ dir: 'b', page, skip: skip + take.length });
      break;
    }
    if (!read.hasMore) break;
    page += 1;
    skip = 0;
    if (collected.length >= args.limit || scanned >= pages) {
      nextCursor = encodeCursor({ dir: 'b', page, skip: 0 });
      break;
    }
  }
  return { messages: collected.reverse(), ...(nextCursor && { nextCursor }) };
}

// The time of the newest message the contact wrote that opens the window, read from the history. `complete` is true when the whole account
// was read, so that "none found" is a fact and not a gap.
export async function findLastInbound(args: { api: SentApi; profileId?: string; counts: (message: SentApiMessage) => boolean; pageSize: number; maxPages: number }): Promise<{ at: Date | null; complete: boolean }> {
  for (let page = 1; page <= args.maxPages; page++) {
    const read = await args.api.listMessages(page, args.pageSize, args.profileId);
    const found = read.messages.filter(args.counts).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
    if (found) return { at: found.createdAt, complete: true };
    if (!read.hasMore) return { at: null, complete: true };
  }
  return { at: null, complete: false };
}
