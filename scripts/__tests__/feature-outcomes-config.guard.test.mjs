// The outcomes config and the CI wiring it describes (feature 108; contracts/outcomes.md "The config and its guard";
// data-model.md "Outcomes config"; FR-022, FR-024a). scripts/feature-outcomes.config.json lists, per in-scope CI job,
// each test target, its runner, its report, and the CI step that produces it. This guard keeps the list and CI from
// drifting apart in either direction:
//   - every configured `step` is a step of that workflow's job (a renamed step would silently report `not run`);
//   - every TEST step of an in-scope job is configured (a new test step would silently go unreported);
//   - each in-scope job posts the outcomes in the step immediately before its failure digest (last but one in
//     guardrails; the kvm jobs keep their cleanup steps after the digest): always() on a push to main,
//     continue-on-error, wrapped in ci-log-step.sh, naming its own job, reading the reports from runner.temp.
// Scope: guardrails' naming and agent-gates (PR A), and app-ci's affected, mc-service-checks,
// mc-service-checks-integration, dev-usage-integration and app-e2e (PR B). Out of scope (contracts/outcomes.md): the
// opt-in full mobile suite, and android-launch-smoke (a launch check with its own status).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { parse as parseYaml } from 'yaml';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CONFIG = JSON.parse(readFileSync(join(ROOT, 'scripts', 'feature-outcomes.config.json'), 'utf8'));
const IN_SCOPE = [
  'guardrails/naming', 'guardrails/agent-gates',
  'app-ci/affected', 'app-ci/mc-service-checks', 'app-ci/mc-service-checks-integration', 'app-ci/dev-usage-integration', 'app-ci/app-e2e',
  'app-ci/coverage',
];
// Test steps deliberately not reported (contracts/outcomes.md "Out of scope"), by exact step name.
const OUT_OF_SCOPE = new Set([
  'Full mobile suite results',
  'Run full mobile suite on emulator (non-agent flows, opt-in)',
]);
const RUNNERS = new Set(['node-test', 'jest', 'pytest', 'cargo', 'playwright', 'maestro', 'shell', 'coverage']);
// A step whose command runs tests. Gate `--selftest`s, lints and installs are not test steps.
const TEST_COMMAND = /node --test|\bnx (?:run [^ ]+:)?test(?::[a-z-]+)?\b|\bnx affected\b[^\n]*\btest\b|\bnx e2e\b|\bnx dev-usage-integration\b|\.test\.sh\b|\bpytest\b|cargo (?:test|nextest)|playwright test|run-playwright-in-image\.sh|maestro test|ci-mobile-(?:agent|full)-flows\.sh|mc-service-integration-guard\.mjs|run-integration\.mjs|coverage-gate\.mjs/;

const workflows = new Map();
const jobOf = (id) => {
  const [wf, job] = id.split('/');
  if (!workflows.has(wf)) workflows.set(wf, parseYaml(readFileSync(join(ROOT, '.forgejo', 'workflows', `${wf}.yml`), 'utf8')));
  const j = workflows.get(wf).jobs?.[job];
  assert.ok(j, `${id}: no such job`);
  return j;
};
// A step's commands: its run, or the script of an action that runs one (the Android emulator runner).
const runOf = (s) => (typeof s.run === 'string' ? s.run : typeof s.with?.script === 'string' ? s.with.script : '');
const POSTING = /scripts\/feature-outcomes\.mjs/;

test('the config lists exactly the in-scope jobs, each target with a known runner, a report and a step', () => {
  assert.deepEqual(Object.keys(CONFIG.jobs).sort(), [...IN_SCOPE].sort());
  for (const [id, { targets }] of Object.entries(CONFIG.jobs)) {
    assert.ok(targets.length, `${id}: no targets`);
    for (const t of targets) {
      assert.ok(t.target && t.report && t.step, `${id}: ${JSON.stringify(t)}`);
      assert.ok(RUNNERS.has(t.runner), `${id}/${t.target}: runner ${t.runner}`);
      assert.ok([undefined, 'reported', 'not-run'].includes(t.onMain), `${id}/${t.target}: onMain ${t.onMain}`);
      assert.ok([undefined, 'gate', 'model-decision'].includes(t.tier), `${id}/${t.target}: tier ${t.tier}`);
    }
  }
});

test('every configured step exists, by name, in its job', () => {
  for (const [id, { targets }] of Object.entries(CONFIG.jobs)) {
    const names = (jobOf(id).steps ?? []).map((s) => s.name);
    for (const t of targets) assert.ok(names.includes(t.step), `${id}: no step named "${t.step}"`);
  }
});

test('every test step of an in-scope job is in the config', () => {
  for (const id of IN_SCOPE) {
    const configured = new Set(CONFIG.jobs[id].targets.map((t) => t.step));
    const testSteps = (jobOf(id).steps ?? []).filter((s) => TEST_COMMAND.test(runOf(s)) && !POSTING.test(runOf(s)) && !OUT_OF_SCOPE.has(s.name));
    assert.ok(testSteps.length, `${id}: no test step found (the pattern no longer matches?)`);
    for (const s of testSteps) assert.ok(configured.has(s.name), `${id}: test step "${s.name}" is not in scripts/feature-outcomes.config.json`);
  }
});

test('each in-scope job posts its outcomes in the step right before its failure digest, on a push to main only, never failing the job', () => {
  for (const id of IN_SCOPE) {
    const steps = jobOf(id).steps ?? [];
    const digest = steps.findIndex((s) => s.name === 'Publish failure digest');
    assert.ok(digest > 0, `${id}: no failure digest step`);
    const post = steps[digest - 1];
    assert.ok(POSTING.test(runOf(post)), `${id}: the step before the digest is "${post?.name}", not the outcomes step`);
    assert.equal(steps.filter((s) => POSTING.test(runOf(s))).length, 1, `${id}: exactly one posting step`);
    if (id.startsWith('guardrails/')) assert.equal(digest, steps.length - 1, `${id}: the digest stays last`);
    assert.match(String(post.if), /^always\(\) && github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'$/);
    assert.equal(post['continue-on-error'], true);
    assert.equal(post.env?.GITHUB_TOKEN, '${{ github.token }}');
    assert.equal(post.env?.CI_DIGEST_TOKEN, '${{ secrets.CI_DIGEST_TOKEN }}');
    assert.equal(post.env?.OUTCOMES_JOB_STATUS, '${{ job.status }}');
    const [, job] = id.split('/');
    assert.match(runOf(post), new RegExp(`^bash scripts/ci-log-step\\.sh ${job}-feature-outcomes node scripts/feature-outcomes\\.mjs --job ${id} --reports "\\$\\{\\{ runner\\.temp \\}\\}" --sha "\\$GITHUB_SHA"$`));
  }
});

test('each report-file target is written by its step into runner.temp; each log target is its step\'s ci-log-step log', () => {
  for (const [id, { targets }] of Object.entries(CONFIG.jobs)) {
    const steps = jobOf(id).steps ?? [];
    for (const t of targets.filter((x) => x.onMain !== 'not-run')) {
      const run = runOf(steps.find((s) => s.name === t.step));
      if (t.report.endsWith('.log')) {
        assert.match(run, new RegExp(`ci-log-step\\.sh ${t.report.replace(/\.log$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} `), `${id}/${t.target}`);
      } else {
        // Written into runner.temp directly, or (a docker run) into runner.temp mounted at /mcm-reports, or (the
        // emulator runner) to a runner.temp path its step env names.
        const step = steps.find((s) => s.name === t.step);
        const text = JSON.stringify({ run, env: step.env ?? {} });
        const direct = text.includes(`\${{ runner.temp }}/${t.report}`);
        const mounted = text.includes(`/mcm-reports/${t.report}`) && /-v \\?"\$\{\{ runner\.temp \}\}\\?":\/mcm-reports/.test(text);
        assert.ok(direct || mounted, `${id}/${t.target}: "${t.step}" does not write ${t.report} into \${{ runner.temp }}`);
      }
    }
  }
});

test('the naming job keeps the spec reporter on stdout and puts the reporter flags BEFORE the test glob', () => {
  const run = runOf((jobOf('guardrails/naming').steps ?? []).find((s) => /node --test/.test(runOf(s))));
  assert.match(run, /node --test --test-reporter=spec --test-reporter-destination=stdout --test-reporter=\.\/scripts\/lib\/collect-test-results\.mjs --test-reporter-destination=\$\{\{ runner\.temp \}\}\/mcm-outcomes-scripts\.jsonl scripts\/__tests__\/\*\.test\.mjs$/);
});

test('the Playwright config adds the json reporter beside dot only when E2E_JSON_REPORT names a file', () => {
  const load = (env) => {
    const r = spawnSync(process.execPath, ['--no-warnings', '-e',
      "import('./frontend/mcm-app/playwright.config.ts').then((m) => process.stdout.write('\\n' + JSON.stringify(m.default.reporter)))"],
    { cwd: ROOT, encoding: 'utf8', env: { ...process.env, ...env } });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout.trim().split('\n').at(-1));
  };
  const withReport = { ...process.env };
  delete withReport.E2E_JSON_REPORT;
  assert.deepEqual(load({ E2E_JSON_REPORT: '/mcm-reports/mcm-outcomes-web-e2e-gate.json' }), [['dot'], ['json', { outputFile: '/mcm-reports/mcm-outcomes-web-e2e-gate.json' }]]);
  const unset = spawnSync(process.execPath, ['--no-warnings', '-e',
    "import('./frontend/mcm-app/playwright.config.ts').then((m) => process.stdout.write('\\n' + JSON.stringify(m.default.reporter)))"],
  { cwd: ROOT, encoding: 'utf8', env: withReport });
  assert.equal(unset.status, 0, unset.stderr);
  assert.deepEqual(JSON.parse(unset.stdout.trim().split('\n').at(-1)), 'dot');
});
