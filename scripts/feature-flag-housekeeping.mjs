#!/usr/bin/env node
// feature-flag-housekeeping.mjs: the daily feature-flag housekeeping and the weekly report (feature 122, US3/US4;
// contracts/flag-housekeeping-cli.md; data-model.md §2, §4, §6; research R14).
//
//   node scripts/feature-flag-housekeeping.mjs [--dry-run] [--report] [--today <YYYY-MM-DD>]
//
// Run by .forgejo/workflows/feature-flag-housekeeping.yml at 05:15 UTC daily, and on dispatch (dry run by default).
// It reads the records in feature-flags/ and the production state of each flag from Unleash (read-only, a Viewer's
// token), then, for every OVERDUE release or experiment flag:
//   fully on for everyone             → one open cleanup item   `[flag:<name>] Remove released flag`
//   partial, off, or absent           → one open decision issue `[flag:<name>] Decide: release, remove or extend`
//   decision labelled flag-decision/remove → one open removal item `[flag:<name>] Remove unreleased feature`
// It closes a decision issue the flag no longer needs (extended, or now fully on), and an item whose record is gone.
// On Mondays, or with --report, it rewrites the body of the one pinned `Feature flag report` issue.
//
// The `[flag:<name>]` title marker is the deduplication key, so every action is idempotent and a re-run is safe.
// A state Unleash could not give is `unknown`: nothing is decided for that flag, the report says so, and the run exits 1.
// Kill switches never produce an item. No model and no paid call.
//
// EXIT. 0 every action applied (or printed with --dry-run) · 1 Unleash unreadable, or a forge write failed (whatever
// applied stays applied) · 2 bad usage or a missing credential (before anything is read).
//
// CREDENTIALS. UNLEASH_HOUSEKEEPING_URL / UNLEASH_HOUSEKEEPING_TOKEN for Unleash. For the forge, the run token
// GITHUB_TOKEN first and CI_DIGEST_TOKEN on a 401 or 403, as feature-merged.mjs does (lib/feature-locator.mjs
// tokenFallback); locally MCM_FORGE_ISSUE_TOKEN or MCM_FORGE_TOKEN. No token is ever printed.
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { redactForPublication } from './ci-digest-redact.mjs';
import { forgeEndpoint } from './ci-status.mjs';
import { tokenFallback } from './lib/feature-locator.mjs';
import { isMain } from './lib/is-main.mjs';
import { addDays, isCalendarDate, loadRecords, overdueStatus, TEMPORARY_KINDS, utcToday } from './lib/feature-flags/records.mjs';
import { renderReport, REPORT_TITLE } from './lib/feature-flags/report.mjs';
import { readProductionStates, readRecentEvents } from './lib/feature-flags/unleash-state.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WHO = 'feature-flag-housekeeping';

export const LABELS = {
  flag: 'feature-flag',
  chore: 'type/chore',
  needsDecision: 'flag/needs-decision',
  remove: 'flag-decision/remove',
  report: 'report',
};

export const TITLES = {
  cleanup: (n) => `[flag:${n}] Remove released flag`,
  decision: (n) => `[flag:${n}] Decide: release, remove or extend`,
  removal: (n) => `[flag:${n}] Remove unreleased feature`,
};

const flagOf = (title) => /^\[flag:([^\]]+)\]/.exec(String(title ?? ''))?.[1] ?? null;
const kindOf = (title) => {
  const t = String(title ?? '');
  if (/\] Remove released flag$/.test(t)) return 'cleanup';
  if (/\] Decide: release, remove or extend$/.test(t)) return 'decision';
  if (/\] Remove unreleased feature$/.test(t)) return 'removal';
  return null;
};
const recordPath = (n) => `feature-flags/${n}.yaml`;

function cleanupBody(r) {
  return [
    `\`${r.name}\` is past its removal date (${r.removal}) and is **on for everyone** in production, so the feature is released.`,
    '',
    'Remove the flag in one pull request that says `Closes` this item:',
    '',
    `- delete \`${recordPath(r.name)}\` and run \`node scripts/generate-feature-flags.mjs\`;`,
    '- delete every use of its generated constant and the code path that is now dead (the flag is on);',
    '- delete the tests of the off state, and keep the tests of the on state without their `[flag:…]` marker;',
    '- after the merge, archive the flag in Unleash.',
    '',
    'See `feature-flags/README.md` ("Remove") and `docs/runbooks/feature-flags.md` ("Clear an overdue flag").',
  ].join('\n');
}

function decisionBody(r, state) {
  const lines = [
    `\`${r.name}\` (${r.kind}) is past its removal date (${r.removal}) and is not on for everyone in production (production state: \`${state}\`).`,
    'The flag gate warns for 7 days after the removal date, then fails pull requests until this is settled.',
    '',
    'Choose one:',
    '',
    '- **Release**: switch it on for everyone in production (`docs/runbooks/feature-flags.md`). The next daily run closes this issue and opens a cleanup item.',
    `- **Remove**: add the label \`${LABELS.remove}\`. The next daily run opens a removal item, to delete the feature and its flag.`,
  ];
  if (r.extension) {
    lines.push('', `It was already extended once (from ${r.extension.from}: ${r.extension.reason}), so it cannot be extended again.`);
  } else {
    lines.push(`- **Extend**: once, with a reason, by a pull request that adds \`extension\` to \`${recordPath(r.name)}\` (at most 30 days from today, 60 from creation). This issue closes when the extended record is on \`main\`.`);
  }
  return lines.join('\n');
}

function removalBody(r, decision) {
  return [
    `Decision issue #${decision} chose to **remove** \`${r.name}\`: its feature is not released and goes away.`,
    '',
    'In one pull request that says `Closes` this item and the decision issue:',
    '',
    `- delete \`${recordPath(r.name)}\` and run \`node scripts/generate-feature-flags.mjs\`;`,
    '- delete the feature\'s code path (the flag stays off) and every use of its generated constant;',
    '- delete the tests of the on state, and keep the tests of the off state without their `[flag:…]` marker;',
    '- after the merge, archive the flag in Unleash.',
  ].join('\n');
}

/**
 * The housekeeping decisions (contracts/flag-housekeeping-cli.md "Decisions"). Pure.
 *
 * @param {{records: object[], states: Record<string,string>|Map<string,string>, openIssues: {number:number,
 *          title:string, labels:string[]}[], today: string, removedIn?: Record<string,string>}} input
 * @returns {object[]} actions: `{action:'open', item, flag, title, labels, body}`, `{action:'close', issue, flag, comment}`,
 *          `{action:'unknown', flag}`
 */
export function decide({ records, states, openIssues, today, removedIn = {} }) {
  const stateOf = (n) => (states instanceof Map ? states.get(n) : states[n]);
  const items = new Map(); // flag → { cleanup, decision, removal }
  for (const i of openIssues) {
    const flag = flagOf(i.title);
    const kind = kindOf(i.title);
    if (!flag || !kind) continue;
    if (!items.has(flag)) items.set(flag, {});
    items.get(flag)[kind] ??= i;
  }
  const actions = [];
  const open = (item, r, labels, body) => actions.push({ action: 'open', item, flag: r.name, title: TITLES[item](r.name), labels, body });
  const close = (issue, flag, comment) => actions.push({ action: 'close', issue: issue.number, flag, comment });

  const byName = new Map(records.map((r) => [r.name, r]));
  for (const r of records) {
    if (!TEMPORARY_KINDS.has(r.kind) || !isCalendarDate(r.removal)) continue;
    const mine = items.get(r.name) ?? {};
    const overdue = overdueStatus(r, today).state !== 'none';
    if (!overdue) {
      if (mine.decision) close(mine.decision, r.name, `The record was extended to ${r.removal}, so \`${r.name}\` is no longer overdue. Closing this decision issue.`);
      continue;
    }
    const state = stateOf(r.name) ?? 'unknown';
    if (state === 'unknown') {
      actions.push({ action: 'unknown', flag: r.name });
      continue;
    }
    if (state === 'on-for-everyone') {
      if (!mine.cleanup) open('cleanup', r, [LABELS.flag, LABELS.chore], cleanupBody(r));
      if (mine.decision) close(mine.decision, r.name, `\`${r.name}\` is now on for everyone in production, so it is released: a cleanup item follows. Closing this decision issue.`);
      continue;
    }
    if (!mine.decision) open('decision', r, [LABELS.flag, LABELS.needsDecision], decisionBody(r, state));
    else if (mine.decision.labels?.includes(LABELS.remove) && !mine.removal) open('removal', r, [LABELS.flag, LABELS.chore], removalBody(r, mine.decision.number));
  }

  for (const [flag, mine] of items) {
    if (byName.has(flag)) continue;
    const sha = removedIn[flag];
    const where = sha ? `in ${String(sha).slice(0, 7)}` : 'from `main`';
    for (const issue of [mine.cleanup, mine.decision, mine.removal].filter(Boolean)) {
      close(issue, flag, `The record \`${recordPath(flag)}\` was removed ${where}, so \`${flag}\` is gone. Closing this item, which that change did not close.`);
    }
  }
  return actions;
}

// ── CLI ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
export function parseArgs(argv, env) {
  const out = { dryRun: false, report: false, today: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dry-run') out.dryRun = true;
    else if (a === '--report') out.report = true;
    else if (a === '--today') {
      const v = argv[(i += 1)];
      if (!isCalendarDate(v)) throw new Error('--today takes a date, YYYY-MM-DD');
      if (env.CI === 'true') throw new Error('--today is for tests only: refused when CI=true');
      out.today = v;
    } else throw new Error(`unknown argument: ${a} (usage: [--dry-run] [--report] [--today YYYY-MM-DD])`);
  }
  return out;
}

const isMonday = (date) => new Date(`${date}T00:00:00Z`).getUTCDay() === 1;

function forgeRequester(base, fetchImpl) {
  return async (path, { method = 'GET', body, token } = {}) => {
    const res = await fetchImpl(`${base}${path}`, {
      method,
      headers: { Authorization: `token ${token}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      const e = new Error(`${method} ${path.split('?')[0]}: HTTP ${res.status}`);
      e.status = res.status;
      throw e;
    }
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  };
}

/** Every open issue carrying the `feature-flag` label (paged; titles are matched on the marker afterwards). */
async function openFlagIssues(call, repoPath) {
  const out = [];
  for (let page = 1; page <= 20; page += 1) {
    const q = new URLSearchParams({ type: 'issues', state: 'open', labels: LABELS.flag, page: String(page), limit: '50' });
    const rows = (await call(`${repoPath}/issues?${q}`)) ?? [];
    for (const i of rows) {
      if (i.pull_request) continue;
      out.push({ number: i.number, title: i.title, labels: (i.labels ?? []).map((l) => l.name) });
    }
    if (rows.length < 50) break;
  }
  // An unknown label name filters nothing on this forge, so the marker (or the report title) is checked here too.
  return out.filter((i) => flagOf(i.title) || i.title === REPORT_TITLE);
}

async function labelIds(call, repoPath, names) {
  const all = [];
  for (let page = 1; page <= 10; page += 1) {
    const rows = (await call(`${repoPath}/labels?page=${page}&limit=50`)) ?? [];
    all.push(...rows);
    if (rows.length < 50) break;
  }
  return names.map((n) => {
    const hit = all.find((l) => l.name === n);
    if (!hit) throw new Error(`the label ${n} does not exist on the forge: run node scripts/backlog.mjs setup-labels`);
    return hit.id;
  });
}

function removalCommits(git, names) {
  const out = {};
  for (const n of names) {
    try {
      const sha = String(git(['log', '--diff-filter=D', '--format=%H', '-1', '--', `feature-flags/${n}.yaml`])).trim();
      if (sha) out[n] = sha;
    } catch {
      // a shallow checkout: the comment then names main rather than the commit
    }
  }
  return out;
}

/**
 * @param {{argv: string[], env?: object, root?: string, fetchImpl?: Function, git?: Function, log?: Function}} deps
 */
export async function run({ argv, env = process.env, root = REPO_ROOT, fetchImpl = fetch, git, log = (l) => process.stdout.write(`${l}\n`) }) {
  let args;
  try { args = parseArgs(argv, { CI: env.CI }); } catch (e) { log(`${WHO}: ${e.message}`); return 2; }

  const unleashUrl = env.UNLEASH_HOUSEKEEPING_URL;
  const unleashToken = env.UNLEASH_HOUSEKEEPING_TOKEN;
  if (!unleashUrl || !unleashToken) {
    log(`${WHO}: UNLEASH_HOUSEKEEPING_URL and UNLEASH_HOUSEKEEPING_TOKEN must both be set (an Actions variable and secret; see docs/runbooks/feature-flags.md)`);
    return 2;
  }
  const tokens = [['GITHUB_TOKEN', env.GITHUB_TOKEN], ['CI_DIGEST_TOKEN', env.CI_DIGEST_TOKEN], ['MCM_FORGE_ISSUE_TOKEN', env.MCM_FORGE_ISSUE_TOKEN], ['MCM_FORGE_TOKEN', env.MCM_FORGE_TOKEN]];
  if (!tokens.some(([, v]) => v)) {
    log(`${WHO}: no forge token: set GITHUB_TOKEN (the run token) or CI_DIGEST_TOKEN; locally MCM_FORGE_ISSUE_TOKEN or MCM_FORGE_TOKEN`);
    return 2;
  }
  const secrets = [unleashToken, ...tokens.map(([, v]) => v)].filter(Boolean);
  const say = (l) => log(redactForPublication(secrets.reduce((t, s) => t.split(s).join('***'), String(l))));
  const today = args.today ?? utcToday();
  const runGit = git ?? ((a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));

  const { records: loaded, errors } = loadRecords(root);
  for (const e of errors) say(`${WHO}: warning: ${e.file ?? ''} ${e.message ?? e}`.trim());
  const records = loaded.map((x) => x.record);

  let states;
  let unleashNames = null;
  let unleashError;
  try {
    ({ states, unleashNames } = await readProductionStates({ base: unleashUrl, token: unleashToken, names: records.map((r) => r.name), fetchImpl }));
  } catch (e) {
    unleashError = e.message;
    states = new Map(records.map((r) => [r.name, 'unknown']));
    say(`${WHO}: ${e.message}: every production state is unknown, and nothing is decided for overdue flags`);
  }
  let events = null;
  let eventsTruncated = false;
  if (!unleashError) {
    try {
      ({ events, truncated: eventsTruncated } = await readRecentEvents({ base: unleashUrl, token: unleashToken, since: addDays(today, -7), fetchImpl }));
    } catch (e) {
      say(`${WHO}: warning: the event log could not be read: ${e.message}`);
    }
  }

  const { base, owner, repo } = forgeEndpoint();
  const repoPath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const { call, used } = tokenFallback(forgeRequester(base, fetchImpl), tokens);
  let issues;
  try {
    issues = await openFlagIssues(call, repoPath);
  } catch (e) {
    say(`${WHO}: the open flag items could not be read: ${e.message}`);
    return 1;
  }
  const flagIssues = issues.filter((i) => i.title !== REPORT_TITLE);
  const recorded = new Set(records.map((r) => r.name));
  const gone = [...new Set(flagIssues.map((i) => flagOf(i.title)).filter((n) => n && !recorded.has(n)))];
  const actions = decide({ records, states, openIssues: flagIssues, today, removedIn: removalCommits(runGit, gone) });
  const writeReport = args.report || isMonday(today);

  let failed = Boolean(unleashError);
  const unknown = actions.filter((a) => a.action === 'unknown');
  for (const a of unknown) say(`${WHO}: ${a.flag}: state unknown, nothing decided`);
  if (unknown.length) failed = true;

  const todo = actions.filter((a) => a.action !== 'unknown');
  say(`${WHO}: ${records.length} records · ${flagIssues.length} open flag items · ${todo.length} actions${writeReport ? ' · report' : ''}${args.dryRun ? ' (dry run: nothing written)' : ''}`);
  for (const a of todo) say(a.action === 'open' ? `  open  ${a.title} [${a.labels.join(', ')}]` : `  close #${a.issue} (${a.flag})`);

  const report = writeReport
    ? renderReport({ records, states, issues: flagIssues, events, eventsTruncated, unleashNames, unleashError, today })
    : null;
  if (args.dryRun) {
    if (report) say(`\n# ${REPORT_TITLE}\n\n${report}`);
    return failed ? 1 : 0;
  }

  for (const a of todo) {
    try {
      if (a.action === 'open') {
        const labels = await labelIds(call, repoPath, a.labels);
        const made = await call(`${repoPath}/issues`, { method: 'POST', body: { title: a.title, body: a.body, labels } });
        say(`${WHO}: opened #${made?.number} ${a.title}`);
      } else {
        await call(`${repoPath}/issues/${a.issue}/comments`, { method: 'POST', body: { body: a.comment } });
        await call(`${repoPath}/issues/${a.issue}`, { method: 'PATCH', body: { state: 'closed' } });
        say(`${WHO}: closed #${a.issue} (${a.flag})`);
      }
    } catch (e) {
      failed = true;
      say(`${WHO}: ${a.action} ${a.title ?? `#${a.issue}`} failed: ${e.message} (a re-run is safe)`);
    }
  }

  if (report) {
    try {
      const existing = issues.find((i) => i.title === REPORT_TITLE);
      if (existing) {
        await call(`${repoPath}/issues/${existing.number}`, { method: 'PATCH', body: { body: report } });
        say(`${WHO}: rewrote the report #${existing.number}`);
      } else {
        const labels = await labelIds(call, repoPath, [LABELS.flag, LABELS.report]);
        const made = await call(`${repoPath}/issues`, { method: 'POST', body: { title: REPORT_TITLE, body: report, labels } });
        say(`${WHO}: created the report #${made?.number}`);
        try {
          await call(`${repoPath}/issues/${made.number}/pin`, { method: 'POST' });
        } catch (e) {
          say(`${WHO}: warning: the report #${made?.number} could not be pinned (${e.message}); pin it by hand once`);
        }
      }
    } catch (e) {
      failed = true;
      say(`${WHO}: the report could not be written: ${e.message}`);
    }
  }
  const u = used();
  if (u.write) say(`${WHO}: writes used ${u.write}`);
  return failed ? 1 : 0;
}

if (isMain(import.meta.url)) process.exitCode = await run({ argv: process.argv.slice(2) });
