#!/usr/bin/env node
// Is this Renovate run a CATCH-UP for a window run that did not happen, and with what budget?
//
// WHY. renovate.json permits routine work in ONE clock hour a week (`* 7 * * 5` UTC, item #1338), and
// renovate.yml's `0 7 * * 5` is the one run inside it. On 2026-12-25 that run (11829) aborted after
// 26 s with `external-host-error`: api.adoptium.net answered 403 during a security incident, and
// Renovate's Adoptium client turns every non-404 into an ExternalHostError, which stops the WHOLE
// repository before any branch work. Any registry can do the same on a 429 or a 5xx. Nothing else ran
// routine work that week: a live run outside the window returns `not-scheduled` for all of it.
//
// WHAT. The `mode` job of renovate.yml runs `decide` first, on every run. Only two runs can be a
// catch-up: the scheduled `0 8 * * 5` run (CATCH_UP_CRON) and a dispatch with `catchUp: true`. For
// those it reads this week's renovate.yml runs and the dependency bot's pull requests, and:
//
//   - skips when a run that started inside the window succeeded, or is still running;
//   - otherwise forces the schedule open for that one run (RENOVATE_FORCE `schedule: ["at any time"]`,
//     which Renovate re-applies after every config merge, the lockFileMaintenance one included) with
//     prHourlyLimit set to what the WINDOW left of its budget: prHourlyLimit minus the routine PRs
//     the bot created since the window opened. Item #1338's invariant — one window, one budget —
//     therefore still holds across the window run and any number of catch-ups;
//   - skips when that budget is spent. prHourlyLimit 0 means UNLIMITED to Renovate, so 0 is never sent.
//
// Every other run (the 03:00/15:00 security runs, the window run, an ordinary dispatch) runs normally
// and reads nothing, so a forge outage cannot stop a security run here.
//
// Outputs (GITHUB_OUTPUT): run=true|false, catch_up=true|false, force=<json or empty>.
//
// Usage:  node scripts/renovate-catch-up.mjs decide

import { appendFileSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ArgvError, partitionArgs, wantsHelp, dieOnArgvError } from './lib/argv-contract.mjs';
import { isMain } from './lib/is-main.mjs';
import { parseWindow, inWindow } from './lib/renovate-window.mjs';
import { readPolicyFile } from './lib/automerge-policy.mjs';
import { dependencyBotFrom } from './renovate-verdict.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** The scheduled catch-up trigger in renovate.yml. The guard test holds the two in step. */
export const CATCH_UP_CRON = '0 8 * * 5';
const CATCH_UP_DOW_UTC = 5;
const CATCH_UP_START_HOUR_UTC = 8;
/** The slot ends at the next renovate.yml cron of the day, the 15:00 security run. */
export const CATCH_UP_SLOT_END_HOUR_UTC = 15;

const IN_PROGRESS = new Set(['running', 'waiting', 'blocked', 'queued', 'pending']);
const HOUR = 3600e3;

/** Is a scheduled run starting at `iso` the catch-up run? Friday, 08:00 up to the 15:00 security run. */
export function isCatchUpSlot(iso) {
  const d = new Date(iso);
  return d.getUTCDay() === CATCH_UP_DOW_UTC && d.getUTCHours() >= CATCH_UP_START_HOUR_UTC && d.getUTCHours() < CATCH_UP_SLOT_END_HOUR_UTC;
}

/**
 * This week's window: the most recent block of in-window hours that started at or before `now`.
 * @returns {{start: string, end: string, inside?: boolean}}
 */
export function windowBounds(now, window) {
  const t = new Date(now);
  const hourStart = (ms) => Math.floor(ms / HOUR) * HOUR;
  let h = hourStart(t.getTime());
  const inside = inWindow(new Date(h).toISOString(), window);
  for (let i = 0; i < 8 * 24 && !inWindow(new Date(h).toISOString(), window); i += 1) h -= HOUR;
  if (!inWindow(new Date(h).toISOString(), window)) throw new Error('renovate.json permits no window in the last 8 days');
  let start = h;
  while (inWindow(new Date(start - HOUR).toISOString(), window)) start -= HOUR;
  let end = h + HOUR;
  while (inWindow(new Date(end).toISOString(), window)) end += HOUR;
  const bounds = { start: new Date(start).toISOString(), end: new Date(end).toISOString() };
  return inside ? { ...bounds, inside: true } : bounds;
}

/** The dependency bot's routine (non-security) PRs created at or after `since`. */
export function routinePrsSince(prs, bot, since) {
  const from = Date.parse(since);
  return prs.filter(
    (p) => p?.user?.login === bot && Date.parse(p.created_at) >= from && !(p.labels ?? []).some((l) => l?.name === 'security'),
  );
}

/**
 * The decision. Pure: every input is passed in.
 *
 * @param {{event: string, now: string, catchUpInput: boolean, window: object, hourlyLimit: number,
 *          runs: object[]|null, prs: object[]|null, bot: string, selfRunId?: number|string}} ctx
 *   runs: renovate.yml's runs (id, created, status), prs: the repository's pull requests (user, labels, created_at)
 * @returns {{run: boolean, catchUp: boolean, force: string, reason: string}}
 */
export function decideCatchUp({ event, now, catchUpInput, window, hourlyLimit, runs, prs, bot, selfRunId }) {
  const normal = (reason) => ({ run: true, catchUp: false, force: '', reason });
  const skip = (reason) => ({ run: false, catchUp: false, force: '', reason });

  const wantsCatchUp = (event === 'schedule' && isCatchUpSlot(now)) || (event === 'workflow_dispatch' && catchUpInput === true);
  if (!wantsCatchUp) return normal('not a catch-up run');

  const bounds = windowBounds(now, window);
  if (bounds.inside) return normal(`inside the window (${bounds.start}), so this is a window run, not a catch-up`);

  if (!Array.isArray(runs)) throw new Error('could not read renovate.yml runs, so whether the window run succeeded is unknown');
  if (!Array.isArray(prs)) throw new Error('could not read the pull requests, so the budget the window left is unknown');

  const from = Date.parse(bounds.start);
  const to = Date.parse(bounds.end);
  const windowRuns = runs.filter((r) => String(r.id) !== String(selfRunId) && Date.parse(r.created) >= from && Date.parse(r.created) < to);
  const ok = windowRuns.find((r) => r.status === 'success');
  if (ok) return skip(`window run ${ok.id} (${ok.created}) succeeded — no catch-up needed`);
  const busy = windowRuns.find((r) => IN_PROGRESS.has(r.status));
  if (busy) return skip(`window run ${busy.id} is still ${busy.status} — not racing it`);

  const spent = routinePrsSince(prs, bot, bounds.start).length;
  const left = hourlyLimit - spent;
  if (left <= 0) {
    return skip(`the window's budget is spent: ${spent} routine PR(s) since ${bounds.start} against prHourlyLimit ${hourlyLimit}`);
  }
  const why = windowRuns.length
    ? `window run${windowRuns.length > 1 ? 's' : ''} ${windowRuns.map((r) => `${r.id} (${r.status})`).join(', ')} did not succeed`
    : `no renovate.yml run started inside the window ${bounds.start}–${bounds.end}`;
  return {
    run: true,
    catchUp: true,
    force: JSON.stringify({ schedule: ['at any time'], prHourlyLimit: left }),
    reason: `CATCH-UP: ${why}; schedule forced open, budget ${left} of ${hourlyLimit} (${spent} routine PR(s) since the window opened)`,
  };
}

// ── I/O ──────────────────────────────────────────────────────────────────────────────────────────

async function readForge(token, sinceIso) {
  const server = (process.env.GITHUB_SERVER_URL ?? '').replace(/\/$/, '');
  if (!server) throw new Error('GITHUB_SERVER_URL is not set');
  const repo = process.env.GITHUB_REPOSITORY ?? 'jumbleknot/mcm';
  const get = async (path) => {
    const res = await fetch(`${server}/api/v1/repos/${repo}${path}`, { headers: { Authorization: `token ${token}` }, signal: AbortSignal.timeout(60e3) });
    if (!res.ok) throw new Error(`GET ${path} → ${res.status}`);
    return res.json();
  };
  const runs = ((await get('/actions/runs?workflow_id=renovate.yml&page=1&limit=50')).workflow_runs ?? [])
    .map((r) => ({ id: r.id, created: r.created, status: r.status }));
  // Most recently updated first: every PR created since the window was also updated since then, so
  // paging stops at the first page that reaches back past it.
  const prs = [];
  for (let page = 1; page <= 10; page += 1) {
    const batch = await get(`/pulls?state=all&sort=recentupdate&limit=50&page=${page}`);
    prs.push(...batch);
    if (batch.length < 50 || batch.some((p) => Date.parse(p.updated_at) < Date.parse(sinceIso))) break;
  }
  return { runs, prs };
}

async function runDecide() {
  const config = JSON.parse(readFileSync(resolve(REPO_ROOT, 'renovate.json'), 'utf8'));
  const window = parseWindow(config);
  const event = process.env.GITHUB_EVENT_NAME ?? '';
  const now = new Date().toISOString();
  const catchUpInput = String(process.env.CATCH_UP_INPUT ?? '').trim() === 'true';
  const ctx = { event, now, catchUpInput, window, hourlyLimit: config.prHourlyLimit, bot: dependencyBotFrom(readPolicyFile(REPO_ROOT)), selfRunId: process.env.GITHUB_RUN_ID, runs: null, prs: null };

  const wantsCatchUp = (event === 'schedule' && isCatchUpSlot(now)) || (event === 'workflow_dispatch' && catchUpInput);
  if (wantsCatchUp && !windowBounds(now, window).inside) {
    const token = process.env.CI_DIGEST_TOKEN?.trim();
    if (!token) throw new Error('CI_DIGEST_TOKEN is empty, so this catch-up cannot read the window run or the budget');
    Object.assign(ctx, await readForge(token, windowBounds(now, window).start));
  }
  const d = decideCatchUp(ctx);
  console.log(`${d.run ? (d.catchUp ? '↻' : '✓') : '⏭'} ${d.reason}`);
  if (d.force) console.log(`  RENOVATE_FORCE=${d.force}`);
  const out = process.env.GITHUB_OUTPUT;
  if (out) appendFileSync(out, `run=${d.run}\ncatch_up=${d.catchUp}\nforce=${d.force}\n`);
  return 0;
}

// ── The argument contract (item #500) ────────────────────────────────────────────────────────────

export const USAGE = `renovate-catch-up.mjs — is this Renovate run a catch-up for a window run that did not happen?

  node scripts/renovate-catch-up.mjs decide    write run / catch_up / force to GITHUB_OUTPUT
  node scripts/renovate-catch-up.mjs --help    this text

Read-only. .forgejo/workflows/renovate.yml runs it in its \`mode\` job, before anything else.`;

/** @returns {{command: 'help'|'decide'}} @throws {ArgvError} */
export function resolveCommand(argv = []) {
  const args = (argv ?? []).filter((a) => a !== '');
  if (wantsHelp(args)) return { command: 'help' };
  const { positionals } = partitionArgs(args, { accepted: [], maxPositionals: 1, usage: USAGE });
  if (positionals[0] === 'decide') return { command: 'decide' };
  throw new ArgvError(`expected 'decide', got ${positionals[0] === undefined ? 'nothing' : `'${positionals[0]}'`}\n\n${USAGE}`);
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
    runDecide()
      .then((code) => {
        process.exitCode = code;
      })
      .catch((err) => {
        console.error(`[renovate-catch-up] FAILED: ${err.message}`);
        process.exitCode = 1;
      });
  }
}
