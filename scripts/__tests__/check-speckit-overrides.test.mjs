// Feature 101 (item #1021) — the Spec Kit tasks-template override gate.
// Each test builds a throwaway fixture tree and asserts on the failure CODE, so a message rewording
// never breaks a test but a lost detection always does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  EXTENSIONS,
  EXTENSIONS_YML,
  EXTENSION_EDITS,
  EXTENSION_HOOKS,
  FLAG_DECISION_MARKER,
  FLAG_DECISION_OVERRIDES,
  LOCAL_EDITS,
  PROJECT_OWNED,
  checkSpeckitOverrides,
  extensionFixtureFiles,
  main,
  parseForkPoint,
  recordForkPoint,
} from '../check-speckit-overrides.mjs';

const CORE = '.specify/templates/tasks-template.md';
const OVERRIDE = '.specify/templates/overrides/tasks-template.md';
const COMMON = '.specify/scripts/powershell/common.ps1';
const SETUP = '.specify/scripts/powershell/setup-tasks.ps1';

const CORE_BODY = '# Tasks: [FEATURE NAME]\n\n## Phase 1: Setup\n\n- [ ] T001 Create project structure\n';
const TDD_TEMPLATE = 'docs/templates/feature-test-tasks-template.md';
const INVENTORY = 'docs/runbooks/spec-kit.md';
// The sweep task plus the TDD checkpoint pair (constitution "TDD Checkpoint Format"); every
// fixture override carries both unless a test removes one.
const SWEEP_TASK = [
  '- [ ] T002 **Doc-impact sweep** — list the identifiers this feature changes',
  `- [ ] T010 [US1] Test for [behaviour] (format: ${TDD_TEMPLATE})`,
  '  - **Verify RED**: `<command>` → 1 failing',
  '- [ ] T011 [US1] Implement [behaviour]',
  '  - **Verify GREEN**: `<command>` → 1 passed',
  '',
].join('\n');
const SKILL = '.claude/skills/speckit-taskstoissues/SKILL.md';
const MANIFEST = '.specify/integrations/claude.manifest.json';
const UPSTREAM_SKILL = '# taskstoissues\n\nUse the GitHub MCP server to create issues.\n';
const LOCAL_SKILL = '# taskstoissues\n\nnode scripts/backlog.mjs create --title "T001: x"\n';
const REGISTRY = [{ file: SKILL, marker: 'scripts/backlog.mjs', why: 'Forgejo backlog (feature 049)' }];
const inventoryFor = (files) => `# Spec Kit\n\n${files.map((f) => `- \`${f}\``).join('\n')}\n`;
// Names every file either registry might hold: tests that pass no registry use the real LOCAL_EDITS.
// Feature 108: also .specify/extensions.yml and every hand-added hook's command (EXTENSION_HOOKS `local: true`).
const INVENTORY_OK = inventoryFor([
  '.specify/templates/overrides/tasks-template.md',
  '.specify/templates/overrides/spec-template.md',
  '.specify/templates/overrides/plan-template.md',
  TDD_TEMPLATE,
  ...new Set([SKILL, ...LOCAL_EDITS.map((e) => e.file), ...PROJECT_OWNED.map((e) => e.file)]),
  '.specify/extensions.yml',
  ...new Set(EXTENSION_HOOKS.filter((h) => h.local).map((h) => h.command)),
  ...EXTENSION_EDITS.map((e) => e.file),
]);
// The shape Spec Kit 0.16.x ships: an input-validation `return $null` BEFORE the override check
// (harmless — it resolves nothing), and a second resolver, Resolve-TemplateContent, whose output is
// what /speckit-tasks actually reads (TASKS_TEMPLATE_CONTENT).
const resolver = (name, ret) => [
  `function ${name} {`,
  '    param([string]$TemplateName, [string]$RepoRoot)',
  "    if ($TemplateName -cnotmatch '^[a-z0-9-]+$') { return $null }",
  '    $base = Join-Path $RepoRoot \'.specify/templates\'',
  '    $override = Join-Path $base "overrides/$TemplateName.md"',
  `    if (Test-Path $override) { return ${ret('$override')} }`,
  '    $presetsDir = Join-Path $RepoRoot \'.specify/presets\'',
  '    $extDir = Join-Path $RepoRoot \'.specify/extensions\'',
  '    $core = Join-Path $base "$TemplateName.md"',
  `    if (Test-Path $core) { return ${ret('$core')} }`,
  '}',
  '',
];
const COMMON_OK = [
  ...resolver('Resolve-Template', (p) => p),
  ...resolver('Resolve-TemplateContent', (p) => `[System.IO.File]::ReadAllText(${p})`),
].join('\n');
const SETUP_OK = [
  "$tasksTemplate = Resolve-Template -TemplateName 'tasks-template' -RepoRoot $paths.REPO_ROOT",
  "$tasksTemplateContent = Resolve-TemplateContent -TemplateName 'tasks-template' -RepoRoot $paths.REPO_ROOT",
  '',
].join('\n');

const sha = (s) => createHash('sha256').update(s).digest('hex');
const header = (hash) => `<!-- forked-from: ${CORE} sha256=${hash} spec-kit=0.11.2 -->\n`;

function fixture({
  core = CORE_BODY,
  override,
  common = COMMON_OK,
  setup = SETUP_OK,
  inventory = INVENTORY_OK,
  manifest = null, // { [path]: hash } — written as a Spec Kit integration manifest when given
  files = {}, // extra files, e.g. the skill a manifest lists
  git = false,
} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'speckit-overrides-'));
  const put = (rel, body) => {
    if (body === null) return;
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), body);
  };
  put(CORE, core);
  put(OVERRIDE, override === undefined ? header(sha(core)) + core + SWEEP_TASK : override);
  put(COMMON, common);
  put(SETUP, setup);
  put('.specify/init-options.json', JSON.stringify({ speckit_version: '0.11.2' }));
  put(INVENTORY, inventory);
  // Feature 108: the installed extensions and their hooks, as the real tree has them (a test patches one via `files`).
  for (const [rel, body] of Object.entries(extensionFixtureFiles({ extensions: EXTENSIONS, hooks: EXTENSION_HOOKS }))) put(rel, body);
  // Feature 108: the registered edits to extension files, in place (a test removes the marker via `files`).
  for (const { file, marker } of EXTENSION_EDITS) put(file, `# extension script\n${marker}\n`);
  // Feature 122: the spec and plan forks carrying the Feature Flag Decision section (a test patches one via `files`).
  for (const { core: c, override: o } of FLAG_DECISION_OVERRIDES) {
    const body = `# ${c}\n`;
    put(c, body);
    put(o, `<!-- forked-from: ${c} sha256=${sha(body)} spec-kit=0.11.2 -->\n${body}\n${FLAG_DECISION_MARKER}\n`);
  }
  // Project-owned files are present by default, as in the real tree; a test removes one via `files`.
  for (const { file, marker } of PROJECT_OWNED) put(file, `# project skill
${marker}
`);
  if (manifest) put(MANIFEST, JSON.stringify({ integration: 'claude', version: '0.16.5', files: manifest }));
  // `null` removes a file, including a default project-owned one.
  for (const [rel, body] of Object.entries(files)) body === null ? rmSync(join(root, rel), { force: true }) : put(rel, body);
  if (git) {
    const g = (...a) => execFileSync('git', a, { cwd: root, stdio: 'pipe' });
    g('init', '-q');
    g('-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '-A');
    g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'fork base');
  }
  return root;
}
const codes = (r) => r.failures.map((f) => f.code).sort();
// main() reports an argv error through dieOnArgvError({ hard: false }), which sets process.exitCode
// for the CLI; inside the test runner that would fail the whole file, so it is restored here.
const quiet = (fn) => {
  const { log, error } = console;
  const exitCode = process.exitCode;
  const out = [];
  console.log = console.error = (...a) => out.push(a.join(' '));
  try {
    return { rc: fn(), out: out.join('\n') };
  } finally {
    console.log = log;
    console.error = error;
    process.exitCode = exitCode;
  }
};

test('parseForkPoint reads a well-formed header', () => {
  const h = 'a'.repeat(64);
  assert.deepEqual(parseForkPoint(`<!-- forked-from: ${CORE} sha256=${h} spec-kit=0.11.2 -->`), {
    corePath: CORE,
    sha256: h,
    specKit: '0.11.2',
  });
});

test('parseForkPoint rejects a wrong core path, a short hash and a non-comment', () => {
  const h = 'a'.repeat(64);
  assert.equal(parseForkPoint(`<!-- forked-from: other.md sha256=${h} spec-kit=0.11.2 -->`), null);
  assert.equal(parseForkPoint(`<!-- forked-from: ${CORE} sha256=abc spec-kit=0.11.2 -->`), null);
  assert.equal(parseForkPoint(`forked-from: ${CORE} sha256=${h} spec-kit=0.11.2`), null);
  assert.equal(parseForkPoint('# Tasks'), null);
});

test('a clean tree passes', () => {
  const r = checkSpeckitOverrides({ root: fixture() });
  assert.deepEqual(r, { ok: true, failures: [] });
});

test('a missing override fails override-missing', () => {
  assert.deepEqual(codes(checkSpeckitOverrides({ root: fixture({ override: null }) })), ['override-missing']);
});

test('an override whose first line is not a fork point fails header-invalid', () => {
  const r = checkSpeckitOverrides({ root: fixture({ override: CORE_BODY + SWEEP_TASK }) });
  assert.deepEqual(codes(r), ['header-invalid']);
});

test('an override without the sweep TASK fails sweep-missing, even if the words appear in prose', () => {
  const override = header(sha(CORE_BODY)) + CORE_BODY +
    SWEEP_TASK.replace(/^.*\*\*Doc-impact sweep\*\*.*$/m, 'The **Doc-impact sweep** is described elsewhere.');
  assert.deepEqual(codes(checkSpeckitOverrides({ root: fixture({ override }) })), ['sweep-missing']);
});

test('a changed core template fails core-changed, names both files, and says history is unavailable outside git', () => {
  const root = fixture();
  writeFileSync(join(root, CORE), CORE_BODY + '- [ ] T009 upstream improvement\n');
  const r = checkSpeckitOverrides({ root });
  assert.deepEqual(codes(r), ['core-changed']);
  const msg = r.failures[0].message;
  assert.match(msg, /\.specify\/templates\/tasks-template\.md/);
  assert.match(msg, /\.specify\/templates\/overrides\/tasks-template\.md/);
  assert.match(msg, /history unavailable/);
});

test('in a git repo, core-changed prints the upstream diff since the fork base', () => {
  const root = fixture({ git: true });
  writeFileSync(join(root, CORE), CORE_BODY + '- [ ] T009 upstream improvement\n');
  const r = checkSpeckitOverrides({ root });
  assert.deepEqual(codes(r), ['core-changed']);
  assert.match(r.failures[0].message, /^\+- \[ \] T009 upstream improvement$/m);
});

test('setup-tasks.ps1 that no longer resolves through Resolve-Template fails resolution-broken', () => {
  const setup = "$tasksTemplate = Join-Path $root '.specify/templates/tasks-template.md'\n";
  assert.deepEqual(codes(checkSpeckitOverrides({ root: fixture({ setup }) })), ['resolution-broken']);
});

test('Resolve-Template that checks presets before overrides/ fails resolution-broken', () => {
  const common = COMMON_OK.replace(
    '    $override = Join-Path $base "overrides/$TemplateName.md"\n    if (Test-Path $override) { return $override }\n',
    '',
  ).replace(
    "    $extDir",
    '    $override = Join-Path $base "overrides/$TemplateName.md"\n    if (Test-Path $override) { return $override }\n    $extDir',
  );
  assert.deepEqual(codes(checkSpeckitOverrides({ root: fixture({ common }) })), ['resolution-broken']);
});

test('a common.ps1 without Resolve-Template fails resolution-broken', () => {
  assert.deepEqual(codes(checkSpeckitOverrides({ root: fixture({ common: '# nothing here\n' }) })), ['resolution-broken']);
});

test('a resolver that RETURNS A PATH before checking overrides/ fails resolution-broken', () => {
  const common = COMMON_OK.replace(
    "{ return $null }",
    "{ return (Join-Path $RepoRoot '.specify/templates/tasks-template.md') }",
  );
  assert.deepEqual(codes(checkSpeckitOverrides({ root: fixture({ common }) })), ['resolution-broken']);
});

test('setup-tasks.ps1 that no longer resolves the CONTENT through Resolve-TemplateContent fails resolution-broken', () => {
  const setup = SETUP_OK.replace(/^\$tasksTemplateContent = .*$/m, "$tasksTemplateContent = Get-Content '.specify/templates/tasks-template.md' -Raw");
  assert.deepEqual(codes(checkSpeckitOverrides({ root: fixture({ setup }) })), ['resolution-broken']);
});

test('Resolve-TemplateContent that checks presets before overrides/ fails resolution-broken', () => {
  const [path, content] = COMMON_OK.split(/(?=^function Resolve-TemplateContent)/m);
  const swapped = content.replace(/^.*overrides\/.*\n.*Test-Path \$override.*\n/m, '').replace(
    /^\}$/m,
    '    $override = Join-Path $base "overrides/$TemplateName.md"\n    if (Test-Path $override) { return $override }\n}\n',
  );
  assert.deepEqual(codes(checkSpeckitOverrides({ root: fixture({ common: path + swapped }) })), ['resolution-broken']);
});

test('a common.ps1 without Resolve-TemplateContent fails resolution-broken', () => {
  const common = COMMON_OK.split(/(?=^function Resolve-TemplateContent)/m)[0];
  assert.deepEqual(codes(checkSpeckitOverrides({ root: fixture({ common }) })), ['resolution-broken']);
});

test('CLI entry point runs when invoked as a script, on every platform', () => {
  // The old guard compared import.meta.url to `file://${argv[1]}`, which never matches a Windows
  // path (file:///E:/… vs E:\…): the gate exited 0 having checked nothing.
  const script = join(dirname(fileURLToPath(import.meta.url)), '..', 'check-speckit-overrides.mjs');
  const out = execFileSync(process.execPath, [script, '--help'], { encoding: 'utf8' });
  assert.match(out, /^usage: node scripts\/check-speckit-overrides\.mjs/);
});

test('every fault is reported, not just the first', () => {
  const root = fixture({ setup: '# gone\n' });
  writeFileSync(join(root, CORE), 'changed\n');
  assert.deepEqual(codes(checkSpeckitOverrides({ root })), ['core-changed', 'resolution-broken']);
});

test('the real tree resolves tasks-template override-first', () => {
  const r = checkSpeckitOverrides();
  assert.ok(!codes(r).includes('resolution-broken'), JSON.stringify(r.failures));
});

test('recordForkPoint rewrites the fork point from the core, after which the scan is clean', () => {
  const root = fixture();
  writeFileSync(join(root, CORE), CORE_BODY + 'upstream\n');
  const { previous, current } = recordForkPoint({ root });
  assert.equal(previous, sha(CORE_BODY));
  assert.equal(current, sha(CORE_BODY + 'upstream\n'));
  assert.equal(readFileSync(join(root, OVERRIDE), 'utf8').split('\n')[0] + '\n', header(current));
  assert.deepEqual(checkSpeckitOverrides({ root }), { ok: true, failures: [] });
});

test('recordForkPoint also repairs a placeholder header, keeping the body', () => {
  const root = fixture({ override: `<!-- forked-from: ${CORE} sha256=0 spec-kit=0.11.2 -->\n` + CORE_BODY + SWEEP_TASK });
  recordForkPoint({ root });
  const text = readFileSync(join(root, OVERRIDE), 'utf8');
  assert.equal(text, header(sha(CORE_BODY)) + CORE_BODY + SWEEP_TASK);
});

test('recordForkPoint refuses to record a fork that lost the sweep task', () => {
  const root = fixture({ override: header(sha(CORE_BODY)) + CORE_BODY });
  assert.throws(() => recordForkPoint({ root }), /Doc-impact sweep/);
});

test('CLI: a typo exits 2 and writes nothing', () => {
  const root = fixture();
  writeFileSync(join(root, CORE), 'changed\n');
  const before = readFileSync(join(root, OVERRIDE), 'utf8');
  assert.equal(quiet(() => main(['--recrod'], { root })).rc, 2);
  assert.equal(readFileSync(join(root, OVERRIDE), 'utf8'), before);
});

test('CLI: --help exits 0 and writes nothing, even beside --record', () => {
  const root = fixture();
  writeFileSync(join(root, CORE), 'changed\n');
  const before = readFileSync(join(root, OVERRIDE), 'utf8');
  assert.equal(quiet(() => main(['--record', '--help'], { root })).rc, 0);
  assert.equal(readFileSync(join(root, OVERRIDE), 'utf8'), before);
});

test('CLI: scan exits 1 on drift and 0 after --record', () => {
  const root = fixture();
  writeFileSync(join(root, CORE), 'changed\n');
  const red = quiet(() => main([], { root }));
  assert.equal(red.rc, 1);
  assert.match(red.out, /core-changed/);
  assert.match(red.out, /--record/);
  assert.equal(quiet(() => main(['--record'], { root })).rc, 0);
  assert.equal(quiet(() => main([], { root })).rc, 0);
  rmSync(root, { recursive: true, force: true });
});

// ── Gap 2: the TDD checkpoint format lives in the override, not only in the constitution ──────────

test('an override without a Verify RED / Verify GREEN sample fails tdd-format-missing', () => {
  const noTdd = header(sha(CORE_BODY)) + CORE_BODY + '- [ ] T002 **Doc-impact sweep** — x\n';
  assert.deepEqual(codes(checkSpeckitOverrides({ root: fixture({ override: noTdd }) })), ['tdd-format-missing']);
});

test('an override that drops only Verify GREEN, or only the template pointer, fails tdd-format-missing', () => {
  for (const cut of ['  - **Verify GREEN**: `<command>` → 1 passed\n', ` (format: ${TDD_TEMPLATE})`]) {
    const override = header(sha(CORE_BODY)) + CORE_BODY + SWEEP_TASK.replace(cut, '');
    assert.deepEqual(codes(checkSpeckitOverrides({ root: fixture({ override }) })), ['tdd-format-missing'], cut);
  }
});

test('recordForkPoint refuses to record a fork that lost the TDD checkpoint sample', () => {
  const root = fixture({ override: header(sha(CORE_BODY)) + CORE_BODY + '- [ ] T002 **Doc-impact sweep** — x\n' });
  assert.throws(() => recordForkPoint({ root }), /Verify RED/);
});

// ── Gap 3: deliberate edits to Spec Kit-managed files are registered and guarded ──────────────────

test('a registered local edit that is in place passes', () => {
  const root = fixture({ manifest: { [SKILL]: sha(UPSTREAM_SKILL) }, files: { [SKILL]: LOCAL_SKILL } });
  assert.deepEqual(checkSpeckitOverrides({ root, localEdits: REGISTRY, projectOwned: [] }), { ok: true, failures: [] });
});

test('an upgrade that restores the upstream file over a registered edit fails local-edit-reverted', () => {
  const root = fixture({ manifest: { [SKILL]: sha(UPSTREAM_SKILL) }, files: { [SKILL]: UPSTREAM_SKILL } });
  const r = checkSpeckitOverrides({ root, localEdits: REGISTRY, projectOwned: [] });
  assert.deepEqual(codes(r), ['local-edit-reverted']);
  assert.match(r.failures[0].message, /speckit-taskstoissues/);
});

test('the CRLF form of the upstream file still counts as reverted (a Windows checkout)', () => {
  const crlf = UPSTREAM_SKILL.replace(/\n/g, '\r\n');
  const root = fixture({ manifest: { [SKILL]: sha(UPSTREAM_SKILL) }, files: { [SKILL]: crlf } });
  assert.deepEqual(codes(checkSpeckitOverrides({ root, localEdits: REGISTRY, projectOwned: [] })), ['local-edit-reverted']);
});

test('a registered edit that differs from upstream but lost its marker fails local-edit-reverted', () => {
  const root = fixture({ manifest: { [SKILL]: sha(UPSTREAM_SKILL) }, files: { [SKILL]: '# rewritten, no backlog\n' } });
  assert.deepEqual(codes(checkSpeckitOverrides({ root, localEdits: REGISTRY, projectOwned: [] })), ['local-edit-reverted']);
});

test('an edit to a managed file that is NOT registered fails unregistered-edit', () => {
  const other = '.claude/skills/speckit-plan/SKILL.md';
  const root = fixture({
    manifest: { [SKILL]: sha(UPSTREAM_SKILL), [other]: sha('upstream plan\n') },
    files: { [SKILL]: LOCAL_SKILL, [other]: 'locally edited plan\n' },
  });
  const r = checkSpeckitOverrides({ root, localEdits: REGISTRY, projectOwned: [] });
  assert.deepEqual(codes(r), ['unregistered-edit']);
  assert.match(r.failures[0].message, /speckit-plan/);
});

test('a CRLF-only difference from the manifest is not an edit', () => {
  const other = '.claude/skills/speckit-plan/SKILL.md';
  const root = fixture({
    manifest: { [SKILL]: sha(UPSTREAM_SKILL), [other]: sha('upstream plan\n') },
    files: { [SKILL]: LOCAL_SKILL, [other]: 'upstream plan\r\n' },
  });
  assert.deepEqual(checkSpeckitOverrides({ root, localEdits: REGISTRY, projectOwned: [] }), { ok: true, failures: [] });
});

test('a registered file that no manifest lists any more fails registry-stale', () => {
  const root = fixture({ manifest: { '.claude/skills/speckit-plan/SKILL.md': sha('p\n') }, files: { '.claude/skills/speckit-plan/SKILL.md': 'p\n' } });
  assert.deepEqual(codes(checkSpeckitOverrides({ root, localEdits: REGISTRY, projectOwned: [] })), ['registry-stale']);
});

// ── Item #1066: a skill Spec Kit stopped managing becomes project-owned, and is still guarded ──────

const OWNED = [{ file: SKILL, marker: 'scripts/backlog.mjs', why: 'Forgejo backlog (feature 049)' }];

test('a project-owned file that is present with its marker, and in no manifest, passes', () => {
  const root = fixture({ files: { [SKILL]: LOCAL_SKILL } });
  assert.deepEqual(checkSpeckitOverrides({ root, localEdits: [], projectOwned: OWNED }), { ok: true, failures: [] });
});

test('a deleted project-owned file fails project-file-lost (the 1.4.2 upgrade removed taskstoissues as stale)', () => {
  const root = fixture({ files: { [SKILL]: null } });
  const r = checkSpeckitOverrides({ root, localEdits: [], projectOwned: OWNED });
  assert.deepEqual(codes(r), ['project-file-lost']);
  assert.match(r.failures[0].message, /speckit-taskstoissues/);
});

test('a project-owned file that lost its marker fails project-file-lost', () => {
  const root = fixture({ files: { [SKILL]: UPSTREAM_SKILL } });
  assert.deepEqual(codes(checkSpeckitOverrides({ root, localEdits: [], projectOwned: OWNED })), ['project-file-lost']);
});

test('a project-owned file that a manifest lists again fails project-file-managed', () => {
  const root = fixture({ manifest: { [SKILL]: sha(UPSTREAM_SKILL) }, files: { [SKILL]: LOCAL_SKILL } });
  // It differs from the manifest hash too, so the managed-file scan also reports it unregistered.
  assert.deepEqual(codes(checkSpeckitOverrides({ root, localEdits: [], projectOwned: OWNED })), ['project-file-managed', 'unregistered-edit']);
});

test('the inventory must name every project-owned file', () => {
  const root = fixture({ inventory: inventoryFor([OVERRIDE, TDD_TEMPLATE]), files: { [SKILL]: LOCAL_SKILL } });
  const r = checkSpeckitOverrides({ root, localEdits: [], projectOwned: OWNED });
  assert.deepEqual(codes(r), ['inventory-stale']);
  assert.match(r.failures[0].message, /speckit-taskstoissues/);
});

// ── Gap 1: one inventory names every customisation, and the gate keeps it honest ──────────────────

test('an inventory runbook that omits a guarded customisation fails inventory-stale, naming it', () => {
  const root = fixture({
    inventory: inventoryFor(['.specify/templates/overrides/tasks-template.md', TDD_TEMPLATE]),
    manifest: { [SKILL]: sha(UPSTREAM_SKILL) },
    files: { [SKILL]: LOCAL_SKILL },
  });
  const r = checkSpeckitOverrides({ root, localEdits: REGISTRY, projectOwned: [] });
  assert.deepEqual(codes(r), ['inventory-stale']);
  assert.match(r.failures[0].message, /speckit-taskstoissues/);
});

test('a missing inventory runbook fails inventory-stale', () => {
  assert.deepEqual(codes(checkSpeckitOverrides({ root: fixture({ inventory: null }) })), ['inventory-stale']);
});

test('the real tree: every managed-file edit is registered and every customisation is inventoried', () => {
  const r = checkSpeckitOverrides();
  const relevant = ['unregistered-edit', 'local-edit-reverted', 'registry-stale', 'inventory-stale', 'tdd-format-missing', 'project-file-lost', 'project-file-managed'];
  assert.deepEqual(codes(r).filter((c) => relevant.includes(c)), [], JSON.stringify(r.failures));
});

test('CLI: --selftest passes', () => {
  assert.equal(quiet(() => main(['--selftest'])).rc, 0);
});

test('CLI: --record and --selftest together exit 2', () => {
  assert.equal(quiet(() => main(['--record', '--selftest'], { root: fixture() })).rc, 2);
});

// ── Feature 108 (research R6): the hooks in .specify/extensions.yml are registered and guarded ─────────────────────
//
// `specify extension add` rewrites extensions.yml and silently drops hand-added hooks. MCM's three `mcm` hooks are
// mandatory (the stage hook after specify and plan; the feature-dir hook before plan), so losing one would stop
// recording a proposal's stage with nothing to say so. Ported from BELAY's gate at cdaf325.

const MCM_HOOKS = [
  { event: 'after_specify', extension: 'mcm', command: 'speckit.mcm.spec-stage' },
  { event: 'after_plan', extension: 'mcm', command: 'speckit.mcm.spec-stage' },
  { event: 'before_plan', extension: 'mcm', command: 'speckit.mcm.feature-dir' },
];
const realYmlHooks = () => {
  const lines = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', '.specify', 'extensions.yml'), 'utf8').split('\n');
  const out = [];
  let event = null;
  for (const l of lines) {
    const e = /^ {2}([a-z_]+):$/.exec(l);
    if (e) event = e[1];
    const x = /^ {2}- extension: (\S+)$/.exec(l);
    if (x) out.push({ event, extension: x[1] });
    const c = /^ {4}command: (\S+)$/.exec(l);
    if (c && out.length) out.at(-1).command = c[1];
  }
  return out;
};
const ymlWith = (hooks) => extensionFixtureFiles({ extensions: EXTENSIONS, hooks })[EXTENSIONS_YML];
const mcmSpecStage = EXTENSION_HOOKS.find((h) => h.extension === 'mcm' && h.event === 'after_specify');

test('EXTENSION_HOOKS registers every hook the real extensions.yml carries', () => {
  const registered = new Set(EXTENSION_HOOKS.map((h) => `${h.event} ${h.extension} ${h.command}`));
  for (const h of realYmlHooks()) assert.ok(registered.has(`${h.event} ${h.extension} ${h.command}`), `unregistered: ${JSON.stringify(h)}`);
});

test('EXTENSION_HOOKS carries the three mcm hooks, mandatory and hand-added (local: true)', () => {
  for (const want of MCM_HOOKS) {
    const got = EXTENSION_HOOKS.find((h) => h.event === want.event && h.extension === want.extension && h.command === want.command);
    assert.ok(got, `missing ${JSON.stringify(want)}`);
    assert.equal(got.optional, false, `${want.event} must be mandatory`);
    assert.equal(got.local, true, `${want.event} is hand-added`);
  }
});

test('a fixture tree with every registered hook and extension passes', () => {
  assert.deepEqual(checkSpeckitOverrides({ root: fixture() }), { ok: true, failures: [] });
});

test('a lost mcm hook fails hook-lost, naming it as hand-added', () => {
  const root = fixture({ files: { [EXTENSIONS_YML]: ymlWith(EXTENSION_HOOKS.filter((h) => h !== mcmSpecStage)) } });
  const r = checkSpeckitOverrides({ root });
  assert.deepEqual(codes(r), ['hook-lost']);
  assert.match(r.failures[0].message, /after_specify → mcm speckit\.mcm\.spec-stage is missing \(a hand-added hook/);
});

test('a disabled hook fails hook-lost', () => {
  const root = fixture({ files: { [EXTENSIONS_YML]: ymlWith(EXTENSION_HOOKS.map((h) => (h === mcmSpecStage ? { ...h, enabled: false } : h))) } });
  const r = checkSpeckitOverrides({ root });
  assert.deepEqual(codes(r), ['hook-lost']);
  assert.match(r.failures[0].message, /is disabled/);
});

test('a mandatory hook flipped to optional fails hook-lost', () => {
  const root = fixture({ files: { [EXTENSIONS_YML]: ymlWith(EXTENSION_HOOKS.map((h) => (h === mcmSpecStage ? { ...h, optional: true } : h))) } });
  const r = checkSpeckitOverrides({ root });
  assert.deepEqual(codes(r), ['hook-lost']);
  assert.match(r.failures[0].message, /has optional: true, expected false/);
});

test('a hook nobody registered fails hook-unregistered', () => {
  const extra = { event: 'after_tasks', extension: 'mcm', command: 'speckit.mcm.surprise', optional: true };
  const r = checkSpeckitOverrides({ root: fixture({ files: { [EXTENSIONS_YML]: ymlWith([...EXTENSION_HOOKS, extra]) } }) });
  assert.deepEqual(codes(r), ['hook-unregistered']);
  assert.match(r.failures[0].message, /speckit\.mcm\.surprise/);
});

test('a missing or unreadable extensions.yml fails extension-lost', () => {
  assert.deepEqual(codes(checkSpeckitOverrides({ root: fixture({ files: { [EXTENSIONS_YML]: null } }) })), ['extension-lost']);
  assert.deepEqual(codes(checkSpeckitOverrides({ root: fixture({ files: { [EXTENSIONS_YML]: 'hooks: [unclosed\n' } }) })), ['extension-lost']);
});

test('an extension upgraded without updating EXTENSIONS fails extension-changed; an unknown one fails extension-unregistered', () => {
  const reg = (edit) => {
    const r = JSON.parse(extensionFixtureFiles({ extensions: EXTENSIONS, hooks: EXTENSION_HOOKS })['.specify/extensions/.registry']);
    edit(r.extensions);
    return `${JSON.stringify(r, null, 2)}\n`;
  };
  const [ext] = EXTENSIONS;
  assert.deepEqual(codes(checkSpeckitOverrides({ root: fixture({ files: { '.specify/extensions/.registry': reg((e) => { e[ext.id].version = '9.9.9'; }) } }) })), ['extension-changed']);
  assert.deepEqual(codes(checkSpeckitOverrides({ root: fixture({ files: { '.specify/extensions/.registry': reg((e) => { e.extra = { ...e[ext.id] }; }) } }) })), ['extension-unregistered']);
});

test('the inventory must name extensions.yml and each hand-added hook\'s command', () => {
  const without = INVENTORY_OK.replace(/^- `speckit\.mcm\.feature-dir`\n/m, '');
  const r = checkSpeckitOverrides({ root: fixture({ inventory: without }) });
  assert.deepEqual(codes(r), ['inventory-stale']);
  assert.match(r.failures[0].message, /speckit\.mcm\.feature-dir/);
});

test('PROJECT_OWNED registers the two mcm skills with their markers', () => {
  const byFile = Object.fromEntries(PROJECT_OWNED.map((e) => [e.file, e.marker]));
  assert.equal(byFile['.claude/skills/speckit-mcm-spec-stage/SKILL.md'], 'backlog.mjs stage');
  assert.equal(byFile['.claude/skills/speckit-mcm-feature-dir/SKILL.md'], 'scripts/feature-dir.mjs');
});

test('a lost mcm skill fails project-file-lost', () => {
  const r = checkSpeckitOverrides({ root: fixture({ files: { '.claude/skills/speckit-mcm-spec-stage/SKILL.md': null } }) });
  assert.deepEqual(codes(r), ['project-file-lost']);
});

test('--selftest exercises the hook and extension failures', () => {
  const { rc, out } = quiet(() => main(['--selftest']));
  assert.equal(rc, 0, out);
  for (const code of ['hook-lost', 'hook-unregistered', 'extension-lost', 'extension-unregistered', 'extension-changed']) assert.match(out, new RegExp(code));
});

// ── Feature 108 (FR-026, FR-016b; research R12): the tasks-template override's count tasks and PR-title rule ────────
//
// The two count tasks (BELAY's record-tests baseline and close-out) are emitted ONLY for a spec whose Input line names
// `Proposal #<n>`: they sit in one marked block that /speckit-tasks is told to drop otherwise, so a non-proposal
// tasks.md is unchanged (US4-AC3). They are conditional, so they are not required markers of the gate.

const REAL_OVERRIDE = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', OVERRIDE), 'utf8');

test('count tasks: the override keeps the sweep and TDD markers', () => {
  assert.ok(REAL_OVERRIDE.includes('**Doc-impact sweep**'));
  assert.ok(REAL_OVERRIDE.includes('**Verify RED**') && REAL_OVERRIDE.includes('**Verify GREEN**'));
});

test('count tasks: both live in blocks marked "only when the spec\'s Input line names `Proposal #<n>`", with the record-tests commands', () => {
  const blocks = [...REAL_OVERRIDE.matchAll(/<[!]-- proposal-only: begin[\s\S]*?-->([\s\S]*?)<[!]-- proposal-only: end -->/g)].map((m) => m[0]);
  assert.equal(blocks.length, 2, 'one block in Phase 1, one before Open the PR');
  for (const b of blocks) assert.ok(b.includes("only when the spec's Input line names `Proposal #<n>`"), b.slice(0, 120));
  assert.match(blocks[0], /\*\*Record the test baseline\*\*[\s\S]*record-tests --spec specs\/\[###-feature-name\] --point baseline/);
  assert.match(blocks[1], /\*\*Record the test count\*\*[\s\S]*record-tests --spec specs\/\[###-feature-name\] --point close-out/);
  assert.ok(!REAL_OVERRIDE.replace(/<[!]-- proposal-only: begin[\s\S]*?<[!]-- proposal-only: end -->/g, '').includes('record-tests'), 'no count task outside the blocks');
});

test('count tasks: the instruction comment tells /speckit-tasks to keep the blocks only for a proposal spec', () => {
  const instructions = REAL_OVERRIDE.slice(0, REAL_OVERRIDE.indexOf('## Phase 1'));
  assert.match(instructions, /proposal-only/);
  assert.match(instructions, /Proposal #<n>/);
});

test('count tasks: the Open the PR sample names [Partial Feature] / [Full Feature] for proposal specs, and a post-merge sample is marked (after merge)', () => {
  const polish = REAL_OVERRIDE.slice(REAL_OVERRIDE.indexOf('## Phase N: Polish'));
  assert.match(polish, /^- \[ \] TXXX \*\*Open the PR\*\*/m);
  assert.ok(polish.includes('[Partial Feature]') && polish.includes('[Full Feature]'));
  assert.match(polish, /^- \[ \] TXXX \(after merge\)/m);
});

// ── Feature 108 (FR-040; contracts/feature-numbering.md; research R5): edits to Spec Kit EXTENSION files ─────────────
//
// No .specify/integrations/*.manifest.json lists an extension's files, so LOCAL_EDITS cannot see an edit to one, or
// its loss: `specify extension add git --force` would silently restore the 1130 numbering bug. EXTENSION_EDITS
// registers each such edit by a marker string the local version carries.

test('extension edit: EXTENSION_EDITS registers the numbering fix in both branch scripts, by the feature 108 marker', () => {
  assert.deepEqual(EXTENSION_EDITS.map((e) => e.file).sort(), [
    '.specify/extensions/git/scripts/bash/create-new-feature-branch.sh',
    '.specify/extensions/git/scripts/powershell/create-new-feature-branch.ps1',
  ]);
  for (const e of EXTENSION_EDITS) assert.equal(e.marker, 'MCM local edit (feature 108)');
});

test('extension edit: a registered file that lost its marker fails extension-edit-lost', () => {
  const [edit] = EXTENSION_EDITS;
  const r = checkSpeckitOverrides({ root: fixture({ files: { [edit.file]: '# upstream script, reinstalled\n' } }) });
  assert.deepEqual(codes(r), ['extension-edit-lost']);
  assert.match(r.failures[0].message, /create-new-feature-branch/);
});

test('extension edit: a registered file that is missing fails extension-edit-lost too', () => {
  const [, edit] = EXTENSION_EDITS;
  assert.deepEqual(codes(checkSpeckitOverrides({ root: fixture({ files: { [edit.file]: null } }) })), ['extension-edit-lost']);
});

test('extension edit: the inventory must name each registered extension edit', () => {
  const [edit] = EXTENSION_EDITS;
  const r = checkSpeckitOverrides({ root: fixture({ inventory: INVENTORY_OK.replace(`- \`${edit.file}\`\n`, '') }) });
  assert.deepEqual(codes(r), ['inventory-stale']);
});

test('extension edit: --selftest detects extension-edit-lost', () => {
  const { rc, out } = quiet(() => main(['--selftest']));
  assert.equal(rc, 0, out);
  assert.match(out, /extension-edit-lost/);
});

// ── Feature 109: a proposal pick-up puts only `Proposal #<n>: <title>` on the spec's Input line ───────────────────────
//
// Both specify entry points carry one paragraph saying so (specs/109-proposal-input-line/contracts/input-line.md), as
// Claude Desktop's pdlc 0.2.8 already does. The three phrases below are copied from that contract: a wording change
// updates the contract, both files and this test together.

const PICKUP_MARKER = '**Proposal pick-up: the Input line names the proposal only';
const SPECIFY_ENTRY_POINTS = ['.claude/skills/speckit-specify/SKILL.md', '.github/agents/speckit.specify.agent.md'];
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

// FR-001–FR-004
test('proposal pick-up: both specify entry points carry the rule under its heading', () => {
  for (const file of SPECIFY_ENTRY_POINTS) {
    const text = readFileSync(join(REPO_ROOT, file), 'utf8');
    const outline = text.indexOf('## Outline');
    const at = text.indexOf(PICKUP_MARKER);
    const steps = text.indexOf('Given that feature description, do this:');
    assert.ok(at !== -1, `heading not found in ${file}`);
    assert.ok(outline !== -1 && outline < at && at < steps, `${file}: the rule must sit in ## Outline, before the steps`);
    const paragraph = text.slice(at, text.indexOf('\n\n', at));
    for (const phrase of ['first line alone', 'never goes into the spec file', 'Any other description fills the Input line as written']) {
      assert.ok(paragraph.includes(phrase), `${file}: the rule does not say "${phrase}"`);
    }
  }
});

// FR-005, FR-006, SC-003
test('proposal pick-up: LOCAL_EDITS registers both specify entry points by the heading', () => {
  // A file may carry several registered edits (feature 122 added the flag question): the pick-up one must be among them.
  for (const file of SPECIFY_ENTRY_POINTS) {
    assert.ok(LOCAL_EDITS.some((e) => e.file === file && e.marker === PICKUP_MARKER), `${file} is not registered by the heading`);
  }
  const [skill] = SPECIFY_ENTRY_POINTS;
  const upstream = '## Outline\n\nGiven that feature description, do this:\n';
  const root = fixture({ manifest: { [skill]: sha(upstream) }, files: { [skill]: '## Outline\n\nrewritten without the rule\n' } });
  const r = checkSpeckitOverrides({ root, localEdits: LOCAL_EDITS.filter((e) => e.file === skill && e.marker === PICKUP_MARKER), projectOwned: [] });
  assert.deepEqual(codes(r), ['local-edit-reverted']);
  assert.match(r.failures[0].message, /speckit-specify/);
});

// FR-015, SC-006 (feature 110): Claude Code replaces every literal placeholder in a skill with the whole description
// when it loads the skill, so a rule that names the placeholder reads as nonsense once loaded. The pick-up paragraph
// names the template's Input line instead. Spec Kit's own sentences mentioning the placeholder are upstream text.
test('proposal pick-up: the paragraph names no template placeholder', () => {
  for (const file of SPECIFY_ENTRY_POINTS) {
    const text = readFileSync(join(REPO_ROOT, file), 'utf8').replace(/\r\n/g, '\n');
    const at = text.indexOf(PICKUP_MARKER);
    assert.ok(at >= 0, `${file}: pick-up paragraph not found`);
    const end = text.indexOf('\n\n', at);
    const paragraph = text.slice(at, end === -1 ? undefined : end);
    assert.ok(!paragraph.includes('$ARGUMENTS'), `${file}: the pick-up paragraph contains $ARGUMENTS`);
  }
});

// ── Feature 122 (T032): the Feature Flag Decision forks and skill markers ──────────────────────────────
const SPEC_CORE = '.specify/templates/spec-template.md';
const SPEC_OVERRIDE = '.specify/templates/overrides/spec-template.md';
const PLAN_CORE = '.specify/templates/plan-template.md';
const PLAN_OVERRIDE = '.specify/templates/overrides/plan-template.md';

test('feature 122: the spec and plan overrides are registered with the Feature Flag Decision marker', () => {
  assert.equal(FLAG_DECISION_MARKER, '## Feature Flag Decision');
  assert.deepEqual(
    FLAG_DECISION_OVERRIDES.map((o) => [o.core, o.override]),
    [[SPEC_CORE, SPEC_OVERRIDE], [PLAN_CORE, PLAN_OVERRIDE]],
  );
});

test('feature 122: a missing spec-template override fails override-missing', () => {
  assert.deepEqual(codes(checkSpeckitOverrides({ root: fixture({ files: { [SPEC_OVERRIDE]: null } }) })), ['override-missing']);
});

test('feature 122: a plan-template override without the section fails flag-decision-missing', () => {
  const body = `# ${PLAN_CORE}\n`;
  const override = `<!-- forked-from: ${PLAN_CORE} sha256=${sha(body)} spec-kit=0.11.2 -->\n${body}`;
  assert.deepEqual(codes(checkSpeckitOverrides({ root: fixture({ files: { [PLAN_OVERRIDE]: override } }) })), ['flag-decision-missing']);
});

test('feature 122: a fork header naming another core fails header-invalid', () => {
  const body = `# ${SPEC_CORE}\n`;
  const override = `<!-- forked-from: ${PLAN_CORE} sha256=${sha(body)} spec-kit=0.11.2 -->\n${body}\n## Feature Flag Decision\n`;
  assert.deepEqual(codes(checkSpeckitOverrides({ root: fixture({ files: { [SPEC_OVERRIDE]: override } }) })), ['header-invalid']);
});

test('feature 122: an upstream change to the core spec template fails core-changed', () => {
  assert.deepEqual(codes(checkSpeckitOverrides({ root: fixture({ files: { [SPEC_CORE]: '# upstream changed\n' } }) })), ['core-changed']);
});

test('feature 122: --record rewrites every fork point, the spec and plan forks included', () => {
  const root = fixture({ files: { [SPEC_CORE]: '# upstream changed\n' } });
  recordForkPoint({ root });
  assert.deepEqual(checkSpeckitOverrides({ root }), { ok: true, failures: [] });
  assert.match(readFileSync(join(root, SPEC_OVERRIDE), 'utf8').split('\n')[0], new RegExp(sha('# upstream changed\n')));
});

test('feature 122: the inventory must name the spec and plan overrides', () => {
  const inventory = INVENTORY_OK.replace(`- \`${PLAN_OVERRIDE}\`\n`, '');
  assert.deepEqual(codes(checkSpeckitOverrides({ root: fixture({ inventory }) })), ['inventory-stale']);
});

for (const skill of ['.claude/skills/speckit-specify/SKILL.md', '.claude/skills/speckit-plan/SKILL.md']) {
  test(`feature 122: ${skill} is a registered local edit carrying the flag question`, () => {
    const edit = LOCAL_EDITS.find((e) => e.file === skill && /Feature Flag Decision/.test(e.marker));
    assert.ok(edit, `${skill} has no Feature Flag Decision entry in LOCAL_EDITS`);
  });

  test(`feature 122: ${skill} losing its flag-question marker fails local-edit-reverted`, () => {
    const markers = LOCAL_EDITS.filter((e) => e.file === skill).map((e) => e.marker);
    const flag = markers.find((m) => /Feature Flag Decision/.test(m));
    const others = markers.filter((m) => m !== flag);
    const registry = LOCAL_EDITS.filter((e) => e.file === skill);
    const files = { [skill]: `# skill\n${others.join('\n')}\n` };
    const r = checkSpeckitOverrides({ root: fixture({ manifest: { [skill]: sha('# upstream\n') }, files }), localEdits: registry });
    assert.deepEqual(codes(r), ['local-edit-reverted']);
  });
}
