// Feature 117 US4 (T035): the published mobile agent counts, per tier (US4-AC3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { report } from '../mobile-agent-results.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const TSV = 'a\tPASS\t1\ttier=gate\nb\tFAIL\t3\ttier=model-decision\nc\tPASS\t2\ttier=model-decision\n';

test('counts each tier, names the failed flows, and labels model-decision non-blocking', () => {
  const r = report(TSV);
  assert.equal(r.code, 0);
  assert.match(r.text, /^gate: passed=1 failed=0 flaky=0$/m);
  assert.match(r.text, /^model-decision \(non-blocking\): passed=1 failed=1 flaky=1 — failed: b$/m);
  assert.match(r.text, /^b\tFAIL\t3\ttier=model-decision$/m, 'the per-flow table is published too');
});

test('a pull_request says the model-decision tier did not run, rather than reporting zero', () => {
  const r = report('a\tPASS\t1\ttier=gate\n', { event: 'pull_request' });
  assert.equal(r.code, 0);
  assert.match(r.text, /^model-decision \(non-blocking\): not run on a pull_request$/m);
});

test('no counts never reads as good counts: absent, empty or unreadable exits 1', () => {
  assert.equal(report(null).code, 1);
  assert.equal(report('').code, 1);
  assert.equal(report('a\tMAYBE\t1\ttier=gate\n').code, 1);
  assert.equal(report('a\tPASS\t1\ttier=flaky\n').code, 1);
});

test('the CLI reads the file, and rejects a missing or extra argument', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mcm-117-results-'));
  try {
    const f = join(dir, 'r.tsv');
    writeFileSync(f, TSV);
    const run = (...a) => spawnSync(process.execPath, ['scripts/mobile-agent-results.mjs', ...a], { cwd: REPO_ROOT, encoding: 'utf8' });
    const ok = run(f);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /failed: b/);
    assert.equal(run(join(dir, 'absent.tsv')).status, 1);
    assert.equal(run().status, 2);
    assert.equal(run(f, '--dry-run').status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
