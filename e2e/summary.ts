import { appendFileSync, readFileSync } from 'node:fs';

// Prints how many tests of each project passed, failed, flaked or were skipped, from the JSON report of a run (e2e/test-results/results.json, which every
// run writes). In GitHub Actions the table is added to the job summary too.
interface Test {
  projectName: string;
  status: 'expected' | 'unexpected' | 'flaky' | 'skipped';
}
interface Suite {
  suites?: Suite[];
  specs?: { tests: Test[] }[];
}

const file = process.argv[2] ?? new URL('./test-results/results.json', import.meta.url).pathname;
const report = JSON.parse(readFileSync(file, 'utf8')) as Suite;
const counts = new Map<string, Record<Test['status'], number>>();

const walk = (suite: Suite) => {
  for (const spec of suite.specs ?? []) {
    for (const test of spec.tests) {
      const entry = counts.get(test.projectName) ?? { expected: 0, unexpected: 0, flaky: 0, skipped: 0 };
      entry[test.status] += 1;
      counts.set(test.projectName, entry);
    }
  }
  for (const child of suite.suites ?? []) walk(child);
};
walk(report);

const lines = ['| Project | Passed | Flaky | Failed | Skipped |', '| --- | ---: | ---: | ---: | ---: |'];
for (const [project, entry] of counts) lines.push(`| ${project} | ${entry.expected} | ${entry.flaky} | ${entry.unexpected} | ${entry.skipped} |`);
const total = [...counts.values()].reduce((sum, entry) => sum + entry.expected + entry.flaky, 0);
const failed = [...counts.values()].reduce((sum, entry) => sum + entry.unexpected, 0);
lines.push('', failed > 0 ? `${total} tests passed and ${failed} failed.` : `${total} tests passed.`);
console.log(lines.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## End to end tests\n\n${lines.join('\n')}\n`);
if (failed > 0) process.exitCode = 1;
