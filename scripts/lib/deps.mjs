import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * Parse the command line: `node script.mjs [repoDir] [config.json]`.
 * repoDir defaults to the current directory. The config defaults to design.config.json next to the scripts,
 * so the same call works from the kit folder and from scripts/ inside a repo.
 */
export function parseArgs(argv = process.argv.slice(2)) {
  const repo = resolve(argv[0] ?? process.cwd());
  const configPath = resolve(argv[1] ?? join(here, '..', 'design.config.json'));
  if (!existsSync(configPath)) throw new Error(`No config at ${configPath}. Copy design.config.example.json to design.config.json and edit it.`);
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  const fontsDir = resolve(repo, config.fontsDir ?? join(here, '..', 'fonts'));
  return { repo, config, configPath, fontsDir };
}

/** Load a package from the repo that is being designed, so the kit needs no node_modules of its own. */
export function fromRepo(repo, names) {
  const require = createRequire(join(repo, 'package.json'));
  const list = Array.isArray(names) ? names : [names];
  for (const name of list) {
    try {
      return require(name);
    } catch {
      // try the next name
    }
  }
  throw new Error(`Cannot load ${list.join(' or ')} from ${repo}. Run npm install there first.`);
}
