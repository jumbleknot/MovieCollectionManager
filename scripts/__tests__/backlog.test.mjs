// Unit tests for the agent-driven backlog tool (feature 049).
//
// Runs in CI: the guardrails `naming` job executes `node --test scripts/__tests__/*.test.mjs`
// (feature 041), so this file MUST stay deterministic, offline and token-free. Every case drives an
// exported pure function or an injected fetch/env double — never a live forge call. The live-forge
// verification lives in specs/049-forgejo-issue-tracking/quickstart.md, run by hand once.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

// A REAL-shaped tailnet host, assembled from fragments so no contiguous `.ts.net` literal appears in
// this file. `scripts/check-topology-scrub.mjs` scans the whole tree and holds no literal to compare
// against (by design), so it cannot tell an invented tailnet host from the real one — spelling one out
// here fails that gate, which is exactly what happened on the first run of `preflight`. Same technique
// as ci-digest-redact.test.mjs. Do not "tidy" this into a single string.
const tsNetHost = (label) => label + '.ts' + '.net';
const REAL_HOST = tsNetHost('forge.tailz9x8w7');

import { forgeEndpoint } from '../ci-status.mjs';
import {
  BacklogError,
  selectToken,
  describeMissingWriteToken,
  describeScopeFailure,
  assertWriteTargetsOriginRepo,
  assertWritePathTargetsOriginRepo,
  forgeRequest,
  buildIssueQuery,
  readTotalCount,
  describeTruncation,
  resolveNames,
  selectReadyItems,
  distillItem,
  readBodyFrom,
  findDuplicateOpenItem,
  planMissingNames,
  describeFormValidation,
  renderLine,
  TAXONOMY,
  classifyUpdateFailure,
  wouldCreateCycle,
  describeDivergence,
} from '../backlog.mjs';

// ── T003/T004: endpoint derivation (FR-007, research D1) ─────────────────────────────────────────
//
// The port case is the whole point. Phase 0 built the API base from FORGE_REGISTRY_HOST — a bare
// hostname with no port — and every call failed as `TypeError: fetch failed`, which reads exactly like
// an unreachable forge or a blocked firewall. The remote is the only value carrying scheme + host + PORT.

test('endpoint derivation keeps the port from an http remote', () => {
  const { base, owner, repo } = forgeEndpoint({ origin: 'http://forge.example:3000/acme/widget.git' });
  assert.equal(base, 'http://forge.example:3000/api/v1');
  assert.equal(owner, 'acme');
  assert.equal(repo, 'widget');
});

test('endpoint derivation handles https and a missing .git suffix', () => {
  assert.equal(
    forgeEndpoint({ origin: 'https://forge.example/acme/widget' }).base,
    'https://forge.example/api/v1',
  );
  assert.equal(forgeEndpoint({ origin: 'https://forge.example/acme/widget' }).repo, 'widget');
});

test('endpoint derivation rejects a remote it cannot parse rather than guessing', () => {
  assert.throws(() => forgeEndpoint({ origin: 'git@forge.example:acme/widget.git' }), /could not parse/);
  assert.throws(() => forgeEndpoint({ origin: 'not-a-url' }), /could not parse/);
});

// ── T005/T006: redaction on every emit path (FR-007, SC-004, US4-AC4) ────────────────────────────

test('redaction removes the forge host and port from any emitted line', () => {
  const line = renderLine(`GET http://${REAL_HOST}:3000/acme/widget/api/v1/issues`);
  assert.ok(!line.includes('tailz9x8w7'), `host survived redaction: ${line}`);
  assert.ok(line.includes('<forge>'), `expected a <forge> placeholder, got: ${line}`);
});

test('redaction strips control characters so a hostile title cannot emit terminal escapes', () => {
  const line = renderLine('title: [31mred[0m');
  assert.ok(!line.includes(''), 'escape sequence survived');
  assert.ok(!line.includes(''), 'bell survived');
});

// ── T007/T008: credential selection (FR-005, research D6) ───────────────────────────────────────

test('writes require the issue token; reads prefer it and fall back to the read-only token', () => {
  const both = { MCM_FORGE_ISSUE_TOKEN: 'issue', MCM_FORGE_TOKEN: 'read' };
  assert.deepEqual(selectToken(both, { write: true }), { token: 'issue', name: 'MCM_FORGE_ISSUE_TOKEN' });
  assert.deepEqual(selectToken(both, { write: false }), { token: 'issue', name: 'MCM_FORGE_ISSUE_TOKEN' });
  assert.deepEqual(selectToken({ MCM_FORGE_TOKEN: 'read' }, { write: false }), {
    token: 'read',
    name: 'MCM_FORGE_TOKEN',
  });
});

test('a whitespace-only token counts as absent, not as a credential', () => {
  assert.throws(
    () => selectToken({ MCM_FORGE_ISSUE_TOKEN: '   ', MCM_FORGE_TOKEN: 'read' }, { write: true }),
    /MCM_FORGE_ISSUE_TOKEN/,
  );
  assert.equal(
    selectToken({ MCM_FORGE_ISSUE_TOKEN: '   ', MCM_FORGE_TOKEN: 'read' }, { write: false }).name,
    'MCM_FORGE_TOKEN',
  );
});

test('a missing write credential is refused by name, with the remedy and the read-only consequence', () => {
  const msg = describeMissingWriteToken();
  assert.match(msg, /MCM_FORGE_ISSUE_TOKEN/);
  assert.match(msg, /read-only/i);
  assert.match(msg, /setx/);
  assert.throws(() => selectToken({}, { write: true }), /MCM_FORGE_ISSUE_TOKEN/);
});

test('with no credential at all even reads fail loudly rather than degrading to anonymous', () => {
  assert.throws(() => selectToken({}, { write: false }), /MCM_FORGE_TOKEN/);
});

// ── T009/T010: scope-failure diagnosis (FR-006, SC-003, US4-AC3) ────────────────────────────────

test('a 403 names the token used, the permission missing, and that scope is granular not expiry', () => {
  const msg = describeScopeFailure(403, '/repos/a/b/issues', 'MCM_FORGE_TOKEN');
  assert.match(msg, /403/);
  assert.match(msg, /MCM_FORGE_TOKEN/);
  assert.match(msg, /write:issue/);
  assert.match(msg, /granular scope/i);
  assert.doesNotMatch(msg, /expired/i);
});

test('scope diagnosis maps each endpoint family to the permission it actually needs', () => {
  assert.match(describeScopeFailure(403, '/repos/a/b/issues/4/comments', 'T'), /write:issue/);
  assert.match(describeScopeFailure(403, '/repos/a/b/issues/4/dependencies', 'T'), /write:issue/);
  assert.match(describeScopeFailure(403, '/repos/a/b/labels', 'T'), /write:issue/);
  assert.match(describeScopeFailure(401, '/repos/a/b', 'T'), /read:repository/);
});

test('scope diagnosis names the issue token when that is the one that failed', () => {
  assert.match(
    describeScopeFailure(403, '/repos/a/b/issues', 'MCM_FORGE_ISSUE_TOKEN'),
    /MCM_FORGE_ISSUE_TOKEN/,
  );
});

// ── T011/T012: the same-repository write guard (FR-016, US7-AC2) ─────────────────────────────────
//
// The write credential can reach items on other repositories by the operator's decision, so this guard
// is the only client-side bound. It is the one test standing between a typo and someone else's tracker.

const ORIGIN = { owner: 'acme', repo: 'widget' };

test('the write guard passes through the repository the working copy points at', () => {
  assert.doesNotThrow(() => assertWriteTargetsOriginRepo({ owner: 'acme', repo: 'widget' }, ORIGIN));
});

test('the write guard refuses a different owner', () => {
  assert.throws(() => assertWriteTargetsOriginRepo({ owner: 'other', repo: 'widget' }, ORIGIN), /refus/i);
});

test('the write guard refuses a different repository', () => {
  assert.throws(() => assertWriteTargetsOriginRepo({ owner: 'acme', repo: 'other' }, ORIGIN), /refus/i);
});

test('the write guard is case-sensitive rather than guessing at equivalence', () => {
  assert.throws(() => assertWriteTargetsOriginRepo({ owner: 'Acme', repo: 'widget' }, ORIGIN), /refus/i);
});

// ── T013/T014: transport (FR-006, FR-008, US2-AC4) ──────────────────────────────────────────────

const fakeFetch = (status, body = '{}', headers = {}) => async () => ({
  status,
  ok: status >= 200 && status < 300,
  headers: { get: (k) => headers[k.toLowerCase()] ?? null },
  text: async () => body,
});

test('transport returns parsed data plus the total header, never the raw text', async () => {
  const res = await forgeRequest('/issues', {
    base: 'http://f/api/v1',
    token: 't',
    tokenName: 'T',
    fetchImpl: fakeFetch(200, '[{"number":1}]', { 'x-total-count': '7' }),
  });
  assert.deepEqual(res.data, [{ number: 1 }]);
  assert.equal(res.total, 7);
  assert.equal(res.text, undefined, 'raw text must not be handed to callers');
});

test('transport routes 401/403 through the scope diagnosis', async () => {
  await assert.rejects(
    forgeRequest('/issues', {
      base: 'http://f/api/v1',
      token: 't',
      tokenName: 'MCM_FORGE_TOKEN',
      fetchImpl: fakeFetch(403, '{"message":"forbidden"}'),
    }),
    /write:issue/,
  );
});

test('transport reports an unreachable forge distinctly from an authorization refusal', async () => {
  await assert.rejects(
    forgeRequest('/issues', {
      base: 'http://f/api/v1',
      token: 't',
      tokenName: 'T',
      fetchImpl: async () => {
        throw new TypeError('fetch failed');
      },
    }),
    (e) => {
      assert.match(e.message, /could not reach/i);
      assert.doesNotMatch(e.message, /scope/i);
      assert.match(e.message, /api\/v1/, 'the derived base must be named — a portless base is the trap');
      return true;
    },
  );
});

test('transport surfaces an unexpected status with the status code', async () => {
  await assert.rejects(
    forgeRequest('/issues', {
      base: 'http://f/api/v1',
      token: 't',
      tokenName: 'T',
      fetchImpl: fakeFetch(500, 'boom'),
    }),
    /500/,
  );
});

// ── T016/T017: listing query (FR-008, US2-AC3, research D2) ─────────────────────────────────────

test('every listing query carries type=issues — without it 143 rows come back where 1 is correct', () => {
  for (const opts of [{}, { state: 'open' }, { q: 'x' }, { labels: ['a'] }, { page: 3, limit: 10 }]) {
    assert.equal(buildIssueQuery(opts).get('type'), 'issues', `missing type for ${JSON.stringify(opts)}`);
  }
});

test('page and limit are always sent together', () => {
  const q = buildIssueQuery({});
  assert.ok(q.get('page'), 'page missing');
  assert.ok(q.get('limit'), 'limit missing');
});

test('limit is clamped to the measured hard cap of 50', () => {
  assert.equal(buildIssueQuery({ limit: 200 }).get('limit'), '50');
  assert.equal(buildIssueQuery({ limit: 60 }).get('limit'), '50');
  assert.equal(buildIssueQuery({ limit: 10 }).get('limit'), '10');
});

test('state, free-text and label filters pass through when given', () => {
  const q = buildIssueQuery({ state: 'closed', q: 'cascade', labels: ['type/bug', 'priority/p1'] });
  assert.equal(q.get('state'), 'closed');
  assert.equal(q.get('q'), 'cascade');
  assert.equal(q.get('labels'), 'type/bug,priority/p1');
});

test('an omitted state defaults to open rather than silently listing closed work', () => {
  assert.equal(buildIssueQuery({}).get('state'), 'open');
});

// ── T018/T019: authoritative totals (FR-008, US2-AC2) ───────────────────────────────────────────

test('the total comes from x-total-count, not from the number of rows', () => {
  assert.equal(readTotalCount({ get: () => '142' }), 142);
  assert.equal(readTotalCount({ get: () => null }), null);
});

test('a full page with a larger total is reported as truncated', () => {
  const note = describeTruncation(142, 50);
  assert.match(note, /142/);
  assert.match(note, /truncat/i);
});

test('a complete result set produces no truncation notice', () => {
  assert.equal(describeTruncation(3, 3), null);
  assert.equal(describeTruncation(null, 3), null);
});

test('a row count exceeding the reported total does not fabricate a truncation notice', () => {
  assert.equal(describeTruncation(2, 3), null);
});

// ── T020/T021: name resolution (FR-012, research D3) ────────────────────────────────────────────
//
// Measured: `labels=<unknown-name>` is silently ignored server-side and returns the UNFILTERED set, so a
// typo'd filter reads as "matched everything". The name must be rejected locally, before the request.

const LABELS = [
  { id: 1, name: 'type/bug' },
  { id: 2, name: 'priority/p1' },
];

test('known names resolve to their ids', () => {
  assert.deepEqual(resolveNames(['type/bug'], LABELS, 'label'), [{ id: 1, name: 'type/bug' }]);
});

test('an unknown label is refused locally, because the API would silently return everything', () => {
  assert.throws(() => resolveNames(['type/bugg'], LABELS, 'label'), /type\/bugg/);
});

test('the refusal lists the valid values so the operator does not have to go looking', () => {
  try {
    resolveNames(['nope'], LABELS, 'label');
    assert.fail('expected a refusal');
  } catch (e) {
    assert.match(e.message, /type\/bug/);
    assert.match(e.message, /priority\/p1/);
  }
});

test('name resolution reports the kind of thing that was not found', () => {
  assert.throws(() => resolveNames(['2026-Q4'], [], 'milestone'), /milestone/i);
});

test('resolving an empty request is a no-op rather than an error', () => {
  assert.deepEqual(resolveNames([], LABELS, 'label'), []);
  assert.deepEqual(resolveNames(undefined, LABELS, 'label'), []);
});

// ── T022/T023: ready-work selection (FR-011, US2-AC1, US5-AC3) ──────────────────────────────────

const item = (number, labels = [], extra = {}) => ({
  number,
  title: `item ${number}`,
  state: 'open',
  labels: labels.map((name) => ({ name })),
  ...extra,
});

test('ready work excludes bot-managed items', () => {
  const { ready } = selectReadyItems([item(29, ['status/bot-managed']), item(30, ['priority/p2'])], {});
  assert.deepEqual(ready.map((i) => i.number), [30]);
});

test('ready work excludes items labelled blocked', () => {
  const { ready } = selectReadyItems([item(1, ['status/blocked']), item(2)], {});
  assert.deepEqual(ready.map((i) => i.number), [2]);
});

test('ready work excludes an item whose blocker is still open, even when unlabelled', () => {
  const { ready } = selectReadyItems([item(1), item(2)], { 1: [{ number: 9, state: 'open' }] });
  assert.deepEqual(ready.map((i) => i.number), [2]);
});

test('a closed blocker does not hold an item back', () => {
  const { ready } = selectReadyItems([item(1)], { 1: [{ number: 9, state: 'closed' }] });
  assert.deepEqual(ready.map((i) => i.number), [1]);
});

test('a blocked label with no blocking edge is warned about, and the graph wins', () => {
  const { ready, warnings } = selectReadyItems([item(1, ['status/blocked'])], { 1: [] });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /#1/);
  assert.deepEqual(ready.map((i) => i.number), [1], 'the dependency graph is the authority');
});

test('an unlabelled item with an open blocker is warned about too', () => {
  const { warnings } = selectReadyItems([item(1)], { 1: [{ number: 9, state: 'open' }] });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /#1/);
});

test('ready work is ordered by priority then by item number', () => {
  const items = [
    item(5, ['priority/p3']),
    item(2, ['priority/p1']),
    item(9, ['priority/p1']),
    item(7, []),
  ];
  const { ready } = selectReadyItems(items, {});
  assert.deepEqual(ready.map((i) => i.number), [2, 9, 5, 7], 'unprioritised sorts last');
});

// ── T024/T025: item distillation (FR-008, US2-AC4) ──────────────────────────────────────────────

const RAW = {
  number: 12,
  title: 'Fix the thing',
  state: 'open',
  body: 'context',
  labels: [{ name: 'type/bug' }],
  milestone: { title: '049-forgejo-issue-tracking' },
  user: { login: 'someone' },
  updated_at: '2026-08-08T00:00:00Z',
  comments: 2,
  html_url: `http://${REAL_HOST}:3000/acme/widget/issues/12`,
  assets: ['noise'],
  original_author_id: 0,
};

test('a listing-shaped distillation OMITS dependency fields rather than defaulting them to empty', () => {
  const d = distillItem(RAW);
  assert.equal('blockedBy' in d, false, 'an empty array here would read as "no blockers"');
  assert.equal('blocks' in d, false);
  assert.equal('comments' in d, false);
  assert.equal(d.commentCount, 2, "the API's own count is true without a second call");
});

test('distillation keeps the fields a decision needs and drops the payload noise', () => {
  const d = distillItem(RAW, { comments: [{ user: { login: 'a' }, body: 'hi' }], blockers: [], blocks: [] });
  assert.equal(d.number, 12);
  assert.deepEqual(d.labels, ['type/bug']);
  assert.equal(d.milestone, '049-forgejo-issue-tracking');
  assert.equal(d.comments.length, 1);
  assert.equal(d.assets, undefined);
  assert.equal(d.original_author_id, undefined);
});

test('distillation reports both dependency directions', () => {
  const d = distillItem(RAW, { comments: [], blockers: [{ number: 3 }], blocks: [{ number: 4 }] });
  assert.deepEqual(d.blockedBy, [3]);
  assert.deepEqual(d.blocks, [4]);
});

test('a distilled item carries no forge host, because it is rendered into a transcript', () => {
  const d = distillItem(RAW, { comments: [], blockers: [], blocks: [] });
  assert.ok(!JSON.stringify(d).includes('tailz9x8w7'), 'host leaked through distillation');
});

// ── T028/T029: body input (FR-009, US1-AC2) ─────────────────────────────────────────────────────

test('a body is read from a file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'backlog-test-'));
  try {
    const p = join(dir, 'body.md');
    writeFileSync(p, '## Context\n\nmulti\nline\n');
    assert.match(readBodyFrom(p), /multi\nline/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a body is read from stdin when the path is a dash', () => {
  assert.equal(readBodyFrom('-', { stdin: () => 'from stdin' }), 'from stdin');
});

test('a missing body file is refused by name rather than filing an empty item', () => {
  assert.throws(() => readBodyFrom('/nonexistent/body.md'), /\/nonexistent\/body\.md/);
});

test('an empty body is refused — an item with no context is not a backlog item', () => {
  assert.throws(() => readBodyFrom('-', { stdin: () => '   \n' }), /empty/i);
});

test('a body beyond the size cap is refused rather than truncated silently', () => {
  assert.throws(() => readBodyFrom('-', { stdin: () => 'x'.repeat(64 * 1024 + 1) }), /64/);
});

// ── T030/T031: duplicate detection (spec Edge Cases) ────────────────────────────────────────────

const OPEN = [
  { number: 4, title: 'Cascade delete needs a replica set', state: 'open' },
  { number: 5, title: 'Something else', state: 'open' },
];

test('a closely matching open item is reported instead of filing a duplicate', () => {
  const hit = findDuplicateOpenItem('cascade delete needs a replica set', OPEN);
  assert.equal(hit.number, 4);
});

test('duplicate detection ignores case and surrounding whitespace', () => {
  assert.equal(findDuplicateOpenItem('  CASCADE DELETE NEEDS A REPLICA SET  ', OPEN).number, 4);
});

test('an unrelated title is not treated as a duplicate', () => {
  assert.equal(findDuplicateOpenItem('add a keyset pagination cursor', OPEN), null);
});

// ── T032a/T032b: idempotent setup and form validation (FR-012, FR-013, FR-014) ───────────────────

test('setup plans nothing when every desired name already exists', () => {
  assert.deepEqual(planMissingNames(['a', 'b'], [{ name: 'a' }, { name: 'b' }]), []);
});

test('setup plans only the gap when some names exist', () => {
  assert.deepEqual(planMissingNames(['a', 'b', 'c'], [{ name: 'b' }]), ['a', 'c']);
});

test('setup plans everything on an empty repository', () => {
  assert.deepEqual(planMissingNames(['a', 'b'], []), ['a', 'b']);
});

test('setup never queues an existing entry, so an operator colour change is not reverted', () => {
  const existing = [{ name: 'type/bug', color: 'ff0000', description: 'operator edited' }];
  assert.ok(!planMissingNames(TAXONOMY.map((l) => l.name), existing).includes('type/bug'));
});

test('the taxonomy covers type, priority and status families', () => {
  const names = TAXONOMY.map((l) => l.name);
  for (const n of [
    'type/bug',
    'type/feature',
    'type/tech-debt',
    'type/chore',
    'priority/p1',
    'priority/p2',
    'priority/p3',
    'status/blocked',
    'status/needs-spec',
    'status/bot-managed',
  ]) {
    assert.ok(names.includes(n), `taxonomy missing ${n}`);
  }
});

test('form validation is driven by the ENUMERATED templates, not by issue_config/validate', () => {
  // Measured: issue_config/validate answers {"valid":true} with ZERO templates present — it validates the
  // issue config, not the YAML forms. Treating it as a form parser (which this feature originally planned
  // to do) would have reported a working form on a repository that has none.
  const msg = describeFormValidation([], { valid: true, message: '' });
  assert.match(msg, /no issue form is in effect/i);
  assert.match(msg, /NOT evidence/);
  assert.match(msg, /default branch/i);
});

test('an enumerated form is reported with its input field ids, excluding the markdown block', () => {
  // The shape is the one the live forge returns: the markdown intro carries id "0" — a TRUTHY string, so
  // filtering on `id` presence lists a meaningless "0". Filtering on the input-collecting types is what
  // makes the output mean "these are the sections a filer must complete".
  const msg = describeFormValidation(
    [
      {
        name: 'Backlog item',
        body: [
          { id: '0', type: 'markdown' },
          { id: 'context', type: 'textarea' },
          { id: 'acceptance-criteria', type: 'textarea' },
          { id: 'affected-components', type: 'input' },
          { id: 'priority', type: 'dropdown' },
        ],
      },
    ],
    { valid: true, message: '' },
  );
  assert.match(msg, /Backlog item/);
  assert.match(msg, /context, acceptance-criteria, affected-components, priority/);
  assert.doesNotMatch(msg, /\b0\b/, 'the markdown block must not be listed as a field');
});

test('an invalid issue config is surfaced alongside an otherwise-present form', () => {
  const msg = describeFormValidation([{ name: 'Backlog item', body: [] }], { valid: false, message: 'bad yaml' });
  assert.match(msg, /bad yaml/);
});

// ── The write guard at the request boundary (FR-016) ─────────────────────────────────────────────
//
// Added while wiring the commands: comparing the derived slug against itself is a tautology that
// protects nothing. The guard only means something when the target came from somewhere else — a
// `--repo` flag, a skill, a fan-out caller — or when a mis-built path is caught at the request edge.

test('a mutating request path targeting another repository is refused at the boundary', () => {
  assert.throws(
    () => assertWritePathTargetsOriginRepo('/repos/other/thing/issues', ORIGIN),
    /Refusing to write to other\/thing/,
  );
});

test('a mutating request path targeting the origin repository passes the boundary check', () => {
  assert.doesNotThrow(() => assertWritePathTargetsOriginRepo('/repos/acme/widget/issues/4/labels', ORIGIN));
});

test('a write to a path outside /repos/ is refused rather than assumed safe', () => {
  assert.throws(() => assertWritePathTargetsOriginRepo('/user/repos', ORIGIN), /outside \/repos\//);
});

// ── T039/T040: the blocked-close classifier (FR-010, US3-AC3) ────────────────────────────────────
//
// ⚠️ CHARACTERIZATION TESTS — deliberately labelled, and NOT verified RED first.
// The command layer was written in one pass, ahead of these two test tasks, so an honest RED against a
// missing implementation is no longer available (recorded as a deviation in tasks.md's Progress note).
// Their value is as regression guards, and — more importantly — the assertion below is driven by the
// REAL response captured from the live forge, not by a predicted shape. The status code (412) and the
// wording were unobserved during planning; a guess here would have been the defect.

const BLOCKED_CLOSE = JSON.parse(
  readFileSync(join(HERE, 'fixtures', 'backlog', 'blocked-close-412.json'), 'utf8'),
);

test('a 412 open-dependencies refusal is classified as blocked, distinctly from any other failure', () => {
  const raw = new BacklogError(
    `Forge returned ${BLOCKED_CLOSE.status} for PATCH /repos/a/b/issues/145: ${JSON.stringify(BLOCKED_CLOSE.body)}`,
  );
  const out = classifyUpdateFailure(raw, 145);
  assert.match(out.message, /BLOCKED/);
  assert.match(out.message, /unblock/i);
  assert.match(out.message, /#145/);
  assert.match(out.message, /unchanged/i, 'the caller must be told the item was not modified');
  assert.match(out.message, /open dependencies/, 'the original response is preserved, not replaced');
});

test('an unrelated failure is passed through untouched rather than mislabelled as blocked', () => {
  const raw = new BacklogError('Forge returned 500 for PATCH /repos/a/b/issues/9: boom');
  assert.equal(classifyUpdateFailure(raw, 9), raw);
});

test('the captured fixture is the real shape: 412 with an open-dependencies message', () => {
  assert.equal(BLOCKED_CLOSE.status, 412);
  assert.match(BLOCKED_CLOSE.body.message, /open dependencies/);
  assert.ok(!JSON.stringify(BLOCKED_CLOSE).includes('.ts.net'), 'fixture must not carry the forge host');
});

// ── T051/T052: dependency edges and cycle refusal (FR-011, US5-AC1…AC3) ──────────────────────────
//
// ⚠️ The self/reciprocal cases are CHARACTERIZATION tests (the `dep` wiring predated them — see the
// tasks.md deviation note); `wouldCreateCycle` itself was written test-first from this block.

test('a self-dependency is a cycle', () => {
  assert.equal(wouldCreateCycle(5, 5, {}), true);
});

test('a reciprocal edge is a cycle', () => {
  assert.equal(wouldCreateCycle(5, 6, { 6: [{ number: 5 }] }), true);
});

test('a transitive cycle is caught, not just the reciprocal one', () => {
  assert.equal(wouldCreateCycle(1, 3, { 3: [{ number: 2 }], 2: [{ number: 1 }] }), true);
});

test('an unrelated chain is not a cycle', () => {
  assert.equal(wouldCreateCycle(1, 3, { 3: [{ number: 4 }], 4: [{ number: 5 }] }), false);
});

test('cycle detection terminates on a graph that already contains a loop', () => {
  assert.doesNotThrow(() => wouldCreateCycle(9, 1, { 1: [{ number: 2 }], 2: [{ number: 1 }] }));
});

// ── T041/T042: concurrent-divergence detection (spec Edge Cases, US3-AC2) ─────────────────────────
//
// ⚠️ CHARACTERIZATION tests for the reporting function (the `update` wiring predated them). Writing
// them surfaced a real defect: the check ran AFTER this command's own label writes, so
// `--add-label X --state closed` in one invocation compared against a timestamp its own write had
// already moved and aborted on a "concurrent change" that never happened. The command now skips the
// check when it has already written, which is the only honest answer — our write is the newest one.

test('matching timestamps are not a divergence', () => {
  assert.equal(describeDivergence(4, '2026-08-08T00:00:00Z', '2026-08-08T00:00:00Z'), null);
});

test('a changed timestamp is reported with both values and the remedy, not silently overwritten', () => {
  const msg = describeDivergence(4, '2026-08-08T00:00:00Z', '2026-08-08T01:00:00Z');
  assert.match(msg, /#4/);
  assert.match(msg, /2026-08-08T00:00:00Z/);
  assert.match(msg, /2026-08-08T01:00:00Z/);
  assert.match(msg, /show 4/);
  assert.match(msg, /Not overwriting/i);
});

// --- exit path (Windows abort) -------------------------------------------------------------------
// `process.exit()` while undici keep-alive sockets from the forge fetches are still closing aborts
// the process on Windows (`Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)`, exit
// 0xC0000409, or 127 under Git Bash) although the output was correct. Callers branch on the exit
// code, so it must survive. Same fix and guard as ci-status.mjs `exitWith` / `(uu4)`.

const BACKLOG_SCRIPT = join(HERE, '..', 'backlog.mjs');

test('(ex1) a successful network read exits 0, not a teardown abort', async () => {
  const { createServer } = await import('node:http');
  const { spawn, execFileSync } = await import('node:child_process');
  const issue = { number: 1, title: 'exit-path probe', state: 'open', labels: [], body: 'b', html_url: 'x' };
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(/\/issues\/1$/.test(req.url.split('?')[0]) ? issue : []));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const repoDir = mkdtempSync(join(tmpdir(), 'backlog-exit-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: repoDir });
    execFileSync('git', ['remote', 'add', 'origin', `http://127.0.0.1:${server.address().port}/o/r.git`], { cwd: repoDir });
    const run = () =>
      new Promise((resolveRun) => {
        const child = spawn(process.execPath, [BACKLOG_SCRIPT, 'show', '1'], {
          cwd: repoDir,
          env: { ...process.env, MCM_FORGE_ISSUE_TOKEN: 'fake-token-for-test', MCM_FORGE_TOKEN: '' },
        });
        let out = '';
        child.stdout.on('data', (d) => (out += d));
        child.stderr.on('data', (d) => (out += d));
        child.on('close', (code, signal) => resolveRun({ code, signal, out }));
      });
    // The abort is a race; on the affected host it hit 4/4 runs, so three attempts cannot all miss it.
    for (let i = 0; i < 3; i++) {
      const r = await run();
      assert.equal(r.code, 0, `run ${i + 1}: expected exit 0, got ${r.code} (signal=${r.signal})\n${r.out}`);
      assert.match(r.out, /exit-path probe/);
    }
  } finally {
    server.closeAllConnections?.();
    server.close();
    rmSync(repoDir, { recursive: true, force: true });
  }
});

test('(ex2) the exit path does not call process.exit() directly', () => {
  // Guard the FIX, not just the symptom: the abort is Windows-only, so on Linux CI (ex1) passes either
  // way and only this assertion stops `.then((code) => process.exit(code))` from coming back.
  const src = readFileSync(BACKLOG_SCRIPT, 'utf8');
  // assert.ok, not doesNotMatch/match: those print the whole script on failure.
  assert.ok(!/\.then\(\s*\(?code\)?\s*=>\s*process\.exit/.test(src), 'process.exit() is back on the resolve path');
  assert.ok(!/^\s*process\.exit\(e instanceof/m.test(src), 'process.exit() is back on the reject path');
  assert.ok(/process\.exitCode = code/.test(src), 'exitWith no longer sets process.exitCode');
  assert.ok(/setTimeout\(\(\) => process\.exit\(code\), \d+\)\.unref\(\)/.test(src), "the force-exit fallback must stay unref'd");
});

// ── Feature 108: proposals (contracts/backlog-cli.md "Labels", contracts/stages.md "Ready listing") ─────────────────
//
// The labels, form and stage table are BELAY's master contract, copied unchanged into
// fixtures/pdlc-contract/ (SOURCE.md). The pdlc server's check_setup compares label NAMES only, so MCM keeps its own
// colour and description for status/bot-managed (spec A3) — pinned here so the exception cannot drift either way.

import { describe } from 'node:test';
import { runBacklog, issue as forgeIssue } from './backlog-forge-stub.mjs';

const MASTER_LABELS = JSON.parse(readFileSync(join(HERE, 'fixtures', 'pdlc-contract', 'proposal-labels.json'), 'utf8'));

describe('proposal labels', () => {
  test('every master label except status/bot-managed is in TAXONOMY with the master\'s colour and description', () => {
    for (const want of MASTER_LABELS.filter((l) => l.name !== 'status/bot-managed')) {
      const mine = TAXONOMY.find((l) => l.name === want.name);
      assert.ok(mine, `TAXONOMY is missing ${want.name}`);
      assert.deepEqual({ name: mine.name, color: mine.color, description: mine.description }, want, want.name);
    }
  });

  test('status/bot-managed keeps MCM\'s values (#bfd4f2, "Another automation owns this — never edit"), not the master\'s', () => {
    const mine = TAXONOMY.find((l) => l.name === 'status/bot-managed');
    assert.deepEqual({ color: mine.color, description: mine.description }, { color: '#bfd4f2', description: 'Another automation owns this — never edit' });
    assert.ok(MASTER_LABELS.some((l) => l.name === 'status/bot-managed'), 'the master still lists the label by name');
  });

  test('the six new labels are exactly type/proposal and the five proposal stages, and nothing else was added', () => {
    const before = ['type/bug', 'type/feature', 'type/tech-debt', 'type/chore', 'priority/p1', 'priority/p2', 'priority/p3',
      'status/blocked', 'status/needs-spec', 'status/bot-managed'];
    // Feature 117 later added the two automerge ledger labels, feature 118 the non-bot-work label, and feature 122 the
    // four flag labels, and nothing else; every set stays pinned.
    const feature117 = ['automerge/paused', 'automerge/stopped'];
    const feature118 = ['automerge/non-bot-work'];
    const automerge = [...feature117, ...feature118].sort();
    // Feature 122 added the four feature-flag housekeeping labels (data-model.md §4), pinned as a set too.
    const feature122 = ['feature-flag', 'flag-decision/remove', 'flag/needs-decision', 'report'];
    assert.deepEqual(TAXONOMY.map((l) => l.name).filter((n) => feature122.includes(n)).sort(), feature122);
    const added = TAXONOMY.map((l) => l.name).filter((n) => !before.includes(n) && !automerge.includes(n) && !feature122.includes(n)).sort();
    assert.deepEqual(added, ['status/in-engineering', 'status/merged', 'status/proposal-draft', 'status/ready-to-plan',
      'status/spec-in-progress', 'type/proposal']);
    assert.deepEqual(TAXONOMY.map((l) => l.name).filter((n) => n.startsWith('automerge/')).sort(), automerge);
  });

  test('resolveNames resolves type/proposal and refuses the typo type/proposa', () => {
    assert.equal(resolveNames(['type/proposal'], TAXONOMY, 'label')[0].name, 'type/proposal');
    assert.throws(() => resolveNames(['type/proposa'], TAXONOMY, 'label'), /No such label: "type\/proposa"/);
  });

  test('setup-labels plans only missing labels: an existing label with other values is never queued for an edit', () => {
    const existing = TAXONOMY.filter((l) => l.name !== 'type/proposal').map((l) => ({ ...l, color: '#000000', description: 'edited' }));
    assert.deepEqual(planMissingNames(TAXONOMY.map((l) => l.name), existing), ['type/proposal']);
  });

  test('setup-labels --dry-run against a forge that has today\'s ten labels would create exactly the six new ones', async () => {
    const today = TAXONOMY.filter((l) => !MASTER_LABELS.some((m) => m.name === l.name) || ['status/needs-spec', 'priority/p1', 'priority/p2', 'priority/p3', 'status/bot-managed'].includes(l.name));
    const r = await runBacklog(['setup-labels', '--dry-run'], (method, path) => (path.endsWith('/labels') ? { data: today.map((l, i) => ({ id: i + 1, ...l })) } : { data: [] }));
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(r.writes, []);
    assert.match(r.out, /would create: type\/proposal, status\/proposal-draft, status\/spec-in-progress, status\/ready-to-plan, status\/in-engineering, status\/merged/);
  });
});

const stageTrailer = (stage, branch) => `Text.\n\n<!-- pdlc-stage: stage=${stage} branch=${branch} spec=specs/${branch}/ -->`;

function readyRoute(items, commentsByNumber = {}) {
  return (method, path) => {
    if (/\/issues$/.test(path)) return { data: items, headers: { 'x-total-count': String(items.length) } };
    const m = /\/issues\/(\d+)\/comments$/.exec(path);
    if (m) return { data: (commentsByNumber[m[1]] ?? []).map((body) => ({ body })) };
    if (/\/dependencies$/.test(path)) return { data: [] };
    return { data: [] };
  };
}

describe('ready with proposals', () => {
  test('selectReadyItems hides draft, spec-in-progress and in-engineering items and returns each in excluded with its reason', () => {
    const { ready, excluded } = selectReadyItems([
      item(1, ['type/proposal', 'status/proposal-draft']),
      item(2, ['type/proposal', 'status/spec-in-progress']),
      item(3, ['type/proposal', 'status/in-engineering']),
      item(4, ['type/proposal', 'status/needs-spec']),
      item(5, ['type/proposal', 'status/ready-to-plan']),
      item(29, ['status/bot-managed']),
    ], {});
    assert.deepEqual(ready.map((i) => i.number), [4, 5]);
    assert.deepEqual(excluded, [
      { number: 1, reason: 'status/proposal-draft' },
      { number: 2, reason: 'status/spec-in-progress' },
      { number: 3, reason: 'status/in-engineering' },
      { number: 29, reason: 'status/bot-managed' },
    ]);
  });

  test('a backlog with no proposals gives exactly today\'s rows, in today\'s order', () => {
    const backlog = [
      item(12, ['type/chore', 'priority/p3']),
      item(29, ['status/bot-managed']),
      item(7, ['type/bug', 'priority/p1']),
      item(40, ['type/feature', 'status/needs-spec', 'priority/p2']),
      item(8, ['type/tech-debt', 'status/blocked', 'priority/p1']),
      item(3, ['type/feature', 'priority/p1']),
      item(50, ['type/chore']),
    ];
    const { ready, warnings, excluded } = selectReadyItems(backlog, { 7: [], 40: [], 3: [], 12: [], 50: [] });
    // Today's answer (feature 049 rules): bot-managed and labelled-blocked out; p1, p2, p3, then unprioritised.
    assert.deepEqual(ready.map((i) => i.number), [3, 7, 40, 12, 50]);
    assert.deepEqual(warnings, []);
    assert.deepEqual(excluded, [{ number: 29, reason: 'status/bot-managed' }]);
  });

  test('ready lists a ready proposal with its /speckit-specify pick-up line, and a non-proposal needs-spec item without one', async () => {
    const items = [
      forgeIssue(5, ['type/proposal', 'status/needs-spec', 'priority/p2'], { title: 'Proposal: Import export' }),
      forgeIssue(6, ['type/feature', 'status/needs-spec', 'priority/p2'], { title: 'Big feature' }),
    ];
    const r = await runBacklog(['ready'], readyRoute(items));
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /#5 /);
    assert.match(r.out, /\/speckit-specify Proposal #5: Proposal: Import export {2}\(and the proposal's body\)/);
    assert.doesNotMatch(r.out, /Proposal #6/);
    assert.match(r.out, /#6 /);
  });

  test('ready hides draft, spec-in-progress and in-engineering proposals and prints one count per reason', async () => {
    const items = [
      forgeIssue(1, ['type/proposal', 'status/proposal-draft']),
      forgeIssue(2, ['type/proposal', 'status/proposal-draft']),
      forgeIssue(3, ['type/proposal', 'status/spec-in-progress']),
      forgeIssue(4, ['type/proposal', 'status/in-engineering']),
      forgeIssue(9, ['type/feature', 'priority/p1']),
    ];
    const r = await runBacklog(['ready'], readyRoute(items));
    assert.equal(r.code, 0, r.out);
    for (const n of [1, 2, 3, 4]) assert.doesNotMatch(r.out, new RegExp(`#${n} `), `#${n} hidden`);
    assert.match(r.out, /\(2 draft proposal\(s\) not listed\) \(1 spec\(s\) in progress not listed\) \(1 item\(s\) in engineering not listed\)/);
  });

  test('a ready-to-plan proposal shows branch: and spec: from its LATEST trailer', async () => {
    const items = [forgeIssue(1, ['type/proposal', 'status/ready-to-plan', 'priority/p1'])];
    const r = await runBacklog(['ready'], readyRoute(items, { 1: [stageTrailer('spec-in-progress', '107-old'), stageTrailer('ready-to-plan', '109-ready-one')] }));
    assert.match(r.out, /branch: 109-ready-one {2}spec: specs\/109-ready-one\//);
  });

  test('a ready-to-plan proposal with no trailer is listed with the unknown line; a malformed trailer is a warning', async () => {
    const items = [forgeIssue(1, ['type/proposal', 'status/ready-to-plan', 'priority/p1'])];
    const r = await runBacklog(['ready'], readyRoute(items, { 1: ['no trailer\n\n<!-- pdlc-stage: stage=shipped branch=x spec=specs/x/ -->'] }));
    assert.match(r.out, /#1 /);
    assert.match(r.out, /branch: \(unknown: no stage record on the issue\)/);
    assert.match(r.out, /⚠ item #1: /);
  });

  test('only ready-to-plan survivors cost a comments call', async () => {
    const items = [
      forgeIssue(1, ['type/proposal', 'status/ready-to-plan']),
      forgeIssue(2, ['type/proposal', 'status/needs-spec']),
      forgeIssue(3, ['type/feature']),
      forgeIssue(4, ['type/proposal', 'status/spec-in-progress']),
    ];
    const r = await runBacklog(['ready'], readyRoute(items, { 1: [stageTrailer('ready-to-plan', '109-x')] }));
    const commentCalls = r.calls.filter((c) => /\/comments$/.test(c.path)).map((c) => c.path.split('/').at(-2));
    assert.deepEqual([...new Set(commentCalls)], ['1']);
  });

  test('ready --json carries excluded and excludedCount, and branch/spec on a ready-to-plan row', async () => {
    const items = [forgeIssue(1, ['type/proposal', 'status/ready-to-plan', 'priority/p1']), forgeIssue(2, ['type/proposal', 'status/spec-in-progress'])];
    const r = await runBacklog(['ready', '--json'], readyRoute(items, { 1: [stageTrailer('ready-to-plan', '109-ready-one')] }));
    const json = JSON.parse(r.out);
    assert.deepEqual(json.ready.map((i) => [i.number, i.branch, i.spec]), [[1, '109-ready-one', 'specs/109-ready-one/']]);
    assert.deepEqual(json.excluded, [{ number: 2, reason: 'status/spec-in-progress' }]);
    assert.deepEqual(json.excludedCount, { 'status/spec-in-progress': 1 });
  });
});

describe('validate-form', () => {
  const backlogForm = { name: 'Backlog item', file_name: '.forgejo/issue_template/backlog-item.yaml', body: [{ id: 'context', type: 'textarea' }] };
  const proposalForm = { name: 'Proposal', file_name: '.forgejo/issue_template/proposal.yaml', body: [{ id: 'feature-name', type: 'input' }] };

  test('two forms in effect are both listed, and no local form is reported as pending', () => {
    const msg = describeFormValidation([backlogForm, proposalForm], { valid: true }, ['backlog-item.yaml', 'proposal.yaml']);
    assert.match(msg, /Backlog item — fields: context/);
    assert.match(msg, /Proposal — fields: feature-name/);
    assert.doesNotMatch(msg, /not yet on the default branch/);
  });

  test('a local form not yet in effect is named as pending', () => {
    const msg = describeFormValidation([backlogForm], { valid: true }, ['backlog-item.yaml', 'proposal.yaml']);
    assert.match(msg, /Backlog item/);
    assert.match(msg, /proposal\.yaml — in this working tree, not yet on the default branch/);
    assert.doesNotMatch(msg, /backlog-item\.yaml — in this working tree/);
  });

  test('with no form in effect at all, the pending local forms are still named', () => {
    const msg = describeFormValidation([], { valid: true }, ['proposal.yaml']);
    assert.match(msg, /no issue form is in effect/i);
    assert.match(msg, /proposal\.yaml — in this working tree, not yet on the default branch/);
  });
});

test('feature 117: setup-labels creates the automerge ledger labels', () => {
  const names = TAXONOMY.map((l) => l.name);
  assert.ok(names.includes('automerge/paused') && names.includes('automerge/stopped'));
});

test('feature 118: setup-labels creates the automerge/non-bot-work label, with a colour and its meaning', () => {
  const label = TAXONOMY.find((l) => l.name === 'automerge/non-bot-work');
  assert.ok(label, 'automerge/non-bot-work missing from the label set');
  assert.match(label.color, /^#[0-9a-f]{6}$/);
  assert.match(label.description, /never rebased automatically, merges when green/);
});
