#!/usr/bin/env node
// Prints the hero block of the README from hero.template.txt and the config: banner, H1, one bold sentence, the pill nav,
// the badge row and the three 'What you get' bullets. Paste it at the top of README.md. Run make-pills first for the pill files.
// Usage: node scripts/make-hero.mjs [repoDir] [config.json]
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from './lib/deps.mjs';
import { badgeHtml } from './lib/badges.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const { repo, config, configPath } = parseArgs();
const pills = execFileSync('node', [join(here, 'make-pills.mjs'), repo, configPath], { encoding: 'utf8' }).trimEnd();
const badges = `<p align="center">\n  ${config.badges.map((b) => badgeHtml(b, config.repo)).join('\n  ')}\n</p>`;
const values = {
  bannerAlt: config.hero.bannerAlt,
  title: config.hero.title,
  lead: config.hero.lead,
  pills,
  badges,
  whatYouGet: config.hero.whatYouGet.map((line) => `- ${line}`).join('\n'),
};
const template = readFileSync(join(here, 'hero.template.txt'), 'utf8');
console.log(template.replace(/\{\{(\w+)\}\}/g, (_, key) => values[key] ?? `MISSING ${key}`).trimEnd());
