// T045 guard — .forgejo/workflows/feature-flag-housekeeping.yml (feature 122; contracts/flag-housekeeping-cli.md).
//
// Holds what a later edit could quietly break: it runs no model and no paid API (no such secret may reach it), the
// 05:15 UTC cron, a dispatch that is a DRY RUN unless `dry-run` is false, no pull-request trigger (it reads
// production and must never gate a merge), and the Unleash credentials it reads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TEXT = readFileSync(join(ROOT, '.forgejo', 'workflows', 'feature-flag-housekeeping.yml'), 'utf8');
const WF = parse(TEXT);
const steps = Object.values(WF.jobs).flatMap((j) => j.steps ?? []);
const run = steps.find((s) => /feature-flag-housekeeping\.mjs/.test(s.run ?? ''));

test('no model or paid-API credential reaches the workflow', () => {
  for (const pat of [/ANTHROPIC/i, /OPENAI/i, /FIREWORKS/i, /GEMINI/i, /MISTRAL/i, /COHERE/i, /_API_KEY/, /MODEL/i]) {
    assert.doesNotMatch(TEXT.replace(/^\s*#.*$/gm, ''), pat, `${pat} appears outside a comment`);
  }
});

test('the schedule is 05:15 UTC daily, and there is no pull-request or push trigger', () => {
  assert.deepEqual(WF.on.schedule, [{ cron: '15 5 * * *' }]);
  assert.equal(WF.on.pull_request, undefined);
  assert.equal(WF.on.pull_request_target, undefined);
  assert.equal(WF.on.push, undefined);
});

test('dispatch is a dry run by default, and only dry-run=false writes', () => {
  const inputs = WF.on.workflow_dispatch.inputs;
  assert.equal(inputs['dry-run'].type, 'boolean');
  assert.equal(inputs['dry-run'].default, true);
  assert.equal(inputs.report.default, false);
  assert.ok(run, 'the housekeeping step');
  assert.equal(run.env.DRY_RUN_INPUT, '${{ inputs.dry-run }}');
  assert.match(run.run, /\[ "\$EVENT" = workflow_dispatch \] && \[ "\$DRY_RUN_INPUT" != false \]; then args\+=\(--dry-run\)/);
});

test('it reads the Unleash URL as a variable and the Viewer token as a secret, and the forge tokens in order', () => {
  assert.equal(run.env.UNLEASH_HOUSEKEEPING_URL, '${{ vars.UNLEASH_HOUSEKEEPING_URL }}');
  assert.equal(run.env.UNLEASH_HOUSEKEEPING_TOKEN, '${{ secrets.UNLEASH_HOUSEKEEPING_TOKEN }}');
  assert.equal(run.env.GITHUB_TOKEN, '${{ github.token }}');
  assert.equal(run.env.CI_DIGEST_TOKEN, '${{ secrets.CI_DIGEST_TOKEN }}');
  const secrets = [...TEXT.matchAll(/secrets\.([A-Z_]+)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(secrets)].sort(), ['CI_DIGEST_TOKEN', 'UNLEASH_HOUSEKEEPING_TOKEN']);
});

test('a run is never cancelled part-way through its writes', () => {
  assert.equal(WF.concurrency['cancel-in-progress'], false);
});
