// Item #165 — web E2E teardown must stay OWNERSHIP-SCOPED, guarded in both directions.
//
// The defect this guards against was invisible for months and read as model nondeterminism.
// `cleanupNonFixtureCollections` deleted EVERY non-fixture collection belonging to the shared
// `E2E_TEST_USER`, on the stated grounds that `fullyParallel: false` serialises tests. It
// serialises tests within a FILE; Playwright still runs different files in parallel across six
// workers, and 21 spec files called it in `afterEach`. So one file's teardown routinely deleted
// another file's live data.
//
// Measured across app-ci runs 1612/1614/1616/1617: the MEDIAN lifetime of a collection was
// **1.3 seconds**, and in run 1617, 36 of 40 were deleted within five seconds of creation — while
// the agent flows that create them need them for a minute or more. Traced end to end on
// `agent-add-ownership.spec.ts:154` in run 1617: collection created 03:53:43.658, movie added
// 03:53:43.681, detail screen loaded 03:53:43.720, **collection_deleted 03:53:45.107** — 1.4 s
// later, with ~88 s of that test's body still to run.
//
// Two ways the remedy rots, each silent:
//
//   1. A helper reappears that deletes by "not a fixture" rather than by ownership. The suite goes
//      green on the machine that wrote it (one worker, no contention) and flakes in CI.
//   2. A spec creates a collection but never claims it. That leaks rather than destroys — the safe
//      direction, deliberately — but it accumulates on the home screen, which is the residue that
//      caused the Phase-3 render timeouts the teardown existed to prevent in the first place.
//
// Deterministic, offline, token-free, node: built-ins only.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const WEB_E2E = join(REPO_ROOT, 'frontend/mcm-app/tests/e2e/web');
const CLEANUP = join(WEB_E2E, 'setup/e2e-cleanup.ts');

const specFiles = () =>
  readdirSync(WEB_E2E)
    .filter((f) => f.endsWith('.spec.ts'))
    .map((f) => ({ name: f, text: readFileSync(join(WEB_E2E, f), 'utf8') }));

test('the blanket "delete every non-fixture collection" helper is gone, by name', () => {
  const cleanup = readFileSync(CLEANUP, 'utf8');
  assert.ok(
    !/export\s+async\s+function\s+cleanupNonFixtureCollections/.test(cleanup),
    'cleanupNonFixtureCollections is back in e2e-cleanup.ts — it deletes other workers\' in-flight ' +
      'collections. Teardown must delete only what the test claimed via ownCollection().',
  );
  for (const { name, text } of specFiles()) {
    assert.ok(
      !text.includes('cleanupNonFixtureCollections'),
      `${name} calls cleanupNonFixtureCollections — use cleanupOwnedCollections(request).`,
    );
  }
});

test('cleanup filters by ownership, not merely by "is it a fixture"', () => {
  const cleanup = readFileSync(CLEANUP, 'utf8');
  const fn = cleanup.slice(cleanup.indexOf('export async function cleanupOwnedCollections'));
  assert.ok(fn.length > 0, 'cleanupOwnedCollections is missing from e2e-cleanup.ts');
  // Split on /\r?\n/ rather than searching for a literal '\n}\n'. MEASURED ON WINDOWS 2026-08-10:
  // e2e-cleanup.ts checked out CRLF (139/139 lines), so indexOf('\n}\n') returned -1, `body`
  // collapsed to two characters, and this guard failed for a reason with nothing to do with what it
  // guards. Same defect class as feature 051's US7, one file type further out — .gitattributes now
  // also declares eol=lf for *.ts, but a declaration governs future checkouts only, so the parser is
  // made tolerant too. Both layers, exactly as US7 argues.
  const lines = fn.split(/\r?\n/);
  const end = lines.findIndex((l, i) => i > 0 && l === '}');
  const body = end === -1 ? fn : lines.slice(0, end + 1).join('\n');
  assert.ok(
    body.includes('isOwned('),
    'cleanupOwnedCollections no longer consults isOwned() — a filter that keeps only ' +
      '!KEEP.has(name) is the exact blanket delete item #165 removed.',
  );
});

test('ownership matching is exact-or-suffixed, never a loose substring', () => {
  const cleanup = readFileSync(CLEANUP, 'utf8');
  const m = cleanup.match(/function isOwned\([^)]*\)[^{]*\{([\s\S]*?)\n\}/);
  assert.ok(m, 'isOwned() is missing from e2e-cleanup.ts');
  assert.ok(
    !/\.includes\(/.test(m[1]),
    'isOwned() uses substring matching — `"Keep Me"` would then claim another worker\'s ' +
      '`"Keep Me Too"`. Match exactly, or on an `"<owned> "` prefix.',
  );
  assert.ok(
    /startsWith\(`\$\{o\} `\)|startsWith\(o \+ ' '\)/.test(m[1]),
    'isOwned() no longer accepts `"<owned> Suffix"` children — agent-navigate-collection creates ' +
      '`"<prefix> Import"` / `"<prefix> Export"` from one owned base name, and they would leak.',
  );
});

// ── Every ROUTE by which a web spec can make a collection exist, and the cleanup each needs ─────
//
// Item #532: this used to match `request.post('/bff-api/collections'` alone, so a spec that created
// collections through another route leaked on every run and passed. The restore E2E did, and the
// residue broke a mobile agent flow three tiers later (PR #527).
//
// NOT detectable here: a collection the ASSISTANT creates because a chat message asked for one. That
// is covered by the rule that a spec driving the dock claims the names it mentions.
const CLAIMED = [/\bownCollection\s*\(|\bcreateOwnedCollection\s*\(/, /\bcleanupOwnedCollections\s*\(/];
const ROUTES = [
  {
    route: 'POST /bff-api/collections',
    // Any quote style, and any prefix (`${BASE}/bff-api/collections`), over line breaks.
    creates: /\.post\(\s*['"`][^'"`]*\/bff-api\/collections['"`]/,
    needs: CLAIMED,
  },
  { route: 'the collection form', creates: /collection-form-submit-button/, needs: CLAIMED },
  {
    route: 'a backup restore (the server picks the name)',
    creates: /backup-version-restore-|\/restore['"`]/,
    needs: [/\bcleanupRestoredCollections\s*\(/],
  },
];

/** The routes `text` uses without the cleanup they need. */
const unclaimedRoutes = (text) =>
  ROUTES.filter((r) => r.creates.test(text) && !r.needs.every((n) => n.test(text))).map((r) => r.route);

test('every spec that creates a collection, by any route, also cleans it up', () => {
  const offenders = specFiles().flatMap(({ name, text }) =>
    unclaimedRoutes(text).map((route) => `${name}: ${route}`),
  );
  assert.deepEqual(
    offenders,
    [],
    'these specs make collections exist and never remove them, so they stay on the shared account ' +
      'for the rest of the job — see the cleanup helpers in setup/e2e-cleanup.ts',
  );
});

test('the route check catches what used to pass', () => {
  const own = "ownCollection('x'); afterEach(() => cleanupOwnedCollections(r));";
  const post = 'await request.post(`${BASE}/bff-api/collections`, {';
  assert.equal(unclaimedRoutes(post).length, 1, 'a template-literal URL');
  assert.equal(unclaimedRoutes("request.post(\n  '/bff-api/collections',").length, 1, 'a wrapped call');
  assert.equal(unclaimedRoutes(`${post} ownCollection('x')`).length, 1, 'claimed but never cleaned up');
  assert.deepEqual(unclaimedRoutes(post + own), []);
  // The restore's own collections are not covered by claiming a name: the server chose it.
  const restore = `page.locator('[data-testid^="backup-version-restore-"]').click();`;
  assert.equal(unclaimedRoutes(restore + own).length, 1);
  assert.deepEqual(unclaimedRoutes(`${restore} await cleanupRestoredCollections(request)`), []);
  // Reading, or posting beneath one collection, creates none.
  assert.deepEqual(unclaimedRoutes("request.get('/bff-api/collections')"), []);
  assert.deepEqual(unclaimedRoutes('request.post(`/bff-api/collections/${id}/movies`)'), []);
});

test('no NEW code creates collections without this guard learning about it', () => {
  // The modules that create a collection in mc-service. A new one is a new route a spec can leak
  // through: add a row to ROUTES if a spec can reach it, then add the module here.
  const roots = ['frontend/mcm-app/src', 'mcp-servers', 'agents'];
  const CREATES = /\.post\(\s*f?['"`][^'"`]*(?:\/api\/v1|\{_API\})\/collections['"`]/;
  const skip = /(^|\/)(node_modules|\.venv|tests|__tests__|__mocks__|unit-tests|dist)(\/|$)/;
  const found = roots.flatMap((root) =>
    readdirSync(join(REPO_ROOT, root), { recursive: true })
      .map((f) => `${root}/${f.split('\\').join('/')}`)
      .filter((f) => /\.(ts|tsx|py)$/.test(f) && !skip.test(f) && !/\.test\.tsx?$/.test(f))
      .filter((f) => CREATES.test(readFileSync(join(REPO_ROOT, f), 'utf8'))),
  );
  assert.deepEqual(found.sort(), [
    'frontend/mcm-app/src/app/bff-api/collections/index+api.ts',
    'frontend/mcm-app/src/bff-server/backup-restore-writer.ts',
    'mcp-servers/movie-mcp/src/tools.py',
  ]);
});

test('a spec that tears down at all has something it could own', () => {
  // The inverse slip: calling cleanupOwnedCollections in a spec that never claims anything is a
  // no-op that READS like cleanup. Allowed only for specs that genuinely create nothing (they work
  // against the fixtures), so this asserts the pairing is deliberate by listing them.
  const noOp = [];
  for (const { name, text } of specFiles()) {
    if (!text.includes('cleanupOwnedCollections(')) continue;
    if (!/\bownCollection\s*\(/.test(text)) noOp.push(name);
  }
  assert.deepEqual(
    noOp.sort(),
    ['agent-disambiguation.spec.ts', 'agent-search.spec.ts'],
    'a spec calls cleanupOwnedCollections() but claims nothing — either it creates collections and ' +
      'forgot to claim them, or it creates none and the teardown is decoration. Both are worth ' +
      'seeing; update this list deliberately.',
  );
});
