#!/usr/bin/env node
// Feature 117 (Story 7): the permanent batch helpers for clearing a batch of dependency updates by hand.
// scripts/dependency-automerge.mjs imports the same functions, so a person and the automation share one
// implementation (research R12, contracts/dependency-batch-cli.md).
//
// WHY THIS EXISTS. During the 2026-12 catch-up the loop around `forge-pr.mjs merge` and `ci-status.mjs watch`, and
// the dashboard tick, were rebuilt by hand three times. Two copies broke, and one reported success after merging
// nothing. So the loop lives here, under ONE exit contract:
//
//   0 achieved   it did what it was asked: >=1 box ticked, the PR merged, the deploy succeeded
//   1 failed     it did not: nothing ticked, nothing merged, a required check failed, the deploy failed
//   2 usage      bad arguments; nothing was done
//   3 auth       a credential is missing or was refused
//   4 timed-out  the wait ran out with nothing failed; distinct from success and from failure
//
// The last line of stdout is always `outcome=<word> reason=<one line>`. A success with nothing done does not exist.
//
// Verdicts come from ci-status.mjs's STRUCTURED verdict (loadVerdict), never from its printed text, so a harmless
// formatting change in a run's output cannot flip an outcome (AS 7.3). Merges go through forge-pr.mjs's cmdMerge
// checks (the head equals --expect-head, the forge reports mergeable, ci-status reports mergeable). Dashboard ticks
// go through lib/renovate-dashboard.mjs (the runbook §2 one-character edit). Node built-ins only (T039: neither
// ci-status.mjs nor forge-pr.mjs imports a non-built-in package, transitively).
//
// Credentials come from the environment only, never argv (check-no-argv-secrets.mjs):
//   MCM_FORGE_TOKEN        reads (PRs, statuses, runs, the dashboard)
//   MCM_FORGE_ISSUE_TOKEN  dashboard edits
//   the origin credential  merges (`git credential fill`, as forge-pr.mjs)
//   DEP_AUTOMERGE_TOKEN    in CI, all three
//   CI_DIGEST_TOKEN        in CI, the branch-protection read ONLY (item #1283): that endpoint is admin-only, and
//                          mcm-automerge is a Write collaborator, so its own token gets 403 there

import { ArgvError, wantsHelp } from './lib/argv-contract.mjs';
import { isMain } from './lib/is-main.mjs';
import { parseCheckboxes, tickCheckbox } from './lib/renovate-dashboard.mjs';
import { forgeWriteToken, parseOrigin, readOrigin } from './lib/forge-credential.mjs';
import { cmdMerge, forgeClient } from './forge-pr.mjs';
import { CiStatusError, exitCodeForVerdict, loadVerdict, outstandingContexts, readRequiredGlobs } from './ci-status.mjs';
import { SKIP_CI_RE, STATUS_CONTEXT as CD_STATUS_CONTEXT, outcomeOfDescription } from './cd-dispatch-gate.mjs';
import { readPolicyFile } from './lib/automerge-policy.mjs';

export const EXIT_CODES = Object.freeze({ achieved: 0, failed: 1, usage: 2, auth: 3, 'timed-out': 4 });

/** The Dependency Dashboard item: the automerge policy's `dashboardItem` (feature 118, FR-026), never a literal here. */
export const DASHBOARD_ITEM = readPolicyFile().dashboardItem;
const POLL_SECONDS = 30;
const DEFAULT_TIMEOUT_SECONDS = 3600;

/** CLI section names → the dashboard headings (the checkbox KEY is always read from the body, never from here). */
export const SECTION_FLAGS = Object.freeze({
  'rate-limited': 'Rate-Limited',
  'awaiting-schedule': 'Awaiting Schedule',
  'pending-approval': 'Pending Approval',
  'pending-status-checks': 'Pending Status Checks',
  'open-rebase': 'Open',
});
/** What `select-waiting` ticks with no --section: the waiting entries. A major's approval is never a default. */
export const DEFAULT_SECTIONS = Object.freeze(['rate-limited', 'awaiting-schedule']);

export const ACCEPTED_FLAGS = ['--section', '--branch', '--dry-run', '--timeout', '--sha', '--pr', '--help', '-h'];

export const USAGE = `Usage:
  node scripts/dependency-batch.mjs select-waiting  [--section <name>]... [--branch <renovate/...>]... [--dry-run]
  node scripts/dependency-batch.mjs merge-when-green <pr> [--timeout <seconds>] [--dry-run]
  node scripts/dependency-batch.mjs wait-for-deploy (--sha <40-hex main sha> | --pr <merged pr>) [--timeout <seconds>]
  node scripts/dependency-batch.mjs --help | -h

--section is one of: ${Object.keys(SECTION_FLAGS).join(', ')} (default: ${DEFAULT_SECTIONS.join(', ')}).
Exit codes: 0 achieved · 1 failed · 2 usage · 3 auth · 4 timed-out. The last line is outcome=<word> reason=<text>.
A dry run does nothing, so it never reports achieved.`;

/**
 * Item #1283: the required set could not be read from branch protection, so ci-status fell back to its built-in list.
 * No merge decision is ever made against that list (it has drifted twice), so every verdict read throws this instead.
 */
export class ProtectionUnreadableError extends Error {}

/** A missing or refused credential: exit 3. */
export class AuthError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AuthError';
  }
}

const short = (sha) => String(sha ?? '').slice(0, 12);
const result = (outcome, reason, lines = []) => ({ outcome, reason, lines });

// ── argv ─────────────────────────────────────────────────────────────────────────────────────────

/** Parse a subcommand's arguments: `values` take one value each, `repeatable` may repeat, anything else is refused. */
function parseFlags(args, { flags = [], values = [], repeatable = [], maxPositionals = 0 }) {
  const out = { flags: new Set(), values: new Map(), lists: new Map(repeatable.map((r) => [r, []])), positionals: [] };
  for (let i = 0; i < args.length; i += 1) {
    const tok = args[i];
    if (tok === '') continue;
    if (!tok.startsWith('-')) {
      out.positionals.push(tok);
      continue;
    }
    const eq = tok.indexOf('=');
    const name = eq === -1 ? tok : tok.slice(0, eq);
    if (flags.includes(name)) {
      if (eq !== -1) throw new ArgvError(`${name} does not take a value\n\n${USAGE}`);
      out.flags.add(name);
      continue;
    }
    if (!values.includes(name) && !repeatable.includes(name)) {
      throw new ArgvError(`unrecognised argument(s): ${tok}\naccepted: ${[...flags, ...values, ...repeatable].join(', ')}\n\n${USAGE}`);
    }
    let v;
    if (eq !== -1) v = tok.slice(eq + 1);
    else {
      v = args[i + 1];
      i += 1;
    }
    if (v === undefined || v === '' || v.startsWith('-')) throw new ArgvError(`${name} needs a value\n\n${USAGE}`);
    if (repeatable.includes(name)) out.lists.get(name).push(v);
    else if (out.values.has(name)) throw new ArgvError(`${name} was given twice\n\n${USAGE}`);
    else out.values.set(name, v);
  }
  if (out.positionals.length > maxPositionals) {
    throw new ArgvError(`unexpected positional argument(s): ${out.positionals.slice(maxPositionals).join(', ')}\n\n${USAGE}`);
  }
  return out;
}

function timeoutOf(values) {
  if (!values.has('--timeout')) return DEFAULT_TIMEOUT_SECONDS;
  const t = values.get('--timeout');
  if (!/^\d+$/.test(t)) throw new ArgvError(`--timeout must be a whole number of seconds, got ${JSON.stringify(t)}\n\n${USAGE}`);
  return Number(t);
}

function prOf(v, flag) {
  if (!/^[1-9]\d*$/.test(v ?? '')) throw new ArgvError(`${flag} must be a PR number, got ${JSON.stringify(v ?? '')}\n\n${USAGE}`);
  return Number(v);
}

/** argv → a command object. Throws ArgvError before anything is done. */
export function resolveCommand(argv) {
  const args = (argv ?? []).filter((a) => a !== '');
  if (args.length === 0 || wantsHelp(args)) return { command: 'help' };
  const [sub, ...rest] = args;
  if (sub === 'select-waiting') {
    const p = parseFlags(rest, { flags: ['--dry-run'], repeatable: ['--section', '--branch'] });
    const sections = p.lists.get('--section');
    for (const s of sections) {
      if (!Object.hasOwn(SECTION_FLAGS, s)) throw new ArgvError(`--section ${s} is not one of ${Object.keys(SECTION_FLAGS).join(', ')}\n\n${USAGE}`);
    }
    const branches = p.lists.get('--branch');
    for (const b of branches) {
      if (!/^renovate\/[A-Za-z0-9._/()-]+$/.test(b)) throw new ArgvError(`--branch ${b} is not a renovate/ branch\n\n${USAGE}`);
    }
    return { command: 'select-waiting', sections, branches, dryRun: p.flags.has('--dry-run') };
  }
  if (sub === 'merge-when-green') {
    const p = parseFlags(rest, { flags: ['--dry-run'], values: ['--timeout'], maxPositionals: 1 });
    return { command: 'merge-when-green', pr: prOf(p.positionals[0], '<pr>'), timeoutSeconds: timeoutOf(p.values), dryRun: p.flags.has('--dry-run') };
  }
  if (sub === 'wait-for-deploy') {
    const p = parseFlags(rest, { values: ['--sha', '--pr', '--timeout'] });
    const sha = p.values.get('--sha');
    const pr = p.values.get('--pr');
    if ((sha === undefined) === (pr === undefined)) throw new ArgvError(`wait-for-deploy takes exactly one of --sha or --pr\n\n${USAGE}`);
    if (sha !== undefined && !/^[0-9a-f]{40}$/.test(sha)) throw new ArgvError(`--sha must be a full 40-hex sha, got ${JSON.stringify(sha)}\n\n${USAGE}`);
    return { command: 'wait-for-deploy', sha: sha ?? null, pr: pr === undefined ? null : prOf(pr, '--pr'), timeoutSeconds: timeoutOf(p.values) };
  }
  throw new ArgvError(`unrecognised command: ${sub}\n\n${USAGE}`);
}

/** The credentials a command needs, from env only. Throws AuthError for a missing one. `write` is resolved lazily. */
export function resolveTokens(cmd, env = process.env) {
  const automerge = env.DEP_AUTOMERGE_TOKEN || '';
  const read = automerge || env.MCM_FORGE_TOKEN || '';
  if (!read) throw new AuthError('no read credential: set MCM_FORGE_TOKEN (or, in CI, DEP_AUTOMERGE_TOKEN)');
  let issue = null;
  if (cmd.needsIssue ?? (cmd.command === 'select-waiting' && !cmd.dryRun)) {
    issue = automerge || env.MCM_FORGE_ISSUE_TOKEN || '';
    if (!issue) throw new AuthError('no dashboard credential: set MCM_FORGE_ISSUE_TOKEN (or, in CI, DEP_AUTOMERGE_TOKEN)');
  }
  const write = () => {
    if (automerge) return automerge;
    try {
      return forgeWriteToken();
    } catch (err) {
      throw new AuthError(`no merge credential: ${err.message}`);
    }
  };
  // Item #1283: /branch_protections answers 403 to a non-admin, so the merging account cannot read it. The owner's
  // CI_DIGEST_TOKEN reads it, for that one call only; by hand the read token is the owner's and needs no second one.
  const protection = env.CI_DIGEST_TOKEN || read;
  return { read, issue, write, protection };
}

// ── the three helpers (pure over `io`) ───────────────────────────────────────────────────────────

/**
 * Wait on the PR's head as read ONCE, then merge it with that head as --expect-head. Never chases a new commit.
 * `expectHead` (optional, the controller passes it) must equal the head read.
 */
export async function mergeWhenGreen({ pr, timeoutSeconds = DEFAULT_TIMEOUT_SECONDS, dryRun = false, expectHead = null }, io) {
  const p = await io.getPr(pr);
  if (!p) return result('failed', `nothing merged: PR #${pr} not found`);
  if (p.merged) {
    if (expectHead && p.head?.sha !== expectHead) {
      return result('failed', `nothing merged: PR #${pr} was merged at ${short(p.head?.sha)}, not ${short(expectHead)}`);
    }
    return { ...result('achieved', `already merged ${p.merge_commit_sha}`), mergeCommit: p.merge_commit_sha };
  }
  if (p.state !== 'open') return result('failed', `nothing merged: PR #${pr} is ${p.state}`);
  if (p.draft) return result('failed', `nothing merged: PR #${pr} is a draft`);
  const head = p.head?.sha;
  if (expectHead && head !== expectHead) return result('failed', `nothing merged: head moved (${short(expectHead)} → ${short(head)})`);

  const deadline = io.now() + timeoutSeconds * 1000;
  for (;;) {
    const { code } = await io.checkSha({ sha: head, event: 'pull_request' });
    if (code === 0) break;
    if (code === 1) return result('failed', `nothing merged: a required check failed on ${short(head)}`);
    if (code === 2) throw new AuthError(`ci-status could not read ${short(head)}`);
    if (io.now() >= deadline) return result('timed-out', `no verdict for ${short(head)} after ${timeoutSeconds}s; nothing merged`);
    await io.sleep(Math.min(POLL_SECONDS * 1000, Math.max(deadline - io.now(), 0)));
  }

  const again = await io.getPr(pr);
  if (again?.merged && again.head?.sha === head) return { ...result('achieved', `already merged ${again.merge_commit_sha}`), mergeCommit: again.merge_commit_sha };
  if (!again || again.head?.sha !== head) {
    return result('failed', `nothing merged: head moved (${short(head)} → ${short(again?.head?.sha)}); the new commit is not chased`);
  }
  if (dryRun) return result('failed', `nothing merged: dry run (${short(head)} is green and would be merged)`);
  try {
    const { mergeCommit } = await io.merge({ pr, expectHead: head });
    return { ...result('achieved', `merged ${mergeCommit} (PR #${pr} at ${short(head)})`), mergeCommit };
  } catch (err) {
    if (err instanceof AuthError) throw err;
    if (/not --expect-head/.test(err.message)) return result('failed', `nothing merged: head moved (${err.message})`);
    return result('failed', `nothing merged: ${err.message}`);
  }
}

/** Wait for main's app-ci and the dispatched deploy of `sha` (or of `pr`'s merge commit). */
export async function waitForDeploy({ sha = null, pr = null, timeoutSeconds = DEFAULT_TIMEOUT_SECONDS }, io) {
  let target = sha;
  if (pr) {
    const p = await io.getPr(pr);
    if (!p) return result('failed', `PR #${pr} not found`);
    if (!p.merged || !p.merge_commit_sha) return result('failed', `PR #${pr} is not merged, so nothing deploys`);
    target = p.merge_commit_sha;
  }
  const named = async (r) => {
    const head = await io.mainHead();
    if (head && head !== target) r.reason += ` (main has moved on to ${short(head)}; this is the run for ${short(target)})`;
    return r;
  };
  const deadline = io.now() + timeoutSeconds * 1000;
  let carried = '';
  for (;;) {
    const { code, deploy, cd = null } = await io.checkSha({ sha: target, event: 'push' });
    const done = (outcome, reason, extra = {}) => named({ ...result(outcome, `${reason}${carried}`), ...extra });
    if (deploy?.state === 'failed') return done('failed', `deploy failed: cd-deploy run ${deploy.runId} for ${short(target)}`, { deploy: 'failure', runId: deploy.runId });
    if (code === 1) return done('failed', `a required check failed on ${short(target)}, so it does not deploy`);
    if (code === 2) throw new AuthError(`ci-status could not read ${short(target)}`);
    if (code === 0 && deploy?.state === 'passed') {
      return done('achieved', `deploy succeeded: cd-deploy run ${deploy.runId} for ${short(target)}`, { deploy: 'success', runId: deploy.runId });
    }
    if (deploy && (deploy.state === 'superseded' || deploy.state === 'skipped')) {
      return done('failed', `cd-deploy run ${deploy.runId} for ${short(target)} was ${deploy.state}: prod did not get this commit`, { deploy: 'failure', runId: deploy.runId });
    }
    // The cd-dispatch gate's published decision (cd-dispatch-gate.mjs outcomeOfDescription): no deploy is coming.
    if (code === 0 && !deploy && cd === 'nothing-to-deploy') {
      return done('achieved', `no deploy needed: the cd-dispatch gate found nothing deployable changed at ${short(target)}`, { deploy: 'not-needed' });
    }
    if (code === 0 && !deploy && cd === 'refused') return done('failed', `the cd-dispatch gate refused to deploy ${short(target)}`, { deploy: 'failure' });
    if (code === 0 && !deploy && cd === 'superseded') {
      const tip = await io.mainHead();
      if (tip && tip !== target) {
        carried = ` (${short(target)} was superseded; its deploy is carried by ${short(tip)})`;
        target = tip;
        continue;
      }
    }
    if (io.now() >= deadline) {
      return done('timed-out', `no finished deploy for ${short(target)} after ${timeoutSeconds}s${deploy ? ` (run ${deploy.runId} still running)` : ''}`);
    }
    await io.sleep(Math.min(POLL_SECONDS * 1000, Math.max(deadline - io.now(), 0)));
  }
}

/** Tick the dashboard's waiting boxes, one re-read and one-character edit each (lib/renovate-dashboard.mjs). */
export async function selectWaiting({ sections = [], branches = [], dryRun = false }, io) {
  const names = sections.length ? sections : DEFAULT_SECTIONS;
  const wanted = names.map((s) => SECTION_FLAGS[s]);
  const boxes = parseCheckboxes(await io.readBody()).filter((b) => wanted.includes(b.section));
  const targets = boxes.filter((b) => !b.checked && (!branches.length || branches.includes(b.branch)));
  const lines = [];
  for (const b of branches) {
    if (!targets.some((t) => t.branch === b)) lines.push(`skipped ${b}: no unticked box in ${names.join(', ')}`);
  }
  if (dryRun) {
    for (const t of targets) lines.push(`would tick ${t.marker}  [${t.section}]`);
    return result('failed', `nothing ticked: dry run (${targets.length} box(es) would be ticked)`, lines);
  }
  let ticked = 0;
  for (const t of targets) {
    const r = await tickCheckbox(io, t.branch);
    if (r.status === 'ticked') {
      ticked += 1;
      lines.push(`ticked ${r.marker}`);
    } else {
      lines.push(`skipped ${t.branch}: ${r.status}`);
    }
  }
  if (ticked) return result('achieved', `${ticked} box(es) ticked`, lines);
  return result('failed', `nothing ticked: ${targets.length ? 'every box was skipped' : `no unticked box in ${names.join(', ')}`}`, lines);
}

// ── the real forge ───────────────────────────────────────────────────────────────────────────────

const ADVISORY_CONTEXT = 'dependency-advisories';
function advisoryState(verdict) {
  const c = (verdict.gate?.all ?? verdict.all ?? []).find((x) => String(x.context ?? '').startsWith(ADVISORY_CONTEXT));
  if (!c) return null;
  return c.state === 'passed' ? 'success' : c.state === 'failed' ? 'failure' : null;
}

/** The forge-backed `io`. Every call reads live state; nothing is cached between calls. */
export function makeRealIo(tokens, { log = console.log } = {}) {
  const { apiBase, owner, repo } = parseOrigin(readOrigin());
  const repoPath = `/repos/${owner}/${repo}`;
  const reader = forgeClient({ apiBase, token: tokens.read });
  const ok = (res, what) => {
    if (res.status === 401 || res.status === 403) throw new AuthError(`${what} answered ${res.status}: the credential was refused or lacks the scope`);
    if (res.status !== 200) throw new Error(`${what} answered ${res.status}${res.data?.message ? ` ${res.data.message}` : ''}`);
    return res.data;
  };
  const conn = { token: tokens.read, protectionToken: tokens.protection, base: apiBase, owner, repo };
  const unreadable = (r) => new ProtectionUnreadableError(`required checks unknown: ${r.note}; nothing is judged against the built-in list`);
  const checkSha = async ({ sha, event }) => {
    try {
      const { verdict, requiredGlobs } = await loadVerdict({ sha, event }, conn);
      // Fail closed (item #1283): a verdict judged against the built-in list can call a PR green while a check
      // branch protection requires is pending or red.
      if (requiredGlobs.source !== 'branch-protection') throw unreadable(requiredGlobs);
      const d = verdict.deploy;
      const gate = (verdict.gate?.all ?? verdict.all ?? []).find((c) => String(c.context ?? '').startsWith(CD_STATUS_CONTEXT));
      return {
        code: exitCodeForVerdict(verdict),
        // Has this commit finished happening (advisory rows included: trigger-cd, the dispatched deploy)?
        settled: outstandingContexts(verdict).settled,
        deploy: d ? { state: d.state, runId: d.runId } : null,
        cd: gate ? outcomeOfDescription(gate.description) : null,
        // The required contexts that failed (recovery reads which jobs to classify, and the shared-failure rule).
        failed: (verdict.gate?.blocking ?? verdict.blocking ?? []).map((c) => c.context),
        // The daily dependency-advisories status, when this commit carries one (research R7: a fixed shared cause).
        advisories: advisoryState(verdict),
      };
    } catch (err) {
      if (err instanceof CiStatusError && /\b40[13]\b/.test(err.message)) throw new AuthError(err.message);
      throw err;
    }
  };
  return {
    now: () => Date.now(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    async getPr(n) {
      const res = await reader.request('GET', `${repoPath}/pulls/${n}`);
      if (res.status === 404) return null;
      return ok(res, `GET pulls/${n}`);
    },
    checkSha,
    /** The required set main's branch protection names, and where it came from: the controller's preflight. */
    requiredChecks: () => readRequiredGlobs(conn, 'main'),
    async merge({ pr, expectHead }) {
      const forge = forgeClient({ apiBase, token: tokens.write() });
      return cmdMerge({ pr, expectHead }, {
        forge,
        repoPath,
        log,
        ciStatus: async (sha) => (await checkSha({ sha, event: 'pull_request' })).code,
      });
    },
    /**
     * Main's EFFECTIVE tip: the newest first-parent commit that runs CI. cd-deploy pushes its promotion commit with
     * [skip ci], so the literal tip usually carries no status at all, and reading it would mean "still waiting" for
     * ever. The same rule as cd-dispatch-gate.mjs effectiveTip.
     */
    async mainHead() {
      const list = ok(await reader.request('GET', `${repoPath}/commits?sha=main&limit=30&stat=false&verification=false&files=false`), 'GET commits');
      const bySha = new Map(list.map((c) => [c.sha, c]));
      let c = list[0];
      while (c && SKIP_CI_RE.test(c.commit?.message ?? '')) c = bySha.get(c.parents?.[0]?.sha);
      return c?.sha ?? list[0]?.sha ?? null;
    },
    async readBody() {
      return ok(await reader.request('GET', `${repoPath}/issues/${DASHBOARD_ITEM}`), `GET issues/${DASHBOARD_ITEM}`).body ?? '';
    },
    async writeBody(body) {
      const writer = forgeClient({ apiBase, token: tokens.issue });
      const res = await writer.request('PATCH', `${repoPath}/issues/${DASHBOARD_ITEM}`, { body });
      if (res.status === 401 || res.status === 403) throw new AuthError(`PATCH issues/${DASHBOARD_ITEM} answered ${res.status}`);
      if (res.status !== 200 && res.status !== 201) throw new Error(`PATCH issues/${DASHBOARD_ITEM} answered ${res.status}`);
    },
  };
}

// ── entry ────────────────────────────────────────────────────────────────────────────────────────

const oneLine = (s) => String(s).replace(/\s*\n\s*/g, ' ').trim();

/** Run one CLI invocation. Prints its lines and, last, `outcome=… reason=…`. Returns the exit code. */
export async function run(argv, { env = process.env, log = console.log, makeIo = makeRealIo } = {}) {
  const finish = (outcome, reason) => {
    log(`outcome=${outcome} reason=${oneLine(reason)}`);
    return EXIT_CODES[outcome];
  };
  let cmd;
  try {
    cmd = resolveCommand(argv);
  } catch (err) {
    if (!(err instanceof ArgvError)) throw err;
    log(err.message);
    return finish('usage', err.message.split('\n')[0]);
  }
  if (cmd.command === 'help') {
    log(USAGE);
    return 0;
  }
  try {
    const tokens = resolveTokens(cmd, env);
    const io = makeIo(tokens, { log });
    const fn = { 'select-waiting': selectWaiting, 'merge-when-green': mergeWhenGreen, 'wait-for-deploy': waitForDeploy }[cmd.command];
    const r = await fn(cmd, io);
    for (const l of r.lines ?? []) log(l);
    return finish(r.outcome, r.reason);
  } catch (err) {
    if (err instanceof AuthError) return finish('auth', err.message);
    if (err instanceof ProtectionUnreadableError) return finish('failed', `nothing done: ${err.message}`);
    return finish('failed', `unexpected error: ${err?.message ?? err}`);
  }
}

if (isMain(import.meta.url)) {
  run(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
