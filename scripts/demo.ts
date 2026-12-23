import { startConsole } from '../examples/console/server.ts';

// The whole thing offline: the console, the example bot, the adapter and a mock of Sent in one process. Needs no account, no key and no .env.
//   PORT           the port of the console, default 3000
//   DEMO_STEP_MS   the time between two statuses of a reply, default 700 ms, so that each status can be watched
const bot = process.argv.includes('--echo') ? 'echo' : 'faq';
const port = Number(process.env.PORT ?? 3000);
const running = await startConsole({ mode: 'demo', bot, port, stepMs: Number(process.env.DEMO_STEP_MS ?? 700) });
console.log(`\nDemo on ${running.url}  (${bot} bot, simulated customer, mock of Sent at ${running.mock?.url})\nCtrl+C stops it.\n`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    running.close().finally(() => process.exit(0));
  });
}
