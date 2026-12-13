// Feature 117 (T051): telling "not caused by the change" apart (research R7, data-model "Failure cause").
// The table holds MEASURED signatures only (T053). Anything else, including an unreadable digest, is caused by the
// change (FR-036): a wrong "not caused" verdict retries a real failure, and a wrong "caused" verdict only leaves a PR
// for a person, so every doubt resolves to caused-by-change.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import * as fc from '../lib/failure-cause.mjs';

/** A digest comment as ci-failure-digest.mjs posts it on a PR. */
const digest = ({ job, workflow = 'guardrails', commit = 'f55aa07d', step, log }) => [
  `<!-- ci-digest:job=${job} -->`,
  `### ❌ CI failure — \`${workflow}\` / \`${job}\``,
  '',
  '| | |',
  '|---|---|',
  `| **Commit** | \`${commit}\` |`,
  '| **PR** | #1 |',
  `| **Failing step** | ${step ?? '_not reported_'} |`,
  '| **Run** | `9000` |',
  '',
  `**\`step:${step ?? 'x'}\`**`,
  '',
  '```',
  log,
  '```',
].join('\n');

// The exhaustion message scripts/lib/scanner-retry.mjs prints after the measured advisory-source outages
// (item #449, run 3328: osv.dev; item #495: the trivy DB). Copied from the code, not paraphrased.
const TRANSPORT = '[pip-audit] TRANSPORT/SERVICE ERROR — the advisory service could not be reached, so this is NOT a security finding and nothing was detected in this repository. Failed all 3 attempt(s) over 12.0s of backoff and did not recover. Failing closed: a scanner that could not run must never report clean. Last error: HTTPSConnectionPool(host=\'api.osv.dev\', port=443): Read timed out. (read timeout=15)';

test('the table is ordered, and every entry has an id, a step pattern, a log-tail pattern and its measurement', () => {
  assert.ok(Array.isArray(fc.SIGNATURES) && fc.SIGNATURES.length >= 1);
  const ids = fc.SIGNATURES.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length, 'ids are unique');
  for (const s of fc.SIGNATURES) {
    assert.match(s.id, /^[a-z][a-z0-9-]*$/);
    assert.ok(s.step instanceof RegExp && s.logTail instanceof RegExp, s.id);
    assert.match(s.measured, /(item #\d+|run \d+|PR #\d+)/, `${s.id} cites the failure it was measured from`);
  }
});

test('each committed signature matches its fixture digest: the advisory-source transport class, on every step whose scanner uses scanner-retry', () => {
  for (const [job, step] of [['sast', 'sast-static-scan'], ['infra-image-scan', 'infra-image-scan'], ['advisory-check', 'advisory-check']]) {
    const v = fc.classify([fc.parseDigest(digest({ job, step, log: TRANSPORT }))]);
    assert.deepEqual(v, { verdict: 'not-caused-by-change', id: 'advisory-source-unreachable' }, job);
  }
});

test('a real failure, an unknown step, and an empty or unreadable digest are each caused by the change', () => {
  const real = digest({ job: 'renovate-config', step: 'renovate-config-pinned-sha256', log: '✗ scripts/ci-install-pwsh.sh: PWSH_VERSION is v7.7.1 but its checksums were taken for v7.6.5' });
  assert.equal(fc.classify([fc.parseDigest(real)]).verdict, 'caused-by-change');
  const finding = digest({ job: 'sast', step: 'sast-gate', log: '✗ SAST gate FAILED: 4 un-allowlisted blocking (High/Critical runtime) finding(s).' });
  assert.equal(fc.classify([fc.parseDigest(finding)]).verdict, 'caused-by-change', 'a real finding is not transport');
  const unknownStep = digest({ job: 'affected', step: 'affected-nx', log: TRANSPORT });
  const imageScan = digest({ job: 'app-image-scan', workflow: 'app-ci', step: 'app-image-scan-mc-service', log: TRANSPORT });
  assert.equal(fc.classify([fc.parseDigest(imageScan)]).verdict, 'caused-by-change', 'scan-app-image.sh does not use scanner-retry: not measured');
  assert.equal(fc.classify([fc.parseDigest(unknownStep)]).verdict, 'caused-by-change', 'the step must match too');
  assert.equal(fc.classify([]).verdict, 'caused-by-change', 'no digest');
  assert.equal(fc.classify(null).verdict, 'caused-by-change', 'unreadable');
  assert.equal(fc.classify([fc.parseDigest('')]).verdict, 'caused-by-change', 'empty body');
  assert.equal(fc.parseDigest('a person\'s comment'), null);
});

test('one transient job beside one real failure is caused by the change', () => {
  const v = fc.classify([
    fc.parseDigest(digest({ job: 'sast', step: 'sast-gate', log: TRANSPORT })),
    fc.parseDigest(digest({ job: 'affected', workflow: 'app-ci', step: 'affected-nx', log: 'error TS2322' })),
  ]);
  assert.equal(v.verdict, 'caused-by-change');
});

test('unmeasured classes stay caused-by-change until a sample is measured (T053: no guessed signature)', () => {
  // Research R7 names these as examples. None was measured in the catch-up (2026-12-11 to 2026-12-13), and #1239
  // showed that "failing step not reported" was a failure the change caused, so neither is guessed into the table.
  const download = digest({ job: 'app-e2e', workflow: 'app-ci', step: 'app-e2e-install-maestro', log: 'curl: (18) transfer closed with 1234 bytes remaining to read' });
  const registry = digest({ job: 'affected', workflow: 'app-ci', step: 'affected-install', log: 'ERR_PNPM_FETCH_503 GET https://registry.npmjs.org/x: Service Unavailable - 503' });
  const lost = digest({ job: 'coverage', workflow: 'app-ci', step: null, log: 'From http://<forge>/jumbleknot/mcm\n * branch main -> FETCH_HEAD' });
  for (const d of [download, registry, lost]) assert.equal(fc.classify([fc.parseDigest(d)]).verdict, 'caused-by-change');
});

test('parseDigest reads the job, the short commit and the failing step from a posted digest', () => {
  assert.deepEqual(
    (({ job, commit, step }) => ({ job, commit, step }))(fc.parseDigest(digest({ job: 'sast', commit: 'abcdef12', step: 'sast-gate', log: 'x' }))),
    { job: 'sast', commit: 'abcdef12', step: 'sast-gate' },
  );
  assert.equal(fc.parseDigest(digest({ job: 'coverage', step: null, log: 'x' })).step, null, '_not reported_ is no step');
});

// ── Feature 118 (US2-AC6, FR-013): a digest counts only from the CI digest account ────────────────

const posted = (body, login, n = 1) => ({ body, user: { login }, html_url: `https://forge/pulls/1#issuecomment-${n}`, created_at: `2026-12-1${n}T00:00:00Z` });

test('usableDigests: a matching digest by the configured ciDigest is usable; the same body by any other login is ignored', () => {
  const body = digest({ job: 'sast', commit: 'f55aa07d', step: 'sast-static-scan', log: TRANSPORT });
  const head = 'f55aa07d'.padEnd(40, '0');
  const mine = posted(body, 'jumbleknot', 1);
  const automerger = posted(body, 'mcm-automerge', 2);
  const runToken = posted(body, 'forgejo-actions', 3); // a stand-in for the forge's per-run identity: any other login
  const { digests, ignored } = fc.usableDigests([mine, automerger, runToken], { author: 'jumbleknot', head, pr: 1301 });
  assert.deepEqual(digests, [body]);
  assert.deepEqual(ignored, [
    { source: 'ci-digest', kind: 'sast', author: 'mcm-automerge', url: automerger.html_url, at: automerger.created_at, pr: 1301 },
    { source: 'ci-digest', kind: 'sast', author: 'forgejo-actions', url: runToken.html_url, at: runToken.created_at, pr: 1301 },
  ]);
});

test('usableDigests: a digest for another head, and a comment that is not a digest, are in neither list; author is required', () => {
  const other = posted(digest({ job: 'sast', commit: 'abcdef12', step: 'sast-static-scan', log: TRANSPORT }), 'someone');
  const chatter = posted('looks flaky to me', 'someone');
  assert.deepEqual(fc.usableDigests([other, chatter], { author: 'jumbleknot', head: 'f55aa07d'.padEnd(40, '0') }), { digests: [], ignored: [] });
  assert.throws(() => fc.usableDigests([], { head: 'x' }), /author/);
});
