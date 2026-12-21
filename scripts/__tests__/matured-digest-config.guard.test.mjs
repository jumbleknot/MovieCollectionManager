// Feature 121 (item #1313) — the wiring of the matured-digest mechanism, pinned.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => readFileSync(resolve(REPO_ROOT, p), 'utf8');

// ── Part 1: the recorder step (FR-006, FR-007) ───────────────────────────────────────────────────

test('renovate.yml records digests before Renovate, as the bot, and can never stop the run', () => {
  const steps = parse(read('.forgejo/workflows/renovate.yml')).jobs.renovate.steps;
  const at = steps.findIndex((s) => /digest-recorder\.mjs record/.test(s.run ?? ''));
  assert.notEqual(at, -1, 'no recorder step');
  const step = steps[at];
  assert.ok(at < steps.findIndex((s) => s.id === 'run'), 'the recorder must run BEFORE Renovate, which reads the record');
  assert.ok(at > steps.findIndex((s) => /renovate-verdict\.mjs preflight/.test(s.run ?? '')), 'the preflight proves the token is the bot\'s first');
  assert.equal(step['continue-on-error'], true, 'a recorder failure must not stop Renovate');
  assert.match(step.run, /scripts\/ci-log-step\.sh renovate-record-digests /);
  assert.equal(step.env.RENOVATE_TOKEN, '${{ secrets.RENOVATE_TOKEN }}');
  assert.deepEqual((JSON.stringify(step).match(/secrets\.\w+/g)), ['secrets.RENOVATE_TOKEN'], 'no other credential');
});

test('a dry-run dispatch records nothing', () => {
  const step = parse(read('.forgejo/workflows/renovate.yml')).jobs.renovate.steps.find((s) => /digest-recorder\.mjs record/.test(s.run ?? ''));
  assert.ok(step, 'no recorder step');
  assert.match(step.env.RECORD_DRY_RUN, /inputs\.dryRun\) && '--dry-run' \|\| ''/);
  assert.match(step.run, /digest-recorder\.mjs record \$RECORD_DRY_RUN$/);
});
