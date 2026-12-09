#!/usr/bin/env node
// feature-outcomes.mjs: post the suite outcomes of THIS CI job's own run on a proposal's merge (feature 108;
// contracts/outcomes.md; research R9, R10). The last-but-one step of each in-scope job, on a push to main only:
//
//   node scripts/feature-outcomes.mjs --job <workflow>/<job> --reports <dir> [--sha <merge commit>]
//
// WHAT. The targets scripts/feature-outcomes.config.json lists for the job, each read from a report the job's test
// step ALREADY writes: a built-in report flag (node:test collector, pytest --junitxml, Jest --json, Playwright json)
// under --reports, or the step log scripts/ci-log-step.sh tees ($CI_STEP_LOG_ROOT or $HOME/mcm-ci-step-logs,
// /<run>/<job>/<name>.log). No test is added, re-run or re-selected here or anywhere (FR-024a).
// One comment per job per merge commit on the proposal the merge belongs to (located exactly as feature-merged.mjs
// does), with marker `<!-- mcm-outcomes: sha=<sha> job=<workflow>/<job> -->`, so a re-run posts nothing twice.
//
// EVERY ROW SAYS WHAT IT KNOWS: counts; `not run` when the report is absent (its step's if: was false, or the job was
// cancelled first); `unknown` when it exists but cannot be read (never 0, FR-039); and for a target marked
// "onMain": "not-run" (app-ci's affected set is empty on main by design), `not run on main: tested in PR #<n>'s checks`.
// A model-decision row is labelled non-blocking and never added to the gate tier's numbers.
//
// ALWAYS EXIT 0. The step is `continue-on-error: true` as well, but a reporting step must not turn a job red: every
// failure, the forge's included, is one warning line.
//
// IMPORTS. Node built-ins and relative paths only (as feature-merged.mjs).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { redactForPublication } from './ci-digest-redact.mjs';
import { forgeEndpoint } from './ci-status.mjs';
import { forgeRequester } from './feature-merged.mjs';
import { locateProposal, tokenFallback } from './lib/feature-locator.mjs';
import { isMain } from './lib/is-main.mjs';
import * as coverageVerdict from './lib/test-results/coverage-verdict.mjs';
import { convertReport, tally } from './lib/test-results/index.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const CONFIG_PATH = join(REPO_ROOT, 'scripts', 'feature-outcomes.config.json');
const WHO = 'feature-outcomes';

const short = (sha) => String(sha).slice(0, 7);
const names = (issue) => (issue?.labels ?? []).map((l) => l.name);

/** The marker an outcomes comment ends with: one per job per merge commit (data-model.md "Outcomes comment"). */
export const outcomesMarker = (sha, job) => `<!-- mcm-outcomes: sha=${sha} job=${job} -->`;

const tierCell = (tier) => (tier === 'model-decision' ? 'model-decision (non-blocking)' : tier ?? '');

/**
 * @param {{request: Function, git: (args: string[]) => string, log: (line: string) => void,
 *          tokens: {GITHUB_TOKEN?: string, CI_DIGEST_TOKEN?: string}, repoPath: string,
 *          config: {jobs: Record<string, {targets: object[]}>}, readFile: (path: string) => string}} deps
 */
export function createFeatureOutcomes({ request, git, log, tokens, repoPath, config, readFile }) {
  return {
    /** Post this job's outcomes comment (always exit 0). */
    async post({ sha, job, reportsDir, logDir, jobStatus = 'success', dryRun = false }) {
      try {
        const targets = config?.jobs?.[job]?.targets ?? [];
        if (!targets.length) { log(`${WHO}: no targets configured for ${job} in scripts/feature-outcomes.config.json; nothing to post`); return 0; }
        const { call } = tokenFallback(request, [['GITHUB_TOKEN', tokens.GITHUB_TOKEN], ['CI_DIGEST_TOKEN', tokens.CI_DIGEST_TOKEN]]);
        const loc = await locateProposal({ call, git, repoPath, sha, who: WHO });
        if (loc.skip) { log(loc.skip); return 0; }
        const issue = await call(`${repoPath}/issues/${loc.number}`);
        const labels = names(issue);
        // Closed is fine: on a [Full Feature] merge the close may already have run for this commit.
        if (issue?.pull_request || !labels.includes('type/proposal')) { log(`${WHO}: item #${loc.number} is not a proposal; nothing to post`); return 0; }
        if (labels.includes('status/bot-managed')) { log(`${WHO}: item #${loc.number} is bot-managed; nothing to post`); return 0; }

        const rows = [];
        const coverage = [];
        const reasons = [];
        for (const t of targets) {
          const label = `| ${t.target} | ${tierCell(t.tier)} |`;
          if (t.onMain === 'not-run') { rows.push(`${label} not run on main: tested in PR #${loc.pr.number}'s checks |`); continue; }
          const path = t.report.endsWith('.log') ? join(logDir, t.report) : join(reportsDir, t.report);
          let text;
          try { text = readFile(path); } catch (e) {
            const why = e?.code === 'ENOENT' ? `no report: its step "${t.step}" did not run, or wrote nothing` : `the report cannot be opened: ${String(e?.message ?? e).slice(0, 120)}`;
            rows.push(`${label} not run |`);
            reasons.push(`${t.target}${t.tier ? ` (${t.tier})` : ''}: not run (${why})`);
            continue;
          }
          if (t.runner === 'coverage') {
            try {
              coverage.push(...coverageVerdict.table(coverageVerdict.convert(text)));
            } catch (e) {
              reasons.push(`${t.target}: unknown (the verdict cannot be read: ${String(e?.message ?? e).split('\n')[0].slice(0, 160)})`);
            }
            continue;
          }
          try {
            const [c] = tally(convertReport({ runner: t.runner, report: t.report, text, target: t.target, tier: t.tier ?? null, root: REPO_ROOT }));
            if (!c) throw new Error('the report holds no test case');
            rows.push(`${label} ${c.passed} | ${c.failed} | ${c.skipped} | ${c.todo} | ${c.flaky} |`);
          } catch (e) {
            rows.push(`${label} unknown |`);
            reasons.push(`${t.target}${t.tier ? ` (${t.tier})` : ''}: unknown (the report cannot be read: ${String(e?.message ?? e).split('\n')[0].slice(0, 160)})`);
          }
        }
        if (jobStatus === 'cancelled') reasons.push('Run cancelled by a later push; counts may be partial.');
        const [workflow, jobId] = job.split('/');
        const marker = outcomesMarker(sha, job);
        const body = [
          `Suite outcomes from \`${workflow} / ${jobId}\` at ${short(sha)} (from this job's own run; no test was re-run):`,
          '',
          ...(rows.length
            ? ['| Target | Tier | Passed | Failed | Skipped | Todo | Flaky |', '| --- | --- | ---: | ---: | ---: | ---: | ---: |', ...rows]
            : []),
          ...(coverage.length ? [...(rows.length ? [''] : []), ...coverage] : []),
          ...(reasons.length ? ['', ...reasons] : []),
          '',
          marker,
        ].join('\n');
        if (dryRun) { log(body); log(`${WHO}: dry run: nothing written`); return 0; }
        const comments = (await call(`${repoPath}/issues/${loc.number}/comments?limit=50`)) ?? [];
        if (comments.some((c) => String(c.body ?? '').includes(marker))) {
          log(`${WHO}: outcomes from ${job} for ${short(sha)} are already posted on proposal #${loc.number}`);
          return 0;
        }
        await call(`${repoPath}/issues/${loc.number}/comments`, { method: 'POST', body: { body } });
        log(`${WHO}: outcomes from ${job} for ${short(sha)} posted on proposal #${loc.number}`);
      } catch (e) {
        log(`${WHO}: warning: the outcomes comment was not posted: ${String(e?.message ?? e).slice(0, 300)}`);
      }
      return 0;
    },
  };
}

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
    if (a === '--job') out.job = val();
    else if (a === '--reports') out.reports = val();
    else if (a === '--sha') out.sha = val();
    else if (a === '--dry-run') out.dryRun = true;
    else throw new Error(`unknown argument ${a}`);
  }
  for (const need of ['job', 'reports']) if (!out[need]) throw new Error(`--${need} is required`);
  return out;
}

export async function main(argv, { env = process.env, log = (l) => process.stdout.write(`${l}\n`) } = {}) {
  const secrets = [env.GITHUB_TOKEN, env.CI_DIGEST_TOKEN].filter(Boolean);
  const scrub = (s) => redactForPublication(secrets.reduce((t, x) => t.split(x).join('***'), String(s)));
  try {
    const args = parseArgs(argv);
    const { base, owner, repo } = forgeEndpoint();
    const git = (a) => execFileSync('git', a, { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const logRoot = env.CI_STEP_LOG_ROOT || join(env.HOME || homedir(), 'mcm-ci-step-logs');
    const fo = createFeatureOutcomes({
      request: forgeRequester(base, secrets), git, log: (l) => log(scrub(l)),
      tokens: { GITHUB_TOKEN: env.GITHUB_TOKEN, CI_DIGEST_TOKEN: env.CI_DIGEST_TOKEN },
      repoPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
      config: JSON.parse(readFileSync(CONFIG_PATH, 'utf8')),
      readFile: (p) => readFileSync(p, 'utf8'),
    });
    return await fo.post({
      sha: args.sha ?? env.GITHUB_SHA ?? git(['rev-parse', 'HEAD']).trim(),
      job: args.job,
      reportsDir: resolve(args.reports),
      logDir: join(logRoot, env.GITHUB_RUN_ID || 'local', env.GITHUB_JOB || 'local'),
      jobStatus: env.OUTCOMES_JOB_STATUS || 'success',
      dryRun: args.dryRun,
    });
  } catch (e) {
    log(scrub(`${WHO}: warning: nothing posted: ${String(e?.message ?? e).slice(0, 300)}`));
    return 0;
  }
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
