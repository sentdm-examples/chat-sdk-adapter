// The keywords Sent's consent engine acts on by default. A keyword matches when the whole trimmed text equals it, case aside. Keywords set
// in the Sent dashboard are added with the `keywords` option of the adapter.
export const DEFAULT_OPT_OUT_KEYWORDS: readonly string[] = ['STOP', 'CANCEL', 'UNSUBSCRIBE', 'QUIT', 'END'];
export const DEFAULT_OPT_IN_KEYWORDS: readonly string[] = ['START', 'UNSTOP', 'SUBSCRIBE'];
export const DEFAULT_HELP_KEYWORDS: readonly string[] = ['HELP', 'INFO'];

export interface KeywordSets {
  optOut: ReadonlySet<string>;
  optIn: ReadonlySet<string>;
  help: ReadonlySet<string>;
}

export interface KeywordOptions {
  optOut?: readonly string[];
  optIn?: readonly string[];
  help?: readonly string[];
}

const norm = (text: string): string => text.trim().toUpperCase();

export function keywordSets(extra: KeywordOptions = {}): KeywordSets {
  return {
    optOut: new Set([...DEFAULT_OPT_OUT_KEYWORDS, ...(extra.optOut ?? [])].map(norm)),
    optIn: new Set([...DEFAULT_OPT_IN_KEYWORDS, ...(extra.optIn ?? [])].map(norm)),
    help: new Set([...DEFAULT_HELP_KEYWORDS, ...(extra.help ?? [])].map(norm)),
  };
}

export type KeywordKind = 'opt_out' | 'opt_in' | 'help' | null;

export function classifyKeyword(text: string | null | undefined, sets: KeywordSets): KeywordKind {
  if (!text) return null;
  const key = norm(text);
  if (sets.optOut.has(key)) return 'opt_out';
  if (sets.optIn.has(key)) return 'opt_in';
  if (sets.help.has(key)) return 'help';
  return null;
}
