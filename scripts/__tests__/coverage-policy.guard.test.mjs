// Feature 114 (T047) — the coverage policy agrees with the machinery that produces its figures.
//
// specs/114-test-coverage-gates/contracts/coverage-policy.md "Guards" 1–5. scripts/coverage-policy.json
// is the ONE place floors, bars and tier statuses are set, but a figure is produced by four other
// places: each project's Nx `:coverage` configuration, the app-ci step that runs it, the job's
// `coverage-<job>` upload, and each tool's own include/exclude config. Each guard below fails when one
// of them drifts from the policy, naming the project, so the policy never describes a measurement
// that is not taken (or is taken over different files).
//
// A guard failing because the policy legitimately changed is updated at the cause (AGENTS.md), never
// deleted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, matchesGlob, relative, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { PROJECTS, TIERS, loadPolicy, policyAtMergeBase, compareWithBase } from '../lib/coverage/policy.mjs';
import { policyTier } from '../lib/coverage/results.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const POLICY_PATH = process.env.MCM_COVERAGE_POLICY ?? join(ROOT, 'scripts/coverage-policy.json');
const WORKFLOW_PATH = process.env.MCM_APP_CI_WORKFLOW ?? join(ROOT, '.forgejo/workflows/app-ci.yml');
const policy = loadPolicy(POLICY_PATH);
const workflow = parseYaml(readFileSync(WORKFLOW_PATH, 'utf8'));
const projectJson = (root) => JSON.parse(readFileSync(join(ROOT, root, 'project.json'), 'utf8'));

// ── Guard 1: the seven projects, Nx roots, matched by changes.app (FR-021) ─────────────────────────
function changesAppFilters() {
  const step = workflow.jobs.changes.steps.find((s) => typeof s.with?.filters === 'string');
  assert.ok(step, 'app-ci.yml: the changes job has no paths-filter step');
  const filters = parseYaml(step.with.filters);
  assert.ok(Array.isArray(filters.app), 'app-ci.yml: the changes filter has no `app` list');
  return filters.app;
}

test('guard 1: exactly the seven projects, each root an Nx project root matched by changes.app', () => {
  assert.deepEqual(Object.keys(policy.projects).sort(), [...PROJECTS].sort());
  const app = changesAppFilters();
  for (const [name, p] of Object.entries(policy.projects)) {
    assert.ok(existsSync(join(ROOT, p.root, 'project.json')), `${name}: ${p.root} is not an Nx project root`);
    assert.equal(projectJson(p.root).name, name, `${name}: ${p.root}/project.json names another project`);
    const probe = `${p.root}/project.json`;
    assert.ok(
      app.some((g) => matchesGlob(probe, g)),
      `${name}: its root ${p.root} is not matched by changes.app in app-ci.yml, so a change to it would not run the coverage check`,
    );
  }
});

// ── Guard 2: every measured tier has a producing step and an upload; not-measured has none ──────────
/** {project → {coverage-run tier → Nx target}} from each project's `coverage` configurations. */
function coverageTargets() {
  const out = {};
  for (const [name, p] of Object.entries(policy.projects)) {
    out[name] = {};
    for (const [target, def] of Object.entries(projectJson(p.root).targets ?? {})) {
      const cmd = def.configurations?.coverage?.command;
      if (!cmd) continue;
      const m = cmd.match(/coverage-run\.mjs --project (\S+) --tier (\S+)/);
      assert.ok(m, `${name}: ${target}'s coverage configuration does not run scripts/coverage-run.mjs`);
      assert.equal(m[1], name, `${name}: ${target}'s coverage configuration writes under project ${m[1]}`);
      out[name][policyTier(m[2])] = [...(out[name][policyTier(m[2])] ?? []), target];
    }
  }
  return out;
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Does this step's text produce (project, policy tier)? */
function produces(text, project, tier, targets) {
  for (const t of targets[project][tier] ?? []) {
    if (new RegExp(`\\b${esc(project)}:${esc(t)}:coverage\\b`).test(text)) return true;
    for (const line of text.split('\n')) {
      const aff = line.match(/nx affected\b.*--target=(\S+)/);
      if (!aff || !/--configuration=coverage\b/.test(line)) continue;
      const excluded = (line.match(/--exclude=(\S+)/)?.[1] ?? '').split(',');
      if (aff[1].split(',').includes(t) && !excluded.includes(project)) return true;
    }
  }
  const direct = [...text.matchAll(/coverage-run\.mjs --project (\S+) --tier (\S+)/g)];
  return direct.some((m) => m[1] === project && policyTier(m[2]) === tier);
}

function producers(project, tier, targets) {
  const found = [];
  for (const [jobId, job] of Object.entries(workflow.jobs)) {
    for (const step of job.steps ?? []) {
      const text = [step.run, ...Object.values(step.with ?? {})].filter((v) => typeof v === 'string').join('\n');
      if (produces(text, project, tier, targets)) found.push({ jobId, step: step.name });
    }
  }
  return found;
}

const uploads = (jobId) =>
  (workflow.jobs[jobId].steps ?? []).some(
    (s) => /actions\/upload-artifact@/.test(s.uses ?? '') && s.with?.name === `coverage-${jobId}`,
  );

test('guard 2: each gated/informational tier is produced in app-ci and uploaded; each not-measured tier is not', () => {
  const targets = coverageTargets();
  for (const [name, p] of Object.entries(policy.projects)) {
    for (const tier of TIERS) {
      const status = p.tiers?.[tier] ?? 'not-measured';
      const found = producers(name, tier, targets);
      if (status === 'not-measured') {
        assert.deepEqual(found, [], `${name}: tier ${tier} is not-measured but app-ci produces it (${JSON.stringify(found)})`);
        continue;
      }
      assert.ok(found.length > 0, `${name}: tier ${tier} is ${status} but no app-ci step produces its coverage`);
      for (const f of found) {
        assert.ok(uploads(f.jobId), `${name}: tier ${tier} is produced in job ${f.jobId}, which uploads no coverage-${f.jobId} artifact`);
      }
    }
  }
});

test('guard 2: the coverage job downloads every coverage-<job> artifact and needs each producing job', () => {
  const cov = workflow.jobs.coverage;
  assert.ok(cov, 'app-ci.yml has no coverage job');
  const dl = cov.steps.find((s) => /actions\/download-artifact@/.test(s.uses ?? ''));
  assert.ok(dl && !dl.with?.name, 'the coverage job must download ALL artifacts (no name), so a new coverage-<job> is never missed');
  const producing = Object.keys(workflow.jobs).filter((j) => uploads(j));
  for (const j of producing) assert.ok(cov.needs.includes(j), `the coverage job does not need ${j}, which uploads coverage-${j}`);
});

// ── Guard 3: `exclude` agrees with each tool's own configuration ─────────────────────────────────
const jestNegations = (globs) => globs.filter((g) => g.startsWith('!')).map((g) => g.slice(1)).sort();

async function jestGlobs(root) {
  const pkg = JSON.parse(readFileSync(join(ROOT, root, 'package.json'), 'utf8'));
  if (pkg.jest?.collectCoverageFrom) return [{ where: `${root}/package.json`, globs: pkg.jest.collectCoverageFrom }];
  const cfg = join(ROOT, root, 'jest.config.js');
  const mod = await import(cfg);
  return [{ where: `${root}/jest.config.js`, globs: (mod.default ?? mod).collectCoverageFrom }];
}

test('guard 3: JS projects — exclude equals every Jest collectCoverageFrom negation', async () => {
  for (const name of ['mcm-app', 'design-system']) {
    const p = policy.projects[name];
    const sources = await jestGlobs(p.root);
    if (name === 'mcm-app') {
      const mod = await import(join(ROOT, p.root, 'jest.integration.config.js'));
      sources.push({ where: `${p.root}/jest.integration.config.js`, globs: (mod.default ?? mod).collectCoverageFrom });
    }
    for (const { where, globs } of sources) {
      assert.ok(Array.isArray(globs), `${name}: ${where} has no collectCoverageFrom`);
      assert.deepEqual(jestNegations(globs), [...p.exclude].sort(), `${name}: exclude disagrees with ${where}`);
    }
  }
});

test('guard 3: Python projects — coverage.py measures src with no omit inside the measured set beyond exclude', () => {
  for (const [name, p] of Object.entries(policy.projects)) {
    const py = join(ROOT, p.root, 'pyproject.toml');
    if (!p.measured.every((g) => g.endsWith('.py'))) continue;
    const text = readFileSync(py, 'utf8');
    const section = text.split(/^\[tool\.coverage\.run\]\s*$/m)[1]?.split(/^\[/m)[0];
    assert.ok(section, `${name}: pyproject.toml has no [tool.coverage.run]`);
    assert.match(section, /source\s*=\s*\[\s*"src"\s*\]/, `${name}: [tool.coverage.run] source is not ["src"]`);
    const omit = [...(section.match(/omit\s*=\s*\[([^\]]*)\]/)?.[1] ?? '').matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    const inside = omit.filter((o) => o.startsWith('src/'));
    assert.deepEqual(inside.sort(), [...p.exclude].sort(), `${name}: omit inside src/ disagrees with exclude`);
  }
});

const rustFiles = (dir) =>
  readdirSync(dir).flatMap((n) => {
    const f = join(dir, n);
    return statSync(f).isDirectory() ? rustFiles(f) : n.endsWith('.rs') ? [f] : [];
  });

test('guard 3: mc-service — the llvm-cov ignore regex removes nothing the policy measures', () => {
  const p = policy.projects['mc-service'];
  const pj = projectJson(p.root);
  const guard = readFileSync(join(ROOT, 'scripts/mc-service-integration-guard.mjs'), 'utf8');
  const regexes = [pj.targets['test:unit'].configurations.coverage.command, guard].flatMap((t) =>
    [...t.matchAll(/--ignore-filename-regex['",\s]+([^\s'",]+)/g)].map((m) => m[1]),
  );
  assert.ok(regexes.length >= 2, 'mc-service: an --ignore-filename-regex is missing from the unit target or the integration guard');
  assert.equal(new Set(regexes).size, 1, `mc-service: the unit and integration tiers ignore different files: ${[...new Set(regexes)]}`);
  const re = new RegExp(regexes[0]);
  const measured = rustFiles(join(ROOT, p.root, 'src')).map((f) => relative(join(ROOT, p.root), f));
  const dropped = measured.filter((f) => re.test(`/${f}`) && !p.exclude.some((g) => matchesGlob(f, g)));
  assert.deepEqual(dropped, [], `mc-service: --ignore-filename-regex ${regexes[0]} drops measured files the policy does not exclude`);
});

// ── Guard 4: R5's premise — test modules sit at the end of each file ───────────────────────────────
/** The first line (1-based) of non-test code after the first `#[cfg(test)] mod`, or null. */
export function codeAfterTestModule(src) {
  const lines = src.split('\n');
  const start = lines.findIndex((l, i) => /^\s*#\[cfg\(test\)\]\s*$/.test(l) && /^\s*(pub(\([^)]*\))?\s+)?mod\s/.test(lines[i + 1] ?? ''));
  if (start < 0) return null;
  let depth = 0;
  let opened = false;
  let i = start + 1;
  for (; i < lines.length; i++) {
    const code = lines[i].replace(/\/\/.*$/, '').replace(/"(?:\\.|[^"\\])*"/g, '""').replace(/'(?:\\.|[^'\\])'/g, "''");
    if (!opened && /;\s*$/.test(code) && !code.includes('{')) break; // `mod tests;` — no block
    for (const ch of code) {
      if (ch === '{') (depth++, (opened = true));
      else if (ch === '}') depth--;
    }
    if (opened && depth === 0) break;
  }
  for (let j = i + 1; j < lines.length; j++) {
    const t = lines[j].trim();
    if (t === '' || t.startsWith('//')) continue;
    if (/^#\[cfg\(test\)\]$/.test(t)) return codeAfterTestModule(lines.slice(j).join('\n')) === null ? null : j + 1;
    return j + 1;
  }
  return null;
}

test('guard 4: no mc-service source file has non-test code after its first #[cfg(test)] mod', () => {
  const p = policy.projects['mc-service'];
  const bad = [];
  for (const f of rustFiles(join(ROOT, p.root, 'src'))) {
    const at = codeAfterTestModule(readFileSync(f, 'utf8'));
    if (at !== null) bad.push(`${relative(ROOT, f)}:${at}`);
  }
  assert.deepEqual(bad, [], 'mc-service: non-test code after a #[cfg(test)] mod');
});

test('guard 4: the detector itself — trailing test module passes, code after it fails', () => {
  assert.equal(codeAfterTestModule('fn a() {}\n#[cfg(test)]\nmod tests {\n  fn b() { let s = "}"; }\n}\n'), null);
  assert.equal(codeAfterTestModule('fn a() {}\n#[cfg(test)]\nmod tests {\n}\nfn c() {}\n'), 5);
  assert.equal(codeAfterTestModule('#[cfg(test)]\nmod tests;\nfn c() {}\n'), 3);
});

// ── Guard 5: floors are in range; decisions[] is append-only ─────────────────────────────────────
test('guard 5: every floor is null or an integer 0–100', () => {
  for (const [name, p] of Object.entries(policy.projects)) {
    const floors = 'floors' in p ? Object.entries(p.floors) : [['floor', p.floor]];
    for (const [field, v] of floors) {
      assert.ok(v === null || (Number.isInteger(v) && v >= 0 && v <= 100), `${name}: ${field} is ${JSON.stringify(v)}`);
    }
  }
});

test('guard 5: decisions[] at the merge-base with origin/main is a prefix of this tree\'s', (t) => {
  let base;
  try {
    base = policyAtMergeBase({ base: 'origin/main', cwd: ROOT });
  } catch (e) {
    // No origin/main in this checkout: app-ci / coverage makes the same comparison on every PR.
    t.diagnostic(`no merge-base with origin/main (${e.message.split('\n')[0]}); the coverage job enforces this`);
    return;
  }
  const appendOnly = compareWithBase(base, policy).filter((p) => p.startsWith('decisions[]'));
  assert.deepEqual(appendOnly, []);
});
