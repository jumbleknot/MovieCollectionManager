// Item #935 — a Playwright container must not outlive the CI run that started it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SCRIPT = join(REPO_ROOT, 'scripts/ci-playwright-container.sh');
const WORKFLOWS = join(REPO_ROOT, '.forgejo/workflows');
const PLAYWRIGHT = 'mcr.microsoft.com/playwright:v1.65.1-noble';
const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();

/** Run the script against a fake docker; returns the exit code, output and what it removed. */
function run(args, containers, env = { GITHUB_RUN_ID: '42' }, { failing = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pw-container-'));
  try {
    writeFileSync(
      join(dir, 'docker'),
      `#!/usr/bin/env node
const cs = ${JSON.stringify(containers)};
const a = process.argv.slice(2);
if (${failing}) process.exit(1);
if (a[0] === 'ps') {
  const f = a.find((x) => x.startsWith('name='));
  const re = f && new RegExp(f.slice(5));
  for (const c of cs.filter((c) => !re || re.test(c.name)))
    console.log(a.at(-1) === '{{.Names}}' ? c.name : [c.id, c.image, c.name].join(' '));
} else if (a[0] === 'inspect') console.log(cs.find((c) => c.id === a.at(-1)).created);
else if (a[0] === 'rm') require('fs').appendFileSync(${JSON.stringify(join(dir, 'removed'))}, a.at(-1) + '\\n');
else process.exit(9);
`,
    );
    chmodSync(join(dir, 'docker'), 0o755);
    const r = spawnSync('bash', [SCRIPT, ...args], {
      encoding: 'utf8',
      env: { PATH: `${dir}:${process.env.PATH}`, ...env },
    });
    let removed = [];
    try {
      removed = readFileSync(join(dir, 'removed'), 'utf8').trim().split('\n');
    } catch {
      // nothing removed
    }
    return { code: r.status, out: r.stdout + r.stderr, removed };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const mine = { id: 'a1', image: PLAYWRIGHT, name: 'mcm-web-e2e-42-gate', created: ago(5) };
const otherRun = { id: 'b2', image: PLAYWRIGHT, name: 'mcm-web-e2e-421-gate', created: ago(30) };
const oldLeak = { id: 'c3', image: PLAYWRIGHT, name: 'quirky_name', created: ago(600) };
const oldOther = { id: 'd4', image: 'mongo:8', name: 'mcm-store', created: ago(9999) };
const all = [mine, otherRun, oldLeak, oldOther];

test('remove takes this run’s containers and no one else’s', () => {
  assert.deepEqual(run(['remove'], all).removed, [mine.name]);
});

test('sweep also takes an old leak, but never a young container or another image', () => {
  assert.deepEqual(run(['sweep'], all).removed, [mine.name, oldLeak.id]);
});

test('a docker failure never fails the job', () => {
  for (const cmd of ['remove', 'sweep']) assert.equal(run([cmd], all, undefined, { failing: true }).code, 0);
});

test('a bad invocation is refused before touching docker', () => {
  for (const [args, env] of [
    [[], { GITHUB_RUN_ID: '42' }],
    [['swep'], { GITHUB_RUN_ID: '42' }],
    [['remove', 'x'], { GITHUB_RUN_ID: '42' }],
    [['remove'], {}],
    [['remove'], { GITHUB_RUN_ID: '.*' }],
  ]) {
    const r = run(args, all, env);
    assert.equal(r.code, 2);
    assert.deepEqual(r.removed, []);
  }
});

// ── Every workflow that starts one names it and cleans it up ───────────────────────────────────

/** Jobs of a workflow as [name, text], split on two-space keys under `jobs:`. */
const jobsOf = (yml) =>
  yml
    .slice(yml.indexOf('\njobs:'))
    .split(/\n(?= {2}[\w-]+:\s*(?:#.*)?\n)/)
    .slice(1);

test('every Playwright container in a workflow is named, swept for, and always removed', () => {
  let seen = 0;
  for (const f of readdirSync(WORKFLOWS).filter((n) => n.endsWith('.yml'))) {
    for (const job of jobsOf(readFileSync(join(WORKFLOWS, f), 'utf8'))) {
      const code = job.replace(/^\s*#.*$/gm, '');
      const runs = code.match(/docker run\b(?:[^\n]*\\\n)*[^\n]*/g) ?? [];
      const playwright = runs.filter((r) => r.includes('mcr.microsoft.com/playwright:'));
      if (playwright.length === 0) continue;
      seen += playwright.length;
      const names = playwright.map((r) => r.match(/--name "(mcm-web-e2e-\$\{GITHUB_RUN_ID\}-\w+)"/)?.[1]);
      assert.ok(names.every(Boolean), `${f}: an unnamed Playwright container`);
      assert.equal(new Set(names).size, names.length, `${f}: two containers share a name`);
      assert.match(code, /ci-playwright-container\.sh sweep/, `${f}: no sweep at job start`);
      assert.ok(
        code.indexOf('ci-playwright-container.sh sweep') < code.indexOf(playwright[0]),
        `${f}: the sweep runs after a container starts`,
      );
      const step = code.split(/\n(?= {6}- )/).find((s) => s.includes('ci-playwright-container.sh remove'));
      assert.ok(step, `${f}: nothing removes the containers`);
      assert.match(step, /if: (?:\$\{\{ )?always\(\)/, `${f}: the removal must run on failure and cancel too`);
    }
  }
  assert.ok(seen >= 2, `expected the web E2E containers, found ${seen}`);
});
