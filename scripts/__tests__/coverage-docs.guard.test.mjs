// Feature 114 (T058, FR-042 to FR-044) — the documents say only what is enforced.
//
// For years the constitution, the README, the checklist and the testing strategy stated a flat
// "≥70% line coverage" bar that no job measured (unit coverage drifted to 65–66% unnoticed), and named
// `cargo tarpaulin`, which no job ran. The enforced policy is now scripts/coverage-policy.json, judged
// by the required `app-ci / coverage` check. This guard fails when a current-practice document
// restates the retired rule, so the next reader is not told a gate exists that does not.
//
// The file list is T001's doc-impact sweep (specs/114-test-coverage-gates/tasks.md). Historical
// records (specs/, docs/decisions/) are out of scope: they describe what was true then.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (f) => readFileSync(join(ROOT, f), 'utf8');

const CURRENT_PRACTICE = [
  'README.md',
  'docs/runbooks/dev-environment-setup.md',
  'docs/templates/feature-test-tasks-template.md',
  'docs/MCM-Learnings.md',
  'openwiki/invariants/feature-validation-checklist.md',
  'openwiki/invariants/index.md',
  'openwiki/invariants/testing-tiers.md',
  'openwiki/projects/mc-service.md',
  '.specify/memory/constitution.md',
  'docs/proposals/MCM-Testing-Strategy.md',
];

// The retired rule's spellings. "70%" alone is NOT matched: unrelated rows (security, TDD) use it.
const RETIRED = [
  /[≥>]=?\s*70\s*%/,
  /minimum\s+(of\s+)?70\s*%/i,
  /70\s*%\s+(line\s+)?(coverage\s+)?(floor|threshold|minimum|bar|lines)\b/i,
  /coverageThreshold/,
  /tarpaulin/i,
];

for (const file of CURRENT_PRACTICE) {
  test(`${file} states no retired coverage rule (flat 70%, tarpaulin)`, () => {
    const hits = read(file)
      .split('\n')
      .flatMap((line, i) => (RETIRED.some((re) => re.test(line)) ? [`${file}:${i + 1}: ${line.trim().slice(0, 140)}`] : []));
    assert.deepEqual(hits, [], 'retired coverage wording; describe scripts/coverage-policy.json instead');
  });
}

test('testing-tiers names the guard tier (FR-043)', () => {
  assert.match(read('openwiki/invariants/testing-tiers.md'), /\*\*Guard\*\*/, 'no **Guard** tier row');
});

for (const file of ['openwiki/invariants/testing-tiers.md', '.specify/memory/constitution.md']) {
  test(`${file} says informational figures carry no target (FR-044)`, () => {
    assert.match(read(file), /informational[^.\n]*(carr(y|ies) no target|no target)/i);
  });
}

for (const file of ['README.md', 'openwiki/invariants/feature-validation-checklist.md', 'docs/runbooks/dev-environment-setup.md']) {
  test(`${file} points at the enforced policy`, () => {
    assert.match(read(file), /coverage-policy\.json/);
  });
}
