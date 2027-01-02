#!/usr/bin/env node
// Item #311 — the weekly Renovate health digest.
//
// WHY THIS EXISTS. Renovate's failure mode on this forge is ABSENCE, and absence reads as "nothing
// to do": a channel whose toolchain is missing dies to one suppressed WARN line, for ever (#218); a
// surviving merged branch turns a dashboard tick into an empty PR and a wasted ~35-minute CI cycle
// (#290); open PRs silently eat next week's prConcurrentLimit; and a pending stability-days is
// indistinguishable from a dead one without going and looking (#298). Each of those was discovered
// by incident, sessions after it started. This job goes and looks, once a week, and writes what it
// found where the operator already reads.
//
// DESIGN:
//   - a VERDICT never turns the job red — a weekly red on a finding trains people to ignore it; the
//     comment IS the report. But the INSTRUMENT failing does (item #1123): no token, a failed read
//     of something the digest cannot be written without, or a failed POST exits 1, so the failure
//     digest fires. It used to exit 0 on all of those, and a broken health job was then silent —
//     the exact failure it exists to prevent. Partial reads that the digest can report as an
//     anomaly (branch protection, the CVE sweep) still degrade into the digest instead.
//   - an ABSENCE it watches exits 1 too: no successful Renovate run inside the lockFileMaintenance
//     window in the last 8 days (item #1124) means the bot's weekly run did not happen at all, and
//     only a job that runs AFTER the window can notice that
//   - always comments, even when healthy (one line). Its own silence is watched by the Renovate run's
//     verdict step (renovate-verdict.mjs), which fails when the newest digest is older than 8 days
//   - self-stopping: no-ops once item #311 is closed. CLOSING #311 IS THE KILL SWITCH.
//   - reads the Dependency Dashboard (#29); NEVER writes it. Ticking is the only sanctioned
//     interaction with #29, and since feature 117 the ONE automated ticker is
//     scripts/dependency-automerge.mjs (recovery: rebase-branch= retries, re-requests after a fixed
//     shared failure), keyed in its ledger so it never ticks twice. This script still never ticks
//
// Usage:
//   node scripts/renovate-health.mjs             # post the digest to item #311
//   node scripts/renovate-health.mjs --dry-run   # exercise every read + render, post nothing

import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
// Item #485 — the required-context read this digest was not doing. Both are pure and already
// exported; ci-status.mjs guards its own entrypoint, so importing it runs nothing.
import { parseRequiredGlobs, computeMergeVerdict, fetchWithTimeout, parseBundleGz } from './ci-status.mjs';
import { bundlePackagesFor, bundleVersion } from './ci-failure-digest.mjs';
// Item #500 — the shared argument contract. THIS SCRIPT'S DEFAULT ACTION WRITES TO THE PUBLIC
// TRACKER, so a silently-ignored flag is not a usability wart here: `--dryrun`, `--dry_run` and
// `-dry-run` each used to mean "post the comment", with an exit code identical to the intended run's.
import { readAllPages } from './lib/forge-pages.mjs';
import { ArgvError, dieOnArgvError, partitionArgs, wantsHelp } from './lib/argv-contract.mjs';
import { isMain } from './lib/is-main.mjs';
import { parseWindow, inWindow } from './lib/renovate-window.mjs';
import { parseCheckboxes } from './lib/renovate-dashboard.mjs';
import * as ledger from './lib/automerge-ledger.mjs';
import { sharedFailures } from './lib/automerge-recovery.mjs';
// Feature 121: the digest record, read with git from the checkout's own origin.
import { RECORD_BRANCH, RUNS_PATH, gitBranchReader, gitRecordReader, isoOf } from './digest-recorder.mjs';
import { readExclusions, readPins, recordPath } from './lib/digest-pins.mjs';
import { readPolicyFile } from './lib/automerge-policy.mjs';
import { parseDigest } from './lib/failure-cause.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RENOVATE_WORKFLOW = 'renovate.yml';
export const WINDOW_RUN_MAX_AGE_DAYS = 8;
const ITEM = 311; // the digest's home — close it to stop the digest
const MOBILE_SCAN_RUNS = 8; // main app-ci runs scanned for mobile model-decision results
const STABILITY_CONTEXT = 'renovate/stability-days';
const BRANCH_PREFIX = 'renovate/';
const PROTECTED_BRANCH = 'main';
// The weekly CVE sweep. Its `main` run gates every infra-touching PR, and it posts no required
// context of its own — see selectNewestScheduledRun() for why this digest goes and reads it.
const SWEEP_WORKFLOW = 'infra-image-scan.yml';
// Item #1283: the automerge controller, every 30 minutes. It posts no commit status and deduplicates its ledger
// records, so a controller failing every pass leaves one ledger comment and nothing else; this digest reads its runs.
const CONTROLLER_WORKFLOW = 'dependency-automerge.yml';
// Six missed half-hourly passes. The digest cannot tell why: MCM's 12.2-hour gap on 2026-12-17 was a planned forge
// upgrade, while BELAY's on the same day was its scheduler skipping runs. So the line names both causes.
export const CONTROLLER_GAP_HOURS = 3;
/** Item #1321: the workflow's `timeout-minutes`. A pass that ran this long was killed by the job limit, digest step included. */
export const CONTROLLER_JOB_LIMIT_MINUTES = 15;

// ── Pure logic (unit-tested in __tests__/renovate-health.test.mjs) ───────────

/**
 * The `## Repository problems` section of the dashboard body, warnings only. This is the ONE place
 * a dead channel is visible at all — Renovate suppresses the underlying rejection to a single WARN
 * line here and the channel then simply never appears (§5 of the runbook, item #218).
 */
export function parseRepositoryProblems(body) {
  const text = String(body ?? '');
  const m = text.match(/^##\s+Repository problems\s*$([\s\S]*?)(?=^##\s|\n*$(?![\s\S]))/im);
  if (!m) return [];
  return m[1]
    .split('\n')
    .map((l) => l.replace(/^\s*-\s*/, '').trim())
    .filter((l) => l.includes('WARN') || l.includes('ERROR'));
}

/**
 * Classify every renovate/* branch by ancestry against main.
 *   ancestor + open PR   → an EMPTY PR (the #288 shape: a stale branch reused verbatim)
 *   ancestor + no PR     → a stale ref (the #290 class — the repo setting covers UI merges only)
 *   not ancestor         → active pending work (normal)
 *   ancestry unanswerable→ reported, never dropped — a guard that silently skips what it cannot
 *                          read is the fault this file exists to prevent
 */
export function classifyRenovateBranches(branches, openPrHeads, isAncestor) {
  const out = { emptyPr: [], stale: [], active: [], unknown: [] };
  for (const b of branches) {
    if (!b.startsWith(BRANCH_PREFIX)) continue;
    const anc = isAncestor(b);
    if (anc === null || anc === undefined) out.unknown.push(b);
    else if (anc && openPrHeads.has(b)) out.emptyPr.push(b);
    else if (anc) out.stale.push(b);
    else out.active.push(b);
  }
  return out;
}

/** Open Renovate PRs consume prConcurrentLimit — leaving four unmerged caps the next window at one. */
export function budget(config, openRenovatePrs) {
  const limit = Number(config?.prConcurrentLimit ?? 0);
  const open = openRenovatePrs.length;
  return { limit, open, headroom: Math.max(0, limit - open) };
}

/** One row per open Renovate PR: its stability-days state, or `absent` when no such context exists. */
export function stabilityRows(prs, statusesBySha) {
  return prs.map((pr) => {
    const statuses = statusesBySha[pr.head?.sha] ?? [];
    const st = statuses.find((s) => s.context === STABILITY_CONTEXT);
    return {
      number: pr.number,
      title: pr.title,
      created_at: pr.created_at,
      stability: st ? (st.status ?? st.state ?? 'unknown') : 'absent',
    };
  });
}

/**
 * Open Renovate PRs that a REQUIRED context is currently blocking (item #485).
 *
 * WHY THIS READ WAS MISSING AND WHAT IT COST. This digest read exactly one context —
 * `renovate/stability-days`, which is ADVISORY — and rendered it in a table whose only verdict
 * column says `success`. On 2026-09-18 at 11:57:15Z run 3562 posted "✅ Healthy" to item #311 while
 * `main` had been failing a required gate since 07:02:22Z (five hours) and listed PR #478, which was
 * unmergeable on exactly that failure, under a column reading `success`. The digest was not wrong
 * about what it looked at. It looked at the wrong thing.
 *
 * This is the SECOND occurrence with a DIFFERENT cause — the digest previously reported Healthy with
 * two red Renovate PRs on 2026-09-04 (runbook §5). That one was about PRs being red; the sweep half
 * of this item is about `main` being red. Neither fix covers the other, so both are here.
 *
 * @param {object[]} prs open Renovate PRs
 * @param {Record<string, object[]>} statusesBySha the combined-status list per head sha
 * @param {string[]|null} requiredGlobs from branch protection; null means "could not read"
 * @returns {{number:number,title:string,contexts:string[]}[]} one row per blocked PR
 */
export function blockedRequiredRows(prs, statusesBySha, requiredGlobs) {
  // null means the protection read failed. Returning [] would render "nothing is blocked", which is
  // precisely the absence-reads-as-health fault this whole file exists to prevent — so the caller
  // reports the unknown instead, and this never manufactures a clean answer from a failed read.
  if (!Array.isArray(requiredGlobs) || requiredGlobs.length === 0) return [];
  const out = [];
  for (const pr of prs) {
    const statuses = statusesBySha[pr.head?.sha] ?? [];
    if (!statuses.length) continue;
    // Reuse the gate logic verbatim rather than re-deriving it — a second, subtly different notion
    // of "required" is how the hand-maintained mirror drifted in the first place.
    const verdict = computeMergeVerdict(statuses, { requiredGlobs, event: 'pull_request' });
    const blocking = verdict.gate?.blocking ?? verdict.blocking ?? [];
    if (blocking.length) {
      out.push({ number: pr.number, title: pr.title, contexts: blocking.map((c) => c.job ?? c.context) });
    }
  }
  return out;
}

/**
 * The newest SCHEDULED run of a workflow, from a page of the runs API (item #485).
 *
 * THE #418 TRAP, RE-MEASURED 2026-09-19 AND STILL TRUE: the runs API reports `event` = "push" on
 * every scheduled run. It is NOT the trigger. The same record carries `trigger_event` = "schedule",
 * and that is the field to filter on. Filtering on `event` finds nothing and reads as "the sweep
 * never ran".
 *
 * FOUR MEASURED QUIRKS OF THIS ENDPOINT, recorded so they are not re-derived (2026-09-19, Forgejo
 * 15.0.3+gitea-1.22.0). They are the reason the caller's query looks over-specified:
 *   1. `?limit=N` ALONE IS IGNORED — `?limit=3` returned all 3614 runs (371 KB). It works only when
 *      paired with `?page=`.
 *   2. `?trigger_event=schedule` IS SILENTLY IGNORED and returns the UNFILTERED set — 3614 runs
 *      across every workflow. An unknown filter reading as "matched everything" is the same trap
 *      the label filters have; this is why the filter below is applied CLIENT-SIDE.
 *   3. `?workflow_id=<file>` IS a real server-side filter, and the value is the workflow FILE NAME.
 *   4. `/actions/workflows/<file>/runs` is 404 on this build — it does not exist.
 *
 * @param {object[]} runs a page of workflow_runs
 * @param {string} workflowId the workflow FILE NAME, e.g. 'infra-image-scan.yml'
 * @returns {object|null} the newest scheduled run, or null when the page carries none
 */
export function selectNewestScheduledRun(runs, workflowId) {
  const matching = (runs ?? []).filter(
    (r) => r?.workflow_id === workflowId && r?.trigger_event === 'schedule',
  );
  if (!matching.length) return null;
  // The API returns newest-first, but sort explicitly rather than relying on it: an ordering change
  // would silently report a months-old sweep as this week's posture.
  return matching.sort((a, b) => Date.parse(b.started ?? 0) - Date.parse(a.started ?? 0))[0];
}

/**
 * `main`'s CURRENT sweep posture — the newest run of the workflow ON `main`, by schedule OR push.
 *
 * WHY THE SCHEDULED RUN ALONE IS NOT THE ANSWER, measured 2026-09-25. The 04:00 cron (run 3946) went
 * red on ONE finding; it was allowlisted and merged at 12:23Z, and the same gate then passed on
 * `main` at 12:33Z (run 3975, a push run, sha 09247f3d). Reading only the scheduled run reports
 * `❌ main is failure` for the six days until the next cron, on a `main` that is green. That is this
 * digest's founding fault in mirror image: item #485 was absence read as health, this is a stale
 * verdict read as live. Both are the digest reporting something other than the posture.
 *
 * A PUSH RUN IS AN EQUALLY AUTHORITATIVE VERDICT, which is what makes this sound rather than merely
 * cheerier. `infra-image-scan.yml` runs the FULL, un-path-gated sweep on every non-`pull_request`
 * event — the path filter is on the push TRIGGER (whether the workflow starts), not on the scan's
 * scope. So a green push run scanned the same image set the cron does. What the push trigger cannot
 * promise is that it ever fires, which is exactly why the cron exists and stays the safety net.
 *
 * `prettyref` IS THE BRANCH DISCRIMINATOR, and it is load-bearing. `head_branch` is null on every
 * run measured on this build; `prettyref` carries `main`, a branch name, or `#557` for a pull
 * request. Without it this would happily adopt a push run on `renovate/docker-base-images` (run
 * 3959, red) or on a feature branch (3965, green) as `main`'s posture — reporting some other
 * branch's verdict as the one every PR inherits, in either direction.
 *
 * Fails closed exactly as before: no usable run is `null`, which `sweepVerdict` renders UNKNOWN and
 * never a pass.
 *
 * @param {object[]} runs a page of workflow_runs
 * @param {string} workflowId the workflow FILE NAME
 * @param {string} [branch] the default branch as `prettyref` spells it
 * @returns {object|null} the newest qualifying run on that branch, or null
 */
export function selectNewestMainSweepRun(runs, workflowId, branch = 'main') {
  const matching = (runs ?? []).filter(
    (r) => r?.workflow_id === workflowId
      && r?.prettyref === branch
      && (r?.trigger_event === 'schedule' || r?.trigger_event === 'push'),
  );
  if (!matching.length) return null;
  return matching.sort((a, b) => Date.parse(b.started ?? 0) - Date.parse(a.started ?? 0))[0];
}

/**
 * Turn that run into a verdict (item #485).
 *
 * `status` carries the TERMINAL verdict on this forge — `conclusion` is undefined on every run
 * measured. Verified against the three runs item #485 names: 3521/failure, 2132/failure,
 * 1948/failure.
 *
 * `null` in means the page carried no scheduled run. That is an UNKNOWN, never a pass: a sweep this
 * digest could not find is exactly the silence it exists to break.
 */
export function sweepVerdict(run, superseded = null) {
  if (!run) {
    return {
      state: 'unknown',
      text: 'no run of this workflow found on `main` in the page read — the sweep may not have run, or the page did not reach back far enough',
    };
  }
  const status = String(run.status ?? '').toLowerCase();
  // NAME THE EVENT. A reader must be able to tell the un-path-gated weekly cron from a push run that
  // happened to touch an infra path, because only the cron is guaranteed to have run at all.
  const trigger = run.trigger_event === 'schedule' ? 'weekly cron' : `${run.trigger_event ?? 'unknown'} run`;
  const where = `run ${run.id} (${trigger}, ${run.started ?? 'unknown time'}, ${String(run.commit_sha ?? '').slice(0, 8)})`;
  // A green push run that SUPERSEDES a red cron is the 2026-09-25 case, and the superseded verdict is
  // reported rather than dropped: "it was red at 04:00 and a fix landed" is the useful sentence, and
  // silently replacing one verdict with the other is how a digest starts hiding things again.
  const supersededText = superseded
    ? ` — supersedes the ${superseded.trigger_event === 'schedule' ? 'weekly cron' : 'earlier'} run ${superseded.id}`
      + ` (${superseded.started ?? 'unknown time'}), which was ${String(superseded.status ?? '<unset>').toUpperCase()}`
    : '';
  if (status === 'failure') return { state: 'failure', text: `${where} is FAILURE${supersededText}`, run, superseded };
  if (status === 'success') return { state: 'success', text: `${where} is success${supersededText}`, run, superseded };
  return { state: 'unknown', text: `${where} reports status=${run.status ?? '<unset>'}`, run, superseded };
}

/**
 * Item #1124 — did Renovate's weekly WINDOW run happen, and how did it end?
 *
 * The run judges its own lock-file channel (renovate-verdict.mjs fails it when the channel is not
 * scheduled, starved, rejected or absent), so a red window run already carries that verdict. What
 * the run can never report is that it DID NOT RUN — a disabled schedule, a dead runner, a workflow
 * error before the first step. Only a job that runs after the window can see that absence.
 *
 * Feature 117 (research R3): renovate.yml runs an `advisory-check` job before `renovate`, and a known
 * advisory turns that job, and so the RUN, red while Renovate ran fine. So the verdict is the
 * `renovate` JOB's outcome when `jobs` (rows of /actions/tasks) carry it: same workflow, run_number
 * equal to the run's index_in_repo, name `renovate`. Without such a row the run status stands.
 *
 * @param {object[]} runs a page of workflow_runs for renovate.yml (newest-first, but re-sorted)
 * @param {{timezone: string, hours: Set<number>, dow: Set<number>}} window parseWindow(renovate.json)
 * @param {object[]|null} jobs rows of /actions/tasks, or null when they could not be read
 * @returns {{state: 'success'|'failure'|'absent'|'unknown', text: string, run?: object}}
 */
export function windowRunVerdict(runs, window, now = new Date(), maxAgeDays = WINDOW_RUN_MAX_AGE_DAYS, jobs = null) {
  const cutoff = now.getTime() - maxAgeDays * 864e5;
  const inside = (runs ?? []).filter(
    (r) => r?.workflow_id === RENOVATE_WORKFLOW
      && r?.trigger_event === 'schedule'
      && r?.prettyref === PROTECTED_BRANCH
      && Date.parse(r?.started ?? '') >= cutoff
      && inWindow(r.started, window),
  ).sort((a, b) => Date.parse(b.started) - Date.parse(a.started));
  if (!inside.length) {
    return {
      state: 'absent',
      text: `no scheduled \`${RENOVATE_WORKFLOW}\` run on \`main\` started inside the lockFileMaintenance window in the last ${maxAgeDays} days — the weekly window run did not happen`,
    };
  }
  const run = inside[0];
  const ofRun = (name) => (jobs ?? []).find(
    (j) => j?.name === name && j?.workflow_id === RENOVATE_WORKFLOW && run.index_in_repo !== undefined && j?.run_number === run.index_in_repo,
  );
  const renovateJob = ofRun('renovate');
  const advisoryJob = ofRun('advisory-check');
  const status = String(renovateJob?.status ?? run.status ?? '').toLowerCase();
  const advisoryNote = advisoryJob && String(advisoryJob.status).toLowerCase() !== 'success'
    ? ` (its advisory-check job is ${String(advisoryJob.status).toUpperCase()}: a dependency advisory on main, not a Renovate failure)`
    : '';
  const where = `run ${run.id} (${run.started})${renovateJob ? ', judged by its renovate job' : ''}${advisoryNote}`;
  if (status === 'success') return { state: 'success', text: `${where} succeeded — its verdict step passed, lock-file channel included`, run, advisoryJob };
  if (status === 'failure') return { state: 'failure', text: `${where} FAILED — its verdict step names why (lock-file channel, repository result or an ERROR)`, run, advisoryJob };
  return { state: 'unknown', text: `${where} reports status=${run.status ?? '<unset>'}`, run, advisoryJob };
}

/**
 * Item #1295: the window run's job rows, paged. `/actions/tasks` is repository-wide and newest-first, so after a busy
 * window (the five window PRs' CI) the run's jobs sit pages deep by the time the digest runs; one page read them as
 * absent. Rows carry `run_number` = the run's repository-wide index, and a run's jobs are created together, so paging
 * stops at the first page that reaches a row OLDER than the run (or a short page, or `maxPages`).
 *
 * A failed page read returns null — "could not read", so the run status stands and the advisory line says
 * "not available" — never a partial set presented as complete.
 *
 * @param {(method: string, path: string) => Promise<any>} call the forge call
 * @param {string} base `/repos/<owner>/<repo>`
 * @param {object|undefined} run the window run (windowRunVerdict's `run`), with `index_in_repo`
 * @returns {Promise<object[]|null>} the run's renovate.yml job rows ([] when none were found), or null on a failed read
 */
export async function readWindowRunJobs(call, base, run, maxPages = 20) {
  const target = run?.index_in_repo;
  if (target === undefined || target === null) return [];
  const rows = [];
  try {
    for (let page = 1; page <= maxPages; page++) {
      const batch = (await call('GET', `${base}/actions/tasks?page=${page}&limit=50`))?.workflow_runs ?? [];
      rows.push(...batch.filter((j) => j?.workflow_id === RENOVATE_WORKFLOW && j?.run_number === target));
      if (batch.length < 50 || batch.some((j) => typeof j?.run_number === 'number' && j.run_number < target)) break;
    }
  } catch (err) {
    console.error(`[renovate-health] could not read the job rows, judging the window run by its run status: ${err.message}`);
    return null;
  }
  return rows;
}

// ── Feature 117 (Story 8): the six sections and the trailer (research R9, R11) ─────────────────────

/**
 * Shared failure (FR-023): the contexts that more than half of >=2 open Renovate PRs fail, through the SAME function
 * the automerge controller uses (lib/automerge-recovery.mjs sharedFailures), exported once and not copied.
 * `checks` is one `{ code, failed[] }` per open Renovate PR. Returns the digest lines, or [] when nothing is shared.
 */
export function sharedFailureSection(checks) {
  const shared = sharedFailures(checks ?? []);
  if (!shared.length) return [];
  return [
    `❌ **Shared failure** — ${shared.map((s) => `\`${s.cause}\` fails on ${s.count} of ${s.of} open Renovate PRs`).join('; ')}. ` +
      'One cause on main is holding the whole batch: trace it, then fix it on main, accept it in ' +
      '`security/sast/allowlist.yaml`, or hold the member (runbook "Weekly triage").',
    '',
  ];
}

/** The dashboard sections whose unticked boxes are updates still WAITING (FR-024). Open is not waiting. */
export const WAITING_SECTIONS = ['Rate-Limited', 'Awaiting Schedule', 'Pending Approval', 'Pending Status Checks'];

export function waitingCount(dashboardBody) {
  return parseCheckboxes(dashboardBody ?? '').filter((b) => !b.checked && WAITING_SECTIONS.includes(b.section)).length;
}

const HEALTH_TRAILER = /<[!]-- renovate-health: waiting=(\d+) routine=(\d+) -->/;

/** The newest digest trailer among item #311's comments (oldest first), or null before the first one. */
export function parseHealthTrailer(comments) {
  let found = null;
  for (const c of comments ?? []) {
    const m = HEALTH_TRAILER.exec(c?.body ?? '');
    if (m) found = { waiting: Number(m[1]), routine: Number(m[2]) };
  }
  return found;
}

export function healthTrailer({ waiting, routine }) {
  return `<!-- renovate-health: waiting=${waiting} routine=${routine} -->`;
}

export function waitingSection(count, previous) {
  if (!previous) return `**Waiting**: ${count} waiting update(s) on the dashboard (first count: no previous digest carries one).`;
  const d = count - previous.waiting;
  const delta = d === 0 ? 'unchanged' : d > 0 ? `+${d}, growing` : `−${-d}`;
  return `**Waiting**: ${count} waiting update(s) on the dashboard (${delta} since the last digest's ${previous.waiting}).`;
}

/**
 * The pre-window advisory check (FR-028): the Friday run's `advisory-check` job, judged by the `dependency-advisories`
 * status it posts (success, failure or error). A missing or unfinished job, or no status, is "not available" — never a
 * pass, because a check that did not run proves nothing.
 */
export function preWindowAdvisory({ job, status }) {
  const finished = job && ['success', 'failure'].includes(String(job.status).toLowerCase());
  if (!finished || !['success', 'failure', 'error'].includes(status)) {
    return { state: 'not available', text: job ? (finished ? 'the advisory-check job finished but posted no `dependency-advisories` verdict' : `the advisory-check job is ${job.status}, with no verdict yet`) : 'the window run has no advisory-check job' };
  }
  const text = {
    success: 'no known advisory in any lockfile',
    failure: 'a known advisory is in a lockfile: its backlog item is filed (one per advisory)',
    error: 'an advisory source could not be read, so the check could not tell',
  }[status];
  return { state: status, text };
}

/** The automerge ledger's comments since `since`, each once (the forge ignores `page` here: item #1384). */
export function readLedgerComments(call, base, item, since) {
  return readAllPages((page) => call('GET', `${base}/issues/${item}/comments?since=${since}&limit=50&page=${page}`));
}

/**
 * The week's automatic merges and deploys from the ledger, and its state (FR-040). Feature 118 (FR-012): only
 * `author`'s (policy accounts.automerge) records are counted. Item #1300: `openPrs` given, it also lists each open PR
 * whose CURRENT head carries a `failed` record — red on its own change, waiting for a fix or a person — which used to
 * sit unnoticed for most of a day.
 */
export function automergeSection({ issue, comments, now = new Date(), author, openPrs = [] }) {
  if (!issue) return ['**Automatic merging**: the ledger item could not be read — UNKNOWN.'];
  if (issue.state !== 'open') return [`**Automatic merging**: off — ledger #${issue.number} is ${issue.state} (the kill switch).`];
  const labels = new Set((issue.labels ?? []).map((l) => l.name ?? l));
  const since = now.getTime() - 7 * 864e5;
  const week = (comments ?? []).filter((c) => Date.parse(c.created_at ?? '') >= since);
  const recs = ledger.readRecords(week, { author }).records;
  const merged = recs.filter((r) => r.kind === 'merged');
  const deploys = new Map(recs.filter((r) => r.kind === 'deploy').map((r) => [r.merge, r]));
  const lines = [];
  if (labels.has(ledger.PAUSED)) lines.push(`⏸️ **Automatic merging is PAUSED** (\`${ledger.PAUSED}\` on #${issue.number}): nothing merges, retries or ticks until a person removes the label.`);
  if (labels.has(ledger.STOPPED)) lines.push(`🛑 **Automatic merging is STOPPED** (\`${ledger.STOPPED}\` on #${issue.number}): a deploy after an automatic merge failed. Read its \`deploy\` record and fix forward; the next good deploy on main clears it.`);
  lines.push(`**Automatic merges this week**: ${merged.length}${merged.length ? ':' : '.'}`);
  for (const m of merged) {
    const d = deploys.get(m.merge);
    lines.push(`- #${m.pr} \`${m.branch}\` → \`${String(m.merge).slice(0, 12)}\`, deploy: ${d ? `${d.outcome}${d.run ? ` (run ${d.run})` : ''}` : 'not recorded yet'}`);
  }
  const red = (openPrs ?? []).map((p) => ({ p, r: recs.find((r) => r.kind === 'failed' && String(r.pr) === String(p.number) && r.head === p.head?.sha) })).filter((x) => x.r);
  if (red.length) {
    lines.push(`❌ **Eligible PRs red on their own change**: ${red.length} — each needs a fix (on main, which the controller then rebases it onto) or a person:`);
    for (const { p, r } of red) lines.push(`- #${p.number} \`${p.head.ref}\` at \`${String(p.head.sha).slice(0, 12)}\`: fails ${String(r.cause).split(',').map((c) => `\`${c}\``).join(', ')}`);
  }
  return lines;
}

/**
 * Item #1283 — the automerge controller's passes this week, from its workflow runs on `main`.
 *
 * Why here: BELAY's controller (the same code) failed ~70 passes in a row with one deduplicated ledger comment as the
 * only trace — no commit status, so `ci-status failure` never showed it, and the weekly report did not either. A
 * run's `status` carries the terminal verdict on this forge (see sweepVerdict). Scheduled AND dispatched runs count:
 * both are passes. A gap between consecutive passes longer than CONTROLLER_GAP_HOURS is reported too, since a
 * gap (the forge down, or its scheduler skipping runs) is a pass that silently did not happen.
 *
 * Item #1321: failures that each recovered on the next pass are a `warning`: shown, but not counted against a healthy
 * week (one hung pass on 2026-12-19 read as "failing" for 7 days). Two in a row, or a failed newest pass, are `failing`.
 *
 * @param {object[]|null} runs workflow_runs for dependency-automerge.yml (any order); null when they could not be read
 * @returns {{state: 'ok'|'warning'|'failing'|'absent'|'unknown', lines: string[]}}
 */
export function controllerPassesSection(runs, now = new Date()) {
  if (!Array.isArray(runs)) return { state: 'unknown', lines: ['⚠️ **Automerge controller passes**: its runs could not be read — UNKNOWN.'] };
  const week = runs
    .filter((r) => r?.workflow_id === CONTROLLER_WORKFLOW && r?.prettyref === PROTECTED_BRANCH && inWeek(r.started, now))
    .sort((a, b) => Date.parse(a.started) - Date.parse(b.started));
  if (!week.length) {
    return { state: 'absent', lines: [`❌ **Automerge controller passes**: no \`${CONTROLLER_WORKFLOW}\` run on \`main\` in the last 7 days — the controller did not run.`] };
  }
  const failed = week.filter((r) => String(r.status).toLowerCase() === 'failure');
  let streak = 0;
  let longest = 0;
  for (const r of week) {
    streak = String(r.status).toLowerCase() === 'failure' ? streak + 1 : 0;
    longest = Math.max(longest, streak);
  }
  let gap = { hours: 0, after: null };
  for (let i = 1; i < week.length; i += 1) {
    const hours = (Date.parse(week[i].started) - Date.parse(week[i - 1].started)) / 36e5;
    if (hours > gap.hours) gap = { hours, after: week[i - 1] };
  }
  const newest = week.at(-1);
  const down = longest > 1 || newest === failed.at(-1);
  // The job limit kills the digest step too, so such a pass has no digest to read.
  const killed = failed.filter((r) => Date.parse(r.stopped) - Date.parse(r.started) >= CONTROLLER_JOB_LIMIT_MINUTES * 6e4);
  const killedNote = `killed at the ${CONTROLLER_JOB_LIMIT_MINUTES}-minute job limit, so it has no failure digest`;
  const why = failed.length > killed.length
    ? ' Its failure digest names why; a `skipped` record on the ledger with outcome `protection-unreadable` means it could not read branch protection.'
    : '';
  const lines = [];
  if (down) {
    const killedText = killed.length ? ` Run ${killed.at(-1).id} was ${killedNote}.` : '';
    lines.push(`❌ **Automerge controller passes**: ${failed.length} of ${week.length} FAILED this week (longest run of failures: ${longest}; newest pass: run ${newest.id}, ${String(newest.status).toLowerCase()}).${killedText}${why}`);
  } else if (failed.length) {
    const named = failed.map((r) => `run ${r.id}${killed.includes(r) ? ` (${killedNote})` : ''}`).join(', ');
    lines.push(`⚠️ **Automerge controller passes**: ${failed.length} of ${week.length} failed this week, and each recovered on the next pass (newest pass: run ${newest.id}, success). Failed: ${named}.${why}`);
  } else {
    lines.push(`**Automerge controller passes**: ${week.length} this week, none failed.`);
  }
  if (gap.hours > CONTROLLER_GAP_HOURS) {
    lines.push(`⚠️ **Automerge controller schedule gap**: ${gap.hours.toFixed(1)} hours without a pass after run ${gap.after.id} (${gap.after.started}) — the forge was down or its scheduler skipped runs. If that was not planned maintenance, dispatch a pass by hand.`);
  }
  const state = down || gap.hours > CONTROLLER_GAP_HOURS ? 'failing' : failed.length ? 'warning' : 'ok';
  return { state, lines };
}

const inWeek = (at, now) => {
  const t = Date.parse(at ?? '');
  return Number.isFinite(t) && t >= now.getTime() - 7 * 864e5 && t <= now.getTime();
};

/**
 * Feature 118 (FR-014): the week's records ignored for who posted them. Ledger trailers not posted by
 * accounts.automerge, and ci-digest comments on renovate/* PRs not posted by accounts.ciDigest, created in the
 * last 7 days. `prComments` is one `{ number, ref, comments }` per renovate/* PR updated in the week.
 * @returns data-model "Ignored record" entries, ledger first
 */
export function ignoredForWeek({ ledgerComments = [], prComments = [], accounts, now = new Date() }) {
  const out = ledger.readRecords(ledgerComments, { author: accounts.automerge }).ignored.filter((r) => inWeek(r.at, now));
  for (const { number, ref, comments } of prComments) {
    if (!String(ref ?? '').startsWith(BRANCH_PREFIX)) continue;
    for (const c of comments ?? []) {
      const d = parseDigest(c?.body);
      const login = c?.user?.login ?? null;
      if (!d || login === accounts.ciDigest || !inWeek(c?.created_at, now)) continue;
      out.push({ source: 'ci-digest', kind: d.job, author: login, url: c?.html_url ?? null, at: c?.created_at ?? null, pr: number });
    }
  }
  return out;
}

const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** The ignored-records section (always present): a count by source and a linked line each, `none`, or UNKNOWN. */
export function ignoredSection(ignored) {
  const head = '### Ignored records';
  if (!Array.isArray(ignored)) return [head, 'Ignored for who posted them this week: UNKNOWN — the ledger or the PR comments could not be read.'];
  if (!ignored.length) return [head, 'Ignored for who posted them this week: none'];
  const ledgerN = ignored.filter((r) => r.source === 'ledger').length;
  const digestN = ignored.length - ledgerN;
  const parts = [ledgerN ? plural(ledgerN, 'ledger record') : null, digestN ? plural(digestN, 'CI failure digest') : null].filter(Boolean);
  const lines = [head, `Ignored for who posted them this week: ${ignored.length} (${parts.join(', ')})`];
  for (const r of ignored) {
    lines.push(r.source === 'ledger'
      ? `- ledger record \`${r.kind}\` by @${r.author ?? 'unknown'}: ${r.url ?? '(no link)'}`
      : `- CI failure digest \`${r.kind}\` on #${r.pr} by @${r.author ?? 'unknown'}: ${r.url ?? '(no link)'}`);
  }
  return lines;
}

/**
 * Feature 118 (FR-020): open PRs opened by accounts.dependencyBot that carry the automerge/non-bot-work label: a
 * person's fix is on them, so nothing rebuilds them and a person decides. Always present: `none` when empty.
 */
export function nonBotWorkSection(prs, accounts) {
  const head = '### Bot pull requests carrying non-bot work';
  const hits = (prs ?? []).filter((p) => p?.state !== 'closed' && p?.user?.login === accounts?.dependencyBot
    && (p.labels ?? []).some((l) => (l?.name ?? l) === ledger.NON_BOT_WORK));
  if (!hits.length) return [head, 'Bot pull requests carrying non-bot work: none'];
  return [head, ...hits.map((p) => `- #${p.number} ${p.head?.ref ?? ''}`)];
}

/** The routine branches (research R5): four groups and the lockfile refresh. */
export const ROUTINE_BRANCHES = ['renovate/ci-tooling', 'renovate/docker-images', 'renovate/digest-pins', 'renovate/patch-and-minor', 'renovate/lock-file-maintenance'];
export const ROUTINE_CAP = 5;
const isLockFile = (branch) => /^renovate\/lock-file-maintenance(-|$)/.test(branch);

/**
 * Item #1338: a PR's branch name. Once a merged PR's branch is deleted the forge reports `head.ref` as
 * `refs/pull/<n>/head` and only `head.label` keeps the name (ci-status.mjs documents the same trap).
 */
export function prBranch(p) {
  const ref = String(p?.head?.ref ?? '');
  if (ref && !ref.startsWith('refs/pull/')) return ref;
  const label = String(p?.head?.label ?? '').replace(/^[^:]+:/, '');
  return label || ref;
}

const isSecurityPr = (p) => (p?.labels ?? []).some((l) => (l?.name ?? l) === 'security');
const isMajorBranch = (branch) => /(^|[-/])majors?(-|$)/.test(branch);

/**
 * Routine PRs of the most recent window against the cap of 5 (SC-005). Item #1338: EVERY PR the bot
 * opened in the window counts, merged or not and on any branch, because each one spent the window's
 * budget; only the bot's own PRs count (a person's PR on a bot branch does not), and security fixes and
 * majors are excluded as SC-005 says. `draining` is the window's PRs still open: the window is not
 * finished until they merge or close, so the report must not read it as final.
 *
 * @param {object[]} prs this week's open and closed Renovate PRs
 * @param {{accounts: {dependencyBot: string}, window: object, now?: Date}} opts window = parseWindow(renovate.json)
 */
export function routineCount(prs, { accounts, window, now = new Date() }) {
  const since = now.getTime() - 7 * 864e5;
  const routine = (prs ?? []).filter((p) => {
    const created = Date.parse(p?.created_at ?? '');
    return p?.user?.login === accounts?.dependencyBot
      && created >= since && created <= now.getTime() && inWindow(p.created_at, window)
      && !isSecurityPr(p) && !isMajorBranch(prBranch(p));
  });
  const count = routine.length;
  const extra = routine.map(prBranch).filter((b) => !ROUTINE_BRANCHES.includes(b));
  const exceeded = count > ROUTINE_CAP;
  const reason = exceeded
    ? `${count} routine PRs, over the cap of ${ROUTINE_CAP}${extra.length ? `: outside the five groups — ${extra.map((b) => `\`${b}\``).join(', ')}` : ''}`
    : '';
  const draining = routine
    .filter((p) => p.state !== 'closed' && !p.merged)
    .map((p) => ({ number: p.number, branch: prBranch(p), lockFile: isLockFile(prBranch(p)) }));
  return { count, cap: ROUTINE_CAP, exceeded, reason, draining };
}

/** Item #1338: the window's still-open PRs, named, so an unfinished window is never reported as final. */
export function drainingLine(routine) {
  const open = routine?.draining ?? [];
  if (!open.length) return '**Window**: finished — every PR it opened has merged or closed.';
  const lock = open.find((d) => d.lockFile);
  return `**Window**: ⏳ still draining — ${open.length} of its PRs open: ${open.map((d) => `#${d.number} \`${d.branch}\``).join(', ')}.` +
    (lock ? ` The lock-file refresh (#${lock.number}) was opened and is waiting to merge: not starved.` : '') +
    ' Counts above are not final.';
}

// ── Feature 121 (US3): the digest record ─────────────────────────────────────────────────────────

/** The recorder runs every 12 h: one missed run leaves a 24 h hole, and a slow runner stays well under this. */
export const RECORDER_GAP_HOURS = 18;
/** Renovate's `minimumReleaseAge` for the record (renovate.json), and SC-005's limit for a pin left behind. */
const MATURE_DAYS = 3;
const PIN_BEHIND_DAYS = 10;

/** What the recorder did this week, as warning lines; empty = it ran on time and read every image. */
function recorderFindings(runs, now) {
  const week = now.getTime() - 7 * 864e5;
  const ordered = runs.filter((r) => !Number.isNaN(Date.parse(r?.at))).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  if (!ordered.length) return ['the run log is empty: no run recorded'];
  const findings = [];
  const hours = (from, to) => (to - Date.parse(from)) / 36e5;
  const since = hours(ordered[0].at, now.getTime());
  if (since > RECORDER_GAP_HOURS) findings.push(`no run for ${Math.round(since)} h, since \`${ordered[0].at}\``);
  ordered.forEach((r, i) => {
    if (Date.parse(r.at) < week) return;
    if (r.outcome !== 'ok') {
      findings.push(`\`${r.at}\` ${r.outcome}: ${(r.errors ?? []).map((e) => `\`${e.image}\` (${e.reason})`).join('; ') || 'no reason logged'}`);
    }
    const before = ordered[i + 1];
    const gap = before ? hours(before.at, Date.parse(r.at)) : 0;
    if (gap > RECORDER_GAP_HOURS) findings.push(`no run for ${Math.round(gap)} h before \`${r.at}\``);
  });
  return findings;
}

/**
 * Whether the digest recorder worked this week, and per pinned image the pin's age, the newest recorded digest and
 * the newest one old enough to be proposed (FR-010). A silent recorder would otherwise read as "nothing to update".
 *
 * @param {object} input
 * @param {{image: string, digest: string, stamp: string|null}[]} input.pins
 * @param {Map<string, {releases: object[]}|Error|null>} input.records by image; null = none yet, Error = unreadable
 * @param {object[]|null} input.runs the run log, null when the data branch could not be read
 * @param {Map<string, string>} input.excluded image → reason
 */
export function maturedDigestsSection({ pins, records, runs, excluded, now = new Date(), protection = [] }) {
  const lines = ['**Matured digests (feature 121)**', '', ...protection];
  if (!runs) {
    return { state: 'unknown', lines: [...lines, '- ⚠️ The digest record could not be read, so whether the recorder ran is unknown.'] };
  }
  const findings = recorderFindings(runs, now);
  lines.push(...(findings.length ? findings.map((f) => `- ⚠️ Recorder: ${f}.`) : [`- Recorder: ${runs.filter((r) => Date.parse(r.at) >= now.getTime() - 7 * 864e5).length} runs this week, on time, every image read.`]));

  const days = (stamp) => (now.getTime() - Date.parse(isoOf(stamp))) / 864e5;
  const cell = (r) => (r ? `\`${r.digest.slice(7, 14)}\` ${Math.floor(days(r.version))} d` : 'none');
  const rows = [];
  let unreadable = 0;
  let left = 0;
  const unique = [...new Map(pins.map((p) => [`${p.image}@${p.digest}`, p])).values()].sort((a, b) => (a.image < b.image ? -1 : a.image > b.image ? 1 : 0));
  for (const p of unique) {
    const name = `\`${p.image.replace(/^docker\.io\/(library\/)?/, '')}\``;
    const own = p.stamp ? cell({ digest: p.digest, version: p.stamp }) : `\`${p.digest.slice(7, 14)}\` no stamp`;
    const rec = records.get(p.image);
    if (excluded.has(p.image)) {
      rows.push(`| ${name} | ${own} | excluded: ${excluded.get(p.image)} | |`);
    } else if (rec instanceof Error) {
      unreadable++;
      rows.push(`| ⚠️ ${name} | ${own} | record unreadable: ${rec.message} | |`);
    } else if (!rec) {
      rows.push(`| ${name} | ${own} | no record yet | |`);
    } else {
      const newestFirst = [...rec.releases].sort((a, b) => (a.version < b.version ? 1 : -1));
      const ready = newestFirst.find((r) => days(r.version) >= MATURE_DAYS);
      const behind = ready && p.stamp && ready.version > p.stamp && days(p.stamp) > PIN_BEHIND_DAYS;
      if (behind) left++;
      rows.push(`| ${behind ? '⚠️ ' : ''}${name} | ${own} | ${cell(newestFirst[0])} | ${cell(ready)} |`);
    }
  }
  if (rows.length) {
    if (left) {
      lines.push(`- ⚠️ ${left} pin(s) over ${PIN_BEHIND_DAYS} days old although a newer digest has aged ${MATURE_DAYS} days, marked below. Expected for an image held on purpose.`);
    }
    lines.push(
      '',
      'Ages in days (d), counted from when a digest was pushed or first recorded, whichever is later.',
      '',
      `| Image | Pinned | Newest recorded | Newest aged ${MATURE_DAYS} days |`,
      '|---|---|---|---|',
      ...rows,
    );
  }
  const unprotected = protection.some((l) => l.includes('⚠️'));
  return { state: findings.length || unreadable || unprotected ? 'failing' : 'ok', lines };
}

/**
 * Item #1336: the data branch's protection, as digest lines. It is what makes the recorder's author check
 * mean anything: the author is the account the forge attributes a commit to, which a person with write
 * access can imitate by committing under the bot's email. So push must be the bot's alone. Every line that is
 * not the first is a ⚠️; an unreadable protection says so and never reads as a pass.
 * @param {object[]|null} protections /branch_protections, or null when it could not be read
 */
export function recordProtectionLines(protections, bot) {
  if (!Array.isArray(protections)) return [`- ⚠️ Protection of \`${RECORD_BRANCH}\` could not be read, so it is NOT verified.`];
  const rule = protections.find((r) => (r?.rule_name ?? r?.branch_name) === RECORD_BRANCH);
  if (!rule) return [`- ⚠️ \`${RECORD_BRANCH}\` has NO branch protection: anyone with write access can push to it, under the bot's name.`];
  const problems = [];
  if (!rule.enable_push) problems.push('push is disabled, so the recorder cannot write');
  if (!rule.enable_push_whitelist) problems.push('push is not restricted to named accounts');
  const others = (rule.push_whitelist_usernames ?? []).filter((u) => u !== bot);
  if (rule.enable_push_whitelist && !(rule.push_whitelist_usernames ?? []).includes(bot)) problems.push(`${bot} is not allowed to push`);
  if (others.length) problems.push(`other accounts may push: ${others.join(', ')}`);
  if ((rule.push_whitelist_teams ?? []).length) problems.push(`teams may push: ${rule.push_whitelist_teams.join(', ')}`);
  if (rule.push_whitelist_deploy_keys) problems.push('deploy keys may push');
  if (rule.apply_to_admins === false) problems.push('repository admins are exempt (`apply_to_admins` is off)');
  if (rule.enable_force_push === true) problems.push('force push is allowed');
  if (!problems.length) return [`- Protection of \`${RECORD_BRANCH}\`: push restricted to ${bot}, admins included.`];
  return problems.map((p) => `- ⚠️ Protection of \`${RECORD_BRANCH}\`: ${p}.`);
}

/** The section's inputs, read from this checkout and the data branch. An unreadable branch gives `runs: null`. */
async function readMaturedDigests(root) {
  const read = gitBranchReader(root);
  const pins = readPins(root);
  const records = new Map();
  let runs = null;
  try {
    const text = await read(RUNS_PATH);
    runs = text === null ? [] : JSON.parse(text).runs;
    if (!Array.isArray(runs)) throw new Error(`${RUNS_PATH} is not a run log`);
    const readRecord = gitRecordReader(root, read);
    for (const p of pins) if (!records.has(p.image)) records.set(p.image, await readRecord(recordPath(p)).catch((err) => err));
  } catch (err) {
    console.error(`[renovate-health] could not read the digest record: ${err.message}`);
    runs = null;
  }
  return { pins, records, runs, excluded: readExclusions(root) };
}

export const MOBILE_STALE_DAYS = 14;
const MOBILE_RESULTS_SOURCE = 'logs/step:maestro-agent-results';
const MOBILE_MODEL_LINE = /^model-decision \(non-blocking\): passed=\d+ failed=\d+/m;

/** Whether an app-e2e bundle manifest carries mobile model-decision results (scripts/mobile-agent-results.mjs). */
export function hasMobileModelResults(manifest) {
  return (manifest?.files ?? []).some((f) => f?.path === MOBILE_RESULTS_SOURCE && MOBILE_MODEL_LINE.test(String(f.text ?? '')));
}

/** Mobile model-decision freshness (US4-AC5, R11): the newest main run that published those results. */
export function mobileFreshness(newest, now = new Date()) {
  if (!newest?.date) {
    return { state: 'unknown', text: `no main run in reach published mobile model-decision results — treat it as stale (over ${MOBILE_STALE_DAYS} days)` };
  }
  const days = Math.floor((now.getTime() - Date.parse(newest.date)) / 864e5);
  const where = `run ${newest.runId} (${newest.date.slice(0, 10)}), ${days} days ago`;
  return days > MOBILE_STALE_DAYS
    ? { state: 'stale', text: `the newest mobile model-decision results are from ${where}: older than ${MOBILE_STALE_DAYS} days` }
    : { state: 'fresh', text: `the newest mobile model-decision results are from ${where}` };
}

export function buildDigest({ problems, branches, budgetInfo, rows, blocked = [], sweep = null, requiredGlobs = null, windowRun = null, sharedFailure = [], weekly = null, ignored = [], nonBotWork = null, controller = null, matured = null }) {
  // Item #485. `✅ Healthy` used to be decided by four branch/dashboard counters alone, so it could
  // be — and on 2026-09-18 was — printed while `main` was five hours into failing a required gate
  // and a listed PR was unmergeable on it. Every signal the line claims to cover must now be in
  // this sum, including the ones whose answer is "I could not tell".
  const requiredUnreadable = !Array.isArray(requiredGlobs) || requiredGlobs.length === 0;
  const sweepBad = sweep && sweep.state !== 'success';
  const windowBad = windowRun && windowRun.state !== 'success';
  const controllerShown = controller && controller.state !== 'ok';
  const controllerBad = controllerShown && controller.state !== 'warning'; // item #1321
  const maturedBad = matured && matured.state !== 'ok';
  const anomalies =
    (windowBad ? 1 : 0) +
    (controllerBad ? 1 : 0) +
    (maturedBad ? 1 : 0) +
    problems.length +
    branches.emptyPr.length +
    branches.stale.length +
    branches.unknown.length +
    blocked.length +
    (sweepBad ? 1 : 0) +
    (requiredUnreadable ? 1 : 0);
  const lines = ['### Weekly Renovate health digest', ''];
  // Feature 117 (FR-023): a shared failure is named FIRST — it is the one finding that explains every other red.
  lines.push(...sharedFailure);

  if (anomalies === 0) {
    lines.push(
      '✅ **Healthy.** No repository problems, no empty-PR or stale `renovate/*` branches, ' +
        'no open Renovate PR blocked by a required context, and the CVE sweep on `main` is green.',
    );
    // SAY WHICH RUN THAT WAS. The green verdict may come from a push run rather than the weekly cron
    // (selectNewestMainSweepRun), and "the WEEKLY sweep is green" would then be a claim stronger than
    // the evidence — the digest asserting a guarantee only the cron gives. And when a green push run
    // superseded a RED cron, that is the week's CVE event: it belongs in the digest even though
    // nothing is wrong now, because dropping it is how this digest started hiding things (item #485).
    if (sweep?.run) lines.push('', `  Read from ${sweep.text}.`);
    if (windowRun?.run) lines.push('', `  Renovate's window run: ${windowRun.text}.`);
  }

  if (maturedBad) lines.push(`⚠️ **The digest recorder needs a look** (${matured.state}): see "Matured digests" below.`, '');

  // Item #1283: a controller that is down is named next to the window run it would have merged after.
  // A warning is shown here too, though it does not make the week unhealthy.
  if (controllerShown) lines.push(...controller.lines, '');

  if (windowBad) {
    lines.push(
      `${windowRun.state === 'failure' ? '❌' : windowRun.state === 'absent' ? '❌' : '⚠️'} **Renovate's weekly window run: ${windowRun.state}** — ${windowRun.text}.`,
      '',
    );
  }

  if (sweepBad) {
    const verdict = sweep.state === 'failure' ? '❌' : '⚠️';
    lines.push(
      `${verdict} **The weekly CVE sweep on \`main\` is ${sweep.state}** — ${sweep.text}.`,
      '',
      sweep.state === 'failure'
        ? '  `main` is failing a gate that every infra-touching PR inherits, so a Renovate PR can be ' +
          'unmergeable for a CVE with no bearing on its own diff (the PR #478 shape, item #487). ' +
          'A scheduled run posts no required context, which is why this digest goes and reads the run.'
        : '  This is an UNKNOWN, not a pass — a sweep whose verdict cannot be read is the silence ' +
          'this digest exists to break.',
      '',
    );
  }

  if (blocked.length) {
    lines.push(
      '❌ **Open Renovate PRs blocked by a REQUIRED context** — these cannot merge, whatever ' +
        '`stability-days` says below:',
      '',
    );
    for (const b of blocked) {
      lines.push(`- #${b.number} — ${b.title} → \`${b.contexts.join('`, `')}\``);
    }
    lines.push('');
  }

  if (requiredUnreadable) {
    lines.push(
      '⚠️ **Could not read branch protection**, so no PR was checked against the REQUIRED set — ' +
        'the `stability-days` column below is advisory only and proves nothing about mergeability.',
      '',
    );
  }

  if (problems.length) {
    lines.push('❌ **Repository problems on the dashboard** — a channel may be dead (runbook §5):', '');
    for (const p of problems) lines.push(`- ${p}`);
    lines.push('');
  }
  if (branches.emptyPr.length) {
    lines.push(
      `⚠️ **Empty-PR branches** (ancestor of \`main\` with an open PR — the #288 shape; leave for autoclose, cancel the CI runs if in the way — runbook §4): ${branches.emptyPr.map((b) => `\`${b}\``).join(', ')}`,
      '',
    );
  }
  if (branches.stale.length) {
    lines.push(
      `⚠️ **Stale refs** (ancestor of \`main\`, no open PR — the #290 class; the repo setting covers UI merges only): ${branches.stale.map((b) => `\`${b}\``).join(', ')}`,
      '',
    );
  }
  if (branches.unknown.length) {
    lines.push(
      `⚠️ **Ancestry unanswerable** (shallow clone? deleted upstream mid-run?): ${branches.unknown.map((b) => `\`${b}\``).join(', ')}`,
      '',
    );
  }

  lines.push(
    '',
    `**Budget**: ${budgetInfo.open} open Renovate PR(s) of \`prConcurrentLimit: ${budgetInfo.limit}\` — headroom **${budgetInfo.headroom}** for the next window. Merging promptly is a throughput lever (runbook §1).`,
  );
  if (branches.active.length) {
    lines.push('', `Active pending branches: ${branches.active.map((b) => `\`${b}\``).join(', ')}`);
  }

  if (rows.length) {
    lines.push(
      '',
      '**Open Renovate PRs and their `stability-days` state** (the item #298 observation). NOTE this ' +
        'column is the ADVISORY check only — a `success` here says nothing about whether the PR can ' +
        'merge; the required set is reported above (item #485):',
      '',
    );
    lines.push('| PR | created | stability-days |', '|---|---|---|');
    for (const r of rows) lines.push(`| #${r.number} — ${r.title} | \`${r.created_at}\` | ${r.stability} |`);
  }

  if (weekly) {
    lines.push('', '**This week (feature 117)**', '');
    lines.push(`- ${weekly.waiting}`);
    lines.push(`- **Pre-window advisory check**: ${weekly.advisory.state} — ${weekly.advisory.text}.`);
    lines.push(`- **Routine PRs**: ${weekly.routine.count} of the cap of ${weekly.routine.cap}${weekly.routine.exceeded ? ` — ⚠️ ${weekly.routine.reason}` : ''}.`);
    lines.push(`- ${drainingLine(weekly.routine)}`);
    lines.push(`- **Mobile model-decision flows**: ${weekly.mobile.state === 'fresh' ? '' : '⚠️ '}${weekly.mobile.text}.`);
    lines.push('', ...weekly.automerge);
    if (controller && !controllerShown) lines.push(...controller.lines);
  }
  // Feature 118: always present, so an empty week says so rather than vanishing (AS 2.8).
  lines.push('', ...ignoredSection(ignored));
  lines.push('', ...(nonBotWork ?? nonBotWorkSection([], {})));

  lines.push('', ...(matured?.lines ?? ['**Matured digests (feature 121)**', '', '- The digest record was not read.']));

  lines.push('', '_`scripts/renovate-health.mjs` — close item #311 to stop this digest._');
  if (weekly?.trailer) lines.push('', weekly.trailer);
  return lines.join('\n');
}

// ── I/O ──────────────────────────────────────────────────────────────────────

const api = (base, token) => async (method, path, body) => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { Authorization: `token ${token}`, Accept: 'application/json', 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${(await res.text()).slice(0, 200)}`);
  return res.json();
};

/** Renovate-authored: renovate/* head, or the Mend footer for reused refs/pull heads. */
function isRenovatePr(pr) {
  return (
    prBranch(pr).startsWith(BRANCH_PREFIX) ||
    String(pr?.body ?? '').includes('Mend Renovate')
  );
}

function gitIsAncestor(branch) {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', `origin/${branch}`, 'origin/main'], {
      cwd: REPO_ROOT,
      stdio: 'ignore',
    });
    return true;
  } catch (err) {
    if (err?.status === 1) return false; // a real answer: not an ancestor
    return null; // could not answer (missing ref, shallow clone) — reported, never dropped
  }
}

/** @param {'post'|'dry-run'} command — resolved by resolveCommand(), never re-read from process.argv. */
async function main(command = 'post') {
  const token = process.env.CI_DIGEST_TOKEN?.trim() || process.env.MCM_FORGE_ISSUE_TOKEN?.trim();
  if (!token) {
    // Exit 1 (item #1123): no digest can be produced, and a job that silently produces none is the
    // failure this digest exists to prevent. It used to exit 0 here.
    console.error('[renovate-health] no CI_DIGEST_TOKEN — cannot read the forge or comment. NO digest posted.');
    return 1;
  }
  const server = (process.env.GITHUB_SERVER_URL ?? '').replace(/\/$/, '');
  const [owner, repo] = (process.env.GITHUB_REPOSITORY ?? 'jumbleknot/mcm').split('/');
  const call = api(`${server}/api/v1`, token);

  const item = await call('GET', `/repos/${owner}/${repo}/issues/${ITEM}`);
  if (item.state !== 'open') {
    console.log(`[renovate-health] item #${ITEM} is ${item.state} — the digest is switched off. Exiting 0.`);
    return 0;
  }

  const config = JSON.parse(readFileSync(resolve(REPO_ROOT, 'renovate.json'), 'utf8'));
  // The automerge policy names the Dependency Dashboard (READ ONLY here), the ledger item and the accounts
  // (feature 118). Unreadable → the job fails: no digest can be written without the dashboard.
  const policy = readPolicyFile(REPO_ROOT);
  const dashboard = await call('GET', `/repos/${owner}/${repo}/issues/${policy.dashboardItem}`);
  const problems = parseRepositoryProblems(dashboard.body);

  const openPrs = (await call('GET', `/repos/${owner}/${repo}/pulls?state=open&limit=50`)).filter(isRenovatePr);
  const openPrHeads = new Set(openPrs.map((p) => p.head?.ref).filter(Boolean));

  const branchNames = (await call('GET', `/repos/${owner}/${repo}/branches?limit=50`)).map((b) => b.name);
  const branches = classifyRenovateBranches(branchNames, openPrHeads, gitIsAncestor);

  const statusesBySha = {};
  for (const pr of openPrs) {
    const sha = pr.head?.sha;
    if (!sha) continue;
    // The combined-status endpoint carries every context on the sha; stability-days included.
    statusesBySha[sha] = (await call('GET', `/repos/${owner}/${repo}/commits/${sha}/status`)).statuses ?? [];
  }
  const rows = stabilityRows(openPrs, statusesBySha);

  // ── Item #485, half one: which open PRs a REQUIRED context is blocking. ───────────────────────
  // Degrade to null rather than [] on a failed read — blockedRequiredRows() then reports nothing
  // and buildDigest() counts the unreadable protection as an anomaly, so a missing scope cannot
  // present as "nothing is blocked".
  let requiredGlobs = null;
  let protections = null;
  try {
    protections = await call('GET', `/repos/${owner}/${repo}/branch_protections`);
    requiredGlobs = parseRequiredGlobs(protections, PROTECTED_BRANCH);
  } catch (err) {
    console.error(`[renovate-health] could not read branch protection: ${err.message}`);
  }
  const blocked = blockedRequiredRows(openPrs, statusesBySha, requiredGlobs);

  // ── Item #485, half two: is `main` failing its weekly CVE sweep right now? ────────────────────
  // `workflow_id` is a REAL server-side filter and `page`+`limit` are what make the page size take
  // effect; `trigger_event` is NOT a filter here and is applied client-side by
  // selectNewestScheduledRun. See that function for all four measured quirks — three of them read
  // as "matched everything" or "nothing ran" if trusted. 50 is measured as enough to reach the most
  // recent scheduled sweep past a week of PR runs (run 3521 sat 1 page deep on 2026-09-19), and the
  // absence of one is reported as an UNKNOWN rather than papered over.
  let sweep = sweepVerdict(null);
  try {
    const runs = await call(
      'GET',
      `/repos/${owner}/${repo}/actions/runs?workflow_id=${SWEEP_WORKFLOW}&page=1&limit=50`,
    );
    const page = runs.workflow_runs ?? [];
    // `main`'s posture NOW (schedule or push, on `main` only), with the newest CRON kept as context so
    // a superseded red is reported rather than dropped. See selectNewestMainSweepRun for why a push
    // run is an equally authoritative verdict and why `prettyref` is the discriminator.
    const current = selectNewestMainSweepRun(page, SWEEP_WORKFLOW);
    const cron = selectNewestScheduledRun(page, SWEEP_WORKFLOW);
    const superseded = current && cron && cron.id !== current.id ? cron : null;
    sweep = sweepVerdict(current, superseded);
  } catch (err) {
    console.error(`[renovate-health] could not read the weekly sweep: ${err.message}`);
  }

  // ── Item #1124: did the weekly window run happen? ─────────────────────────────────────────────
  // NOT degraded on a failed read, unlike the two reads above: "I could not tell whether Renovate
  // ran this week" is the absence itself, so it fails the job rather than becoming a digest line.
  // Feature 117: the job rows, so a red advisory-check is not read as Renovate failing. A failed read
  // costs only that refinement (the run status stands), never the absence check itself.
  // Item #1295: the job rows are paged until the window run's jobs are reached.
  const renovateRuns = (await call('GET', `/repos/${owner}/${repo}/actions/runs?workflow_id=${RENOVATE_WORKFLOW}&page=1&limit=50`)).workflow_runs ?? [];
  const window = parseWindow(config);
  const jobs = await readWindowRunJobs(call, `/repos/${owner}/${repo}`, windowRunVerdict(renovateRuns, window).run);
  const windowRun = windowRunVerdict(renovateRuns, window, undefined, undefined, jobs);

  // ── Feature 117 (Story 8): the week's sections. Each degrades to an explicit UNKNOWN on a failed
  // read, never to a clean answer, and none of them can fail the job. ───────────────────────────
  const checks = openPrs
    .filter((p) => (statusesBySha[p.head?.sha] ?? []).length)
    .map((p) => {
      const row = blocked.find((b) => b.number === p.number);
      return { code: row ? 1 : 0, failed: row?.contexts ?? [] };
    });
  const sharedFailure = sharedFailureSection(checks);

  let previous = null;
  try {
    previous = parseHealthTrailer(await call('GET', `/repos/${owner}/${repo}/issues/${ITEM}/comments?limit=50&page=1&since=${new Date(Date.now() - 30 * 864e5).toISOString()}`));
  } catch (err) {
    console.error(`[renovate-health] could not read the previous digest's trailer: ${err.message}`);
  }
  const waiting = waitingCount(dashboard.body);

  let advisoryStatus = null;
  if (windowRun.run?.commit_sha) {
    try {
      const st = (await call('GET', `/repos/${owner}/${repo}/commits/${windowRun.run.commit_sha}/status`)).statuses ?? [];
      advisoryStatus = st.find((x) => x.context === 'dependency-advisories')?.status ?? null;
    } catch (err) {
      console.error(`[renovate-health] could not read the advisory status: ${err.message}`);
    }
  }
  const advisory = preWindowAdvisory({ job: windowRun.advisoryJob ?? null, status: advisoryStatus });

  let automerge;
  let ledgerComments = null;
  try {
    const { ledgerItem } = policy;
    const issue = await call('GET', `/repos/${owner}/${repo}/issues/${ledgerItem}`);
    const since = new Date(Date.now() - 7 * 864e5).toISOString();
    const comments = await readLedgerComments(call, `/repos/${owner}/${repo}`, ledgerItem, since);
    automerge = automergeSection({ issue, comments, author: policy.accounts.automerge, openPrs });
    ledgerComments = comments;
  } catch (err) {
    console.error(`[renovate-health] could not read the automerge ledger: ${err.message}`);
    automerge = automergeSection({ issue: null });
  }

  // Item #1283: every half-hourly pass of the week is ~336 runs. Pages are newest-first, so stop at the first page
  // that reaches back past the week.
  let controller;
  try {
    const cutoff = Date.now() - 7 * 864e5;
    const runs = [];
    for (let page = 1; page <= 12; page++) {
      const batch = (await call('GET', `/repos/${owner}/${repo}/actions/runs?workflow_id=${CONTROLLER_WORKFLOW}&page=${page}&limit=50`)).workflow_runs ?? [];
      runs.push(...batch);
      if (batch.length < 50 || batch.some((r) => Date.parse(r.started ?? '') < cutoff)) break;
    }
    controller = controllerPassesSection(runs);
  } catch (err) {
    console.error(`[renovate-health] could not read the automerge controller's runs: ${err.message}`);
    controller = controllerPassesSection(null);
  }

  let weekPrs = openPrs;
  try {
    const cutoff = Date.now() - 7 * 864e5;
    // Item #1338: page until a page reaches back past the week — one page of 50 misses PRs in a busy week.
    const closed = [];
    for (let page = 1; page <= 10; page++) {
      const batch = await call('GET', `/repos/${owner}/${repo}/pulls?state=closed&sort=recentupdate&limit=50&page=${page}`);
      closed.push(...batch.filter((p) => isRenovatePr(p) && Date.parse(p.closed_at ?? '') >= cutoff));
      if (batch.length < 50 || batch.some((p) => Date.parse(p.updated_at ?? '') < cutoff)) break;
    }
    weekPrs = [...openPrs, ...closed];
  } catch (err) {
    console.error(`[renovate-health] could not read this week's closed PRs, counting open ones only: ${err.message}`);
  }
  const routine = routineCount(weekPrs, { accounts: policy.accounts, window });

  // Feature 118 (FR-014): records ignored for who posted them. An unreadable source makes the section UNKNOWN.
  let ignored = null;
  if (ledgerComments) {
    try {
      const cutoff = Date.now() - 7 * 864e5;
      const prComments = [];
      for (const p of weekPrs.filter((x) => String(x.head?.ref ?? '').startsWith(BRANCH_PREFIX) && Date.parse(x.updated_at ?? x.closed_at ?? '') >= cutoff)) {
        prComments.push({ number: p.number, ref: p.head.ref, comments: await call('GET', `/repos/${owner}/${repo}/issues/${p.number}/comments?since=${new Date(cutoff).toISOString()}&limit=50&page=1`) });
      }
      ignored = ignoredForWeek({ ledgerComments, prComments, accounts: policy.accounts });
    } catch (err) {
      console.error(`[renovate-health] could not read the PR comments for ignored digests: ${err.message}`);
    }
  }

  let newestMobile = null;
  try {
    const runs = ((await call('GET', `/repos/${owner}/${repo}/actions/runs?workflow_id=app-ci.yml&page=1&limit=50`)).workflow_runs ?? [])
      .filter((r) => r.prettyref === PROTECTED_BRANCH && r.trigger_event !== 'pull_request')
      .sort((a, b) => Date.parse(b.started) - Date.parse(a.started))
      .slice(0, MOBILE_SCAN_RUNS);
    const packagesBase = `${server}/api/packages/${owner}/generic`;
    scan: for (const run of runs) {
      for (const pkg of bundlePackagesFor(repo)) {
        const res = await fetchWithTimeout(`${packagesBase}/${pkg}/${bundleVersion(run.id, 'app-e2e')}/bundle.json.gz`, { headers: { Authorization: `token ${token}` } });
        if (res.status === 404) continue;
        if (!res.ok) throw new Error(`bundle for run ${run.id} → ${res.status}`);
        if (hasMobileModelResults(parseBundleGz(Buffer.from(await res.arrayBuffer())))) {
          newestMobile = { date: run.started, runId: run.id };
          break scan;
        }
        break;
      }
    }
  } catch (err) {
    console.error(`[renovate-health] could not read the mobile results: ${err.message}`);
  }
  const mobile = mobileFreshness(newestMobile);

  const weekly = {
    waiting: waitingSection(waiting, previous),
    advisory,
    routine,
    mobile,
    automerge,
    trailer: healthTrailer({ waiting, routine: routine.count }),
  };

  // Feature 121: never fails the job; an unreadable record is a line in the digest.
  const matured = maturedDigestsSection({ ...(await readMaturedDigests(REPO_ROOT)), protection: recordProtectionLines(protections, policy.accounts.dependencyBot) });

  const body = buildDigest({
    matured,
    sharedFailure,
    weekly,
    problems,
    branches,
    budgetInfo: budget(config, openPrs),
    rows,
    blocked,
    sweep,
    requiredGlobs,
    windowRun,
    ignored,
    nonBotWork: nonBotWorkSection(openPrs, policy.accounts),
    controller,
  });

  console.log(`[renovate-health] problems=${problems.length} emptyPr=${branches.emptyPr.length} stale=${branches.stale.length} unknown=${branches.unknown.length} openPrs=${openPrs.length} blocked=${blocked.length} sweep=${sweep.state} required=${requiredGlobs?.length ?? 'unreadable'} windowRun=${windowRun.state} shared=${sharedFailure.length ? 'yes' : 'no'} waiting=${waiting} advisory=${advisory.state} routine=${routine.count} mobile=${mobile.state} controller=${controller.state} digestRecord=${matured.state}`);
  const code = windowRun.state === 'absent' ? 1 : 0;
  if (code) console.error(`[renovate-health] ${windowRun.text} — exiting 1 after the digest.`);
  if (command === 'dry-run') {
    // Exercises every read and the whole render path, and posts nothing — so the check can be
    // proven working now rather than discovered broken on a Friday.
    console.log('\n──── digest that WOULD be posted ────\n' + body + '\n─────────────────────────────────────');
    return code;
  }
  await call('POST', `/repos/${owner}/${repo}/issues/${ITEM}/comments`, { body });
  console.log(`[renovate-health] commented on item #${ITEM}.`);
  return code;
}

// ── The argument contract (item #500) ────────────────────────────────────────────────────────────

/** Every argument this script accepts. Anything else is an ERROR — see resolveCommand. */
export const ACCEPTED_FLAGS = ['--dry-run', '--help', '-h'];

export const USAGE = `renovate-health.mjs — the weekly Renovate health digest (item #311).

  node scripts/renovate-health.mjs             POST the digest as a comment on item #311 — the default
  node scripts/renovate-health.mjs --dry-run   render the digest to stdout and post NOTHING
  node scripts/renovate-health.mjs --help      this text

A bare invocation POSTS PUBLICLY. That is what .forgejo/workflows/renovate-health.yml runs weekly.`;

/**
 * Resolve argv into the action to take — and REJECT anything not recognised.
 *
 * WHY A PURE FUNCTION rather than the `process.argv.includes('--dry-run')` it replaces. That test
 * lived inline in main(), which meant the SAFE mode required an exact spelling while the mode that
 * writes to the public tracker was what every other input produced. `--dryrun` posted. `--dry_run`
 * posted. `-dry-run` posted. So did `--help`. And because this script always exits 0 by design, the
 * typo'd run was indistinguishable from the intended one in both output and exit code.
 *
 * The rejection is deliberately NOT laundered through that exit-0 discipline — see dieOnArgvError.
 *
 * @returns {{command: 'help'|'dry-run'|'post'}}
 * @throws {ArgvError} when any argument is not in ACCEPTED_FLAGS
 */
export function resolveCommand(argv = []) {
  const args = (argv ?? []).filter((a) => a !== '');
  // Help wins outright: someone asking what this does must never trigger what it does.
  if (wantsHelp(args)) return { command: 'help' };
  const { flags } = partitionArgs(args, { accepted: ACCEPTED_FLAGS, maxPositionals: 0, usage: USAGE });
  return { command: flags.has('--dry-run') ? 'dry-run' : 'post' };
}

if (isMain(import.meta.url)) {
  // Argv is resolved OUTSIDE the catch below, on purpose: a mistyped flag is a CALLER error (exit 2
  // with usage), not a digest failure (exit 1) — and when main()'s failures exited 0, routing a typo
  // through that path is exactly what made it invisible.
  let command;
  try {
    ({ command } = resolveCommand(process.argv.slice(2)));
  } catch (err) {
    dieOnArgvError(err);
  }
  if (command === 'help') {
    console.log(USAGE);
  } else {
    main(command)
      .then((code) => {
        process.exitCode = code ?? 0;
      })
      .catch((err) => {
        // Exit 1 (item #1123) — a read or the POST failed, so no digest exists. This used to exit 0,
        // which made a broken health job indistinguishable from a healthy one.
        console.error(`[renovate-health] FAILED to produce a digest: ${err.message}`);
        process.exitCode = 1;
      });
  }
}
