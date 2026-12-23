import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { Adapter, Chat } from 'chat';

// Turns a Node request into the web `Request` that Chat SDK handlers take, so the examples run without a web framework. In Next.js, Hono or any
// other framework the request is already a `Request`, and the route is one line: `bot.webhooks.sent(request, { waitUntil })`.
export async function toRequest(req: IncomingMessage, base = 'http://localhost'): Promise<Request> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) if (typeof value === 'string') headers.set(name, value);
  const method = req.method ?? 'GET';
  return new Request(new URL(req.url ?? '/', base), { method, headers, ...(method !== 'GET' && method !== 'HEAD' && { body: Buffer.concat(chunks) }) });
}

// Serves POST /webhooks/sent and GET /healthz for a bot.
export function serveWebhooks(bot: Chat<{ sent: Adapter }>, port: number): Server {
  return createServer(async (req, res) => {
    if (req.url === '/healthz') {
      res.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
      return;
    }
    if (req.url !== '/webhooks/sent') {
      res.writeHead(404).end('Not found');
      return;
    }
    const response = await bot.webhooks.sent(await toRequest(req), { waitUntil: (task: Promise<unknown>) => void task.catch(console.error) });
    res.writeHead(response.status, Object.fromEntries(response.headers)).end(Buffer.from(await response.arrayBuffer()));
  }).listen(port, () => console.log(`Listening on http://localhost:${port}/webhooks/sent`));
}
