import SentDm from '@sentdm/sentdm';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setEnvValue } from './env-file.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

export const WEBHOOK_PATH = '/webhooks/sent';
export const WEBHOOK_NAME = 'Chat SDK bot';

type WebhookCreateParams = Parameters<SentDm['webhooks']['create']>[0];
type WebhookRecord = { id?: string | undefined; endpoint_url?: string | undefined; signing_secret?: string | null | undefined };

export interface WebhookClient {
  webhooks: {
    create(params: WebhookCreateParams): PromiseLike<{ data?: WebhookRecord | null }>;
    list(): AsyncIterable<WebhookRecord>;
  };
}

export class SetupError extends Error {}

export interface Registration {
  id: string;
  endpointUrl: string;
  signingSecret: string;
}

const LOCAL_HOSTS: Record<string, true> = { localhost: true, '127.0.0.1': true, '[::1]': true };

export function webhookEndpoint(input: string): string {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new SetupError(`"${input}" is not a valid URL. Use the public address of this app, for example https://bot.example.com`);
  }
  const local = LOCAL_HOSTS[url.hostname] === true;
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new SetupError('The webhook URL must start with https://. Plain http is accepted only for localhost.');
  }
  if (url.username || url.password) throw new SetupError('The webhook URL must not contain credentials.');
  if (url.search || url.hash) throw new SetupError('Give the base address only, without a query string or fragment.');
  const base = url.pathname.replace(/\/+$/, '').replace(new RegExp(`${WEBHOOK_PATH}$`), '');
  return `${url.origin}${base}${WEBHOOK_PATH}`;
}

// Sent shows a signing secret only when a webhook is created, so an existing webhook for the address is never replaced here:
// its secret could not be read again and a second one would deliver every event twice.
export async function registerWebhook(client: WebhookClient, publicUrl: string, options: { inheritable?: boolean } = {}): Promise<Registration> {
  const endpointUrl = webhookEndpoint(publicUrl);

  for await (const webhook of client.webhooks.list()) {
    if (webhook.endpoint_url === endpointUrl) {
      throw new SetupError(
        `A webhook for ${endpointUrl} already exists${webhook.id ? ` (${webhook.id})` : ''}, so no second one was created. ` +
          'Sent shows a signing secret only when a webhook is created. Delete the old webhook in the Sent dashboard and run this command again, or rotate its secret there.',
      );
    }
  }

  const response = await client.webhooks.create({
    display_name: WEBHOOK_NAME,
    endpoint_url: endpointUrl,
    event_types: ['message', 'contact'],
    ...(options.inheritable ? { is_inheritable: true } : {}),
  });
  const created = response.data;
  if (!created?.id || !created.signing_secret) throw new SetupError('Sent created the webhook but did not return a signing secret.');
  return { id: created.id, endpointUrl: created.endpoint_url ?? endpointUrl, signingSecret: created.signing_secret };
}

export interface Args {
  command: string | undefined;
  url: string | undefined;
  writeEnv: boolean;
  inheritable: boolean;
}

export function parseArgs(argv: string[]): Args {
  const positional = argv.filter((arg) => !arg.startsWith('--'));
  return {
    command: positional[0],
    url: positional[1],
    writeEnv: argv.includes('--write-env'),
    inheritable: argv.includes('--inheritable'),
  };
}

export const USAGE = `Usage:
  npm run setup:webhook -- <public-url> [--write-env] [--inheritable]

  <public-url>   The public address of this app, for example https://bot.example.com
  --write-env    Also save the signing secret to .env as SENT_DM_WEBHOOK_SECRET
  --inheritable  Also deliver the events of every sender profile of the organization to this webhook

The webhook posts message and contact events to <public-url>/webhooks/sent. When a webhook for that address
already exists nothing is created: Sent shows the signing secret only once, at creation.`;

export interface RunDeps {
  createClient?: (apiKey: string) => WebhookClient;
  log?: (line: string) => void;
  error?: (line: string) => void;
  envFile?: string;
}

export async function run(argv: string[], env: Record<string, string | undefined>, deps: RunDeps = {}): Promise<number> {
  const log = deps.log ?? console.log;
  const error = deps.error ?? console.error;
  const createClient = deps.createClient ?? ((apiKey: string) => new SentDm({ apiKey }) as unknown as WebhookClient);
  // npm passes the command word "webhook" first; the address is the first argument that is not a flag.
  const args = parseArgs(argv);
  const url = args.command === 'webhook' ? args.url : args.command;

  if (!url) {
    error(USAGE);
    return 1;
  }
  const apiKey = env.SENT_DM_API_KEY;
  if (!apiKey) {
    error('SENT_DM_API_KEY is not set. Add the organization key to .env first.');
    return 1;
  }

  try {
    const result = await registerWebhook(createClient(apiKey), url, { inheritable: args.inheritable });
    log(`Webhook registered: ${result.endpointUrl}`);
    log(`It receives message and contact events for the organization${args.inheritable ? ' and for every sender profile' : ''}.`);
    if (args.writeEnv) {
      setEnvValue(deps.envFile ?? join(ROOT, '.env'), 'SENT_DM_WEBHOOK_SECRET', result.signingSecret);
      log('The signing secret was saved to .env as SENT_DM_WEBHOOK_SECRET.');
    }
    log('');
    log('Signing secret (shown once, Sent does not show it again):');
    log(`  ${result.signingSecret}`);
    log('');
    log('Put it in .env, or in your host settings, as:');
    log('  SENT_DM_WEBHOOK_SECRET=<the secret above>');
    log('Then restart the app. Without it, POST /webhooks/sent answers 503.');
    return 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    error(message.split(apiKey).join('[redacted]'));
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await run(process.argv.slice(2), process.env));
}
