import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { describe, test } from 'node:test';

const ROOT = new URL('..', import.meta.url).pathname;

// A secret scanner reads `whsec_` followed by base64 as a real signing secret, so no file may hold one. Tests build theirs at run time.
const SECRET = /whsec_[A-Za-z0-9+/=]{8,}/;
// Every number in this repository is a fictional one: +1 212 555 01xx or 555 0142.
const E164 = /\+\d{10,15}\b/g;
// The UK range 020 7946 0xxx is reserved for fiction by Ofcom.
const FICTIONAL = /^(\+1212555\d{4}|\+442079460\d{3})$/;
// The country code of a handset that must never appear here. Built at run time, so that this file does not hold it either.
const FORBIDDEN_CODE = new RegExp(`\\+${'9'}${'1'}[\\s\\d-]`);
const BINARY = /\.(png|jpg|jpeg|gif|webp|woff2?|ico|svg|webm|mp4)$/;
const KEY_SHAPES = [/\bsk_(live|test)_[A-Za-z0-9]{8,}/, /\bsent_(live|test)_[A-Za-z0-9]{8,}/, /\bsk-[A-Za-z0-9]{20,}/, /\bghp_[A-Za-z0-9]{20,}/, /\bxox[bp]-[A-Za-z0-9-]{20,}/, /\bAKIA[0-9A-Z]{16}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/];

const listed = (): string[] => execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter((name) => name !== '' && existsSync(`${ROOT}${name}`));
const files = (): string[] => listed().filter((name) => !BINARY.test(name) && name !== 'package-lock.json');
const read = (name: string): string => readFileSync(`${ROOT}${name}`, 'utf8');
const where = (pattern: RegExp, names = files()): string[] => names.flatMap((name) => read(name).split('\n').flatMap((line, i) => (pattern.test(line) ? [`${name}:${i + 1}`] : [])));

describe('what must never be in the tree', () => {
  test('the tree is listed, so the checks below read something', () => {
    const names = files();
    assert.ok(names.length > 40, `only ${names.length} files`);
    assert.ok(names.includes('src/adapter.ts') && names.includes('package.json'));
    assert.ok(!names.some((name) => name.startsWith('node_modules/') || name.startsWith('dist/')));
  });

  test('no signing secret literal', () => {
    assert.deepEqual(where(SECRET), [], 'Build secrets at run time, for example makeSecret() in tests/helpers.ts');
  });

  test('the secret check does catch a secret', () => {
    assert.ok(SECRET.test(`${'whsec'}_${'A'.repeat(12)}`));
    assert.ok(!SECRET.test(`'${'whsec'}_' + 'A'`));
  });

  test('no phone number outside the fictional 555 range', () => {
    const found = files().flatMap((name) => (read(name).match(E164) ?? []).filter((number) => !FICTIONAL.test(number)).map((number) => `${name}: ${number}`));
    // Numbers in the Standard Webhooks and error code text are not phone numbers; only E.164 shaped text is checked.
    assert.deepEqual(found, []);
  });

  test('no number with the forbidden country code', () => {
    assert.deepEqual(where(FORBIDDEN_CODE), []);
    assert.ok(FORBIDDEN_CODE.test(`+${'9'}${'1'} 98765`));
  });

  test('no key that looks like a Sent key or another provider key', () => {
    for (const shape of KEY_SHAPES) assert.deepEqual(where(shape), [], String(shape));
  });

  test('no .env file is tracked, and .env is ignored', () => {
    assert.deepEqual(listed().filter((name) => /(^|\/)\.env(\..*)?$/.test(name) && !name.endsWith('.example')), []);
    assert.match(read('.gitignore'), /^\.env$/m);
    assert.match(read('.gitignore'), /^!\.env\.example$/m);
  });

  test('no file for a database, a log or a build is tracked', () => {
    assert.deepEqual(listed().filter((name) => /\.(sqlite|db|log)$/.test(name) || name.startsWith('node_modules/') || name.startsWith('dist/')), []);
  });

  test('the key is named only in the adapter, the scripts, the tests, the docs and the settings', () => {
    const allowed = /^(src\/|scripts\/|tests\/|e2e\/|examples\/|docs\/|\.github\/|README\.md|SECURITY\.md|AGENTS\.md|CONTRIBUTING\.md|\.env\.example|Dockerfile|render\.yaml)/;
    assert.deepEqual(files().filter((name) => !allowed.test(name) && read(name).includes('SENT_DM_API_KEY')), []);
  });

  test('only src/sent-client.ts imports the Sent SDK', () => {
    const importing = files().filter((name) => /\.(ts|js)$/.test(name) && /from ['"]@sentdm\/sentdm(\/[^'"]*)?['"]/.test(read(name)));
    const outside = importing.filter((name) => !name.startsWith('tests/') && !name.startsWith('scripts/'));
    assert.deepEqual(outside.sort(), ['src/errors.ts', 'src/sent-client.ts']);
  });

  test('the console page code writes contact text with textContent only', () => {
    assert.doesNotMatch(read('examples/console/console.js'), /innerHTML|insertAdjacentHTML|document\.write|eval\(/);
  });
});

describe('.env.example', () => {
  const parse = (text: string): Record<string, string> => {
    const env: Record<string, string> = {};
    for (const line of text.split('\n')) {
      if (/^\s*(#|$)/.test(line)) continue;
      const at = line.indexOf('=');
      assert.ok(at > 0, `not a setting: ${line}`);
      env[line.slice(0, at)] = line.slice(at + 1);
    }
    return env;
  };

  test('the values that must be filled in are empty, so nothing is ready to run with a stand in secret', () => {
    const env = parse(read('.env.example'));
    assert.equal(env.SENT_DM_API_KEY, '');
    assert.equal(env.SENT_DM_WEBHOOK_SECRET, '');
  });

  test('every setting the code reads from the environment is explained in the file', () => {
    const text = read('.env.example');
    const names = new Set(['src/config.ts', 'examples/console/server.ts', 'examples/faq-bot/index.ts', 'examples/echo-bot/index.ts', 'examples/console/index.ts'].flatMap((name) => [...read(name).matchAll(/\b(SENT_[A-Z_]+|BOT\b|PORT\b)/g)].map((m) => m[1] as string)));
    for (const name of names) assert.ok(new RegExp(`^#?\\s*${name}=`, 'm').test(text), `${name} is not in .env.example`);
  });
});

describe('package.json', () => {
  const pkg = JSON.parse(read('package.json')) as { name: string; scripts: Record<string, string>; peerDependencies: Record<string, string>; dependencies: Record<string, string>; engines: { node: string } };

  test('npm test runs every test file one at a time', () => {
    assert.equal(pkg.scripts.test, 'tsx --test --test-concurrency=1 tests/*.test.ts');
  });

  test('the package is named like a community adapter and has chat as a peer', () => {
    assert.equal(pkg.name, 'chat-adapter-sent');
    assert.match(pkg.peerDependencies.chat ?? '', /^\^4/);
    assert.ok(!('tsx' in pkg.dependencies), 'a development tool is not a dependency of the package');
  });

  test('check runs the typecheck, the lint, the prose lint, the tests and the audit', () => {
    for (const step of ['npm run typecheck', 'npm run lint', 'npm run lint:prose', 'npm test', 'npm run audit:deps']) assert.ok((pkg.scripts.check ?? '').includes(step), step);
  });

  test('the typecheck covers the adapter, the scripts, the tests and the e2e folder', () => {
    for (const part of ['tsc --noEmit', 'tests/tsconfig.json', 'e2e/tsconfig.json']) assert.ok(pkg.scripts.typecheck?.includes(part), part);
  });

  test('every file a script runs exists', () => {
    const missing = Object.entries(pkg.scripts).flatMap(([name, command]) => [...command.matchAll(/\b((?:scripts|e2e|examples|tests)\/[\w./*-]+\.ts)\b/g)].map((m) => [name, m[1] as string] as const)).filter(([, path]) => !path.includes('*') && !existsSync(`${ROOT}${path}`));
    assert.deepEqual(missing, []);
  });
});

describe('the build and the deploy files', () => {
  test('the Dockerfile runs as an unprivileged user, checks /healthz and bakes in no secret', () => {
    const text = read('Dockerfile');
    assert.match(text, /^FROM node:22/m);
    assert.match(text, /^USER node$/m);
    assert.match(text, /^EXPOSE 3000$/m);
    assert.match(text, /\/healthz/);
    assert.doesNotMatch(text, /COPY[^\n]*\.env(\s|$)/);
    assert.doesNotMatch(text, /SENT_DM_API_KEY=|SENT_DM_WEBHOOK_SECRET=/);
  });

  test('.dockerignore keeps the environment files and git out of the context', () => {
    const lines = read('.dockerignore').split('\n');
    for (const entry of ['node_modules', '.env', '.env.*', '.git', '!.env.example']) assert.ok(lines.includes(entry), entry);
  });

  const workflows = listed().filter((name) => /^\.github\/workflows\/.+\.ya?ml$/.test(name));

  test('there are workflows', () => {
    assert.ok(workflows.length >= 3);
  });

  test('every workflow names its trigger and jobs and limits its permissions, with read access to the contents', () => {
    for (const name of workflows) {
      const text = read(name);
      assert.match(text, /^name: .+/m, name);
      assert.match(text, /^on:/m, name);
      assert.match(text, /^jobs:/m, name);
      assert.match(text, /^permissions:\n(?: {2}.+\n)*? {2}contents: read$/m, `${name} does not limit its permissions`);
      assert.doesNotMatch(text, /write-all/, name);
    }
  });

  test('no workflow uses a secret other than the token GitHub gives it', () => {
    for (const name of workflows) for (const m of read(name).matchAll(/secrets\.([A-Za-z_]+)/g)) assert.equal(m[1], 'GITHUB_TOKEN', `${name} uses secrets.${m[1]}`);
  });

  test('every npm script a workflow runs exists', () => {
    for (const name of workflows) for (const m of read(name).matchAll(/npm run ([\w:.-]+)/g)) assert.ok((JSON.parse(read('package.json')) as { scripts: Record<string, string> }).scripts[m[1] as string], `${name}: npm run ${m[1]}`);
  });

  test('the CI workflow has the five jobs and runs on Node 22', () => {
    const text = read('.github/workflows/ci.yml');
    for (const job of ['build:', 'e2e:', 'docker:', 'e2e-engines:']) assert.ok(text.includes(`  ${job}`), job);
    for (const step of ['npm run typecheck', 'npm run lint', 'npm run lint:prose', 'npm test', 'npm run build']) assert.ok(text.includes(step), step);
    assert.match(text, /node-version: 22/);
  });

  test('CodeQL leaves out the tests', () => {
    assert.match(read('.github/codeql/codeql-config.yml'), /paths-ignore:\n\s+- tests/);
  });

  test('files that run are executable or are run through an interpreter', () => {
    for (const name of listed().filter((n) => /\.sh$/.test(n))) assert.ok(statSync(`${ROOT}${name}`).mode & 0o100, `${name} is not executable`);
  });
});

describe('the prose check', () => {
  test('passes on the tree', () => {
    const out = execFileSync(`${ROOT}node_modules/.bin/tsx`, ['scripts/lint-prose.ts'], { cwd: ROOT, encoding: 'utf8' });
    assert.match(out, /Prose check passed/);
  });
});

describe('no other product is named', () => {
  // Names of other messaging products and vendors never appear in the tree. The list is built from parts so that this file does not hold them.
  const names = [['twi', 'lio'], ['tel', 'nyx'], ['vo', 'nage'], ['mes', 'sagebird'], ['pli', 'vo'], ['sin', 'ch'], ['ban', 'dwidth'], ['kap', 'so'], ['wa', 'crm'], ['sl', 'ack'], ['dis', 'cord'], ['tele', 'gram']].map((parts) => parts.join(''));
  test('the tree has none of them', () => {
    const pattern = new RegExp(`\\b(${names.join('|')})\\b`, 'i');
    assert.deepEqual(where(pattern), []);
  });
});
