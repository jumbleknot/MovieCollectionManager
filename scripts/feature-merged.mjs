#!/usr/bin/env node
// feature-merged.mjs: close a proposal when its feature merges, or say it partly merged (feature 108;
// contracts/feature-merged.md; research R8). Run by .forgejo/workflows/feature-merged.yml on every push to main, and by
// its dispatch (input `sha`) to re-run one merge commit.
//
//   node scripts/feature-merged.mjs [--sha <merge commit>] [--dry-run]
//
// WHAT. The merged pull request (from the forge, else the merge subject) → its head branch's spec folder at the merge
// commit (BELAY's spec-for-branch.mjs: the exact name, else the one folder with its feature number) → the one
// `Proposal #<n>` on that spec's Input line → the open proposal issue. Then the PR title's suffix, in any letter case,
// decides:
//   `[Full Feature]`     the closing comment (tests created, by kind, and the stage trailer) → status/merged → closed
//   `[Partial Feature]`  one "partly merged" comment; the stage and the state are unchanged
//   neither              the partly merged comment, saying the suffix was missing; treated as partial
// Comment first, so a re-run that finds it only completes the swap and the close; a partly merged comment carries its
// own marker per sha, so a re-run posts nothing.
//
// NO TEST RUNS HERE (FR-024a). The created count is `count(merge) − count(first parent)`, read from git objects by
// count-repo-metrics.mjs (the checkout has fetch-depth 2). A count that cannot be read is written `unknown (<reason>)`,
// never 0, and the proposal still closes (FR-039).
//
// EXIT. 1 only when a forge call it attempted failed ("a re-run is safe"); every do-nothing case (not a proposal's
// merge, an ambiguous marker, an issue that is not an open proposal) is one log line and exit 0. It never blocks or
// reverts a merge: the workflow is not a required check.
//
// CREDENTIALS. GITHUB_TOKEN (the run token) first, CI_DIGEST_TOKEN on 401/403 (A4); the log names which one wrote, so
// the first real close settles what feature 051 and BELAY 016 measured differently (docs/runbooks/ci-diagnostics.md).
//
// IMPORTS. Node built-ins and relative paths only, followed transitively: the workflow runs no pnpm install
// (scripts/__tests__/feature-merged-workflow.guard.test.mjs fails if that changes).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { redactForPublication } from './ci-digest-redact.mjs';
import { forgeEndpoint } from './ci-status.mjs';
import { countTestDeclarations } from './count-repo-metrics.mjs';
import { locateProposal, tokenFallback } from './lib/feature-locator.mjs';
import { isMain } from './lib/is-main.mjs';
import { STAGE_LABELS, StageError, renderTrailer, stageFromLabels } from './lib/stage-trailer.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUTCOMES_CONFIG = join(REPO_ROOT, 'scripts', 'feature-outcomes.config.json');
const MERGED = STAGE_LABELS.merged;
const WHO = 'feature-merged';

const names = (issue) => (issue?.labels ?? []).map((l) => l.name);
const short = (sha) => String(sha).slice(0, 7);
const signed = (n) => (n >= 0 ? `+${n}` : String(n));

/** The marker a partly merged comment ends with: one per merge commit (data-model.md "Partly merged comment"). */
export const partialMarker = (sha) => `<!-- mcm-partial-merge: sha=${sha} -->`;

/**
 * @param {{request: (path: string, opts?: {method?: string, body?: object, token: string}) => Promise<any>,
 *          git: (args: string[]) => string, measure: (rev: string) => {total: number, byKind: Record<string, number>},
 *          log: (line: string) => void, tokens: {GITHUB_TOKEN?: string, CI_DIGEST_TOKEN?: string},
 *          defaultBranch: string, repoPath: string, jobs: string[]}} deps
 */
export function createFeatureMerged({ request, git, measure, log, tokens, defaultBranch, repoPath, jobs = [] }) {
  const createdLine = (sha) => {
    let parent = null;
    try { parent = String(git(['rev-parse', `${sha}^1`])).trim() || null; } catch { /* shallow, or a root commit */ }
    let at;
    try { at = measure(sha); } catch (e) {
      return `Tests created by this feature: unknown (the merge commit ${short(sha)} could not be counted: ${String(e?.message ?? e).split('\n')[0].slice(0, 160)}).`;
    }
    if (!parent) return 'Tests created by this feature: unknown (the merge commit\'s parent is not available in this checkout).';
    let before;
    try { before = measure(parent); } catch (e) {
      return `Tests created by this feature: unknown (the parent commit ${short(parent)} could not be counted: ${String(e?.message ?? e).split('\n')[0].slice(0, 160)}).`;
    }
    const kinds = [...new Set([...Object.keys(at.byKind), ...Object.keys(before.byKind)])];
    const byKind = kinds.map((k) => `${k} ${signed((at.byKind[k] ?? 0) - (before.byKind[k] ?? 0))}`).join(', ');
    return `Tests created by this feature: ${at.total - before.total} test declarations (${before.total} at ${short(parent)} → ${at.total} at ${short(sha)}; by kind: ${byKind}; counted by \`scripts/count-repo-metrics.mjs\`).`;
  };

  const jobsSentence = () => {
    const inScope = jobs.length ? ` (in scope: ${jobs.map((j) => `\`${j}\``).join(', ')})` : '';
    return `Each CI test job posts its own outcomes for this commit below${inScope}. A job that posts none was cancelled or did not run.`;
  };

  return {
    /** The close, or the partly merged comment (exit 0 or 1). */
    async close({ sha, dryRun = false }) {
      const { call, used } = tokenFallback(request, [['GITHUB_TOKEN', tokens.GITHUB_TOKEN], ['CI_DIGEST_TOKEN', tokens.CI_DIGEST_TOKEN]]);
      const tokenNote = () => {
        const u = used();
        if (!u.write) return '';
        const refused = u.refused.filter((r) => r.kind === 'write' && r.name !== u.write);
        return ` (writes used ${u.write}${refused.length ? `; ${refused.map((r) => `${r.name} was refused: ${r.status}`).join(', ')}` : ''})`;
      };
      try {
        const loc = await locateProposal({ call, git, repoPath, sha, who: WHO });
        if (loc.skip) { log(loc.skip); return 0; }
        const { pr, number, folder, suffix } = loc;
        const issue = await call(`${repoPath}/issues/${number}`);
        const labels = names(issue);
        if (issue?.pull_request || !labels.includes('type/proposal')) { log(`${WHO}: item #${number} is not a proposal; nothing to do`); return 0; }
        if (labels.includes('status/bot-managed')) { log(`${WHO}: item #${number} is bot-managed; nothing to do`); return 0; }
        if (issue.state !== 'open') { log(`${WHO}: proposal #${number} is already closed; nothing to do`); return 0; }
        let from;
        try { from = stageFromLabels(labels); } catch (e) {
          if (!(e instanceof StageError)) throw e;
          log(`${WHO}: warning: proposal #${number}: ${e.message}; nothing written`);
          return 0;
        }

        if (suffix !== 'full') {
          const marker = partialMarker(sha);
          const lead = suffix === 'partial'
            ? `Partly merged: pull request #${pr.number} from branch \`${pr.branch}\` merged into \`${defaultBranch}\` in ${short(sha)} [Partial Feature].`
            : `Partly merged: pull request #${pr.number} from branch \`${pr.branch}\` merged into \`${defaultBranch}\` in ${short(sha)}, with neither [Partial Feature] nor [Full Feature] in its title, so it is treated as partial.`;
          const body = `${lead} The proposal stays open at ${from} until a pull request titled "… [Full Feature]" merges.\n\n${marker}`;
          if (dryRun) { log(body); log(`${WHO}: dry run: nothing written`); return 0; }
          const comments = (await call(`${repoPath}/issues/${number}/comments?limit=50`)) ?? [];
          if (comments.some((c) => String(c.body ?? '').includes(marker))) {
            log(`${WHO}: proposal #${number}: the partly merged comment for ${short(sha)} is already posted; nothing to do`);
            return 0;
          }
          await call(`${repoPath}/issues/${number}/comments`, { method: 'POST', body: { body } });
          log(`${WHO}: proposal #${number} partly merged by pull request #${pr.number}; it stays open at ${from}${tokenNote()}`);
          return 0;
        }

        const body = [
          `Merged into \`${defaultBranch}\` in ${short(sha)} by pull request #${pr.number} from branch \`${pr.branch}\` [Full Feature].`,
          '',
          createdLine(sha),
          '',
          jobsSentence(),
          '',
          renderTrailer({ stage: 'merged', branch: pr.branch, spec: folder }),
        ].join('\n');
        if (dryRun) {
          log(body);
          log(`label: ${STAGE_LABELS[from]} → ${MERGED}; then close #${number} (dry run: nothing written)`);
          return 0;
        }
        const comments = (await call(`${repoPath}/issues/${number}/comments?limit=50`)) ?? [];
        const already = comments.some((c) => String(c.body ?? '').includes(`stage=merged branch=${pr.branch} `) && String(c.body).includes(` in ${short(sha)} by`));
        if (!already) await call(`${repoPath}/issues/${number}/comments`, { method: 'POST', body: { body } });
        if (from !== 'merged') {
          const all = (await call(`${repoPath}/labels?limit=50`)) ?? [];
          const idOf = (n) => all.find((l) => l.name === n)?.id;
          if (idOf(MERGED) === undefined) throw new Error(`the repository has no ${MERGED} label (run backlog.mjs setup-labels)`);
          await call(`${repoPath}/issues/${number}/labels/${idOf(STAGE_LABELS[from])}`, { method: 'DELETE' });
          await call(`${repoPath}/issues/${number}/labels`, { method: 'POST', body: { labels: [idOf(MERGED)] } });
        }
        await call(`${repoPath}/issues/${number}`, { method: 'PATCH', body: { state: 'closed' } });
        log(`${WHO}: proposal #${number} merged by pull request #${pr.number} [Full Feature] and closed${tokenNote()}`);
        return 0;
      } catch (e) {
        log(`${WHO}: a forge call failed: ${String(e?.message ?? e).slice(0, 300)}; a re-run is safe${tokenNote()}`);
        return 1;
      }
    },
  };
}

// Both `--flag value` and `--flag=value` (BELAY T082: a forwarded `--sha=<x>` once stopped the first close).
export function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const eq = argv[i].startsWith('--') ? argv[i].indexOf('=') : -1;
    const a = eq === -1 ? argv[i] : argv[i].slice(0, eq);
    const inline = eq === -1 ? undefined : argv[i].slice(eq + 1);
    const val = () => {
      const v = inline ?? argv[++i];
      if (v === undefined || v === '') throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === '--sha') out.sha = val();
    else if (a === '--dry-run') {
      if (inline !== undefined) throw new Error('--dry-run takes no value');
      out.dryRun = true;
    } else throw new Error(`unknown argument ${a}`);
  }
  return out;
}

/** The in-scope job ids from the outcomes config, for the closing comment; none if it cannot be read. */
function inScopeJobs() {
  try { return Object.keys(JSON.parse(readFileSync(OUTCOMES_CONFIG, 'utf8')).jobs ?? {}); } catch { return []; }
}

/** A fetch-based request: parsed JSON, or an Error carrying `.status`. Tokens never reach a message. */
export function forgeRequester(base, secrets) {
  const scrub = (s) => secrets.filter(Boolean).reduce((t, x) => t.split(x).join('***'), String(s));
  return async (path, { method = 'GET', body, token }) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { Authorization: `token ${token}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) { const e = new Error(scrub(`${method} ${path}: HTTP ${res.status}`)); e.status = res.status; throw e; }
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  };
}

export async function main(argv, { env = process.env, log = (l) => process.stdout.write(`${l}\n`) } = {}) {
  const secrets = [env.GITHUB_TOKEN, env.CI_DIGEST_TOKEN].filter(Boolean);
  const scrub = (s) => redactForPublication(secrets.reduce((t, x) => t.split(x).join('***'), String(s)));
  let args;
  try { args = parseArgs(argv); } catch (e) { log(`${WHO}: ${e.message}`); return 2; }
  const { base, owner, repo } = forgeEndpoint();
  const git = (a) => execFileSync('git', a, { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const fm = createFeatureMerged({
    request: forgeRequester(base, secrets),
    git,
    log: (l) => log(scrub(l)),
    measure: (rev) => countTestDeclarations({ root: REPO_ROOT, rev }),
    tokens: { GITHUB_TOKEN: env.GITHUB_TOKEN, CI_DIGEST_TOKEN: env.CI_DIGEST_TOKEN },
    defaultBranch: env.GITHUB_REF_NAME && env.GITHUB_REF_NAME !== '' ? env.GITHUB_REF_NAME : 'main',
    repoPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    jobs: inScopeJobs(),
  });
  const sha = args.sha ?? env.GITHUB_SHA ?? git(['rev-parse', 'HEAD']).trim();
  return fm.close({ sha, dryRun: args.dryRun });
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
