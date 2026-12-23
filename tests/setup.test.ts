import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { parseArgs, registerWebhook, run, type WebhookClient, webhookEndpoint } from '../scripts/setup.ts';

const API_KEY = 'sent_test_fake_key_0000';
const URL_BASE = 'https://bot.example.com';
// Built at run time so that no signing secret literal is in the tree.
const SECRET = ['whsec', 'fakeSecretForTests'].join('_');

interface Fake {
  client: WebhookClient;
  created: Record<string, unknown>[];
}

function fakeClient(existing: { id: string; endpoint_url: string }[] = [], options: { secret?: string | null; failCreate?: Error } = {}): Fake {
  const created: Record<string, unknown>[] = [];
  const client: WebhookClient = {
    webhooks: {
      async *list() {
        for (const webhook of existing) yield webhook;
      },
      async create(params) {
        if (options.failCreate) throw options.failCreate;
        created.push({ ...params });
        return { data: { id: 'wh_new', endpoint_url: params.endpoint_url, signing_secret: options.secret === undefined ? SECRET : options.secret } };
      },
    },
  };
  return { client, created };
}

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, deps: { log: (line: string) => out.push(line), error: (line: string) => err.push(line) } };
}

describe('webhookEndpoint', () => {
  test('appends the webhook path to an https address, with or without a trailing slash or the path itself', () => {
    assert.equal(webhookEndpoint(URL_BASE), `${URL_BASE}/webhooks/sent`);
    assert.equal(webhookEndpoint(`${URL_BASE}/`), `${URL_BASE}/webhooks/sent`);
    assert.equal(webhookEndpoint(`${URL_BASE}/webhooks/sent`), `${URL_BASE}/webhooks/sent`);
    assert.equal(webhookEndpoint(`${URL_BASE}/app/`), `${URL_BASE}/app/webhooks/sent`);
  });

  test('accepts http only for localhost', () => {
    assert.equal(webhookEndpoint('http://localhost:3000'), 'http://localhost:3000/webhooks/sent');
    assert.throws(() => webhookEndpoint('http://bot.example.com'), /https/);
  });

  test('rejects other schemes, credentials, queries and text that is not a URL', () => {
    assert.throws(() => webhookEndpoint('ftp://bot.example.com'), /https/);
    assert.throws(() => webhookEndpoint('https://user:pass@bot.example.com'), /credentials/);
    assert.throws(() => webhookEndpoint(`${URL_BASE}?a=1`), /query/);
    assert.throws(() => webhookEndpoint('bot.example.com'), /not a valid URL/);
  });
});

describe('parseArgs', () => {
  test('reads the command, the address and the flags in any order', () => {
    assert.deepEqual(parseArgs(['webhook', '--write-env', URL_BASE, '--inheritable']), { command: 'webhook', url: URL_BASE, writeEnv: true, inheritable: true });
    assert.deepEqual(parseArgs(['webhook', URL_BASE]), { command: 'webhook', url: URL_BASE, writeEnv: false, inheritable: false });
  });
});

describe('registerWebhook', () => {
  test('subscribes to message and contact events under the display name of the bot', async () => {
    const fake = fakeClient();
    const result = await registerWebhook(fake.client, URL_BASE);
    assert.equal(result.signingSecret, SECRET);
    assert.deepEqual(fake.created, [{ display_name: 'Chat SDK bot', endpoint_url: `${URL_BASE}/webhooks/sent`, event_types: ['message', 'contact'] }]);
  });

  test('--inheritable asks Sent to deliver the events of sender profiles too', async () => {
    const fake = fakeClient();
    await registerWebhook(fake.client, URL_BASE, { inheritable: true });
    assert.equal(fake.created[0]?.is_inheritable, true);
  });

  test('lists first and refuses to create a second webhook for the same address', async () => {
    const fake = fakeClient([{ id: 'wh_old', endpoint_url: `${URL_BASE}/webhooks/sent` }]);
    await assert.rejects(registerWebhook(fake.client, URL_BASE), /already exists.*wh_old/s);
    assert.deepEqual(fake.created, []);
  });

  test('a webhook for another address does not block a new one', async () => {
    const fake = fakeClient([{ id: 'wh_other', endpoint_url: 'https://other.example.com/webhooks/sent' }]);
    await registerWebhook(fake.client, URL_BASE);
    assert.equal(fake.created.length, 1);
  });

  test('fails when Sent returns no signing secret', async () => {
    await assert.rejects(registerWebhook(fakeClient([], { secret: null }).client, URL_BASE), /signing secret/);
  });

  test('an invalid address never reaches Sent', async () => {
    const fake = fakeClient();
    await assert.rejects(registerWebhook(fake.client, 'http://bot.example.com'));
    assert.deepEqual(fake.created, []);
  });
});

describe('run', () => {
  test('prints the signing secret once with instructions and never the API key', async () => {
    const { out, err, deps } = capture();
    const code = await run(['webhook', URL_BASE], { SENT_DM_API_KEY: API_KEY }, { ...deps, createClient: () => fakeClient().client });
    assert.equal(code, 0);
    const text = out.join('\n');
    assert.equal(text.split(SECRET).length - 1, 1);
    assert.match(text, /SENT_DM_WEBHOOK_SECRET/);
    assert.ok(!text.includes(API_KEY));
    assert.deepEqual(err, []);
  });

  test('passes the API key to the client factory', async () => {
    let received = '';
    await run(['webhook', URL_BASE], { SENT_DM_API_KEY: API_KEY }, {
      ...capture().deps,
      createClient: (key) => {
        received = key;
        return fakeClient().client;
      },
    });
    assert.equal(received, API_KEY);
  });

  test('exits with an error and prints no secret when the API key is missing', async () => {
    const { out, err, deps } = capture();
    const code = await run(['webhook', URL_BASE], {}, { ...deps, createClient: () => fakeClient().client });
    assert.equal(code, 1);
    assert.match(err.join('\n'), /SENT_DM_API_KEY is not set/);
    assert.deepEqual(out, []);
  });

  test('prints the usage when the address is missing', async () => {
    const { err, deps } = capture();
    assert.equal(await run([], { SENT_DM_API_KEY: API_KEY }, deps), 1);
    assert.equal(await run(['webhook'], { SENT_DM_API_KEY: API_KEY }, deps), 1);
    assert.match(err[0] ?? '', /Usage/);
  });

  test('redacts the API key from an error message', async () => {
    const { err, deps } = capture();
    const code = await run(['webhook', URL_BASE], { SENT_DM_API_KEY: API_KEY }, { ...deps, createClient: () => fakeClient([], { failCreate: new Error(`401 invalid key ${API_KEY}`) }).client });
    assert.equal(code, 1);
    assert.ok(!err.join('\n').includes(API_KEY));
    assert.match(err.join('\n'), /\[redacted\]/);
  });

  test('--write-env saves the secret to the given file and only when asked', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'setup-'));
    const file = join(dir, '.env');
    await run(['webhook', URL_BASE, '--write-env'], { SENT_DM_API_KEY: API_KEY }, { ...capture().deps, envFile: file, createClient: () => fakeClient().client });
    assert.equal(readFileSync(file, 'utf8'), `SENT_DM_WEBHOOK_SECRET=${SECRET}\n`);
    const other = join(dir, 'other.env');
    await run(['webhook', URL_BASE], { SENT_DM_API_KEY: API_KEY }, { ...capture().deps, envFile: other, createClient: () => fakeClient().client });
    assert.throws(() => readFileSync(other, 'utf8'));
  });

  test('an existing webhook gives a non zero exit and no secret', async () => {
    const { out, err, deps } = capture();
    const existing = [{ id: 'wh_old', endpoint_url: `${URL_BASE}/webhooks/sent` }];
    assert.equal(await run(['webhook', URL_BASE], { SENT_DM_API_KEY: API_KEY }, { ...deps, createClient: () => fakeClient(existing).client }), 1);
    assert.match(err.join('\n'), /already exists/);
    assert.deepEqual(out, []);
  });
});
