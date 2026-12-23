import { createMemoryState } from '@chat-adapter/state-memory';
import { createPostgresState } from '@chat-adapter/state-pg';
import type { StateAdapter } from 'chat';

// The state of an example bot. With POSTGRES_URL or DATABASE_URL set it is Postgres, which every instance shares, so a duplicate webhook is
// answered once and message states and consent survive a restart. The Neon integration of Vercel sets POSTGRES_URL. Without either it is memory,
// which suits one process on a laptop or one container.
export function chooseState(env: Record<string, string | undefined> = process.env): { state: StateAdapter; kind: 'postgres' | 'memory' } {
  const url = env.POSTGRES_URL || env.DATABASE_URL;
  if (url) return { state: createPostgresState({ url }), kind: 'postgres' };
  return { state: createMemoryState(), kind: 'memory' };
}
