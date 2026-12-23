import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parse } from 'yaml';

// The deploy files cannot be run in a test, so these pin what the hosts read: the Render blueprint, the Dockerfile Render builds, vercel.json,
// .vercelignore, .env.example and the two buttons of the README. The blueprint is also validated against Render's published JSON schema
// (https://render.com/schema/render.yaml.json) by hand, and docs/testing-record.md says when.

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const exists = (path: string) => existsSync(new URL(`../${path}`, import.meta.url));

interface EnvVar {
  key: string;
  value?: string;
  sync?: boolean;
  generateValue?: boolean;
}
interface Blueprint {
  services: { type: string; name: string; runtime: string; plan: string; healthCheckPath: string; envVars: EnvVar[] }[];
}

const blueprint = parse(read('render.yaml')) as Blueprint;
const service = blueprint.services[0]!;
const env = (key: string) => service.envVars.find((entry) => entry.key === key);
const example = read('.env.example');
const REPOSITORY = 'https://github.com/sentdm-examples/chat-sdk-adapter';

// The plan ids that Render's blueprint schema lists for a web service, without the free plan.
const WEB_PLANS = ['starter', 'standard', 'pro', 'pro plus', 'pro max', 'pro ultra', '0.5c-512mb', '1c-2g', '2c-4g', '2c-8g', '2c-16g', '4c-8g', '4c-16g', '4c-32g', '8c-16g', '8c-32g', '8c-64g', '12c-24g', '12c-48g', '12c-96g'];

test('the blueprint is one Docker web service with the health check the example bot serves', () => {
  assert.equal(blueprint.services.length, 1);
  assert.equal(service.type, 'web');
  assert.equal(service.runtime, 'docker');
  assert.equal(service.healthCheckPath, '/healthz');
  assert.match(read('examples/serve.ts'), /\/healthz/);
  assert.match(read('Dockerfile'), /examples\/faq-bot\/index\.ts/);
});

test('the plan is a paid plan, because a free web service sleeps and would delay the first webhook', () => {
  assert.ok(WEB_PLANS.includes(service.plan), service.plan);
  assert.notEqual(service.plan, 'free');
});

test('the secrets are asked for and never written into the file', () => {
  for (const key of ['SENT_DM_API_KEY', 'SENT_DM_WEBHOOK_SECRET']) {
    assert.equal(env(key)?.sync, false, key);
    assert.equal(env(key)?.value, undefined, key);
  }
  assert.doesNotMatch(read('render.yaml'), /whsec_[A-Za-z0-9+/=]{8,}/);
});

test('a first deploy is sandbox, on the port the image listens on', () => {
  assert.equal(env('SENT_SANDBOX')?.value, 'true');
  const imagePort = /^\s+PORT=(\d+)/m.exec(read('Dockerfile'))?.[1];
  assert.ok(imagePort);
  assert.equal(env('PORT')?.value, imagePort);
  assert.match(read('Dockerfile'), new RegExp(`EXPOSE ${imagePort}`));
});

test('every variable of the blueprint is in .env.example and is one the code reads', () => {
  const code = [read('src/config.ts'), read('examples/serve.ts'), read('examples/faq-bot/index.ts')].join('\n');
  for (const { key } of service.envVars) {
    assert.match(example, new RegExp(`^#? ?${key}=`, 'm'), `${key} is missing from .env.example`);
    assert.ok(code.includes(key), `${key} is not read by the code`);
  }
});

test('the Dockerfile makes /app readable for the node user and checks the health route', () => {
  const docker = read('Dockerfile');
  assert.match(docker, /chmod -R a\+rX \/app/);
  assert.match(docker, /HEALTHCHECK[^\n]*\/healthz/);
  assert.ok(docker.indexOf('chmod -R a+rX /app') > docker.lastIndexOf('COPY '), 'the chmod has to come after the last COPY');
});

test('vercel.json rewrites the webhook and health addresses to the functions, builds the console files and has no framework', () => {
  const vercel = JSON.parse(read('vercel.json')) as { framework: unknown; regions: string[]; buildCommand: string; outputDirectory: string; rewrites: { source: string; destination: string }[] };
  assert.equal(vercel.framework, null, 'render.yaml makes the Vercel CLI pick the services preset unless the framework is named');
  assert.deepEqual(vercel.regions, ['iad1']);
  assert.deepEqual(vercel.rewrites, [
    { source: '/webhooks/sent', destination: '/api/webhooks/sent' },
    { source: '/healthz', destination: '/api/healthz' },
  ]);
  assert.equal(vercel.outputDirectory, 'public');
  assert.match(vercel.buildCommand, /scripts\/vercel-build\.ts/);
  for (const path of ['api/webhooks/sent.ts', 'api/healthz.ts', 'api/state.ts', 'scripts/vercel-build.ts']) assert.ok(exists(path), path);
});

test('the routes are one function each with no state of their own, and the bot of the routes needs a database on Vercel', () => {
  for (const path of ['api/webhooks/sent.ts', 'api/healthz.ts', 'api/state.ts']) {
    const source = read(path);
    assert.match(source, /export (async )?function (GET|POST)\(/, path);
    assert.doesNotMatch(source, /createMemoryState/, path);
  }
  assert.match(read('examples/vercel/bot.ts'), /StateRequiredError/);
  assert.match(read('examples/state.ts'), /POSTGRES_URL/);
});

test('.vercelignore keeps .env and the secrets out of an upload and keeps what the functions import', () => {
  const ignore = read('.vercelignore').split('\n');
  for (const line of ['.env', '.env.*', '!.env.example', 'node_modules']) assert.ok(ignore.includes(line), line);
  for (const kept of ['src', 'examples', 'api', 'scripts', 'public']) assert.ok(!ignore.includes(kept) && !ignore.includes(`${kept}/`), kept);
});

test('the built console files are not committed, and the font is', () => {
  const gitignore = read('.gitignore');
  for (const file of ['public/index.html', 'public/console.css', 'public/console.js']) assert.ok(gitignore.includes(file), file);
  assert.ok(exists('public/fonts/inter-latin-wght-normal.woff2'));
});

const readme = read('README.md');
const hrefs = [...readme.matchAll(/<a href="(https:\/\/(?:render\.com|vercel\.com)[^"]+)"/g)].map((match) => match[1] as string);
const vercelButton = () => new URL(hrefs.find((href) => href.startsWith('https://vercel.com/new/clone')) as string);

test('the README has one Render button and one Vercel button, both for this repository', () => {
  assert.equal(hrefs.length, 2);
  assert.equal(hrefs.find((href) => href.startsWith('https://render.com/deploy')), `https://render.com/deploy?repo=${REPOSITORY}`);
  const vercel = vercelButton();
  assert.equal(vercel.searchParams.get('repository-url'), REPOSITORY);
  assert.equal(vercel.searchParams.get('project-name'), 'chat-sdk-adapter');
  assert.equal(vercel.searchParams.get('repository-name'), 'chat-sdk-adapter');
  assert.match(readme, /deploy-to-render-button\.svg/);
  assert.match(readme, /vercel\.com\/button/);
});

test('the Vercel button asks for names that .env.example and the blueprint hold, never for the webhook secret, and adds the Neon database', () => {
  const url = vercelButton();
  const asked = (url.searchParams.get('env') ?? '').split(',');
  assert.deepEqual(asked, ['SENT_DM_API_KEY', 'SENT_SANDBOX']);
  for (const key of asked) {
    assert.match(example, new RegExp(`^#? ?${key}=`, 'm'), `${key} is missing from .env.example`);
    assert.ok(env(key), `${key} is not in the blueprint`);
  }
  assert.ok(!asked.includes('SENT_DM_WEBHOOK_SECRET'), 'the webhook secret exists only after the first deploy');
  assert.deepEqual(JSON.parse(url.searchParams.get('stores') ?? '[]'), [{ type: 'integration', integrationSlug: 'neon', productSlug: 'neon' }]);
  assert.ok((url.searchParams.get('envDescription') ?? '').length > 40);
  assert.match(example, /POSTGRES_URL/);
});

test('the env link of the Vercel button points at a heading that exists', () => {
  const link = new URL(vercelButton().searchParams.get('envLink') as string);
  assert.equal(link.origin + link.pathname, `${REPOSITORY}/blob/main/docs/going-live.md`);
  assert.match(read('docs/going-live.md'), new RegExp(`^### ${link.hash.slice(1)}$`, 'im'));
});

test('the README says the first deploy is sandbox and that the webhook comes second', () => {
  assert.match(readme, /`SENT_SANDBOX` is `true`/);
  assert.match(readme, /### The webhook comes second/);
  assert.match(readme, /npm run setup:webhook -- https:\/\/your-address --write-env/);
});
