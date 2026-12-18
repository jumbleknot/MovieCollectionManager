// Feature 117 (T044): the automerge controller's workflow (contracts/dependency-automerge-controller.md, "Workflow").
// A scheduled workflow always runs the default branch's copy of itself, so no PR can alter the controller that judges
// it. That holds only while the workflow has NO push or pull_request trigger, and while no PR-triggered workflow can
// read the merge credential. This guard holds both.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const WF_DIR = resolve(ROOT, '.forgejo/workflows');
const text = readFileSync(resolve(WF_DIR, 'dependency-automerge.yml'), 'utf8');
const wf = YAML.parse(text);

test('triggers: schedule */30 and workflow_dispatch only, never push or pull_request', () => {
  assert.deepEqual(Object.keys(wf.on).sort(), ['schedule', 'workflow_dispatch']);
  assert.deepEqual(wf.on.schedule.map((s) => s.cron), ['*/30 * * * *']);
});

test('concurrency never cancels a pass in progress', () => {
  assert.equal(wf.concurrency?.['cancel-in-progress'], false);
  assert.ok(wf.concurrency?.group, 'a named concurrency group');
});

test('one job, Node built-ins only: no pnpm install, no npm install', () => {
  const jobs = Object.values(wf.jobs);
  assert.equal(jobs.length, 1);
  const runs = jobs[0].steps.map((s) => s.run ?? '').join('\n');
  assert.doesNotMatch(runs, /\b(pnpm|npm|yarn)\s+(install|ci|i)\b/);
  assert.match(runs, /node scripts\/dependency-automerge\.mjs pass(\s|$)/);
});

test('DEP_AUTOMERGE_TOKEN reaches the controller through env only, never argv', () => {
  const steps = Object.values(wf.jobs)[0].steps;
  const pass = steps.find((s) => /dependency-automerge\.mjs pass/.test(s.run ?? ''));
  assert.equal(pass.env?.DEP_AUTOMERGE_TOKEN, '${{ secrets.DEP_AUTOMERGE_TOKEN }}');
  for (const s of steps) assert.doesNotMatch(s.run ?? '', /secrets\.|DEP_AUTOMERGE_TOKEN/, `argv must not carry the token: ${s.name}`);
});

// Item #1283: /branch_protections answers 403 to a non-admin; mcm-automerge is a Write collaborator.
test('the pass step carries CI_DIGEST_TOKEN for the admin-only branch-protection read, through env only', () => {
  const steps = Object.values(wf.jobs)[0].steps;
  const pass = steps.find((s) => /dependency-automerge\.mjs pass/.test(s.run ?? ''));
  assert.equal(pass.env?.CI_DIGEST_TOKEN, '${{ secrets.CI_DIGEST_TOKEN }}');
});

test('dispatch takes a dry_run input; a scheduled pass (no input) is live', () => {
  assert.equal(wf.on.workflow_dispatch?.inputs?.dry_run?.type, 'boolean');
  assert.equal(wf.on.workflow_dispatch.inputs.dry_run.default, false);
  const pass = Object.values(wf.jobs)[0].steps.find((s) => /dependency-automerge\.mjs pass/.test(s.run ?? ''));
  assert.equal(pass.env?.DRY_RUN, '${{ inputs.dry_run }}');
  assert.match(pass.run, /\[ "\$DRY_RUN" = true \] && echo --dry-run/, 'only the literal true makes it a dry run');
  assert.doesNotMatch(pass.run, /\$\{\{/, 'no expression is interpolated into the shell line');
});

test('the last step publishes the failure digest', () => {
  const steps = Object.values(wf.jobs)[0].steps;
  const last = steps.at(-1);
  assert.match(last.run ?? '', /node scripts\/ci-failure-digest\.mjs/);
  assert.equal(last.if, 'always()');
});

test('no pull_request-triggered workflow references DEP_AUTOMERGE_TOKEN', () => {
  for (const f of readdirSync(WF_DIR).filter((n) => /\.ya?ml$/.test(n))) {
    const src = readFileSync(resolve(WF_DIR, f), 'utf8');
    const on = YAML.parse(src).on ?? {};
    const keys = typeof on === 'string' ? [on] : Array.isArray(on) ? on : Object.keys(on);
    if (keys.some((k) => k === 'pull_request' || k === 'pull_request_target')) {
      assert.doesNotMatch(src, /DEP_AUTOMERGE_TOKEN/, `${f} runs on pull_request and must never hold the merge credential`);
    }
  }
});
