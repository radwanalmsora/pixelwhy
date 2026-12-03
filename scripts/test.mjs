// Bundles the tests, then runs them with Node's built-in test runner.
//   node scripts/test.mjs unit
//   node scripts/test.mjs e2e
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';

const group = process.argv[2];
if (group !== 'unit' && group !== 'e2e') {
  console.error('Usage: node scripts/test.mjs <unit|e2e>');
  process.exit(2);
}

const build = spawnSync(process.execPath, ['scripts/build.mjs', '--tests'], { stdio: 'inherit' });
if (build.status !== 0) process.exit(build.status ?? 1);

const directory = path.join('out', 'test', group);
const files = readdirSync(directory)
  .filter((name) => name.endsWith('.test.js'))
  .map((name) => path.join(directory, name));
const run = spawnSync(process.execPath, ['--test', '--test-concurrency=1', ...files], { stdio: 'inherit' });
process.exit(run.status ?? 1);
