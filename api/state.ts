import { buildSnapshot } from '../examples/console/snapshot.ts';
import { checkConsoleAccess, deployedBot, StateRequiredError } from '../examples/vercel/bot.ts';

// What the console page polls: the threads and the log the deployed bot wrote to the shared state. It shows what customers wrote, so it answers only a
// request with the console token (SENT_CONSOLE_TOKEN), and the numbers in it are masked.
export async function GET(request: Request): Promise<Response> {
  const access = checkConsoleAccess(request.headers.get('authorization'));
  if (!access.ok) return Response.json({ error: access.message }, { status: access.status, headers: { 'cache-control': 'no-store' } });
  try {
    const { adapter } = await deployedBot();
    const snapshot = await buildSnapshot(adapter, { mode: 'live', bot: 'faq', now: Date.now() });
    return Response.json(snapshot, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    if (error instanceof StateRequiredError) return Response.json({ error: error.message }, { status: 503 });
    throw error;
  }
}
