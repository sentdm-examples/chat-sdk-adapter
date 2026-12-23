import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { describe, test } from 'node:test';

const ROOT = new URL('..', import.meta.url).pathname;
const listed = (): string[] => execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter((name) => name !== '' && existsSync(`${ROOT}${name}`));
const read = (name: string): string => readFileSync(`${ROOT}${name}`, 'utf8');
const markdown = (): string[] => listed().filter((name) => name.endsWith('.md'));

// The anchor GitHub makes for a heading.
export const slug = (heading: string): string =>
  heading
    .trim()
    .toLowerCase()
    .replace(/[`*_~]/g, '')
    .replace(/[^\p{L}\p{N} -]/gu, '')
    .replace(/ /g, '-');

const headings = (text: string): string[] => {
  const found: string[] = [];
  let fenced = false;
  for (const line of text.split('\n')) {
    if (/^```/.test(line)) fenced = !fenced;
    const match = !fenced && /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (match) found.push(slug(match[1] as string));
  }
  return found;
};

const links = (text: string): string[] => {
  const out: string[] = [];
  let fenced = false;
  for (const line of text.split('\n')) {
    if (/^```/.test(line)) fenced = !fenced;
    if (fenced) continue;
    for (const m of line.replace(/`[^`]*`/g, '').matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) out.push(m[1] as string);
  }
  return out;
};

export interface TreeEntry {
  path: string;
  directory: boolean;
  depth: number;
}

// Reads the project tree of the README: a fenced block of lines like `│   ├── name/   What it holds`. A line may name several
// entries separated by a comma and a space. The description starts after two or more spaces.
export function parseTree(text: string): TreeEntry[] {
  const block = [...text.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map((m) => m[1] as string).find((body) => /[├└]──/.test(body));
  if (!block) return [];
  const parents: string[] = [];
  const entries: TreeEntry[] = [];
  for (const line of block.split('\n')) {
    const match = /^((?:│ {3}| {4})*)[├└]── (.*)$/.exec(line);
    if (!match) continue;
    const depth = (match[1] as string).length / 4;
    const names = (match[2] as string).split(/\s{2,}/)[0]?.split(', ') ?? [];
    for (const raw of names) {
      const directory = raw.endsWith('/');
      const name = directory ? raw.slice(0, -1) : raw;
      const path = [...parents.slice(0, depth), name].join('/');
      entries.push({ path, directory, depth });
      if (names.length === 1) parents[depth] = name;
    }
  }
  return entries;
}

describe('the checkers themselves', () => {
  test('slug follows the rule GitHub uses for anchors', () => {
    assert.equal(slug('Run it offline'), 'run-it-offline');
    assert.equal(slug('What `npm run demo` does, in short'), 'what-npm-run-demo-does-in-short');
    assert.equal(slug('Sign in (and out)'), 'sign-in-and-out');
    assert.equal(slug('A - B'), 'a---b');
  });

  test('headings skips fenced code, which may hold comments that look like headings', () => {
    assert.deepEqual(headings('# One\n```\n# not a heading\n```\n## Two ##\n'), ['one', 'two']);
  });

  test('links finds inline links and images, and skips code', () => {
    assert.deepEqual(links('See [a](docs/a.md#x) and ![img](docs/i.png "t"). Code `[b](no.md)`.\n```\n[c](no.md)\n```\n'), ['docs/a.md#x', 'docs/i.png']);
  });

  test('parseTree reads nested entries, grouped names and descriptions', () => {
    const sample = [
      '```text',
      'chat-sdk-adapter/',
      '├── app/',
      '│   ├── api/                    The routes',
      '│   │   └── session/route.ts    Sign in',
      '│   └── page.tsx, layout.tsx    Pages',
      '├── src/',
      '│   └── config.ts',
      '└── package.json                Scripts',
      '```',
    ].join('\n');
    assert.deepEqual(parseTree(sample), [
      { path: 'app', directory: true, depth: 0 },
      { path: 'app/api', directory: true, depth: 1 },
      { path: 'app/api/session/route.ts', directory: false, depth: 2 },
      { path: 'app/page.tsx', directory: false, depth: 1 },
      { path: 'app/layout.tsx', directory: false, depth: 1 },
      { path: 'src', directory: true, depth: 0 },
      { path: 'src/config.ts', directory: false, depth: 1 },
      { path: 'package.json', directory: false, depth: 0 },
    ]);
  });

  test('parseTree finds nothing when the README has no tree', () => {
    assert.deepEqual(parseTree('# chat-sdk-adapter\n\nText.\n'), []);
  });
});

describe('links in the markdown files', () => {
  const files = markdown();

  test('there are markdown files to check', () => {
    assert.ok(files.includes('README.md'));
  });

  test('every relative link points at a file or directory that exists', () => {
    const broken: string[] = [];
    for (const file of files) {
      for (const target of links(read(file))) {
        if (/^([a-z]+:|#|\/\/)/i.test(target)) continue;
        const path = decodeURIComponent(target.split('#')[0] as string);
        if (path === '') continue;
        if (!existsSync(join(ROOT, dirname(file), path))) broken.push(`${file}: ${target}`);
      }
    }
    assert.deepEqual(broken, []);
  });

  test('every anchor points at a heading of the file it names', () => {
    const broken: string[] = [];
    for (const file of files) {
      for (const target of links(read(file))) {
        const [path, anchor] = target.split('#') as [string, string | undefined];
        if (!anchor || /^[a-z]+:/i.test(path)) continue;
        const resolved = path === '' ? file : normalize(join(dirname(file), decodeURIComponent(path)));
        if (!resolved.endsWith('.md') || !existsSync(`${ROOT}${resolved}`)) continue;
        if (!headings(read(resolved)).includes(anchor.toLowerCase())) broken.push(`${file}: ${target}`);
      }
    }
    assert.deepEqual(broken, []);
  });

  test('only https links go to other sites, and none is a plain http link to a real host', () => {
    const insecure = files.flatMap((file) => links(read(file)).filter((t) => /^http:\/\//i.test(t) && !/^http:\/\/(localhost|127\.0\.0\.1)/.test(t)).map((t) => `${file}: ${t}`));
    assert.deepEqual(insecure, []);
  });

  test('a file path in backticks names a file that exists', () => {
    const missing: string[] = [];
    for (const file of files) {
      for (const m of read(file).matchAll(/`((?:src|scripts|tests|e2e|docs|examples|public)\/[\w./[\]-]+\.(?:ts|tsx|md|json|js|css|svg|png|gif|yml))`/g)) {
        if (!existsSync(`${ROOT}${m[1]}`)) missing.push(`${file}: ${m[1]}`);
      }
    }
    assert.deepEqual(missing, []);
  });

  test('the docs folder holds guides that the README or another guide links to', { skip: read('README.md').split('\n').length < 20 ? 'The README is not written yet.' : false }, () => {
    const all = files;
    const linked = new Set(all.flatMap((file) => links(read(file)).map((t) => normalize(join(dirname(file), t.split('#')[0] as string)))));
    const orphans = all.filter((name) => name.startsWith('docs/') && name !== 'docs/README.md' && !linked.has(name));
    assert.deepEqual(orphans, []);
  });
});

describe('scripts that the docs name', () => {
  const scripts = (JSON.parse(read('package.json')) as { scripts: Record<string, string> }).scripts;
  const documents = (): string[] => markdown().concat(listed().filter((name) => /^\.github\/workflows\//.test(name) || name === 'Dockerfile'));

  test('every `npm run <name>` exists in package.json', () => {
    const missing: string[] = [];
    for (const file of documents()) for (const m of read(file).matchAll(/npm run ([a-z][\w:.-]*)/g)) if (!scripts[m[1] as string]) missing.push(`${file}: npm run ${m[1]}`);
    assert.deepEqual(missing, []);
  });

  test('npm test and npm start are scripts too, when named', () => {
    for (const file of documents()) {
      const text = read(file);
      if (/\bnpm test\b/.test(text)) assert.ok(scripts.test, file);
      if (/\bnpm start\b/.test(text)) assert.ok(scripts.start, file);
    }
  });
});

describe('the project tree of the README', () => {
  const text = read('README.md');
  const entries = parseTree(text);
  const skip = entries.length === 0 ? 'The README has no project tree yet.' : false;

  test('every entry exists, as a directory when it ends with a slash', { skip }, () => {
    const wrong = entries.flatMap((entry) => {
      if (/[*…]|^\.\.\./.test(entry.path)) return [];
      const full = `${ROOT}${entry.path}`;
      if (!existsSync(full)) return [`${entry.path} does not exist`];
      if (entry.directory !== statSync(full).isDirectory()) return [`${entry.path} is ${entry.directory ? 'not a directory' : 'a directory'}`];
      return [];
    });
    assert.deepEqual(wrong, []);
  });

  test('every top level folder of the repository is in it', { skip }, () => {
    const folders = new Set(listed().filter((name) => name.includes('/')).map((name) => name.split('/')[0] as string));
    const shown = new Set(entries.filter((e) => e.depth === 0).map((e) => e.path));
    assert.deepEqual([...folders].filter((folder) => !shown.has(folder)), []);
  });

  test('every file of src is in it', { skip }, () => {
    const shown = new Set(entries.map((e) => e.path));
    assert.deepEqual(listed().filter((name) => /^src\/[^/]+$/.test(name) && !shown.has(name)), []);
  });
});
