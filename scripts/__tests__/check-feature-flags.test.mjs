// Feature 122: the feature-flag gate (contracts/feature-flags-gate-cli.md).
// T029 record rules · T030 code-and-test rules · T031 flag-decision · T038 overdue.
//
// Every case builds a throwaway git repository with a `base` commit and a head commit, so the base-branch
// comparisons (extension, created-immutable, added specs) run against real git history. The library is called
// with an explicit `today`; the CLI cases drop CI from the environment, because --today is refused under CI=true.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, copyFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { runGate, linkBacklogItems } from '../check-feature-flags.mjs';
import { generate } from '../generate-feature-flags.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = join(REPO, 'scripts', 'check-feature-flags.mjs');

// ── fixtures ────────────────────────────────────────────────────────────────────────────────────────────
const release = (name, extra = {}) => ({
  name,
  kind: 'release',
  reason: { category: 'new-user-visible-feature', summary: `Summary of ${name}.` },
  parts: ['mc-service'],
  default: 'off',
  created: '2027-01-01',
  removal: '2027-01-31',
  spec: 'specs/123-example',
  ...extra,
});
const killSwitch = (name, extra = {}) => ({
  name,
  kind: 'kill-switch',
  reason: { category: 'operational-kill-switch', summary: 'Turn it off in an incident.' },
  parts: ['assistant'],
  default: 'off',
  created: '2027-01-02',
  spec: 'specs/012-multi-agent-mvp',
  ...extra,
});
const rec = (r) => ({ [`feature-flags/${r.name}.yaml`]: JSON.stringify(r, null, 2) });

const git = (root, args, env = {}) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8', env: { ...process.env, ...env } }).trim();

function writeFiles(root, files) {
  for (const [p, content] of Object.entries(files)) {
    if (content === null) {
      rmSync(join(root, p), { force: true });
      continue;
    }
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), content);
  }
}

function regenerate(root) {
  const { files, errors } = generate(root);
  if (errors.length) return; // an invalid record: the gate reports it, the registries stay as they were
  writeFiles(root, Object.fromEntries(files.map((f) => [f.path, f.content])));
}

/**
 * A repository with a `base` commit and a head commit. `base` and `head` map paths to contents (null deletes).
 * Registries are regenerated before each commit unless `stale` (to exercise generated-drift).
 */
function makeRepo({ base = {}, head = {}, baseDate = '2027-01-01T12:00:00Z', headDate = '2027-01-02T12:00:00Z', stale = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ff-gate-'));
  git(root, ['init', '-q', '-b', 'main']);
  git(root, ['config', 'user.email', 'gate@test.invalid']);
  git(root, ['config', 'user.name', 'gate test']);
  git(root, ['config', 'commit.gpgsign', 'false']);
  mkdirSync(join(root, 'feature-flags'), { recursive: true });
  copyFileSync(join(REPO, 'feature-flags', 'schema.json'), join(root, 'feature-flags', 'schema.json'));
  mkdirSync(join(root, '.forgejo'), { recursive: true });
  copyFileSync(join(REPO, '.forgejo', 'dependency-automerge-policy.json'), join(root, '.forgejo', 'dependency-automerge-policy.json'));
  writeFiles(root, base);
  regenerate(root);
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '--allow-empty', '-m', 'base'], { GIT_COMMITTER_DATE: baseDate, GIT_AUTHOR_DATE: baseDate });
  git(root, ['tag', 'base']);
  writeFiles(root, head);
  if (!stale) regenerate(root);
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '--allow-empty', '-m', 'head'], { GIT_COMMITTER_DATE: headDate, GIT_AUTHOR_DATE: headDate });
  return root;
}

const gate = (root, opts = {}) => runGate({ root, base: 'base', today: '2027-01-02', env: {}, ...opts });
const rules = (items) => items.map((f) => f.rule);
const find = (items, rule) => items.filter((f) => f.rule === rule);
const show = (r) => JSON.stringify({ failures: r.failures, warnings: r.warnings }, null, 1);

// ── T029: record rules ────────────────────────────────────────────────────────────────────────────────
test('record-schema: a record missing a field fails, naming the rule, the file and the field', () => {
  const r = release('mcm.catalog.fast-search');
  delete r.default;
  const res = gate(makeRepo({ head: rec(r) }));
  const f = find(res.failures, 'record-schema');
  assert.ok(f.length >= 1, show(res));
  assert.equal(f[0].file, 'feature-flags/mcm.catalog.fast-search.yaml');
  assert.match(f[0].message, /default/);
});

test('record-consistency: the file name must equal the name', () => {
  const r = release('mcm.catalog.fast-search');
  const res = gate(makeRepo({ head: { 'feature-flags/mcm.catalog.other.yaml': JSON.stringify(r) } }));
  const f = find(res.failures, 'record-consistency');
  assert.ok(f.some((x) => x.file === 'feature-flags/mcm.catalog.other.yaml' && /file name/.test(x.message)), show(res));
});

test('record-consistency: kind and category must agree', () => {
  const r = release('mcm.catalog.fast-search', { reason: { category: 'operational-kill-switch', summary: 'x' } });
  const res = gate(makeRepo({ head: rec(r) }));
  assert.ok(find(res.failures, 'record-consistency').some((x) => /category/.test(x.message)), show(res));
});

test('record-consistency: a risky-change reason must say what it guards against (FR-019)', () => {
  const r = release('mcm.catalog.fast-search', { reason: { category: 'risky-change', summary: 'New index.' } });
  const res = gate(makeRepo({ head: rec(r) }));
  assert.ok(find(res.failures, 'record-consistency').some((x) => /guards-against/.test(x.message)), show(res));
});

test('record-consistency: an experiment default must be one of its variants', () => {
  const r = release('mcm.catalog.card-layout', {
    kind: 'experiment',
    reason: { category: 'experiment', summary: 'Which layout reads better.' },
    variants: ['control', 'compact'],
    default: 'grid',
  });
  const res = gate(makeRepo({ head: rec(r) }));
  assert.ok(find(res.failures, 'record-consistency').some((x) => /variants/.test(x.message)), show(res));
});

test('removal-limit: removal more than 30 days after created fails (FR-017); exactly 30 passes', () => {
  const late = gate(makeRepo({ head: rec(release('mcm.catalog.fast-search', { removal: '2027-02-01' })) }));
  const f = find(late.failures, 'removal-limit');
  assert.equal(f.length, 1, show(late));
  assert.match(f[0].message, /2027-02-01/);
  const ok = gate(makeRepo({ head: rec(release('mcm.catalog.fast-search', { removal: '2027-01-31' })) }));
  assert.deepEqual(ok.failures, [], show(ok));
});

test('extension: one valid extension (from = base removal, reason, ≤ 30 more days) passes', () => {
  const r = release('mcm.catalog.fast-search');
  const res = gate(
    makeRepo({
      base: rec(r),
      head: rec({ ...r, removal: '2027-03-02', extension: { from: '2027-01-31', reason: 'Waiting on the import fix.' } }),
    }),
    { today: '2027-01-20' },
  );
  assert.deepEqual(res.failures, [], show(res));
});

test('extension: more than 30 days past from, or past created + 60, fails', () => {
  const r = release('mcm.catalog.fast-search');
  const res = gate(
    makeRepo({ base: rec(r), head: rec({ ...r, removal: '2027-03-03', extension: { from: '2027-01-31', reason: 'More time.' } }) }),
    { today: '2027-01-20' },
  );
  const f = find(res.failures, 'extension');
  assert.ok(f.some((x) => /60 days/.test(x.message) || /30 days/.test(x.message)), show(res));
});

test('extension: from must equal the base record\'s removal', () => {
  const r = release('mcm.catalog.fast-search');
  const res = gate(
    makeRepo({ base: rec(r), head: rec({ ...r, removal: '2027-02-20', extension: { from: '2027-01-21', reason: 'More time.' } }) }),
    { today: '2027-01-20' },
  );
  assert.ok(find(res.failures, 'extension').some((x) => /from/.test(x.message)), show(res));
});

test('extension: a second extension fails (FR-018)', () => {
  const once = release('mcm.catalog.fast-search', { removal: '2027-02-20', extension: { from: '2027-01-31', reason: 'More time.' } });
  const res = gate(makeRepo({ base: rec(once), head: rec({ ...once, removal: '2027-03-01' }) }), { today: '2027-01-20' });
  assert.ok(find(res.failures, 'extension').some((x) => /already extended/.test(x.message)), show(res));
});

test('extension: removing an extension fails', () => {
  const once = release('mcm.catalog.fast-search', { removal: '2027-02-20', extension: { from: '2027-01-31', reason: 'More time.' } });
  const { extension, ...without } = once;
  void extension;
  const res = gate(makeRepo({ base: rec(once), head: rec({ ...without, removal: '2027-01-31' }) }), { today: '2027-01-20' });
  assert.ok(find(res.failures, 'extension').some((x) => /removed/.test(x.message)), show(res));
});

test('extension: a new record cannot arrive already extended', () => {
  const res = gate(
    makeRepo({ head: rec(release('mcm.catalog.fast-search', { removal: '2027-02-20', extension: { from: '2027-01-31', reason: 'x y z' } })) }),
  );
  assert.ok(find(res.failures, 'extension').some((x) => /new record/.test(x.message)), show(res));
});

test('created-immutable: changing created fails', () => {
  const r = release('mcm.catalog.fast-search');
  const res = gate(makeRepo({ base: rec(r), head: rec({ ...r, created: '2027-01-05', removal: '2027-02-04' }) }), { today: '2027-01-10' });
  assert.ok(find(res.failures, 'created-immutable').some((x) => /2027-01-01/.test(x.message)), show(res));
});

test('created-immutable: a new record dated within 2 days of the commit that adds it passes, even a week later', () => {
  const root = makeRepo({ head: rec(release('mcm.catalog.fast-search', { created: '2027-01-03', removal: '2027-02-01' })), headDate: '2027-01-02T12:00:00Z' });
  const res = gate(root, { today: '2027-01-12' });
  assert.deepEqual(find(res.failures, 'created-immutable'), [], show(res));
});

test('created-immutable: a new record back-dated more than 2 days before its commit fails', () => {
  const root = makeRepo({ head: rec(release('mcm.catalog.fast-search', { created: '2026-12-20', removal: '2027-01-19' })), headDate: '2027-01-02T12:00:00Z' });
  const res = gate(root, { today: '2027-01-02' });
  assert.ok(find(res.failures, 'created-immutable').some((x) => /2027-01-02/.test(x.message)), show(res));
});

// ── T030: code and test rules ─────────────────────────────────────────────────────────────────────────
const RS = 'backend/mc-service/src/catalog/search.rs';
const RS_TEST = 'backend/mc-service/tests/search_test.rs';
const PY = 'agents/movie-assistant/src/search.py';
const PY_TEST = 'agents/movie-assistant/tests/unit/test_search.py';
const TS_BFF = 'frontend/mcm-app/src/bff-server/search.ts';
const TS_BFF_TEST = 'frontend/mcm-app/src/bff-server/unit-tests/search.test.ts';
const TS_APP = 'frontend/mcm-app/src/components/search-box.tsx';
const TS_APP_TEST = 'frontend/mcm-app/src/components/search-box.test.tsx';

const rsUse = 'use crate::adapters::feature_flags::registry::FLAG_CATALOG_FAST_SEARCH;\npub fn f() -> &\'static str { FLAG_CATALOG_FAST_SEARCH.name }\n';
const rsTests = (states) =>
  states.map((s) => `#[test]\nfn search_works_flag_catalog_fast_search_${s}() { /* [flag:mcm.catalog.fast-search=${s}] */ }\n`).join('');

test('generated-drift: a registry that differs from the generator\'s output fails, naming the file', () => {
  const root = makeRepo({ head: rec(release('mcm.catalog.fast-search')), stale: true });
  const res = gate(root);
  assert.ok(find(res.failures, 'generated-drift').some((x) => x.file === 'backend/mc-service/src/adapters/feature_flags/registry.rs'), show(res));
});

test('literal-flag-name: a flag-name literal in non-test source fails; in a test it does not', () => {
  const root = makeRepo({
    head: {
      ...rec(release('mcm.catalog.fast-search', { parts: ['assistant'] })),
      [PY]: 'NAME = "mcm.catalog.fast-search"\n',
      [PY_TEST]: 'def test_x():\n    assert "mcm.catalog.fast-search"\n',
    },
  });
  const res = gate(root);
  const f = find(res.failures, 'literal-flag-name');
  assert.ok(f.some((x) => x.file === PY), show(res));
  assert.ok(!f.some((x) => x.file === PY_TEST), show(res));
});

test('literal-flag-name: mcm.test.* outside test code fails', () => {
  const res = gate(makeRepo({ head: { [TS_APP]: "export const x = 'mcm.test.sample';\n" } }));
  assert.ok(find(res.failures, 'literal-flag-name').some((x) => x.file === TS_APP && /mcm\.test/.test(x.message)), show(res));
});

test('literal-flag-name: src/flags.py has no exemption, before or after its flag has a record', () => {
  // The pre-registry literals were exempt until feature 122 PR 2 gave them records (T052); the exemption is gone.
  const file = 'agents/movie-assistant/src/flags.py';
  const before = gate(makeRepo({ head: { [file]: 'KILL_SWITCH = "mcm.agent.kill-switch"\n' } }));
  assert.ok(find(before.failures, 'literal-flag-name').some((x) => x.file === file && /add a record/.test(x.message)), show(before));
  const after = gate(
    makeRepo({ head: { ...rec(killSwitch('mcm.agent.kill-switch')), [file]: 'KILL_SWITCH = "mcm.agent.kill-switch"\n' } }),
  );
  assert.ok(find(after.failures, 'literal-flag-name').some((x) => x.file === file && /FLAG_AGENT_KILL_SWITCH/.test(x.message)), show(after));
});

test('unknown-constant: a constant for a part the record does not list fails (FR-016)', () => {
  const root = makeRepo({
    head: {
      ...rec(release('mcm.catalog.fast-search', { parts: ['mc-service'] })),
      [PY]: 'from src.flag_registry import FLAG_CATALOG_FAST_SEARCH\n\nX = FLAG_CATALOG_FAST_SEARCH\n',
      [RS]: rsUse,
      [RS_TEST]: rsTests(['on', 'off']),
    },
  });
  const res = gate(root);
  const f = find(res.failures, 'unknown-constant');
  assert.ok(f.some((x) => x.file === PY && /assistant/.test(x.message)), show(res));
  assert.ok(!f.some((x) => x.file === RS), show(res));
});

test('unknown-constant: a constant whose record was deleted fails, naming the removed flag (FR-026)', () => {
  const r = release('mcm.catalog.fast-search', { parts: ['assistant'] });
  const root = makeRepo({
    base: rec(r),
    head: {
      'feature-flags/mcm.catalog.fast-search.yaml': null,
      [PY]: 'from src import flag_registry\n\nX = flag_registry.FLAG_CATALOG_FAST_SEARCH\n',
    },
  });
  const res = gate(root);
  assert.ok(find(res.failures, 'unknown-constant').some((x) => x.file === PY && /no record/.test(x.message)), show(res));
});

test('both-states: a flag used in mc-service needs an on and an off test in mc-service', () => {
  const onlyOn = gate(makeRepo({ head: { ...rec(release('mcm.catalog.fast-search')), [RS]: rsUse, [RS_TEST]: rsTests(['on']) } }));
  const f = find(onlyOn.failures, 'both-states');
  assert.ok(f.some((x) => /mc-service/.test(x.message) && /=off/.test(x.message)), show(onlyOn));
  const both = gate(makeRepo({ head: { ...rec(release('mcm.catalog.fast-search')), [RS]: rsUse, [RS_TEST]: rsTests(['on', 'off']) } }));
  assert.deepEqual(both.failures, [], show(both));
});

test('both-states: each part separately — an assistant test does not cover the BFF', () => {
  const root = makeRepo({
    head: {
      ...rec(release('mcm.catalog.fast-search', { parts: ['bff', 'assistant'] })),
      [TS_BFF]: "import { FLAG_CATALOG_FAST_SEARCH } from '../utils/feature-flags.generated';\nexport const n = FLAG_CATALOG_FAST_SEARCH.name;\n",
      [PY]: 'from src.flag_registry import FLAG_CATALOG_FAST_SEARCH\n\nX = FLAG_CATALOG_FAST_SEARCH\n',
      [PY_TEST]:
        'def test_on():\n    """[flag:mcm.catalog.fast-search=on]"""\n\n\ndef test_off():\n    """[flag:mcm.catalog.fast-search=off]"""\n',
    },
  });
  const res = gate(root);
  const f = find(res.failures, 'both-states');
  assert.ok(f.some((x) => /bff/.test(x.message)), show(res));
  assert.ok(!f.some((x) => /assistant/.test(x.message)), show(res));
});

test('both-states: the app part counts its own tests, not the BFF\'s', () => {
  const root = makeRepo({
    head: {
      ...rec(release('mcm.catalog.fast-search', { parts: ['app'] })),
      [TS_APP]: "import { FLAG_CATALOG_FAST_SEARCH } from '../utils/feature-flags.generated';\nexport const n = FLAG_CATALOG_FAST_SEARCH;\n",
      [TS_BFF_TEST]: "it('[flag:mcm.catalog.fast-search=on] x', () => {});\nit('[flag:mcm.catalog.fast-search=off] y', () => {});\n",
    },
  });
  assert.ok(find(gate(root).failures, 'both-states').some((x) => /app/.test(x.message)));
  const covered = makeRepo({
    head: {
      ...rec(release('mcm.catalog.fast-search', { parts: ['app'] })),
      [TS_APP]: "import { FLAG_CATALOG_FAST_SEARCH } from '../utils/feature-flags.generated';\nexport const n = FLAG_CATALOG_FAST_SEARCH;\n",
      [TS_APP_TEST]: "it('[flag:mcm.catalog.fast-search=on] x', () => {});\nit('[flag:mcm.catalog.fast-search=off] y', () => {});\n",
    },
  });
  assert.deepEqual(gate(covered).failures, [], show(gate(covered)));
});

test('both-states: an experiment needs a test per variant', () => {
  const exp = release('mcm.catalog.card-layout', {
    kind: 'experiment',
    reason: { category: 'experiment', summary: 'Layout.' },
    variants: ['control', 'compact'],
    default: 'control',
  });
  const root = makeRepo({
    head: {
      ...rec(exp),
      [RS]: 'use crate::adapters::feature_flags::registry::FLAG_CATALOG_CARD_LAYOUT;\npub fn f() { let _ = FLAG_CATALOG_CARD_LAYOUT; }\n',
      [RS_TEST]: '#[test]\nfn a() { /* [flag:mcm.catalog.card-layout=control] */ }\n',
    },
  });
  assert.ok(find(gate(root).failures, 'both-states').some((x) => /=compact/.test(x.message)));
});

test('combination: a test name carrying two flag markers fails (FR-023)', () => {
  const root = makeRepo({
    head: {
      ...rec(release('mcm.catalog.fast-search')),
      ...rec(release('mcm.catalog.new-index')),
      [RS_TEST]: '#[test]\nfn x() { /* [flag:mcm.catalog.fast-search=on] [flag:mcm.catalog.new-index=on] */ }\n',
    },
  });
  const res = gate(root);
  assert.ok(find(res.failures, 'combination').some((x) => x.file === RS_TEST), show(res));
});

test('one-flag-per-behaviour: two records with the same spec and summary only warn (FR-021)', () => {
  const a = release('mcm.catalog.fast-search', { reason: { category: 'new-user-visible-feature', summary: 'Faster search.' } });
  const b = release('mcm.catalog.quick-search', { reason: { category: 'new-user-visible-feature', summary: 'Faster search.' } });
  const res = gate(makeRepo({ head: { ...rec(a), ...rec(b) } }));
  assert.deepEqual(res.failures, [], show(res));
  assert.ok(find(res.warnings, 'one-flag-per-behaviour').length === 1, show(res));
});

// ── T031: flag-decision ───────────────────────────────────────────────────────────────────────────────
const SPEC_NO = '# Spec\n\n## Feature Flag Decision\n\n**Does this feature need a flag, and why?** No — bug fix only, nothing user-visible.\n';
const PLAN_OK =
  '# Plan\n\n## Feature Flag Decision\n\n**Does this feature need a flag?** No — a bug fix with no new behaviour.\n**Added for risk (not asked for in the spec):** None.\n';

test('flag-decision: an added spec.md for a feature after 122 without the section fails', () => {
  const res = gate(makeRepo({ head: { 'specs/123-x/spec.md': '# Spec\n\nNo section here.\n' } }));
  assert.ok(find(res.failures, 'flag-decision').some((x) => x.file === 'specs/123-x/spec.md'), show(res));
});

test('flag-decision: an unanswered section fails', () => {
  const res = gate(
    makeRepo({ head: { 'specs/123-x/spec.md': '# Spec\n\n## Feature Flag Decision\n\n**Does this feature need a flag, and why?** [NEEDS ANSWER]\n' } }),
  );
  assert.ok(find(res.failures, 'flag-decision').some((x) => /unanswered|answer/.test(x.message)), show(res));
});

test('flag-decision: the template\'s own placeholders, or both answer lines kept, fail', () => {
  const tpl = (n) => readFileSync(join(REPO, '.specify', 'templates', 'overrides', `${n}-template.md`), 'utf8');
  const res = gate(makeRepo({ head: { 'specs/123-x/spec.md': tpl('spec'), 'specs/123-x/plan.md': tpl('plan') } }));
  const f = find(res.failures, 'flag-decision');
  assert.ok(f.some((x) => x.file === 'specs/123-x/spec.md' && /more than once/.test(x.message)), show(res));
  assert.ok(f.some((x) => x.file === 'specs/123-x/plan.md' && /unanswered/.test(x.message)), show(res));
  assert.ok(f.some((x) => x.file === 'specs/123-x/plan.md' && /placeholder/.test(x.message)), show(res));
  const one = tpl('spec').replace(/^\*\*Does this feature need a flag, and why\?\*\* Yes.*\n/m, '');
  const r2 = gate(makeRepo({ head: { 'specs/123-x/spec.md': one } }));
  assert.ok(find(r2.failures, 'flag-decision').some((x) => /unanswered/.test(x.message)), show(r2));
});

test('flag-decision: "No — bug fix" passes, in a spec and a plan', () => {
  const res = gate(makeRepo({ head: { 'specs/123-x/spec.md': SPEC_NO, 'specs/123-x/plan.md': PLAN_OK } }));
  assert.deepEqual(find(res.failures, 'flag-decision'), [], show(res));
});

test('flag-decision: a plan without the "Added for risk" line fails', () => {
  const plan = '# Plan\n\n## Feature Flag Decision\n\n**Does this feature need a flag?** No — a bug fix with no new behaviour.\n';
  const res = gate(makeRepo({ head: { 'specs/123-x/plan.md': plan } }));
  assert.ok(find(res.failures, 'flag-decision').some((x) => /Added for risk/.test(x.message)), show(res));
});

test('flag-decision: a plan naming a risk flag must say what it guards against', () => {
  const plan =
    '# Plan\n\n## Feature Flag Decision\n\n**Does this feature need a flag?** Yes — the new index is risky.\n**Added for risk (not asked for in the spec):** `mcm.catalog.new-index` (release, risky-change).\n';
  const res = gate(makeRepo({ head: { 'specs/123-x/plan.md': plan } }));
  assert.ok(find(res.failures, 'flag-decision').some((x) => /guards against/.test(x.message)), show(res));
});

test('flag-decision: spec 122 and older are exempt, and a spec already on the base is not re-checked', () => {
  const res = gate(
    makeRepo({
      base: { 'specs/124-y/spec.md': '# old, no section\n' },
      head: { 'specs/122-z/spec.md': '# no section\n', 'specs/090-w/plan.md': '# no section\n', 'specs/124-y/spec.md': '# edited\n' },
    }),
  );
  assert.deepEqual(find(res.failures, 'flag-decision'), [], show(res));
});

// ── the CLI ───────────────────────────────────────────────────────────────────────────────────────────
const cli = (root, args, env = {}) => {
  const e = { ...process.env, ...env };
  if (!('CI' in env)) delete e.CI;
  return spawnSync(process.execPath, [SCRIPT, '--root', root, ...args], { encoding: 'utf8', env: e });
};

test('CLI: a clean tree exits 0 with a summary line', () => {
  const r = cli(makeRepo({ head: rec(killSwitch('mcm.agent.off-switch')) }), ['--base', 'base', '--today', '2027-01-02']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^feature-flags: 1 records \(1 kill-switch, 0 release, 0 experiment\) · 0 failures · 0 warnings/m);
});

test('CLI: a failure exits 1 and prints FAIL <rule> <file>', () => {
  const r = cli(makeRepo({ head: rec(release('mcm.catalog.fast-search', { removal: '2027-03-01' })) }), ['--base', 'base', '--today', '2027-01-02']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^FAIL removal-limit +feature-flags\/mcm\.catalog\.fast-search\.yaml: /m);
});

test('CLI: an unknown argument and --today under CI=true exit 2', () => {
  const root = makeRepo();
  assert.equal(cli(root, ['--bogus']).status, 2);
  const r = cli(root, ['--base', 'base', '--today', '2027-01-02'], { CI: 'true' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--today/);
});

test('CLI: the report also goes to GITHUB_STEP_SUMMARY when set', () => {
  const root = makeRepo({ head: rec(killSwitch('mcm.agent.off-switch')) });
  const summary = join(root, 'summary.md');
  const r = cli(root, ['--base', 'base', '--today', '2027-01-02'], { GITHUB_STEP_SUMMARY: summary });
  assert.equal(r.status, 0, r.stderr);
  assert.match(readFileSync(summary, 'utf8'), /feature-flags: 1 records/);
});

// ── T038: overdue ─────────────────────────────────────────────────────────────────────────────────────
// A release created 2027-01-01 with removal 2027-01-31: overdue from 2027-02-01, blocking from 2027-02-08.
const due = () => rec(release('mcm.catalog.fast-search'));
const RENOVATE = { FLAG_GATE_EVENT: 'pull_request', FLAG_GATE_PR_AUTHOR: 'mcm-renovate', FLAG_GATE_PR_HEAD: 'renovate/digest-pins' };

test('overdue: 3 days past removal warns (exit 0) and says when it blocks', () => {
  const res = gate(makeRepo({ head: due() }), { today: '2027-02-03' });
  assert.deepEqual(res.failures, [], show(res));
  const w = find(res.warnings, 'overdue');
  assert.equal(w.length, 1, show(res));
  assert.match(w[0].message, /3 days ago/);
  assert.match(w[0].message, /blocking from 2027-02-08/);
});

test('overdue: 8 days past removal fails', () => {
  const res = gate(makeRepo({ head: due() }), { today: '2027-02-08' });
  const f = find(res.failures, 'overdue');
  assert.equal(f.length, 1, show(res));
  assert.match(f[0].message, /BLOCKED/);
});

test('overdue: the message says how to clear it, including "extend first" for an urgent fix', () => {
  const res = gate(makeRepo({ head: due() }), { today: '2027-02-08' });
  const m = find(res.failures, 'overdue')[0].message;
  assert.match(m, /cleanup PR/);
  assert.match(m, /extend once/);
  assert.match(m, /urgent fix, extend first/);
});

test('overdue: once already extended, the message offers no second extension', () => {
  const r = release('mcm.catalog.fast-search');
  const ext = { ...r, removal: '2027-03-02', extension: { from: '2027-01-31', reason: 'Waiting on the import fix.' } };
  const res = gate(makeRepo({ base: rec(r), head: rec(ext) }), { today: '2027-03-12' });
  const m = find(res.failures, 'overdue')[0]?.message ?? '';
  assert.match(m, /already extended/, show(res));
  assert.doesNotMatch(m, /extend once/);
});

test('overdue: a deleted record, or a valid extension in the same tree, clears it', () => {
  const r = release('mcm.catalog.fast-search');
  const deleted = gate(makeRepo({ base: rec(r), head: { 'feature-flags/mcm.catalog.fast-search.yaml': null } }), { today: '2027-02-10' });
  assert.deepEqual([...deleted.failures, ...find(deleted.warnings, 'overdue')], [], show(deleted));
  const ext = { ...r, removal: '2027-03-02', extension: { from: '2027-01-31', reason: 'Waiting on the import fix.' } };
  const extended = gate(makeRepo({ base: rec(r), head: rec(ext) }), { today: '2027-02-10' });
  assert.deepEqual([...extended.failures, ...find(extended.warnings, 'overdue')], [], show(extended));
});

test('overdue: a kill switch is never overdue, even 400 days old', () => {
  const res = gate(makeRepo({ head: rec(killSwitch('mcm.agent.off-switch', { created: '2027-01-02' })) }), { today: '2028-02-06' });
  assert.deepEqual([...res.failures, ...find(res.warnings, 'overdue')], [], show(res));
});

test('overdue: a Renovate PR (dependency bot AND renovate/ head) only warns at 8 days', () => {
  const res = gate(makeRepo({ head: due() }), { today: '2027-02-08', env: RENOVATE });
  assert.deepEqual(res.failures, [], show(res));
  const w = find(res.warnings, 'overdue');
  assert.equal(w.length, 1, show(res));
  assert.match(w[0].message, /dependency update: warn-only/);
});

test('overdue: a renovate/ branch by another author still fails; so does the bot on another branch', () => {
  const human = gate(makeRepo({ head: due() }), { today: '2027-02-08', env: { ...RENOVATE, FLAG_GATE_PR_AUTHOR: 'someone' } });
  assert.equal(find(human.failures, 'overdue').length, 1, show(human));
  const branch = gate(makeRepo({ head: due() }), { today: '2027-02-08', env: { ...RENOVATE, FLAG_GATE_PR_HEAD: 'feature/x' } });
  assert.equal(find(branch.failures, 'overdue').length, 1, show(branch));
});

test('overdue: a push to main only warns', () => {
  const res = gate(makeRepo({ head: due() }), { today: '2027-02-08', env: { FLAG_GATE_EVENT: 'push' } });
  assert.deepEqual(res.failures, [], show(res));
  assert.match(find(res.warnings, 'overdue')[0].message, /push to main: warn-only/);
});

test('overdue: every other rule still fails on a Renovate PR', () => {
  const res = gate(makeRepo({ head: rec(release('mcm.catalog.fast-search', { removal: '2027-03-01' })) }), { today: '2027-01-10', env: RENOVATE });
  assert.equal(find(res.failures, 'removal-limit').length, 1, show(res));
});

test('overdue: the rule needs no network (FR-035)', () => {
  const root = makeRepo({ head: due() });
  const realFetch = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error('the gate made a network call');
  };
  try {
    const res = gate(root, { today: '2027-02-08' });
    assert.equal(typeof res.then, 'undefined', 'runGate must be synchronous');
    assert.equal(find(res.failures, 'overdue').length, 1, show(res));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('overdue: the dependency bot login comes from the automerge policy, not the code', () => {
  const root = makeRepo({
    head: { ...due(), '.forgejo/dependency-automerge-policy.json': JSON.stringify({ accounts: { dependencyBot: 'other-bot' } }) },
  });
  const renovate = gate(root, { today: '2027-02-08', env: RENOVATE });
  assert.equal(find(renovate.failures, 'overdue').length, 1, show(renovate));
  const other = gate(root, { today: '2027-02-08', env: { ...RENOVATE, FLAG_GATE_PR_AUTHOR: 'other-bot' } });
  assert.deepEqual(other.failures, [], show(other));
});

test('overdue: the backlog link is best effort — added when found, omitted when the search fails', async () => {
  const findings = [
    { rule: 'overdue', file: 'mcm.catalog.fast-search', message: 'x' },
    { rule: 'overdue', file: 'mcm.catalog.other', message: 'y' },
    { rule: 'removal-limit', file: 'feature-flags/z.yaml', message: 'z' },
  ];
  await linkBacklogItems(findings, async (name) => {
    if (name === 'mcm.catalog.other') throw new Error('forge down');
    return [
      { number: 1402, title: `[flag:${name}] Remove released flag` },
      { number: 7, title: '[flag:mcm.catalog.fast-search-v2] Remove released flag' },
    ];
  });
  assert.equal(findings[0].message, 'x · cleanup item #1402');
  assert.equal(findings[1].message, 'y');
  assert.equal(findings[2].message, 'z');
});
