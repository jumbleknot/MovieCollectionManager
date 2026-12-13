// Feature 117 US4 (T030): every mobile agent flow is merge-blocking (`gate`) or not (`model-decision`),
// never both and never neither (US4-AC1). The table lives in scripts/mobile-flows.mjs, and
// scripts/ci-mobile-agent-flows.sh runs it in table order through `mobile-flows.mjs ci-agent`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as mobileFlows from '../mobile-flows.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const ciAgent = () => spawnSync(process.execPath, ['scripts/mobile-flows.mjs', 'ci-agent'], { cwd: REPO_ROOT, encoding: 'utf8' });

test('`ci-agent` prints flow<TAB>tier rows in run order', () => {
  const r = ciAgent();
  assert.equal(r.status, 0, r.stderr);
  const rows = r.stdout.trim().split('\n').map((l) => l.split('\t'));
  for (const row of rows) assert.equal(row.length, 2, `not flow<TAB>tier: ${row.join('\\t')}`);
  const flows = rows.map(([f]) => f);
  assert.equal(flows[0], 'assistant-config-gating', 'gating must run first, on a clean user');
  assert.equal(flows[1], 'assistant-config-enable-anthropic', 'enable must follow gating');
  assert.equal(flows.at(-2), 'assistant-config-disable', 'disable tears the agent flows down');
  assert.equal(flows.at(-1), 'admin-settings-access', 'the admin flow runs last, after a Chrome SSO reset');
  for (const f of flows) assert.ok(existsSync(resolve(mobileFlows.FLOWS_DIR, `${f}.yaml`)), `${f}.yaml does not exist`);
});

test('the tier values are gate or model-decision, and every flow has exactly one', () => {
  const rows = ciAgent().stdout.trim().split('\n').map((l) => l.split('\t'));
  for (const [flow, tier] of rows) assert.ok(['gate', 'model-decision'].includes(tier), `${flow}: tier ${tier}`);
  const flows = rows.map(([f]) => f);
  assert.equal(new Set(flows).size, flows.length, 'a flow is listed twice');
  assert.deepEqual(mobileFlows.agentTierProblems(mobileFlows.AGENT_FLOW_TIERS), []);
  // Both tiers are in use: an all-gate table is the pre-117 state, where one model answer turned main red.
  assert.ok(rows.some(([, t]) => t === 'model-decision') && rows.some(([, t]) => t === 'gate'));
});

test('the setup and teardown flows the order depends on are gate flows', () => {
  const tier = Object.fromEntries(mobileFlows.AGENT_FLOW_TIERS.map((r) => [r.flow, r.tier]));
  // A model-decision row is skipped on a PR; skipping enable or disable would break every flow after it.
  for (const f of ['assistant-config-gating', 'assistant-config-enable-anthropic', 'assistant-config-disable', 'admin-settings-access']) {
    assert.equal(tier[f], 'gate', `${f} must be a gate flow`);
  }
  // The flow that turned main red in the catch-up (app-ci run 9004, render-movie-card after a model pick).
  assert.equal(tier['agent-disambiguation'], 'model-decision');
});

test('a flow in neither tier fails, and so does a flow in both', () => {
  const ok = [{ flow: 'agent-search', tier: 'model-decision' }, { flow: 'assistant-config-gating', tier: 'gate' }];
  assert.deepEqual(mobileFlows.agentTierProblems(ok), []);
  const neither = mobileFlows.agentTierProblems([{ flow: 'agent-search' }]);
  assert.equal(neither.length, 1);
  assert.match(neither[0], /agent-search.*neither/);
  const both = mobileFlows.agentTierProblems([...ok, { flow: 'agent-search', tier: 'gate' }]);
  assert.equal(both.length, 1);
  assert.match(both[0], /agent-search.*both/);
  assert.match(mobileFlows.agentTierProblems([{ flow: 'agent-search', tier: 'flaky' }])[0], /agent-search.*neither/);
  assert.match(mobileFlows.agentTierProblems([{ flow: 'no-such-flow', tier: 'gate' }])[0], /no-such-flow.*does not exist/);
});

test('`ci-agent` refuses an extra argument', () => {
  const r = spawnSync(process.execPath, ['scripts/mobile-flows.mjs', 'ci-agent', 'x'], { cwd: REPO_ROOT, encoding: 'utf8' });
  assert.equal(r.status, 2);
});
