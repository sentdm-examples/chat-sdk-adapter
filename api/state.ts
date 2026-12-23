import { buildSnapshot } from '../examples/console/snapshot.ts';
import { deployedBot, StateRequiredError } from '../examples/vercel/bot.ts';

// What the console page polls: the threads and the log the deployed bot wrote to the shared state.
export async function GET(): Promise<Response> {
  try {
    const { adapter } = await deployedBot();
    const snapshot = await buildSnapshot(adapter, { mode: 'live', bot: 'faq', now: Date.now() });
    return Response.json(snapshot, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    if (error instanceof StateRequiredError) return Response.json({ error: error.message }, { status: 503 });
    throw error;
  }
}
