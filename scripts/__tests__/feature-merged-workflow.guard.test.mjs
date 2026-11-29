// The close-on-merge workflow's wiring (feature 108; contracts/feature-merged.md "Workflow"; FR-017, FR-018, SC-008).
// Every fact here is invisible from a green tick:
//   - it runs on a push to main AND by dispatch with a `sha`, so one merge can be re-run;
//   - its own concurrency group per sha with cancel-in-progress false: a later push must never cancel a close (main's
//     guardrails and app-ci runs DO cancel each other);
//   - fetch-depth 2, because the created count needs the merge commit's parent;
//   - both tokens in the close step's env (run token first, CI_DIGEST_TOKEN on 401/403);
//   - the failure digest last, always() + continue-on-error, as check-ci-digest-coverage.mjs requires of every job;
//   - NOT a required check: no required-context glob matches it, so it can never block a merge;
//   - NO pnpm install: so feature-merged.mjs and every module it imports, followed transitively, must use Node
//     built-ins and relative paths only, or the workflow would start failing on a missing package.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { REQUIRED_CONTEXT_GLOBS } from '../ci-status.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const WORKFLOW = join(ROOT, '.forgejo', 'workflows', 'feature-merged.yml');
const wf = () => parseYaml(readFileSync(WORKFLOW, 'utf8'));
const job = () => {
  const jobs = Object.entries(wf().jobs ?? {});
  assert.equal(jobs.length, 1, 'one job');
  return { id: jobs[0][0], ...jobs[0][1] };
};
const steps = () => job().steps ?? [];
const closeStep = () => steps().find((s) => typeof s.run === 'string' && s.run.includes('scripts/feature-merged.mjs'));

test('triggers: a push to main, and workflow_dispatch with a sha input', () => {
  const on = wf().on;
  assert.deepEqual(on.push?.branches, ['main']);
  assert.ok(on.workflow_dispatch?.inputs?.sha, 'dispatch input `sha`');
  assert.equal(on.pull_request, undefined, 'never on a pull request');
});

test('its own concurrency group per sha, never cancelling a close in progress', () => {
  const c = wf().concurrency;
  assert.match(String(c?.group), /feature-merged-.*(inputs\.sha|github\.sha)/);
  assert.equal(c?.['cancel-in-progress'], false);
});

test('ubuntu-latest, a short timeout, and a checkout with fetch-depth 2 at the merge commit', () => {
  const j = job();
  assert.equal(j['runs-on'], 'ubuntu-latest');
  assert.ok(j['timeout-minutes'] <= 5, 'timeout-minutes ≤ 5');
  const checkout = steps().find((s) => String(s.uses ?? '').startsWith('actions/checkout@'));
  assert.ok(checkout, 'a checkout step');
  assert.equal(checkout.with?.['fetch-depth'], 2);
  assert.match(String(checkout.with?.ref), /inputs\.sha/);
});

test('the close step carries both tokens and the sha, wrapped in ci-log-step.sh', () => {
  const s = closeStep();
  assert.ok(s, 'a step runs scripts/feature-merged.mjs');
  assert.equal(s.env?.GITHUB_TOKEN, '${{ github.token }}');
  assert.equal(s.env?.CI_DIGEST_TOKEN, '${{ secrets.CI_DIGEST_TOKEN }}');
  assert.match(s.run, /^bash scripts\/ci-log-step\.sh \S+ node scripts\/feature-merged\.mjs --sha /);
});

test('every run: step is wrapped in ci-log-step.sh except the digest, which is last, always() and continue-on-error', () => {
  const all = steps();
  const last = all.at(-1);
  assert.equal(last.name, 'Publish failure digest');
  assert.equal(last.if, 'always()');
  assert.equal(last['continue-on-error'], true);
  assert.equal(last.run, 'node scripts/ci-failure-digest.mjs');
  for (const s of all.slice(0, -1).filter((x) => typeof x.run === 'string')) {
    assert.match(s.run, /^bash scripts\/ci-log-step\.sh /, s.name);
  }
});

test('no pnpm install, and no step runs a test', () => {
  for (const s of steps()) {
    const text = `${s.run ?? ''} ${s.uses ?? ''}`;
    assert.doesNotMatch(text, /pnpm|npm (ci|install)|install-pnpm/, s.name);
    assert.doesNotMatch(text, /node --test|nx (run|affected|test)|pytest|cargo test|playwright/, s.name);
  }
});

test('not a required check: no required-context glob matches the job\'s context', () => {
  const context = `${wf().name} / ${job().id} (push)`;
  const matches = (glob) => new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`).test(context);
  assert.deepEqual(REQUIRED_CONTEXT_GLOBS.filter(matches), [], context);
});

test('feature-merged.mjs and everything it imports, transitively, use only node: built-ins and relative paths', () => {
  const builtins = new Set(builtinModules);
  const seen = new Set();
  const bad = [];
  const visit = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    const src = readFileSync(file, 'utf8');
    for (const m of src.matchAll(/^\s*(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]|^\s*import\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/gm)) {
      const spec = m[1] ?? m[2] ?? m[3];
      if (spec.startsWith('.')) visit(resolve(dirname(file), spec));
      else if (!(spec.startsWith('node:') || builtins.has(spec))) bad.push(`${relative(ROOT, file)} imports ${spec}`);
    }
  };
  visit(join(ROOT, 'scripts', 'feature-merged.mjs'));
  assert.ok(seen.size > 3, `followed ${seen.size} module(s)`);
  assert.deepEqual(bad, []);
});
