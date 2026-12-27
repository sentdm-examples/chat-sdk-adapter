import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { Adapter, Chat } from 'chat';

const MAX_BODY_BYTES = 1024 * 1024;
const SHUTDOWN_GRACE_MS = 10_000;

// Turns a Node request into the web `Request` that Chat SDK handlers take, so the examples run without a web framework. In Next.js, Hono or any
// other framework the request is already a `Request`, and the route is one line: `bot.webhooks.sent(request, { waitUntil })`.
// A body over `maxBytes` is read and thrown away, not kept: the adapter refuses a body over 1 MiB, so there is no reason to hold more in memory.
export async function toRequest(req: IncomingMessage, base = 'http://localhost', maxBytes = MAX_BODY_BYTES + 1): Promise<Request> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).byteLength;
    if (size <= maxBytes + 65_536) chunks.push(chunk as Buffer);
  }
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) if (typeof value === 'string') headers.set(name, value);
  const method = req.method ?? 'GET';
  return new Request(new URL(req.url ?? '/', base), { method, headers, ...(method !== 'GET' && method !== 'HEAD' && { body: Buffer.concat(chunks) }) });
}

// Serves POST /webhooks/sent and GET /healthz for a bot. A query string does not change the route, a failure answers 500 and never stops the
// process, and SIGTERM (what Docker and Render send on a deploy) stops accepting requests and lets the replies in flight finish first.
export function serveWebhooks(bot: Chat<{ sent: Adapter }>, port: number): Server {
  const tasks = new Set<Promise<unknown>>();
  const waitUntil = (task: Promise<unknown>): void => {
    tasks.add(task);
    task.catch(console.error).finally(() => tasks.delete(task));
  };
  const server = createServer(async (req, res) => {
    try {
      const path = new URL(req.url ?? '/', 'http://localhost').pathname;
      if (path === '/healthz') {
        res.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
        return;
      }
      if (path !== '/webhooks/sent') {
        res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
        return;
      }
      const response = await bot.webhooks.sent(await toRequest(req), { waitUntil });
      res.writeHead(response.status, Object.fromEntries(response.headers)).end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      console.error('A request failed', error);
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain' });
      res.end('Internal error');
    }
  }).listen(port, () => console.log(`Listening on http://localhost:${port}/webhooks/sent`));

  const stop = (signal: string): void => {
    console.log(`${signal}: finishing the replies in flight, then stopping`);
    setTimeout(() => process.exit(1), SHUTDOWN_GRACE_MS).unref();
    // The callback runs when the last connection has ended, so every request that was in flight has handed its work to waitUntil by then.
    server.close(async () => {
      while (tasks.size > 0) await Promise.allSettled([...tasks]);
      await bot.shutdown().catch(console.error);
      process.exit(0);
    });
    server.closeIdleConnections();
  };
  const onTerm = (): void => stop('SIGTERM');
  const onInt = (): void => stop('SIGINT');
  process.once('SIGTERM', onTerm);
  process.once('SIGINT', onInt);
  server.once('close', () => {
    process.off('SIGTERM', onTerm);
    process.off('SIGINT', onInt);
  });
  return server;
}
