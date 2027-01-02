// Feature 117 (Story 6, T055): recovery, step 5 of a controller pass (research R7, contracts/dependency-automerge-
// controller.md step 5, contracts/automerge-ledger.md keys). Each act happens at most once per idempotency key:
//
//   retry     a red eligible PR whose every failing job matches a MEASURED signature (lib/failure-cause.mjs): tick
//             its `rebase-branch=` box once per (pr, branch, update set, cause), NEVER per head, because the tick
//             regenerates the branch under a new head with the same update set
//   rebase    an eligible PR the forge reports not mergeable: tick `rebase-branch=` once per head, at most 3 times per
//             update set; then report and leave it to a person
//   red       (item #1300) an eligible PR red on its current head that no retry covers (the change caused it, or the
//             one retry is spent): record `failed` once per head, naming the failing contexts, so it is visible; and
//             when main has moved past the PR's merge base, tick `rebase-branch=` once per (pr, main sha), within the
//             same cap of 3 rebases per update set, so a fix on main reaches it. Green and pending PRs are untouched.
//             (item #1304) A lock-file-maintenance PR also gets, with that first `failed` record per head, a comment
//             on the PR listing the packages each lockfile moved, most likely culprit first (lib/lockfile-diff.mjs).
//   shared    >=2 open Renovate PRs and MORE than half of them failing one required context: record `shared-failure`
//             once; when main is fixed (isFixedOnMain below), tick the affected PRs and the dashboard's waiting
//             entries, and record `re-requested` per branch: once per main sha, at most 3 times per update set
//   dispatch  if anything was ticked in this pass, dispatch renovate.yml once with dryRun=false
//
// Recovery never edits renovate.json, an allowlist, an exemption or the policy, and never closes a PR (FR-039): its
// only writes are dashboard ticks, ledger records and one dispatch. Node built-ins only.
//
// Feature 118 (FR-017, research R6): a PR carrying non-bot work gets NO `rebase-branch=` tick of any kind (rebase,
// retry or re-request): Renovate regenerates a ticked branch and drops the person's commit. It still merges when
// green (step 6), and it still counts toward a shared failure, whose check is real.

import * as ledger from './automerge-ledger.mjs';
import { classify, parseDigest } from './failure-cause.mjs';
import { parseCheckboxes, tickCheckbox } from './renovate-dashboard.mjs';
import { updatesHash } from './automerge-policy.mjs';
import { postLockfileReport } from './lockfile-diff.mjs';

/** `guardrails / sast (pull_request)` → `guardrails/sast`: one key for a context on either event. */
export const contextKey = (context) => String(context).replace(/\s*\((?:push|pull_request)\)\s*$/, '').replace(/\s*\/\s*/g, '/').trim();
/** `guardrails / sast (pull_request)` → `sast`, the job a digest is posted under. */
export const jobOf = (context) => contextKey(context).split('/').at(-1);

/** Is a shared failure for `cause` still open (recorded, and not yet followed by a re-request)? */
function sharedOpen(records, cause) {
  let open = null;
  for (const r of records) {
    if (r.cause !== cause) continue;
    if (r.kind === 'shared-failure') open = r;
    else if (r.kind === 're-requested') open = null;
  }
  return open;
}

/**
 * Is this open shared failure fixed on main? Green on main is enough, unless the advisory check was failing when the
 * record was opened (item #1383): main's last status then predates the advisories and stays green while a fresh scan
 * fails. In that case either the advisory check now passes, or a commit newer than the record is green on the cause.
 */
function isFixedOnMain(open, main, mainHead) {
  if (open.outcome === 'failure' && main.advisories === 'success') return true;
  const green = main.code !== 3 && main.settled !== false && !(main.failed ?? []).map(contextKey).includes(open.cause);
  if (!green || open.outcome !== 'failure') return green;
  return Boolean(open.base && mainHead && open.base !== mainHead);
}

/**
 * The shared-failure rule, exported once so the weekly digest uses the same function (T059): the contexts that more
 * than half of >=2 open Renovate PRs fail. `checks` is one `{ code, failed[] }` per open Renovate PR.
 * @returns {{cause: string, count: number, of: number}[]}
 */
export function sharedFailures(checks) {
  const counts = new Map();
  for (const check of checks) {
    if (check?.code !== 1) continue;
    for (const c of new Set((check.failed ?? []).map(contextKey))) counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  return [...counts]
    .filter(([, n]) => checks.length >= 2 && n * 2 > checks.length)
    .map(([cause, count]) => ({ cause, count, of: checks.length }));
}

/**
 * Item #1300: an eligible PR left red on its current head (no retry applies). Gap 1: one `failed` record per head,
 * naming the failing contexts, so the weekly digest and the ledger show it instead of nothing. Gap 2: if main has
 * moved past the PR's merge base, one `rebase-branch=` tick per (pr, main sha), counted in the same cap of 3 rebases
 * per update set, so a fix that landed on main reaches the PR without a person ticking the box.
 */
async function redOnItsOwn(ctx, { p, entry, updates, failed, tick, retrySpent, main }) {
  const { records, log } = ctx;
  const branch = p.head.ref;
  const head = p.head.sha;
  // A context main fails too is main's failure (the shared-failure rule's business), not this change's.
  const onMain = new Set((main.failed ?? []).map(contextKey));
  const contexts = [...new Set(failed.map(contextKey))].filter((c) => !onMain.has(c));
  if (failed.length && !contexts.length) {
    log(`#${p.number}: every context it fails, main fails too — not recorded as its own failure`);
    return;
  }
  if (!ledger.hasKey(records, 'failed', { pr: p.number, head })) {
    const why = retrySpent ? 'its one retry is already spent' : 'its own change caused it (no measured not-caused-by-change signature)';
    await ctx.record('failed', { pr: p.number, branch, head, updates, cause: contexts.join(',') || 'unknown' },
      `PR #${p.number} (${branch}) is red on ${String(head).slice(0, 12)}: ${contexts.join(', ') || 'a required check'} failed, and ${why}. It waits for a fix (on main, then a rebase) or a person.`);
    // Its body lists no transitive move, so the person fixing it gets the lockfile diff instead (item #1304).
    if (entry?.updateTypes?.includes('lockFileMaintenance')) await postLockfileReport(ctx, { p, contexts });
  }
  const mainSha = ctx.mainHead;
  const base = p.merge_base;
  if (!mainSha || !base || base === mainSha) return;
  if (ledger.hasMainAdvancedRebase(records, p.number, mainSha)) return;
  const n = ledger.rebaseCount(records, p.number, updates);
  if (n >= ledger.REBASE_CAP) {
    log(`#${p.number}: red, main has moved on, but ${n} rebases of this update set were already requested — left to a person`);
    return;
  }
  if (await tick(branch, 'rebase-branch', `#${p.number} is red and main moved on since its head was built (${String(base).slice(0, 12)} → ${String(mainSha).slice(0, 12)})`)) {
    await ctx.record('rebased', { pr: p.number, branch, head, updates, cause: ledger.MAIN_ADVANCED, base: mainSha },
      `Requested a rebase of PR #${p.number} (${branch}): it is red and main has moved on to ${String(mainSha).slice(0, 12)} since its head was built, so a fix there can reach it (rebase ${n + 1} of at most ${ledger.REBASE_CAP} for this update set).`);
  }
}

/**
 * @param ctx   the pass context: { io, records, dryRun, log, record(kind, fields, sentence) }
 * @param prs   every open Renovate PR: { p, v (eligibility verdict), check: { code, failed[] }, updates }
 * @param main  main's effective tip verdict: { code, settled, failed[], advisories }
 */
export async function recover(ctx, prs, main = {}) {
  const { io, records, dryRun, log } = ctx;
  const dashboard = { readBody: io.readBody, writeBody: io.writeBody };
  let ticks = 0;
  const tick = async (branch, key, why) => {
    if (dryRun) {
      log(`[dry-run] would tick ${key ? `${key}=` : ''}${branch}: ${why}`);
      return false;
    }
    const r = await tickCheckbox(dashboard, branch, { key });
    if (r.status === 'ticked') {
      ticks += 1;
      log(`ticked ${r.marker}: ${why}`);
      return true;
    }
    log(`could not tick ${key ? `${key}=` : ''}${branch} (${r.status}): ${why}`);
    return false;
  };

  const leftToAPerson = (p) => log(`#${p.number}: carries non-bot work — no rebase, retry or re-request; left to a person`);

  // Retry and rebase: eligible PRs only, so recovery acts on nothing the policy does not cover.
  for (const { p, v, check, updates, nonBotWork } of prs) {
    if (!v.eligible) continue;
    if (nonBotWork && (p.mergeable === false || check.code === 1)) {
      leftToAPerson(p);
      continue;
    }
    const branch = p.head.ref;
    const head = p.head.sha;
    if (p.mergeable === false) {
      if (ledger.hasKey(records, 'rebased', { pr: p.number, head })) continue;
      const n = ledger.rebaseCount(records, p.number, updates);
      if (n >= ledger.REBASE_CAP) {
        log(`#${p.number}: still conflicting after ${n} rebases of this update set — reported, left to a person`);
        continue;
      }
      if (await tick(branch, 'rebase-branch', `#${p.number} conflicts with main`)) {
        await ctx.record('rebased', { pr: p.number, branch, head, updates }, `Requested a rebase of PR #${p.number} (${branch}): the forge reports a conflict (rebase ${n + 1} of at most ${ledger.REBASE_CAP} for this update set).`);
      }
      continue;
    }
    if (check.code !== 1) continue;
    const failed = check.failed ?? [];
    // Feature 118 (FR-013): only digests posted by accounts.ciDigest count; the rest are logged and earn nothing.
    const ciDigest = ctx.policy?.accounts?.ciDigest;
    const found = (await io.failureDigest(p.number, head, { author: ciDigest })) ?? {};
    if (found.ignored?.length) log(`#${p.number}: ignored ${found.ignored.length} CI failure digest(s) not posted by ${ciDigest}: ${found.ignored.map((r) => r.url ?? r.kind).join(' ')}`);
    const digests = (found.digests ?? []).map(parseDigest).filter(Boolean);
    const verdict = classify(failed.length ? failed.map((c) => digests.find((d) => d.job === jobOf(c)) ?? null) : null);
    if (verdict.verdict === 'not-caused-by-change') {
      if (!ledger.hasKey(records, 'retried', { pr: p.number, branch, updates, cause: verdict.id })) {
        if (await tick(branch, 'rebase-branch', `#${p.number} failed for a reason the change did not cause (${verdict.id})`)) {
          await ctx.record('retried', { pr: p.number, branch, head, updates, cause: verdict.id }, `Retried PR #${p.number} (${branch}) once: its failure matches the measured signature ${verdict.id}, so the change did not cause it.`);
        }
        continue;
      }
      log(`#${p.number}: already retried once for this update set and cause (${verdict.id}) — it stays red for a person`);
    } else {
      log(`#${p.number}: red, and not a measured not-caused-by-change failure — no retry`);
    }
    await redOnItsOwn(ctx, { p, entry: v.entry, updates, failed, tick, retrySpent: verdict.verdict === 'not-caused-by-change', main });
  }

  // Shared failure: more than half of >=2 open Renovate PRs failing one required context.
  for (const { cause, count, of } of sharedFailures(prs.map((x) => x.check))) {
    if (sharedOpen(records, cause)) continue;
    await ctx.record('shared-failure', { cause, outcome: main.advisories ?? '-', base: ctx.mainHead }, `Shared failure: ${count} of ${of} open Renovate PRs fail ${cause}. A fix on main re-requests them; until then nothing is retried for it.`);
    log(`shared failure: ${count} of ${of} open Renovate PRs fail ${cause}`);
  }

  // A fixed shared cause: re-request the affected PRs and the waiting dashboard entries.
  for (const cause of new Set(records.filter((r) => r.kind === 'shared-failure').map((r) => r.cause))) {
    const open = sharedOpen(records, cause);
    if (!open) continue;
    if (!isFixedOnMain(open, main, ctx.mainHead)) {
      log(`shared failure ${cause}: not fixed on main yet — nothing re-requested`);
      continue;
    }
    const affected = prs.filter(({ check }) => check.code === 1 && (check.failed ?? []).map(contextKey).includes(cause));
    for (const { p } of affected.filter((x) => x.nonBotWork)) leftToAPerson(p);
    const targets = affected
      .filter((x) => !x.nonBotWork)
      .map(({ p, updates }) => ({ branch: p.head.ref, key: 'rebase-branch', updates }));
    const waiting = parseCheckboxes(await io.readBody())
      .filter((b) => !b.checked && (b.section === 'Rate-Limited' || b.section === 'Awaiting Schedule'))
      .map((b) => ({ branch: b.branch, key: b.key, updates: updatesHash([]) }));
    for (const t of [...targets, ...waiting]) {
      const act = { cause, branch: t.branch, updates: t.updates, base: ctx.mainHead };
      if (ledger.hasKey(records, 're-requested', act)) continue;
      const n = ledger.reRequestCount(records, act);
      if (n >= ledger.RE_REQUEST_CAP) {
        log(`${t.branch}: already re-requested ${n} times for ${cause} with this update set — left to a person`);
        continue;
      }
      if (await tick(t.branch, t.key, `the shared failure ${cause} is fixed on main`)) {
        await ctx.record('re-requested', act, `Re-requested ${t.branch}: the shared failure ${cause} is fixed on main.`);
      }
    }
  }

  if (ticks > 0) {
    await io.dispatchRenovate();
    log(`dispatched renovate.yml once (dryRun=false) for ${ticks} tick(s)`);
  }
}
