#!/usr/bin/env node
// Feature 117 (US2, research R2/R3) — main's dependency advisories, found on main first.
//
// WHY. Dependency advisories were found only by guardrails' `sast` job, on a pull request or a push to
// main. Nothing ran it on a schedule, so an advisory published on a quiet day was first seen by the
// next PR that touched a lockfile: in practice the bot's weekly batch, which then went red for a reason
// none of its updates caused (the 2026-12-11 catch-up). This check runs as the `advisory-check` job at
// the start of every Renovate run (twice daily, and so always just before the Friday window).
//
// WHAT. It runs the existing SCA scanners (`sast-scan.mjs --scope full --only cargo-audit,pnpm-audit,
// pip-audit`) and applies the existing gate (check-sast-findings.mjs `evaluate`, with
// security/sast/allowlist.yaml and its expiry rule), so it fails on exactly what would fail every
// lockfile-touching PR. Then:
//   - it posts the commit status `dependency-advisories` on the scanned sha: success, failure, or error
//     ("unable to check", when an advisory source is unreachable or a scanner fails). The context is
//     NEVER required (renovate-workflow.guard.test.mjs asserts no required glob matches it);
//   - on failure only, it files one backlog item per blocking advisory ID (type/bug, priority/p1),
//     unless an open item already carries the ID. It never files on error;
//   - stdout ends with `verdict=<v> findings=<n> filed=<n> existing=<n>`.
// With no issue token it still scans and posts, files nothing, and adds `reason=no issue token`. The
// exit code follows the verdict alone: 0 success, 1 failure or error, 2 a usage error.
//
// Contract: specs/117-dependency-update-reliability/contracts/dependency-advisory-check.md.
//
// Credentials, from the environment only: GITHUB_TOKEN (Forgejo's per-run token under its Actions-compatible
// name, not a github.com credential) posts the status; MCM_FORGE_ISSUE_TOKEN
// (the workflow passes DEP_AUTOMERGE_TOKEN) files items through scripts/backlog.mjs.

import { spawnSync, execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ArgvError, partitionArgsWithValues, wantsHelp, dieOnArgvError } from './lib/argv-contract.mjs';
import { isMain } from './lib/is-main.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const CONTEXT = 'dependency-advisories';
export const SCANNERS = ['cargo-audit', 'pnpm-audit', 'pip-audit'];
export const ITEM_LABELS = ['type/bug', 'priority/p1'];
const DEFAULT_OUT = 'security/sast/reports/advisory-check';

// ── Pure parts ─────────────────────────────────────────────────────────────────────────────────────

/** `left-pad@1.2.3` → { name: 'left-pad', version: '1.2.3' } (split on the LAST `@`, for scoped names). */
export function splitLocation(location) {
  const s = String(location ?? '');
  const at = s.lastIndexOf('@');
  return at > 0 ? { name: s.slice(0, at), version: s.slice(at + 1) } : { name: s, version: '' };
}

/**
 * The backlog item for one advisory ID, from every blocking finding that carries it (one per installed
 * version). Title shape: `Dependency advisory <ID> in <package> (<ecosystem>)` (data-model.md).
 */
export function advisoryItem(findings, { lockfiles = [], runUrl = '' } = {}) {
  const [first] = findings;
  const { name } = splitLocation(first.location);
  const versions = [...new Set(findings.map((f) => splitLocation(f.location).version))];
  const fixed = [...new Set(findings.map((f) => f.fixAvailable).filter(Boolean))];
  const title = `Dependency advisory ${first.id} in ${name} (${first.ecosystem ?? first.scanner})`;
  const body = [
    `A blocking dependency advisory is present on \`main\`, found by the scheduled advisory check (feature 117).`,
    '',
    `- **Advisory**: ${first.id}${first.title ? ` — ${first.title}` : ''}`,
    `- **Package**: \`${name}\` (${first.ecosystem ?? first.scanner}, scanner \`${first.scanner}\`)`,
    `- **Installed version(s)**: ${versions.map((v) => `\`${v}\``).join(', ') || 'unknown'}`,
    `- **Fixed version**: ${fixed.length ? fixed.map((v) => `\`${v}\``).join(', ') : 'none'}`,
    `- **Severity**: ${first.severity}`,
    `- **Lockfile(s)**: ${lockfiles.length ? lockfiles.map((l) => `\`${l}\``).join(', ') : 'not located'}`,
    `- **Scan run**: ${runUrl || 'not recorded'}`,
    '',
    'Fix it on main (an update, or an override capped below its next major), or accept it with a',
    'time-boxed entry in `security/sast/allowlist.yaml`. Until then every PR that touches this lockfile',
    'fails `guardrails / sast` on it. Close this item when it is fixed or accepted; the check files a new',
    'one if the same advisory comes back after that.',
  ].join('\n');
  return { title, body, labels: [...ITEM_LABELS] };
}

/** The scan's error, when it did not complete: a non-zero exit, no report, or a scanner that failed. */
function scanError(scan) {
  const failedScanner = (scan?.report?.scanners ?? []).find((s) => s?.error);
  if (failedScanner) return `${failedScanner.scanner}: ${String(failedScanner.error).slice(0, 200)}`;
  if (!scan?.report) return 'the scan wrote no readable findings report';
  if (scan.exitCode !== 0) return `the scan exited ${scan.exitCode}`;
  return null;
}

/**
 * One run of the check. Every outside effect goes through `io` (see the test's fakeIo for its shape).
 * @returns {Promise<{code: number, verdict: 'success'|'failure'|'error', findings: number, filed: number, existing: number}>}
 */
export async function runAdvisoryCheck({ io, dryRun = false }) {
  const { sha, issueToken, statusToken, runUrl } = io.env;
  let verdict;
  let failures = [];
  let errorText = null;

  const scan = await io.scan();
  errorText = scanError(scan);
  if (!errorText) {
    try {
      const { evaluate } = await import('./check-sast-findings.mjs');
      failures = evaluate(scan.report, io.loadAllowlist()).failures.filter((f) => f.kind === 'sca');
    } catch (e) {
      errorText = `the gate could not evaluate the report: ${e.message}`;
    }
  }
  if (errorText) verdict = 'error';
  else verdict = failures.length ? 'failure' : 'success';

  const description =
    verdict === 'error'
      ? `unable to check: ${errorText}`.slice(0, 140)
      : verdict === 'failure'
        ? `${failures.length} blocking dependency advisor${failures.length === 1 ? 'y' : 'ies'} on this commit`
        : 'no blocking dependency advisory';
  const status = { sha, context: CONTEXT, state: verdict, description, targetUrl: runUrl };
  if (dryRun) io.log(`would post ${CONTEXT}=${verdict} on ${sha}: ${description}`);
  else if (!statusToken) io.log(`status not posted: GITHUB_TOKEN is empty (${CONTEXT} would be ${verdict})`);
  else await io.postStatus(status);

  // One item per advisory ID, failure only. `error` files nothing: an unreachable source proves nothing.
  const byId = new Map();
  for (const f of failures) {
    if (!byId.has(f.id)) byId.set(f.id, []);
    byId.get(f.id).push(f);
  }
  let filed = 0;
  let existing = 0;
  let reason = '';
  if (verdict === 'failure') {
    if (!issueToken && !dryRun) {
      reason = 'no issue token';
    } else {
      for (const [id, group] of byId) {
        const lockfiles = [...new Set(group.flatMap((f) => io.lockfilesFor(f)))];
        const item = advisoryItem(group, { lockfiles, runUrl });
        if (!issueToken) {
          io.log(`would file (no issue token to search with): ${item.title}`);
          continue;
        }
        const open = (await io.listOpenItems(id)).filter((i) => String(i.title ?? '').includes(id));
        if (open.length) {
          existing += 1;
          io.log(`${id}: open item #${open[0].number} already carries it — nothing filed`);
          continue;
        }
        if (dryRun) {
          io.log(`would file ${item.title} [${item.labels.join(', ')}]`);
          continue;
        }
        const created = await io.createItem(item);
        filed += 1;
        io.log(`${id}: filed item #${created?.number ?? '?'}`);
      }
    }
  }
  // The contract's no-token line ends `filed=0 reason=no issue token`: nothing was searched, so no `existing`.
  io.log(`verdict=${verdict} findings=${failures.length} filed=${filed}${reason ? ` reason=${reason}` : ` existing=${existing}`}`);
  return { code: verdict === 'success' ? 0 : 1, verdict, findings: failures.length, filed, existing };
}

// ── The I/O shell ──────────────────────────────────────────────────────────────────────────────────

function forgeApi(env = process.env) {
  if (env.GITHUB_SERVER_URL && env.GITHUB_REPOSITORY) return { base: `${env.GITHUB_SERVER_URL}/api/v1`, slug: env.GITHUB_REPOSITORY, web: `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}` };
  const origin = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim().replace(/\.git$/, '');
  const m = origin.match(/^(https?:\/\/)(?:[^@/]*@)?([^/]+)\/([^/]+)\/([^/]+)$/);
  if (!m) throw new Error('could not resolve the forge from GITHUB_SERVER_URL/GITHUB_REPOSITORY or origin');
  return { base: `${m[1]}${m[2]}/api/v1`, slug: `${m[3]}/${m[4]}`, web: `${m[1]}${m[2]}/${m[3]}/${m[4]}` };
}

const LOCKFILE_GLOBS = { npm: '*pnpm-lock.yaml', cargo: '*Cargo.lock', pypi: '*uv.lock' };

/** The committed lockfiles of the finding's ecosystem that name its package at its version. */
function lockfilesFor(finding) {
  const glob = LOCKFILE_GLOBS[finding.ecosystem];
  if (!glob) return [];
  const { name, version } = splitLocation(finding.location);
  const files = execFileSync('git', ['ls-files', glob], { cwd: REPO_ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);
  return files.filter((f) => {
    try {
      const text = readFileSync(join(REPO_ROOT, f), 'utf8');
      return text.includes(name) && text.includes(version);
    } catch {
      return false;
    }
  });
}

function realIo(out) {
  const env = process.env;
  const api = forgeApi(env);
  const sha = env.GITHUB_SHA || execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
  const runUrl = env.GITHUB_RUN_NUMBER ? `${api.web}/actions/runs/${env.GITHUB_RUN_NUMBER}` : '';
  const backlog = (args) => spawnSync(process.execPath, [join(REPO_ROOT, 'scripts/backlog.mjs'), ...args], { cwd: REPO_ROOT, encoding: 'utf8', env });
  return {
    env: {
      sha,
      issueToken: Boolean(env.MCM_FORGE_ISSUE_TOKEN?.trim()),
      statusToken: Boolean(env.GITHUB_TOKEN?.trim()),
      runUrl,
    },
    async scan() {
      const outDir = resolve(REPO_ROOT, out);
      const r = spawnSync(process.execPath, [join(REPO_ROOT, 'scripts/sast-scan.mjs'), '--scope', 'full', '--only', SCANNERS.join(','), '--out', out], { cwd: REPO_ROOT, stdio: 'inherit' });
      const path = join(outDir, 'findings.json');
      let report = null;
      try {
        if (existsSync(path)) report = JSON.parse(readFileSync(path, 'utf8'));
      } catch {
        report = null;
      }
      return { exitCode: r.status ?? 1, report };
    },
    loadAllowlist() {
      // Imported lazily with the gate: both need `yaml`, which the job installs.
      return loadAllowlistSync();
    },
    lockfilesFor,
    async postStatus({ sha: target, context, state, description, targetUrl }) {
      const res = await fetch(`${api.base}/repos/${api.slug}/statuses/${target}`, {
        method: 'POST',
        headers: { Authorization: `token ${env.GITHUB_TOKEN.trim()}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ context, state, description, ...(targetUrl ? { target_url: targetUrl } : {}) }),
      });
      if (!res.ok) throw new Error(`POST status ${context} → ${res.status} (with GITHUB_TOKEN)`);
    },
    async listOpenItems(id) {
      const r = backlog(['list', '--state', 'open', '--q', id, '--json']);
      if (r.status !== 0) throw new Error(`backlog list for ${id} exited ${r.status}: ${(r.stderr || '').slice(-300)}`);
      return JSON.parse(r.stdout || '[]');
    },
    async createItem({ title, body, labels }) {
      const dir = mkdtempSync(join(tmpdir(), 'advisory-item-'));
      try {
        const file = join(dir, 'body.md');
        writeFileSync(file, body);
        const r = backlog(['create', '--title', title, '--body-file', file, ...labels.flatMap((l) => ['--label', l])]);
        if (r.status !== 0) throw new Error(`backlog create exited ${r.status}: ${(r.stderr || '').slice(-300)}`);
        return { number: Number(/created item #(\d+)/.exec(r.stdout)?.[1]) || null };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    log: (line) => console.log(line),
  };
}

let allowlistLoader = null;
function loadAllowlistSync() {
  if (!allowlistLoader) throw new Error('allowlist loader not initialised');
  return allowlistLoader();
}

// ── The argument contract (item #500): the default action WRITES, so a typo must not run it ────────

export const USAGE = `dependency-advisory-check.mjs — main's dependency advisories: a status and one item per advisory (feature 117).

  node scripts/dependency-advisory-check.mjs                 scan, post ${CONTEXT}, file items (CI)
  node scripts/dependency-advisory-check.mjs --dry-run       scan and print what it would post and file
  node scripts/dependency-advisory-check.mjs --out <dir>     where the scan reports go (default ${DEFAULT_OUT})
  node scripts/dependency-advisory-check.mjs --help          this text

Exit: 0 success · 1 failure (a blocking advisory) or error (unable to check) · 2 usage.`;

/** @returns {{command: 'help'|'run', dryRun: boolean, out: string}} @throws {ArgvError} */
export function resolveCommand(argv = []) {
  const args = (argv ?? []).filter((a) => a !== '');
  if (wantsHelp(args)) return { command: 'help', dryRun: false, out: DEFAULT_OUT };
  const { flags, values } = partitionArgsWithValues(args, { accepted: ['--dry-run'], withValues: ['--out'], maxPositionals: 0, usage: USAGE });
  return { command: 'run', dryRun: flags.has('--dry-run'), out: values.get('--out') ?? DEFAULT_OUT };
}

if (isMain(import.meta.url)) {
  let cmd;
  try {
    cmd = resolveCommand(process.argv.slice(2));
  } catch (err) {
    dieOnArgvError(err);
  }
  if (cmd.command === 'help') console.log(USAGE);
  else {
    const { loadAllowlist } = await import('./check-sast-findings.mjs');
    allowlistLoader = () => loadAllowlist(resolve(REPO_ROOT, 'security/sast/allowlist.yaml'));
    runAdvisoryCheck({ io: realIo(cmd.out), dryRun: cmd.dryRun })
      .then((r) => {
        process.exitCode = r.code;
      })
      .catch((err) => {
        console.error(`[dependency-advisory-check] FAILED: ${err.message}`);
        console.log('verdict=error findings=0 filed=0 existing=0');
        process.exitCode = 1;
      });
  }
}
