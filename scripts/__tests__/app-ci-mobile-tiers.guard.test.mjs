// Feature 117 US4 (T031, T035): a model-decision mobile flow cannot turn main red.
//
// The runner (scripts/ci-mobile-agent-flows.sh) is DRIVEN here, not string-matched: it runs in a
// throwaway copy of the repo's scripts and flows, with `maestro-run.sh`, `adb` and `maestro` stubbed,
// so the exit code and the per-flow results file are the script's own.
//
//   * the flow list comes from `mobile-flows.mjs ci-agent` (one table, no `flows=(` literal);
//   * a model-decision flow's final failure is recorded with tier=model-decision and does not change
//     the exit code (US4-AC2); a gate flow's failure still fails the step (US4-AC4);
//   * model-decision flows are skipped on `pull_request`, like the web model tier (US4-AC6);
//   * app-ci publishes the counts after the flows, the way the web model tier's are (US4-AC3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

import * as mobileFlows from '../mobile-flows.mjs';
import { COUNTS_SOURCES } from '../ci-failure-digest.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SCRIPT = readFileSync(resolve(REPO_ROOT, 'scripts/ci-mobile-agent-flows.sh'), 'utf8');
const workflow = parseYaml(readFileSync(resolve(REPO_ROOT, '.forgejo/workflows/app-ci.yml'), 'utf8'));
const job = workflow.jobs['app-e2e'];
const AGENT_FLOW_TIERS = mobileFlows.AGENT_FLOW_TIERS ?? [];
const tierOf = Object.fromEntries(AGENT_FLOW_TIERS.map((r) => [r.flow, r.tier]));
const MODEL_FLOW = 'agent-disambiguation';
const GATE_FLOW = 'agent-navigate-collection';

/**
 * Run the real script in a sandbox; `fail` names flows whose every attempt fails, `hang` flows whose every
 * attempt hangs (item #1270: a hung Maestro), with the per-flow limit cut to `flowTimeout` seconds.
 */
function runScript({ fail = [], hang = [], event = 'push', flowTimeout } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'mcm-117-mobile-'));
  try {
    mkdirSync(join(root, 'scripts'));
    for (const f of ['ci-mobile-agent-flows.sh', 'ci-mobile-lib.sh', 'mobile-flows.mjs']) {
      cpSync(resolve(REPO_ROOT, 'scripts', f), join(root, 'scripts', f));
    }
    cpSync(resolve(REPO_ROOT, 'frontend/mcm-app/tests/e2e/mobile'), join(root, 'frontend/mcm-app/tests/e2e/mobile'), { recursive: true });
    writeFileSync(join(root, 'scripts/maestro-run.sh'), [
      '#!/usr/bin/env bash',
      'name=$(basename "$1" .yaml)',
      'echo "$name" >> "$STUB_LOG"',
      'cat > /dev/null # as maestro does: a runner loop reading its rows from stdin would lose them here',
      'mkdir -p "$HOME/.maestro/tests/$name-$$" # as maestro does; capture_mobile_diagnostics lists it',
      'case ",$STUB_FAIL," in *",$name,"*) exit 1;; esac',
      'case ",$STUB_HANG," in *",$name,"*) exec sleep 60;; esac',
      'exit 0',
    ].join('\n'));
    const bin = join(root, 'bin');
    mkdirSync(bin);
    for (const tool of ['adb', 'maestro']) {
      writeFileSync(join(bin, tool), '#!/usr/bin/env bash\nexit 0\n');
      chmodSync(join(bin, tool), 0o755);
    }
    const tsv = join(root, 'outcomes.tsv');
    const log = join(root, 'stub.log');
    const r = spawnSync('bash', ['scripts/ci-mobile-agent-flows.sh'], {
      cwd: root,
      encoding: 'utf8',
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        HOME: root,
        MCM_OUTCOMES_TSV: tsv,
        STUB_LOG: log,
        STUB_FAIL: fail.join(','),
        STUB_HANG: hang.join(','),
        GITHUB_EVENT_NAME: event,
        ...(flowTimeout ? { MCM_FLOW_TIMEOUT_SECONDS: String(flowTimeout) } : {}),
      },
    });
    const read = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : '');
    const rows = read(tsv).trim().split('\n').filter(Boolean).map((l) => l.split('\t'));
    const ran = [...new Set(read(log).trim().split('\n').filter(Boolean))];
    return { status: r.status, out: r.stdout + r.stderr, rows, ran };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('the runner reads its list from mobile-flows.mjs ci-agent, with no flows=( literal', () => {
  assert.doesNotMatch(SCRIPT, /^flows=\(/m, 'flows=( literal still present');
  assert.match(SCRIPT, /node scripts\/mobile-flows\.mjs ci-agent/);
  assert.equal(tierOf[MODEL_FLOW], 'model-decision', `${MODEL_FLOW} is the planted model-decision flow`);
  assert.equal(tierOf[GATE_FLOW], 'gate', `${GATE_FLOW} is the planted gate flow`);
});

test('a clean push run runs every flow in table order and records each with its tier', () => {
  const r = runScript();
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(r.ran, AGENT_FLOW_TIERS.map((x) => x.flow));
  assert.deepEqual(r.rows.map(([f]) => f), AGENT_FLOW_TIERS.map((x) => x.flow));
  for (const [flow, result, attempts, tier] of r.rows) {
    assert.equal(result, 'PASS');
    assert.equal(attempts, '1');
    assert.equal(tier, `tier=${tierOf[flow]}`);
  }
});

test('a model-decision failure is recorded with tier=model-decision and does not fail the step', () => {
  const r = runScript({ fail: [MODEL_FLOW] });
  assert.equal(r.status, 0, `a model-decision failure changed the exit code:\n${r.out}`);
  assert.deepEqual(r.rows.find(([f]) => f === MODEL_FLOW), [MODEL_FLOW, 'FAIL', '3', 'tier=model-decision']);
  // The flows after it still ran: a model answer must not cut the gate flows short.
  assert.deepEqual(r.ran, AGENT_FLOW_TIERS.map((x) => x.flow));
});

test('a gate failure still fails the step', () => {
  const r = runScript({ fail: [GATE_FLOW] });
  assert.equal(r.status, 1, r.out);
  assert.deepEqual(r.rows.find(([f]) => f === GATE_FLOW), [GATE_FLOW, 'FAIL', '3', 'tier=gate']);
});

// Item #1270 (main b0c37ffb, app-ci run 9950): a hung Maestro sat 29 minutes in a model-decision flow until the
// STEP ceiling killed the step with 124. The retry loop never saw a failed attempt, so a model-decision flow failed
// the required check. Each attempt has its own limit now, and a timed-out attempt is an ordinary failed attempt.
test('a hung model-decision flow times out per attempt, is retried, and does not fail the step', () => {
  const r = runScript({ hang: [MODEL_FLOW], flowTimeout: 1 });
  assert.equal(r.status, 0, `a hung model-decision flow changed the exit code:\n${r.out}`);
  assert.deepEqual(r.rows.find(([f]) => f === MODEL_FLOW), [MODEL_FLOW, 'FAIL', '3', 'tier=model-decision']);
  assert.deepEqual(r.ran, AGENT_FLOW_TIERS.map((x) => x.flow), 'the flows after the hang did not all run');
  assert.match(r.out, /timed out after 1s/, 'a timed-out attempt is not named as one');
});

test('a hung gate flow times out per attempt and still fails the step', () => {
  const r = runScript({ hang: [GATE_FLOW], flowTimeout: 1 });
  assert.equal(r.status, 1, r.out);
  assert.deepEqual(r.rows.find(([f]) => f === GATE_FLOW), [GATE_FLOW, 'FAIL', '3', 'tier=gate']);
});

test('three timed-out attempts of one flow use less than half the step ceiling', () => {
  const m = SCRIPT.match(/MCM_FLOW_TIMEOUT_SECONDS:-(\d+)/);
  assert.ok(m, 'no per-flow default limit (MCM_FLOW_TIMEOUT_SECONDS:-<seconds>) in the runner');
  const perFlow = Number(m[1]);
  const row = readFileSync(resolve(REPO_ROOT, 'scripts/ci-step-ceilings.tsv'), 'utf8')
    .split('\n').find((l) => l.startsWith('maestro-agent-flows\t'));
  const ceiling = Number(row.split('\t')[1]);
  // Measured in run 9950: flows took 52-180 s, so 420 s is more than 2x the slowest.
  assert.ok(perFlow >= 360, `per-flow limit ${perFlow}s is under 2x the slowest measured flow (180 s)`);
  assert.ok(3 * perFlow < ceiling / 2, `3 x ${perFlow}s does not leave the other flows half of the ${ceiling}s ceiling`);
  assert.match(SCRIPT, /timeout[^\n]*bash scripts\/maestro-run\.sh/, 'maestro-run.sh is not run under timeout');
});

test('model-decision flows are skipped on pull_request', () => {
  const r = runScript({ event: 'pull_request', fail: [MODEL_FLOW] });
  assert.equal(r.status, 0, r.out);
  const gates = AGENT_FLOW_TIERS.filter((x) => x.tier === 'gate').map((x) => x.flow);
  assert.deepEqual(r.ran, gates, 'a model-decision flow ran on a pull_request');
  assert.ok(r.rows.every(([, , , t]) => t === 'tier=gate'), 'a skipped flow wrote a result row');
});

test('app-ci publishes the mobile tier counts after the flows, and passes the event to the runner', () => {
  const steps = job.steps;
  const emulator = steps.findIndex((s) => s.name === 'Run agent E2E flows on emulator');
  assert.ok(emulator >= 0);
  assert.equal(steps[emulator].env?.GITHUB_EVENT_NAME, '${{ github.event_name }}');
  const publish = steps.findIndex((s) => /ci-log-step\.sh maestro-agent-results /.test(String(s.run ?? '')));
  assert.ok(publish > emulator, 'no maestro-agent-results step after the agent flows');
  const step = steps[publish];
  assert.equal(step['continue-on-error'], true, 'reporting on the model tier must never block');
  assert.match(String(step.if), /always\(\)/);
  assert.match(String(step.run), /mobile-agent-results\.mjs/);
  assert.match(String(step.run), /mcm-outcomes-maestro-agent-flows\.tsv/);
  assert.ok(COUNTS_SOURCES.includes('step:maestro-agent-results'), 'a green run would publish no mobile counts');
});
