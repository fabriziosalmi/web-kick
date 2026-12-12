#!/usr/bin/env node
// CITATION.cff names the version in index.html and the day it was released,
// which is the one of its CHANGELOG section.
// GitHub's "Cite this repository" reads the file, and the tagged tree is what
// people cite, so run this while preparing the release, before the tag.
//
//   node scripts/sync-citation.mjs           rewrite the two lines
//   node scripts/sync-citation.mjs --check   fail if they are behind
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => readFileSync(join(root, name), 'utf8');
const fail = (...lines) => {
  for (const line of lines) console.error(line);
  process.exit(1);
};

const version = read('index.html').match(/<meta name="version" content="(.*?)">/)?.[1];
if (!/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version ?? '')) fail(`index.html states no version: ${version}`);

// The day is the one of the CHANGELOG section. Without a section there is
// nothing to compare: a version already cited keeps its day, a new one takes today.
const escaped = version.replaceAll('.', '\\.');
const day = read('CHANGELOG.md').match(new RegExp(`^## \\[${escaped}\\] \\S (\\d{4}-\\d{2}-\\d{2})`, 'm'))?.[1];

let text = read('CITATION.cff');
const cited = (field) => {
  const found = [...text.matchAll(new RegExp(`^${field}: "(.*)"`, 'gm'))];
  if (found.length !== 1) fail(`CITATION.cff: ${found.length} lines like ${field}: "...", expected 1`);
  return found[0][1];
};
const current = { version: cited('version'), 'date-released': cited('date-released') };

const today = new Date().toISOString().slice(0, 10);
const released = day ?? (current.version === version ? current['date-released'] : today);
const expected = { version, 'date-released': released };
const behind = Object.keys(expected).filter((field) => current[field] !== expected[field]);

if (process.argv.includes('--check')) {
  if (behind.length > 0) {
    fail(...behind.map((field) => `CITATION.cff: ${field} is ${current[field]}, expected ${expected[field]}`),
      'Run: node scripts/sync-citation.mjs');
  }
} else {
  for (const field of behind) text = text.replace(new RegExp(`^${field}: ".*"`, 'm'), () => `${field}: "${expected[field]}"`);
  writeFileSync(join(root, 'CITATION.cff'), text);
}
console.log(`CITATION.cff names ${version}, released ${released}${day ? '' : ' (no CHANGELOG section to compare the day with)'}`);
