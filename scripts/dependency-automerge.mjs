#!/usr/bin/env node
// Feature 117 (Stories 5 and 6): the dependency automerge controller. One short pass, run every 30 minutes by
// .forgejo/workflows/dependency-automerge.yml from the DEFAULT BRANCH only, so no PR can alter the controller that
// judges it (research R6; contracts/dependency-automerge-controller.md).
//
// One pass, in order:
//   1. load and validate the policy (.forgejo/dependency-automerge-policy.json); invalid → exit 1, nothing done
//   2. read the ledger item: missing or closed → off (exit 0); paused → one `skipped` record per state change
//   2b. read main's required checks from branch protection; unreadable → one `skipped` record
//      (`protection-unreadable`) per state change and exit 1, never a verdict against the built-in list (item #1283)
//   3. a deploy in flight on main's effective tip → exit 0 (a merge never lands while a deploy runs)
//   4. settle the last merge: record its finished deploy; a failure sets automerge/stopped and exits 1; stopped is
//      cleared by a later successful deploy on main, otherwise the pass stops here
//   5. recover (Story 6): retry a not-caused-by-change failure once per update set, rebase a conflict, re-request
//      the PRs a fixed shared failure held back; one Renovate dispatch per pass at most. Item #1300: a red eligible
//      PR no retry covers gets a `failed` record per head, and a rebase once per (PR, main sha) when main moved on
//   6. merge at most ONE: the first eligible PR, in policy order, whose required checks all passed on its current
//      head, through dependency-batch.mjs mergeWhenGreen (forge-pr.mjs's merge checks); lock file maintenance only
//      when no other eligible PR is green or pending. Item #1300: a refused merge attempt leaves one `skipped`
//      record (merge-refused) per head, with the reason, since this forge has no job-log API to recover it from
//
// Never: merge a red, pending or missing check; a major or 0.x minor; a PR not opened by policy.accounts.dependencyBot; a PR touching
// a neverAutomerge path or a path outside allowedPaths; two PRs in one pass. Never edit renovate.json, an allowlist,
// an exemption or the policy, and never close a PR (FR-039). Every act is keyed in the ledger, so an interrupted pass
// re-run does not act twice. `--dry-run` reads everything and writes nothing.
//
// Exit codes: 0 normal (nothing to do, waiting, paused, or one act done) · 1 invalid policy, a recorded deploy
// failure, unreadable branch protection, or an unexpected error · 2 usage · 3 auth. Credentials from env only:
// DEP_AUTOMERGE_TOKEN in CI, plus CI_DIGEST_TOKEN for the admin-only branch-protection read; by hand, MCM_FORGE_TOKEN
// (reads), MCM_FORGE_ISSUE_TOKEN (ledger, dashboard) and the origin credential (merge).

import { ArgvError, partitionArgs, wantsHelp } from './lib/argv-contract.mjs';
import { isMain } from './lib/is-main.mjs';
import { forgeClient } from './forge-pr.mjs';
import { parseOrigin, readOrigin } from './lib/forge-credential.mjs';
import * as ledger from './lib/automerge-ledger.mjs';
import { carriesNonBotWork, eligibility, loadSchema, parseUpdateRows, preCheck, readPolicyFile, updatesHash, validatePolicy } from './lib/automerge-policy.mjs';
import { AuthError, ProtectionUnreadableError, makeRealIo, mergeWhenGreen, resolveTokens, waitForDeploy } from './dependency-batch.mjs';
import { recover } from './lib/automerge-recovery.mjs';
import { usableDigests } from './lib/failure-cause.mjs';

export const ACCEPTED_FLAGS = ['--dry-run', '--help', '-h'];
export const USAGE = `Usage:
  node scripts/dependency-automerge.mjs pass [--dry-run]
  node scripts/dependency-automerge.mjs --help | -h

One controller pass (contracts/dependency-automerge-controller.md). --dry-run reads everything and writes nothing:
it prints each open Renovate PR's eligibility verdict and what the pass would do.
Exit codes: 0 normal · 1 invalid policy, recorded deploy failure, unreadable branch protection or unexpected error ·
2 usage · 3 auth.`;

export function resolveCommand(argv) {
  const args = (argv ?? []).filter((a) => a !== '');
  if (args.length === 0 || wantsHelp(args)) return { command: 'help' };
  const [sub, ...rest] = args;
  if (sub !== 'pass') throw new ArgvError(`unrecognised command: ${sub}\n\n${USAGE}`);
  const { flags } = partitionArgs(rest, { accepted: ['--dry-run'], usage: USAGE });
  return { command: 'pass', dryRun: flags.has('--dry-run') };
}

const short = (s) => String(s ?? '').slice(0, 12);
const isLfm = (j) => j.v.entry.updateTypes.includes('lockFileMaintenance');

/**
 * Policy checks the schema cannot express: order names exactly the eligible ids, and (feature 118, FR-022) the
 * dependency bot doubles as no other account. automerge and ciDigest may be one account.
 */
function policyProblems(policy, schema) {
  const errs = validatePolicy(policy, schema);
  if (errs.length) return errs;
  const { dependencyBot, automerge, ciDigest } = policy.accounts;
  if (dependencyBot === automerge) errs.push(`accounts.dependencyBot and accounts.automerge name the same account (${dependencyBot})`);
  if (dependencyBot === ciDigest) errs.push(`accounts.dependencyBot and accounts.ciDigest name the same account (${dependencyBot})`);
  const ids = policy.eligible.map((e) => e.id);
  if (new Set(ids).size !== ids.length) errs.push('eligible ids are not unique');
  const missing = policy.order.filter((o) => !ids.includes(o));
  const unordered = ids.filter((i) => !policy.order.includes(i));
  if (missing.length || unordered.length) errs.push(`order and eligible disagree: ${[...missing, ...unordered].join(', ')}`);
  return errs;
}

/**
 * Feature 118 (FR-015, FR-016): project "carries non-bot work" onto the PR's label. Live passes only; a dry run says
 * what it would do. Only ever called for a bot PR.
 */
async function reconcileNonBotLabel(p, nonBotWork, io, log, dryRun) {
  const has = (p.labels ?? []).some((l) => (l?.name ?? l) === ledger.NON_BOT_WORK);
  const action = nonBotWork && !has ? 'add' : !nonBotWork && has ? 'remove' : null;
  if (!action) return;
  const what = `${action} label ${ledger.NON_BOT_WORK} ${action === 'add' ? 'to' : 'from'} #${p.number}`;
  if (dryRun) {
    log(`[dry-run] would ${what}`);
    return;
  }
  if (action === 'add') await io.addPrLabel(p.number, ledger.NON_BOT_WORK);
  else await io.removePrLabel(p.number, ledger.NON_BOT_WORK);
  log(`${action === 'add' ? 'added' : 'removed'} ${ledger.NON_BOT_WORK} ${action === 'add' ? 'to' : 'from'} #${p.number}: ${nonBotWork ? 'it carries a commit the dependency bot did not make' : 'no commit by anyone else is left'}`);
}

/**
 * Judge every open Renovate PR (a renovate/ branch opened by policy.accounts.dependencyBot with Renovate's marker).
 * Files are fetched only for a PR that passes the cheap checks. For each bot PR the pass also reads its commits and
 * reconciles the non-bot-work label (feature 118). Returns every Renovate PR with its check (recovery needs them
 * all) and the eligible ones in policy order.
 */
async function judge(policy, io, log, { dryRun = false } = {}) {
  const renovate = [];
  for (const p of await io.openPrs()) {
    if (!String(p.head?.ref ?? '').startsWith('renovate/')) continue;
    const pre = preCheck(p, policy);
    const v = pre ?? eligibility(p, await io.prFiles(p.number), policy);
    log(`#${p.number} ${p.head?.ref}: ${v.eligible ? `eligible (${v.entry.id})` : `ineligible — ${v.reason}: ${v.detail}`}`);
    if (v.reason === 'author') continue; // not opened by Renovate: neither merged, counted nor labelled
    const nonBotWork = carriesNonBotWork(await io.prCommits(p.number), policy.accounts.dependencyBot);
    await reconcileNonBotLabel(p, nonBotWork, io, log, dryRun);
    const check = await io.checkSha({ sha: p.head.sha, event: 'pull_request' });
    renovate.push({ p, v, check, nonBotWork, code: check.code, updates: v.updates ?? updatesHash(parseUpdateRows(p.body) ?? []), rank: v.eligible ? policy.order.indexOf(v.entry.id) : -1 });
  }
  const judged = renovate.filter((j) => j.v.eligible).sort((a, b) => a.rank - b.rank || a.p.number - b.p.number);
  return { renovate, judged };
}

/** One controller pass. Returns the exit code. */
export async function pass({ dryRun = false } = {}, io) {
  const log = io.log ?? console.log;

  // 1. The policy.
  let policy;
  try {
    policy = await io.readPolicy();
  } catch (err) {
    log(`policy unreadable: ${err.message} — nothing done`);
    return 1;
  }
  const problems = policyProblems(policy, io.schema ?? loadSchema());
  if (problems.length) {
    log(`policy invalid — nothing done:\n  ${problems.join('\n  ')}`);
    return 1;
  }

  // 2. The ledger.
  const item = policy.ledgerItem;
  const issue = await io.getIssue(item);
  if (!issue) {
    log(`ledger item #${item} not found — the controller is off`);
    return 0;
  }
  if (issue.state !== 'open') {
    log(`ledger item #${item} is ${issue.state} — the controller is off (kill switch)`);
    return 0;
  }
  const labels = new Set((issue.labels ?? []).map((l) => l.name ?? l));
  // Feature 118 (FR-011): only the automerge account's comments are records; anything else is logged, never counted.
  const automerger = policy.accounts.automerge;
  const { records, ignored } = ledger.readRecords(await io.listComments(item), { author: automerger });
  log(`ledger #${item}: ${records.length} record(s); ignored ${ignored.length} not posted by ${automerger}${ignored.length ? `: ${ignored.map((r) => r.url ?? r.kind).join(' ')}` : ''}`);
  const ctx = {
    policy,
    records,
    mainHead: null,
    dryRun,
    log,
    io,
    async record(kind, fields, sentence) {
      const body = ledger.formatRecord(kind, fields, sentence);
      if (dryRun) {
        log(`[dry-run] would record ${kind}: ${sentence}`);
        return;
      }
      await io.postComment(item, body);
      // The comment this pass just posted is the automerge account's own.
      records.push(...ledger.readRecords([{ body, user: { login: automerger } }], { author: automerger }).records);
    },
    async label(action, name) {
      if (dryRun) {
        log(`[dry-run] would ${action} label ${name}`);
        return;
      }
      if (action === 'add') await io.addLabel(item, name);
      else await io.removeLabel(item, name);
      if (action === 'add') labels.add(name);
      else labels.delete(name);
    },
  };
  const skippedOnce = async (state, why = `Automatic merging is ${state}`) => {
    const last = records.at(-1);
    if (last?.kind === 'skipped' && last.outcome === state) {
      log(`${state} — nothing done (already recorded)`);
      return;
    }
    await ctx.record('skipped', { outcome: state }, `${why}: this pass did nothing, and no further pass records it until the state changes.`);
    log(`${state} — nothing done`);
  };
  if (labels.has(ledger.PAUSED)) {
    await skippedOnce('paused');
    return 0;
  }

  // 2b. The required checks (item #1283). Read up front, not lazily per PR: a pass with no bot PR open must still
  // touch every endpoint a merge needs, or a dry run proves nothing. /branch_protections is admin-only; a refusal
  // falls back to ci-status's built-in list, which has drifted twice, so it stops the pass instead.
  const required = await io.requiredChecks();
  if (required.source !== 'branch-protection') {
    const why = required.note.replace(/ — using the built-in list, which may be stale$/, '');
    log(`required checks: ⚠ ${why} — nothing is judged against the built-in list`);
    await skippedOnce(ledger.PROTECTION_UNREADABLE, `Automatic merging cannot tell which checks main requires (${why})`);
    return 1;
  }
  log(`required checks: from ${required.note} (${required.globs.length}: ${required.globs.join(', ')})`);

  // 3. A deploy in flight on main's effective tip.
  const head = await io.mainHead();
  ctx.mainHead = head;
  const main = await io.checkSha({ sha: head, event: 'push' });
  if (main.code === 3 || main.settled === false || main.deploy?.state === 'waiting') {
    log(`main ${short(head)} is still running CI or its deploy — no merge while a deploy is in flight`);
    if (dryRun) {
      log('[dry-run] listing only: a live pass would stop here');
      await judge(policy, io, log, { dryRun });
    }
    return 0;
  }

  // 4. Settle the last merge.
  for (const m of records.filter((r) => r.kind === 'merged' && r.merge)) {
    if (ledger.hasKey(records, 'deploy', { merge: m.merge })) continue;
    const w = await waitForDeploy({ sha: m.merge, timeoutSeconds: 0 }, io);
    if (w.outcome === 'timed-out') {
      log(`the deploy for PR #${m.pr}'s merge ${short(m.merge)} has not finished — waiting`);
      if (dryRun) {
        log('[dry-run] listing only: a live pass would stop here');
        await judge(policy, io, log, { dryRun });
      }
      return 0;
    }
    const outcome = w.outcome === 'achieved' ? (w.deploy === 'not-needed' ? 'not-needed' : 'success') : 'failure';
    await ctx.record('deploy', { merge: m.merge, outcome, run: w.runId ?? '-' },
      `The deploy after the automatic merge of PR #${m.pr} (${short(m.merge)}): ${outcome}. ${w.reason}.`);
    if (outcome === 'failure') {
      if (!labels.has(ledger.STOPPED)) await ctx.label('add', ledger.STOPPED);
      log(`deploy FAILED after the automatic merge of PR #${m.pr}: ${w.reason}. Set ${ledger.STOPPED}; no merge until a deploy on main succeeds.`);
      return 1;
    }
  }
  if (labels.has(ledger.STOPPED)) {
    const lastFail = [...records].reverse().find((r) => r.kind === 'deploy' && r.outcome === 'failure');
    if (main.code === 0 && main.deploy?.state === 'passed' && head !== lastFail?.merge) {
      await ctx.label('remove', ledger.STOPPED);
      log(`a deploy on main succeeded since (${short(head)}, run ${main.deploy.runId}) — cleared ${ledger.STOPPED}`);
    } else {
      await skippedOnce('stopped');
      return 0;
    }
  }

  const { renovate, judged } = await judge(policy, io, log, { dryRun });

  // 5. Recover (Story 6).
  await recover(ctx, renovate, main);

  // 6. Merge at most one.
  const othersBusy = judged.some((j) => !isLfm(j) && (j.code === 0 || j.code === 3));
  for (const j of judged) {
    const { p } = j;
    if (isLfm(j) && othersBusy) {
      log(`#${p.number}: lock file maintenance waits while another eligible PR is green or pending`);
      continue;
    }
    if (j.code !== 0) {
      log(`#${p.number}: required checks ${j.code === 1 ? 'failed' : 'pending or missing'} on ${short(p.head.sha)}`);
      continue;
    }
    if (p.mergeable === false) {
      log(`#${p.number}: the forge reports a conflict`);
      continue;
    }
    if (ledger.hasKey(records, 'merged', { pr: p.number, head: p.head.sha })) {
      log(`#${p.number}: the ledger already records a merge of ${short(p.head.sha)} — not merged twice`);
      continue;
    }
    if (dryRun) {
      log(`[dry-run] would merge #${p.number} (${p.head.ref}) at ${short(p.head.sha)}`);
      return 0;
    }
    const r = await mergeWhenGreen({ pr: p.number, timeoutSeconds: 0, expectHead: p.head.sha }, io);
    log(`#${p.number}: ${r.outcome} — ${r.reason}`);
    if (r.outcome === 'achieved') {
      await ctx.record('merged', { pr: p.number, branch: p.head.ref, head: p.head.sha, updates: j.v.updates, merge: r.mergeCommit },
        `Merged PR #${p.number} (${p.head.ref}) at ${short(p.head.sha)}: eligible under policy entry ${j.v.entry.id}, every required check green.`);
    } else if (!ledger.hasMergeRefused(records, p.number, p.head.sha)) {
      // Item #1300: the only trace of a refusal used to be this pass's log, which this forge cannot serve back.
      await ctx.record('skipped', { pr: p.number, branch: p.head.ref, head: p.head.sha, updates: j.v.updates, outcome: ledger.MERGE_REFUSED, cause: r.outcome },
        `Tried to merge PR #${p.number} (${p.head.ref}) at ${short(p.head.sha)} and was refused (${r.outcome}): ${r.reason}. Recorded once for this head; a later pass tries again.`);
    }
    return 0; // one merge attempt per pass
  }
  log('nothing to merge this pass');
  return 0;
}

// ── the real forge ───────────────────────────────────────────────────────────────────────────────

/** The batch helpers' forge io, plus the ledger, the PR list and the Renovate dispatch. */
export function makeControllerIo(tokens, { log = console.log } = {}) {
  const base = makeRealIo(tokens, { log });
  const { apiBase, owner, repo } = parseOrigin(readOrigin());
  const R = `/repos/${owner}/${repo}`;
  const reader = forgeClient({ apiBase, token: tokens.read });
  const writer = () => forgeClient({ apiBase, token: tokens.issue });
  const ok = (res, what, accept = [200]) => {
    if (res.status === 401 || res.status === 403) throw new AuthError(`${what} answered ${res.status}: the credential was refused or lacks the scope`);
    if (!accept.includes(res.status)) throw new Error(`${what} answered ${res.status}${res.data?.message ? ` ${res.data.message}` : ''}`);
    return res.data;
  };
  const pages = async (path, what) => {
    const all = [];
    for (let page = 1; page < 50; page += 1) {
      const sep = path.includes('?') ? '&' : '?';
      const got = ok(await reader.request('GET', `${path}${sep}page=${page}&limit=50`), what) ?? [];
      all.push(...got);
      if (got.length < 50) break;
    }
    return all;
  };
  let labelIds = null;
  const labelId = async (name) => {
    labelIds ??= new Map((await pages(`${R}/labels`, 'GET labels')).map((l) => [l.name, l.id]));
    const id = labelIds.get(name);
    if (!id) throw new Error(`label ${name} does not exist (node scripts/backlog.mjs setup-labels)`);
    return id;
  };
  return {
    ...base,
    log,
    readPolicy: async () => readPolicyFile(),
    async getIssue(n) {
      const res = await reader.request('GET', `${R}/issues/${n}`);
      if (res.status === 404) return null;
      return ok(res, `GET issues/${n}`);
    },
    listComments: (n) => pages(`${R}/issues/${n}/comments`, `GET issues/${n}/comments`),
    async postComment(n, body) {
      ok(await writer().request('POST', `${R}/issues/${n}/comments`, { body }), `POST issues/${n}/comments`, [200, 201]);
    },
    async addLabel(n, name) {
      ok(await writer().request('POST', `${R}/issues/${n}/labels`, { labels: [await labelId(name)] }), `POST issues/${n}/labels`, [200, 201]);
    },
    async removeLabel(n, name) {
      ok(await writer().request('DELETE', `${R}/issues/${n}/labels/${await labelId(name)}`), `DELETE issues/${n}/labels`, [200, 204]);
    },
    openPrs: () => pages(`${R}/pulls?state=open`, 'GET pulls'),
    async prFiles(n) {
      return (await pages(`${R}/pulls/${n}/files`, `GET pulls/${n}/files`)).map((f) => f.filename);
    },
    /** Feature 118 (research R5): each commit's author and committer forge logins; null when the forge maps none. */
    async prCommits(n) {
      return (await pages(`${R}/pulls/${n}/commits`, `GET pulls/${n}/commits`)).map((c) => ({ sha: c.sha, author: c.author?.login ?? null, committer: c.committer?.login ?? null }));
    },
    /** A PR's labels are its issue's labels; written with the issue token, like the ledger's. */
    async addPrLabel(n, name) {
      ok(await writer().request('POST', `${R}/issues/${n}/labels`, { labels: [await labelId(name)] }), `POST issues/${n}/labels`, [200, 201]);
    },
    async removePrLabel(n, name) {
      ok(await writer().request('DELETE', `${R}/issues/${n}/labels/${await labelId(name)}`), `DELETE issues/${n}/labels`, [200, 204]);
    },
    /**
     * The failure digests ci-failure-digest.mjs posted on PR `n` for this head, newest first: `{ digests, ignored }`.
     * Feature 118: only `author`'s (policy accounts.ciDigest) count; any other login's digest is ignored.
     */
    async failureDigest(n, head, { author } = {}) {
      const comments = await pages(`${R}/issues/${n}/comments`, `GET issues/${n}/comments`);
      return usableDigests(comments, { author, head, pr: n });
    },
    /** A file's text at a commit (item #1304, the lockfile moves); null when the file is absent there. */
    async readFileAt(path, ref) {
      const url = `${apiBase}${R}/raw/${path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(ref)}`;
      const res = await fetch(url, { headers: { Authorization: `token ${tokens.read}` }, signal: AbortSignal.timeout(60000) });
      if (res.status === 404) return null;
      if (res.status === 401 || res.status === 403) throw new AuthError(`GET raw/${path} answered ${res.status}`);
      if (!res.ok) throw new Error(`GET raw/${path} answered ${res.status}`);
      return res.text();
    },
    async dispatchRenovate() {
      const w = forgeClient({ apiBase, token: tokens.write() });
      ok(await w.request('POST', `${R}/actions/workflows/renovate.yml/dispatches`, { ref: 'main', inputs: { dryRun: 'false' } }), 'dispatch renovate.yml', [204]);
    },
  };
}

// ── entry ────────────────────────────────────────────────────────────────────────────────────────

export async function main(argv, { env = process.env, log = console.log, makeIo = makeControllerIo } = {}) {
  let cmd;
  try {
    cmd = resolveCommand(argv);
  } catch (err) {
    if (!(err instanceof ArgvError)) throw err;
    log(err.message);
    return 2;
  }
  if (cmd.command === 'help') {
    log(USAGE);
    return 0;
  }
  try {
    // The ledger and the dashboard are written unless this is a dry run.
    const tokens = resolveTokens({ command: 'pass', needsIssue: !cmd.dryRun }, env);
    return await pass({ dryRun: cmd.dryRun }, makeIo(tokens, { log }));
  } catch (err) {
    if (err instanceof AuthError) {
      log(`auth: ${err.message}`);
      return 3;
    }
    if (err instanceof ProtectionUnreadableError) {
      // The preflight read it, a later read failed: nothing past that point was judged.
      log(`${err.message} — the pass stopped there`);
      return 1;
    }
    log(`unexpected error: ${err?.stack ?? err}`);
    return 1;
  }
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
