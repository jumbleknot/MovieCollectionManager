// The outcome converters (feature 108; contracts/outcomes.md "Normalised rows"; data-model.md "Outcomes report").
// Each reads a report a CI runner ALREADY writes (a built-in report flag, or the step log ci-log-step.sh tees) and
// returns normalised rows — no test is added, re-run or re-selected (FR-024a). The fixtures under
// fixtures/test-results/ are real output: Playwright's json reporter with retries, Jest --json, cargo test's libtest
// summary lines, two node --test attempts appended to one log; pytest's JUnit file follows pytest 8's xunit2 layout.
//
//   per case:  { target, file, name, outcome: pass|fail|skip|todo, flaky, tier }
//   summary:   { target, tier, totals: { passed, failed, skipped, todo } }
// Retries: only the final attempt counts, and a test that failed and then passed is `pass` with flaky: true. A report
// that exists but cannot be read THROWS: the caller writes `unknown (<reason>)`, never 0 (FR-039).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import collect, { summarise } from '../lib/collect-test-results.mjs';
import { convertReport, converterFor, tally } from '../lib/test-results/index.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const fixture = (name) => readFileSync(new URL(`./fixtures/test-results/${name}`, import.meta.url), 'utf8');
const totals = (rows, key) => {
  const t = tally(rows);
  return key ? t.find((r) => `${r.target}|${r.tier ?? ''}` === key) : t;
};
const counts = (r) => ({ passed: r.passed, failed: r.failed, skipped: r.skipped, todo: r.todo, flaky: r.flaky });

describe('node:test: the collector reporter and summarise (BELAY cdaf325)', () => {
  test('the reporter, fed node:test events: name paths by nesting, suites skipped, outcomes mapped', async () => {
    const file = join(ROOT, 'scripts', '__tests__', 'x.test.mjs');
    async function* events() {
      yield { type: 'test:start', data: { name: 'suite', nesting: 0, file } };
      yield { type: 'test:start', data: { name: 'case', nesting: 1, file } };
      yield { type: 'test:pass', data: { name: 'case', nesting: 1, file, details: { type: 'test' } } };
      yield { type: 'test:pass', data: { name: 'suite', nesting: 0, file, details: { type: 'suite' } } };
      yield { type: 'test:start', data: { name: 'top', nesting: 0, file } };
      yield { type: 'test:fail', data: { name: 'top', nesting: 0, file, details: { type: 'test' } } };
      yield { type: 'test:pass', data: { name: 'later', nesting: 0, file, skip: true, details: { type: 'test' } } };
      yield { type: 'test:pass', data: { name: 'someday', nesting: 0, file, todo: 'x', details: { type: 'test' } } };
      yield { type: 'test:diagnostic', data: { message: 'ignored' } };
    }
    const out = [];
    for await (const line of collect(events())) out.push(JSON.parse(line));
    assert.deepEqual(out, [
      { file: 'scripts/__tests__/x.test.mjs', name: 'suite > case', outcome: 'pass' },
      { file: 'scripts/__tests__/x.test.mjs', name: 'top', outcome: 'fail' },
      { file: 'scripts/__tests__/x.test.mjs', name: 'later', outcome: 'skip' },
      { file: 'scripts/__tests__/x.test.mjs', name: 'someday', outcome: 'todo' },
    ]);
  });

  test('summarise counts each outcome and refuses an unparsable line', () => {
    assert.deepEqual(summarise(fixture('node-test.jsonl')), { passed: 1, failed: 1, skipped: 1, todo: 1 });
    assert.throws(() => summarise('{"outcome":"pass"}\nnot json\n'), /unparsable/);
  });

  test('the collector report converts to per-case rows', () => {
    const rows = convertReport({ runner: 'node-test', report: 'scripts.jsonl', text: fixture('node-test.jsonl'), target: 'scripts' });
    assert.equal(rows.length, 4);
    assert.deepEqual(rows[1], { target: 'scripts', file: 'scripts/__tests__/a.test.mjs', name: 'suite > fails', outcome: 'fail', flaky: false, tier: null });
    assert.deepEqual(counts(totals(rows, 'scripts|')), { passed: 1, failed: 1, skipped: 1, todo: 1, flaky: 0 });
  });
});

describe('pytest: JUnit XML (--junitxml)', () => {
  const rows = () => convertReport({ runner: 'pytest', report: 'unit.xml', text: fixture('pytest-junit.xml'), target: 'movie-assistant-unit' });

  test('pass, fail, error (counted as failed), skip and xfail (counted as skipped)', () => {
    assert.deepEqual(counts(totals(rows(), 'movie-assistant-unit|')), { passed: 2, failed: 2, skipped: 2, todo: 0, flaky: 0 });
  });

  test('names are classname > name, with XML entities decoded', () => {
    const names = rows().map((r) => r.name);
    assert.ok(names.includes('tests.unit.test_router > test_routes_with_quotes["a<b"]'), names.join('\n'));
    assert.ok(names.includes('tests.unit.test_router.TestTools > test_skipped'));
  });

  test('a file that is not a JUnit report throws', () => {
    assert.throws(() => convertReport({ runner: 'pytest', report: 'unit.xml', text: '<html>no</html>', target: 'x' }), /JUnit/);
  });
});

describe('Jest: --json --outputFile', () => {
  test('passed, failed, pending (skipped) and todo; it.each rows each count', () => {
    const rows = convertReport({ runner: 'jest', report: 'bff.json', text: fixture('jest.json'), target: 'bff-integration' });
    assert.deepEqual(counts(totals(rows, 'bff-integration|')), { passed: 3, failed: 1, skipped: 1, todo: 1, flaky: 0 });
    assert.equal(rows[0].name, 'suite > passes');
    assert.equal(rows[0].file, 'backend/bff/tests/integration/session.test.ts');
  });

  test('a JSON file without testResults throws', () => {
    assert.throws(() => convertReport({ runner: 'jest', report: 'bff.json', text: '{"x":1}', target: 'x' }), /Jest/);
  });
});

describe('Playwright: the json reporter', () => {
  const rows = (tier) => convertReport({ runner: 'playwright', report: 'web.json', text: fixture('playwright.json'), target: 'web-e2e', tier });

  test('the final attempt counts: a retried failure is one failure; failed-then-passed is pass + flaky; skips are skips', () => {
    assert.deepEqual(counts(totals(rows('gate'), 'web-e2e|gate')), { passed: 2, failed: 1, skipped: 2, todo: 0, flaky: 1 });
    assert.equal(rows('gate').length, 5, 'one row per test, never one per attempt');
  });

  test('the tier comes from the invocation (E2E_TIER), so the two runs never mix', () => {
    const both = [...rows('gate'), ...rows('model-decision')];
    assert.deepEqual(tally(both).map((r) => `${r.target}|${r.tier}`), ['web-e2e|gate', 'web-e2e|model-decision']);
  });

  test('names are the describe path and the title; the file is from the report', () => {
    const r = rows('gate').find((x) => x.name.endsWith('flaky @gate'));
    assert.equal(r.name, 'suite > flaky @gate');
    assert.equal(r.file, 'agent-chat.spec.ts');
    assert.equal(r.flaky, true);
  });

  test('a report without suites throws', () => {
    assert.throws(() => convertReport({ runner: 'playwright', report: 'web.json', text: '{"stats":{}}', target: 'x', tier: 'gate' }), /Playwright/);
  });
});

describe('cargo: libtest summary lines in the step log', () => {
  test('every `test result:` line is summed across the unit, integration and doc-test binaries; ignored is skipped', () => {
    const rows = convertReport({ runner: 'cargo', report: 'mc-service-unit.log', text: fixture('libtest.log'), target: 'mc-service-unit' });
    assert.deepEqual(rows, [{ target: 'mc-service-unit', tier: null, totals: { passed: 2, failed: 1, skipped: 1, todo: 0 } }]);
  });

  test('a log with no `test result:` line throws (the step did not reach the tests)', () => {
    assert.throws(() => convertReport({ runner: 'cargo', report: 'x.log', text: 'error[E0432]: unresolved import\n', target: 'x' }), /test result/);
  });
});

describe('node:test: the `ℹ` summary of the LAST attempt in a step log', () => {
  test('two attempts appended to one log: only the second counts', () => {
    const rows = convertReport({ runner: 'node-test', report: 'dev-usage-integration.log', text: fixture('node-summary.log'), target: 'dev-usage' });
    assert.deepEqual(rows, [{ target: 'dev-usage', tier: null, totals: { passed: 2, failed: 0, skipped: 1, todo: 1 } }]);
  });

  test('a log with no summary throws', () => {
    assert.throws(() => convertReport({ runner: 'node-test', report: 'x.log', text: 'Error: docker not found\n', target: 'x' }), /summary/);
  });
});

describe('shell: the harness\'s last `passed=N failed=M` line', () => {
  test('ANSI codes are stripped', () => {
    const rows = convertReport({ runner: 'shell', report: 'naming-dast-leak-scan-tests.log', text: fixture('shell-summary.log'), target: 'dast-leak-scan' });
    assert.deepEqual(rows, [{ target: 'dast-leak-scan', tier: null, totals: { passed: 5, failed: 1, skipped: 0, todo: 0 } }]);
  });

  test('no such line throws', () => {
    assert.throws(() => convertReport({ runner: 'shell', report: 'x.log', text: 'ok\n', target: 'x' }), /passed=/);
  });
});

describe('Maestro: the TSV the mobile script appends after its retry loop', () => {
  test('one row per flow; PASS after more than one attempt is flaky; FAIL is failed', () => {
    const rows = convertReport({ runner: 'maestro', report: 'maestro.tsv', text: fixture('maestro.tsv'), target: 'maestro-agent-flows' });
    assert.deepEqual(counts(totals(rows, 'maestro-agent-flows|')), { passed: 2, failed: 1, skipped: 0, todo: 0, flaky: 1 });
  });

  test('a row with an unknown result throws', () => {
    assert.throws(() => convertReport({ runner: 'maestro', report: 'm.tsv', text: 'flow\tresult\tattempts\na.yaml\tMAYBE\t1\n', target: 'x' }), /result/);
  });
  // Feature 117 US4: a fourth `tier=` column; a target that names a tier reads only its own rows, so a
  // model-decision failure is never counted in the gate tier's numbers.
  const TIERED = 'a\tPASS\t1\ttier=gate\nb\tFAIL\t3\ttier=model-decision\nc\tPASS\t2\ttier=model-decision\n';
  test('a tier column splits the rows by tier', () => {
    const conv = (tier) => convertReport({ runner: 'maestro', report: 'm.tsv', text: TIERED, target: 'm', tier });
    assert.deepEqual(conv('gate').map((r) => [r.name, r.outcome, r.tier]), [['a', 'pass', 'gate']]);
    assert.deepEqual(conv('model-decision').map((r) => [r.name, r.outcome, r.flaky, r.tier]),
      [['b', 'fail', false, 'model-decision'], ['c', 'pass', true, 'model-decision']]);
    assert.deepEqual(conv(null).map((r) => r.tier), ['gate', 'model-decision', 'model-decision']);
  });

  test('an unknown tier column throws; a row without one keeps the target tier', () => {
    assert.throws(() => convertReport({ runner: 'maestro', report: 'm.tsv', text: 'a\tPASS\t1\ttier=flaky\n', target: 'x' }), /tier/);
    assert.deepEqual(convertReport({ runner: 'maestro', report: 'm.tsv', text: 'a\tPASS\t1\n', target: 'x', tier: 'gate' }).map((r) => r.tier), ['gate']);
  });
});

describe('converterFor and tally', () => {
  test('the converter is chosen by runner and report extension', () => {
    assert.equal(converterFor({ runner: 'node-test', report: 'a.jsonl' }).name, 'node-test-jsonl');
    assert.equal(converterFor({ runner: 'node-test', report: 'a.log' }).name, 'node-summary-log');
    assert.equal(converterFor({ runner: 'pytest', report: 'a.xml' }).name, 'junit');
    assert.equal(converterFor({ runner: 'jest', report: 'a.json' }).name, 'jest-json');
    assert.equal(converterFor({ runner: 'playwright', report: 'a.json' }).name, 'playwright-json');
    assert.equal(converterFor({ runner: 'cargo', report: 'a.log' }).name, 'libtest-log');
    assert.equal(converterFor({ runner: 'shell', report: 'a.log' }).name, 'shell-summary-log');
    assert.equal(converterFor({ runner: 'maestro', report: 'a.tsv' }).name, 'maestro-tsv');
    assert.throws(() => converterFor({ runner: 'pytest', report: 'a.log' }), /no converter/);
  });

  test('tally adds summary rows and case rows for one target, and keeps targets in first-seen order', () => {
    const t = tally([
      { target: 'b', tier: null, totals: { passed: 1, failed: 0, skipped: 0, todo: 0 } },
      { target: 'a', file: 'f', name: 'x', outcome: 'pass', flaky: true, tier: null },
      { target: 'b', file: 'f', name: 'y', outcome: 'fail', flaky: false, tier: null },
    ]);
    assert.deepEqual(t.map((r) => [r.target, counts(r)]), [
      ['b', { passed: 1, failed: 1, skipped: 0, todo: 0, flaky: 0 }],
      ['a', { passed: 1, failed: 0, skipped: 0, todo: 0, flaky: 1 }],
    ]);
  });
});
