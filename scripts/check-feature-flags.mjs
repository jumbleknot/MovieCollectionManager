#!/usr/bin/env node
// Feature 122: the feature-flag gate (specs/122-governed-feature-flags/contracts/feature-flags-gate-cli.md).
//
//   node scripts/check-feature-flags.mjs [--base <ref>] [--today <YYYY-MM-DD>] [--root <dir>]
//
// Exit codes: 0 no failures (warnings allowed) · 1 one or more failures · 2 bad usage or a refused --today.
// It runs in the required `guardrails / naming` job on every PR and every push to main, and needs no flag service.
//
// --base is the ref whose records are the "before" copy. The comparison is made at the merge base of --base and
// HEAD, so a record changed on main after the branch point is not mistaken for a change on this branch.

import { readFileSync, appendFileSync, existsSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

import { loadRecords, addDays, daysBetween, isCalendarDate, utcToday, overdueStatus, TEMPORARY_KINDS, REMOVAL_LIMIT_DAYS, EXTENSION_LIMIT_DAYS, ABSOLUTE_LIMIT_DAYS, RECORDS_DIR, FIXTURE_RECORDS_DIR } from './lib/feature-flags/records.mjs';
import { generate, constantName } from './generate-feature-flags.mjs';
import { scanUnits, matchesIn, constantsIn, FLAG_NAME_LITERAL, MARKER } from './lib/feature-flags/usage-scan.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const CREATED_WINDOW_DAYS = 2;
const FLAG_DECISION_AFTER = 122;

/**
 * Literal flag names that predate the registry, allowed only until their flag has a record. Feature 122 PR 2
 * (tasks T051-T053) gives them records and moves src/flags.py onto the generated constants; from the moment a
 * record exists, its literal here fails the gate, so the exemption cannot outlive the migration.
 */
export const LEGACY_LITERALS = {
  'agents/movie-assistant/src/flags.py': ['mcm.agent.kill-switch', 'mcm.agent.frontier-escalation', 'mcm.agent.degrade'],
};

const CATEGORY_OF_KIND = {
  'kill-switch': ['operational-kill-switch'],
  experiment: ['experiment'],
  release: ['new-user-visible-feature', 'risky-change'],
};

// ── git ─────────────────────────────────────────────────────────────────────────────────────────────────
function gitIn(root) {
  return (args, { allowFail = false } = {}) => {
    try {
      return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    } catch (err) {
      if (allowFail) return null;
      throw err;
    }
  };
}

class UsageError extends Error {}

function resolveBase(git, base) {
  if (!base || /^0+$/.test(base)) return null; // a push that creates the branch has no "before"
  const sha = git(['rev-parse', '--verify', '--quiet', `${base}^{commit}`], { allowFail: true });
  if (!sha) throw new UsageError(`--base ${base} does not name a commit (fetch it, or give the checkout more history)`);
  const mb = git(['merge-base', sha, 'HEAD'], { allowFail: true });
  if (!mb) throw new UsageError(`--base ${base} has no merge base with HEAD (give the checkout more history)`);
  return mb;
}

function baseRecords(git, mb) {
  const out = new Map();
  if (!mb) return out;
  const list = git(['ls-tree', '--name-only', `${mb}`, `${RECORDS_DIR}/`], { allowFail: true }) ?? '';
  for (const path of list.split('\n').filter((p) => p.endsWith('.yaml'))) {
    try {
      out.set(path, parseYaml(git(['show', `${mb}:${path}`])));
    } catch {
      // an unparseable base record cannot be compared; the head copy is still validated
    }
  }
  return out;
}

function addedFiles(git, mb, pathspec) {
  const tracked = mb ? git(['diff', '--name-only', '--diff-filter=A', mb, '--', pathspec], { allowFail: true }) ?? '' : '';
  const untracked = git(['ls-files', '--others', '--exclude-standard', '--', pathspec], { allowFail: true }) ?? '';
  return [...new Set([...tracked.split('\n'), ...untracked.split('\n')].filter(Boolean))];
}

/** The UTC date of the commit that adds `path` on HEAD's history, or null when it is not committed yet. */
function addingCommitDate(git, path) {
  const t = git(['log', '--diff-filter=A', '--format=%ct', '-1', 'HEAD', '--', path], { allowFail: true });
  return t ? new Date(Number(t) * 1000).toISOString().slice(0, 10) : null;
}

// ── record rules ────────────────────────────────────────────────────────────────────────────────────────
function checkRecords({ records, loadErrors, base, git, today, fail }) {
  for (const e of loadErrors) fail(/guards-against/.test(e.message) ? 'record-consistency' : 'record-schema', e.file, e.message);
  const invalid = new Set(loadErrors.map((e) => e.file));

  for (const { file, record: r } of records) {
    if (basename(file, '.yaml') !== r.name) fail('record-consistency', file, `file name must equal the name: ${r.name}.yaml`);
    const allowed = CATEGORY_OF_KIND[r.kind];
    if (allowed && r.reason?.category && !allowed.includes(r.reason.category)) {
      fail('record-consistency', file, `reason.category ${r.reason.category} does not fit kind ${r.kind} (allowed: ${allowed.join(', ')})`);
    }
    if (r.kind === 'experiment' && Array.isArray(r.variants) && !r.variants.includes(r.default)) {
      fail('record-consistency', file, `default ${r.default} is not one of the variants (${r.variants.join(', ')})`);
    }
    if (invalid.has(file) || !TEMPORARY_KINDS.has(r.kind)) {
      if (!invalid.has(file)) checkCreated({ file, r, base, git, today, fail });
      continue;
    }
    if (![r.created, r.removal].every(isCalendarDate)) continue;

    if (daysBetween(r.created, r.removal) < 0) fail('removal-limit', file, `removal ${r.removal} is before created ${r.created}`);
    const b = base.get(file);
    if (!r.extension) {
      if (b?.extension) fail('extension', file, `the extension (from ${b.extension.from}) was removed; an extension cannot be undone`);
      else if (daysBetween(r.created, r.removal) > REMOVAL_LIMIT_DAYS) {
        fail('removal-limit', file, `removal ${r.removal} is more than ${REMOVAL_LIMIT_DAYS} days after created ${r.created} (latest ${addDays(r.created, REMOVAL_LIMIT_DAYS)}); extend once, with a reason, only when the date arrives`);
      }
    } else checkExtension({ file, r, b, fail });
    checkCreated({ file, r, base, git, today, fail });
  }
}

function checkExtension({ file, r, b, fail }) {
  const x = r.extension;
  if (!b) return fail('extension', file, 'a new record cannot arrive already extended: set removal within 30 days of created');
  if (b.extension) {
    if (b.removal !== r.removal || JSON.stringify(b.extension) !== JSON.stringify(x)) {
      fail('extension', file, `already extended once (from ${b.extension.from}); a flag is extended at most once: clean it up or remove it`);
    }
    return;
  }
  if (!x.reason || !String(x.reason).trim()) fail('extension', file, 'extension.reason is empty');
  if (x.from !== b.removal) fail('extension', file, `extension.from ${x.from} must equal the removal date before the extension, ${b.removal}`);
  if (isCalendarDate(x.from) && daysBetween(x.from, r.removal) > EXTENSION_LIMIT_DAYS) {
    fail('extension', file, `removal ${r.removal} is more than ${EXTENSION_LIMIT_DAYS} days after extension.from ${x.from}`);
  }
  if (daysBetween(r.created, r.removal) > ABSOLUTE_LIMIT_DAYS) {
    fail('extension', file, `removal ${r.removal} is more than ${ABSOLUTE_LIMIT_DAYS} days after created ${r.created}`);
  }
}

function checkCreated({ file, r, base, git, today, fail }) {
  if (!isCalendarDate(r.created)) return;
  const b = base.get(file);
  if (b) {
    if (b.created !== r.created) fail('created-immutable', file, `created changed from ${b.created} to ${r.created}; it never changes`);
    return;
  }
  const added = addingCommitDate(git, file) ?? today;
  if (Math.abs(daysBetween(r.created, added)) > CREATED_WINDOW_DAYS) {
    fail('created-immutable', file, `created ${r.created} is more than ${CREATED_WINDOW_DAYS} days from ${added}, the date of the commit that adds the record`);
  }
}

// ── code and test rules ─────────────────────────────────────────────────────────────────────────────────
function checkGenerated({ root, fail }) {
  const { files, errors } = generate(root);
  if (errors.length) return; // already reported as record failures
  for (const f of files) {
    const p = join(root, f.path);
    if (!existsSync(p) || readFileSync(p, 'utf8') !== f.content) {
      fail('generated-drift', f.path, 'differs from what the generator produces: run node scripts/generate-feature-flags.mjs');
    }
  }
}

function checkUsage({ root, records, fixtures, fail, warn }) {
  const byConstant = new Map();
  for (const { record } of [...records, ...fixtures]) if (typeof record.name === 'string') byConstant.set(constantName(record.name), record);
  const recordNames = new Set(records.map((x) => x.record.name));
  const units = scanUnits(root);

  // literal-flag-name
  for (const u of units) {
    for (const { match, line } of matchesIn(u, FLAG_NAME_LITERAL)) {
      const name = match[2];
      if (name.startsWith('mcm.test.')) {
        if (!u.test) fail('literal-flag-name', u.file, `line ${line}: ${name} is a fixture flag (mcm.test.*), allowed only in test code`);
        continue;
      }
      if (u.test) continue;
      if (LEGACY_LITERALS[u.file]?.includes(name) && !recordNames.has(name)) continue;
      const how = recordNames.has(name) ? `use its generated constant ${constantName(name)}` : 'add a record, then use its generated constant';
      fail('literal-flag-name', u.file, `line ${line}: the flag-name literal '${name}': ${how}`);
    }
  }
  for (const [file, names] of Object.entries(LEGACY_LITERALS)) {
    for (const n of names.filter((x) => recordNames.has(x))) {
      warn('literal-flag-name', file, `${n} now has a record: drop it from LEGACY_LITERALS in scripts/check-feature-flags.mjs`);
    }
  }

  // unknown-constant, and which part uses which flag
  const used = new Map(); // `${part}\u0000${name}` → first file
  for (const u of units) {
    for (const { match, line } of constantsIn(u)) {
      const c = match[0];
      const r = byConstant.get(c);
      if (!r) {
        fail('unknown-constant', u.file, `line ${line}: ${c} has no record (a removed flag?): delete the reference`);
        continue;
      }
      if (r.name.startsWith('mcm.test.')) {
        if (!u.test) fail('unknown-constant', u.file, `line ${line}: ${c} is a fixture flag, allowed only in test code`);
        continue;
      }
      if (!r.parts?.includes(u.part)) {
        fail('unknown-constant', u.file, `line ${line}: ${c} (${r.name}) is not listed for ${u.part}: add ${u.part} to its record's parts`);
        continue;
      }
      if (!u.test) {
        const k = `${u.part}\u0000${r.name}`;
        if (!used.has(k)) used.set(k, u.file);
      }
    }
  }

  // markers, both-states and combination
  const covered = new Set(); // `${part}\u0000${name}\u0000${state}`
  for (const u of units.filter((x) => x.test)) {
    for (const { match } of matchesIn(u, MARKER)) covered.add(`${u.part}\u0000${match[1]}\u0000${match[2]}`);
    u.text.split('\n').forEach((l, i) => {
      if ((l.match(MARKER) ?? []).length > 1) {
        fail('combination', u.file, `line ${u.startLine + i}: one test carries two flag markers; test one flag at a time`);
      }
    });
  }
  const byName = new Map(records.map((x) => [x.record.name, x.record]));
  for (const [k, file] of used) {
    const [part, name] = k.split('\u0000');
    const r = byName.get(name);
    const states = r.kind === 'experiment' ? r.variants ?? [] : ['on', 'off'];
    for (const s of states) {
      if (!covered.has(`${part}\u0000${name}\u0000${s}`)) {
        fail('both-states', file, `${name} is used in ${part} but no ${part} test carries [flag:${name}=${s}]`);
      }
    }
  }

  // one-flag-per-behaviour (a heuristic, reported for review only)
  const seen = new Map();
  for (const { file, record: r } of records) {
    const k = `${r.spec}\u0000${String(r.reason?.summary ?? '').trim().toLowerCase()}`;
    if (seen.has(k)) warn('one-flag-per-behaviour', file, `${r.name} and ${seen.get(k)} share a spec and a reason; is this one behaviour behind two flags?`);
    else seen.set(k, r.name);
  }
}

// ── flag-decision ───────────────────────────────────────────────────────────────────────────────────────
export function checkDecisionSection(text, kind) {
  const problems = [];
  const heads = text.match(/^## Feature Flag Decision\s*$/gm) ?? [];
  if (heads.length === 0) return ['has no "## Feature Flag Decision" section'];
  if (heads.length > 1) return [`has ${heads.length} "## Feature Flag Decision" sections; keep one`];
  const section = text.split(/^## Feature Flag Decision\s*$/m)[1].split(/^## /m)[0];
  const questions = [...section.matchAll(/^\*\*[^*]*\?\*\*[ \t]*(.*)$/gm)];
  const answer = questions[0]?.[1].match(/^(Yes|No)\s*[—–-]\s*(.+)$/);
  // A template placeholder ([…] or <…>) left in place is not an answer, however many words it has.
  const placeholder = /\[[^\]]*\]|<[^>]*>/;
  if (questions.length > 1) problems.push('answers the flag question more than once: keep exactly one answer line');
  else if (!answer || placeholder.test(questions[0][1]) || answer[2].trim().split(/\s+/).length < 3) {
    problems.push('the flag question is unanswered: answer "Yes — …" or "No — …" with a reason of at least 3 words');
  }
  if (kind === 'plan') {
    const risk = section.match(/^\*\*Added for risk[^*]*\*\*[ \t]*(.*)$/m);
    if (!risk) problems.push('has no "**Added for risk (not asked for in the spec):**" line');
    else if (placeholder.test(risk[1].replace(/`[^`]*`/g, ''))) problems.push('the "Added for risk" line still holds the template placeholder: write None, or the flag and what it guards against');
    else if (!/^None\b/.test(risk[1].trim())) {
      if (!/mcm\.[a-z0-9-]+\.[a-z0-9-]+/.test(risk[1])) problems.push('the "Added for risk" line names no flag: write None or `mcm.<area>.<name>`');
      if (!/guards against:/i.test(risk[1])) problems.push('the risk flag does not say what it guards against ("guards against: <the failure>")');
    }
  }
  return problems;
}

function checkFlagDecision({ root, git, mb, fail }) {
  for (const file of addedFiles(git, mb, 'specs')) {
    const m = file.match(/^specs\/(\d{3})-[^/]+\/(spec|plan)\.md$/);
    if (!m || Number(m[1]) <= FLAG_DECISION_AFTER || !existsSync(join(root, file))) continue;
    for (const p of checkDecisionSection(readFileSync(join(root, file), 'utf8'), m[2])) fail('flag-decision', file, p);
  }
}

// ── overdue (FR-028, FR-034, FR-035) ───────────────────────────────────────────────────────────────────
const AUTOMERGE_POLICY = '.forgejo/dependency-automerge-policy.json';

/** The dependency bot's login, from the automerge policy: never hard-coded here (T042). */
function dependencyBot(root) {
  try {
    return JSON.parse(readFileSync(join(root, AUTOMERGE_POLICY), 'utf8')).accounts?.dependencyBot ?? null;
  } catch {
    return null;
  }
}

/** Why an overdue flag only warns in this run, or null when it may fail. */
export function warnOnlyContext(root, env) {
  if (env.FLAG_GATE_EVENT === 'push') return 'push to main: warn-only';
  const bot = dependencyBot(root);
  if (bot && env.FLAG_GATE_PR_AUTHOR === bot && /^renovate\//.test(env.FLAG_GATE_PR_HEAD ?? '')) return 'dependency update: warn-only';
  return null;
}

function checkOverdue({ root, records, today, env, fail, warn }) {
  const context = warnOnlyContext(root, env);
  for (const { record: r } of records) {
    if (!TEMPORARY_KINDS.has(r.kind) || !isCalendarDate(r.removal)) continue;
    const st = overdueStatus(r, today);
    if (st.state === 'none') continue;
    const days = `${st.daysOverdue} day${st.daysOverdue === 1 ? '' : 's'}`;
    const clear = r.extension
      ? 'clear it: merge the cleanup PR (removes the flag) or a removal PR; it is already extended, so no extension is left'
      : 'clear it: merge the cleanup PR (removes the flag), or extend once with a reason (not yet extended); for an urgent fix, extend first, then merge the fix';
    const what = st.state === 'grace'
      ? `removal date ${r.removal} passed ${days} ago — blocking from ${st.blockingFrom}`
      : `${days} past removal date ${r.removal} — merges are BLOCKED`;
    if (st.state === 'blocking' && !context) fail('overdue', r.name, `${what}. ${clear}`);
    else warn('overdue', r.name, `${context && st.state === 'blocking' ? `(${context}) ` : ''}${what}. ${clear}`);
  }
}

/**
 * Best effort and read-only: add the open backlog item for each overdue flag to its message. `search(name)` returns
 * open issues ({ number, title }) and may throw; the message then just has no link. Titles are matched locally on the
 * `[flag:<name>]` marker, never by a label filter (an unknown label name filters nothing on this forge).
 */
export async function linkBacklogItems(findings, search) {
  for (const f of findings.filter((x) => x.rule === 'overdue')) {
    try {
      const items = (await search(f.file)).filter((i) => String(i.title ?? '').startsWith(`[flag:${f.file}]`));
      if (!items.length) continue;
      const label = (t) => (/Decide:/.test(t) ? 'decision issue' : /Remove released flag/.test(t) ? 'cleanup item' : 'item');
      f.message += ` · ${items.map((i) => `${label(i.title)} #${i.number}`).join(', ')}`;
    } catch {
      // no link: the gate's verdict never depends on the forge
    }
  }
}

/** The forge search used by the CLI, only when a forge token is already in the environment. */
async function forgeSearch(env) {
  if (!(env.MCM_FORGE_ISSUE_TOKEN || env.MCM_FORGE_TOKEN)) return null;
  const { forgeRequest, buildIssueQuery, selectToken } = await import('./backlog.mjs');
  const { forgeEndpoint } = await import('./ci-status.mjs');
  const { base, owner, repo } = forgeEndpoint();
  const { token, name } = selectToken(env);
  return async (flag) => {
    const q = buildIssueQuery({ state: 'open', q: `[flag:${flag}]`, limit: 50 });
    const { data } = await forgeRequest(`/repos/${owner}/${repo}/issues?${q}`, { base, token, tokenName: name, timeoutMs: 5000 });
    return data ?? [];
  };
}

// ── the gate ────────────────────────────────────────────────────────────────────────────────────────────
/** Run every rule. Returns { failures, warnings, counts }; each finding is { rule, file, message }. */
export function runGate({ root = REPO, base = 'origin/main', today = utcToday(), env = process.env } = {}) {
  const failures = [];
  const warnings = [];
  const fail = (rule, file, message) => failures.push({ rule, file, message });
  const warn = (rule, file, message) => warnings.push({ rule, file, message });
  const git = gitIn(root);
  const mb = resolveBase(git, base);
  if (!mb) warn('base', '(none)', 'no base commit: the extension, created and flag-decision comparisons had nothing to compare with');

  const { records, errors: loadErrors } = loadRecords(root);
  const { records: fixtures } = loadRecords(root, { dir: FIXTURE_RECORDS_DIR, fixtures: true });
  const base_ = baseRecords(git, mb);

  checkRecords({ records, loadErrors, base: base_, git, today, fail });
  checkGenerated({ root, fail });
  checkUsage({ root, records, fixtures, fail, warn });
  checkFlagDecision({ root, git, mb, fail });
  checkOverdue({ root, records, today, env, fail, warn });

  const counts = { records: records.length, 'kill-switch': 0, release: 0, experiment: 0 };
  for (const { record } of records) if (record.kind in counts) counts[record.kind] += 1;
  return { failures, warnings, counts };
}

export function formatReport({ failures, warnings, counts }) {
  const line = (level, f) => `${level} ${f.rule.padEnd(Math.max(15, f.rule.length + 1))}${f.file}: ${f.message}`;
  return [
    `feature-flags: ${counts.records} records (${counts['kill-switch']} kill-switch, ${counts.release} release, ${counts.experiment} experiment) · ${failures.length} failures · ${warnings.length} warnings`,
    ...failures.map((f) => line('FAIL', f)),
    ...warnings.map((w) => line('WARN', w)),
  ];
}

function parseArgs(argv) {
  const opts = {};
  const takes = { '--base': 'base', '--today': 'today', '--root': 'root' };
  for (let i = 0; i < argv.length; i++) {
    const key = takes[argv[i]];
    if (!key || argv[i + 1] === undefined) throw new UsageError(`unknown or incomplete argument: ${argv[i]}`);
    opts[key] = argv[++i];
  }
  return opts;
}

async function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
    if (opts.today !== undefined) {
      if (process.env.CI === 'true') throw new UsageError('--today is refused when CI=true: a CI run cannot be back-dated');
      if (!isCalendarDate(opts.today)) throw new UsageError(`--today ${opts.today} is not a YYYY-MM-DD date`);
    }
    const result = runGate({ root: opts.root ?? REPO, base: opts.base ?? 'origin/main', today: opts.today ?? utcToday(), env: process.env });
    if ([...result.failures, ...result.warnings].some((f) => f.rule === 'overdue')) {
      const search = await forgeSearch(process.env).catch(() => null);
      if (search) {
        await linkBacklogItems(result.failures, search);
        await linkBacklogItems(result.warnings, search);
      }
    }
    const lines = formatReport(result);
    console.log(lines.join('\n'));
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\`\`\`text\n${lines.join('\n')}\n\`\`\`\n`);
    return result.failures.length ? 1 : 0;
  } catch (err) {
    if (err instanceof UsageError) {
      console.error(`check-feature-flags: ${err.message}`);
      console.error('usage: node scripts/check-feature-flags.mjs [--base <ref>] [--today <YYYY-MM-DD>] [--root <dir>]');
      return 2;
    }
    throw err;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(await main(process.argv.slice(2)));
