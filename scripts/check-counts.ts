import { readFileSync } from 'node:fs';

// Fails when a count in the README is not what a runner printed. CI runs it after each suite:
//   tsx scripts/check-counts.ts unit test.log          the line "ℹ tests N" of `npm test`
//   tsx scripts/check-counts.ts e2e e2e/test-results/results.json    the Chrome projects (chromium and phone)
//   tsx scripts/check-counts.ts smoke e2e/test-results/results.json  each of the engines projects
const ROOT = new URL('..', import.meta.url).pathname;
const readme = readFileSync(`${ROOT}README.md`, 'utf8');
const [kind, file] = process.argv.slice(2);

const claimed = (pattern: RegExp): number => {
  const match = pattern.exec(readme);
  if (!match) throw new Error(`The README has no line that matches ${pattern}`);
  return Number(match[1]);
};

interface Test {
  projectName: string;
  status: 'expected' | 'unexpected' | 'flaky' | 'skipped';
}
interface Suite {
  suites?: Suite[];
  specs?: { tests: Test[] }[];
}

function passedByProject(path: string): Map<string, number> {
  const counts = new Map<string, number>();
  const walk = (suite: Suite) => {
    for (const spec of suite.specs ?? []) for (const test of spec.tests) if (test.status === 'expected' || test.status === 'flaky') counts.set(test.projectName, (counts.get(test.projectName) ?? 0) + 1);
    for (const child of suite.suites ?? []) walk(child);
  };
  walk(JSON.parse(readFileSync(path, 'utf8')) as Suite);
  return counts;
}

function check(what: string, actual: number, expected: number): void {
  if (actual !== expected) {
    console.error(`${what}: the README says ${expected} and the runner printed ${actual}.`);
    process.exitCode = 1;
  } else {
    console.log(`${what}: ${actual}, as the README says.`);
  }
}

if (!file) throw new Error('Usage: check-counts.ts unit|e2e|smoke <file>');
if (kind === 'unit') {
  const match = /^(?:ℹ |# )tests (\d+)$/m.exec(readFileSync(file, 'utf8'));
  if (!match) throw new Error('No "ℹ tests N" line in the log');
  check('unit and integration tests', Number(match[1]), claimed(/`npm test`: (\d+) unit/));
} else if (kind === 'e2e') {
  const counts = passedByProject(file);
  check('Chrome tests', (counts.get('chromium') ?? 0) + (counts.get('phone') ?? 0), claimed(/Playwright on Chrome: (\d+) tests pass/));
} else if (kind === 'smoke') {
  const counts = passedByProject(file);
  for (const project of ['firefox', 'webkit', 'webkit-iphone']) check(`smoke tests on ${project}`, counts.get(project) ?? 0, claimed(/run a (\d+) test smoke subset/));
} else {
  throw new Error(`Unknown kind ${kind}`);
}
