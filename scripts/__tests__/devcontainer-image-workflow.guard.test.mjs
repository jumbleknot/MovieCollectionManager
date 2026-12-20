// Pins where `mcm-devcontainer` images come from (item #1312) and when the digest-bump PR opens
// (item #1311). A dropped `branches:` filter publishes a ~0.9 GB image for every Renovate branch that
// touches the toolchain; a dropped `main` condition would propose a branch build as everyone's pin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const wf = parse(readFileSync(join(ROOT, '.forgejo/workflows/devcontainer-image.yml'), 'utf8'));
const steps = wf.jobs['build-publish'].steps;
const stepNamed = (re) => {
  const s = steps.find((x) => re.test(x.name ?? ''));
  assert.ok(s, `no step matching ${re}`);
  return s;
};

test('the trigger set is exactly push to main, the weekly cron and dispatch (item #1312)', () => {
  assert.deepEqual(Object.keys(wf.on).sort(), ['push', 'schedule', 'workflow_dispatch']);
  assert.deepEqual(wf.on.push.branches, ['main'], 'push must be filtered to main: a branch build is never a pin');
  assert.equal(wf.on.push['branches-ignore'], undefined);
  assert.equal(wf.on.push.tags, undefined, 'a tag push would publish from a non-main commit');
  assert.ok(wf.on.schedule.some((s) => /\* 5$/.test(s.cron)), 'the Friday refresh cron');
  assert.equal(wf.on.workflow_dispatch, null, 'dispatch takes no inputs and works on any branch, for testing');
});

test('the digest-bump PR step runs only on main, only after a real build, after the push (item #1311)', () => {
  const pr = stepNamed(/digest-bump PR/);
  assert.match(pr.if, /steps\.gate\.outputs\.build == 'true'/);
  assert.match(pr.if, /github\.ref == 'refs\/heads\/main'/);
  assert.match(pr.run, /node scripts\/devcontainer-digest-pr\.mjs/);
  assert.match(pr.run, /^bash scripts\/ci-log-step\.sh /, 'wrapped so a failure reaches the feature-042 digest');
  const at = steps.indexOf(pr);
  assert.ok(at > steps.indexOf(stepNamed(/^Push \(tag \+ digest\)/)), 'after the push: it resolves what was pushed');
  assert.ok(at < steps.indexOf(stepNamed(/^Publish failure digest/)), 'before the failure digest, which reports it');
});

test('the PR is opened with the restricted dependency-bot token, never one that can push main', () => {
  const pr = stepNamed(/digest-bump PR/);
  assert.equal(pr.env.PIN_PR_TOKEN, '${{ secrets.RENOVATE_TOKEN }}');
  assert.doesNotMatch(JSON.stringify(pr.env), /CD_PUSH_TOKEN|DEP_AUTOMERGE_TOKEN/);
});
