#!/usr/bin/env node
// Feature 114: the `app-ci / coverage` check (specs/114-test-coverage-gates/contracts/coverage-check.md).
//
//   node scripts/coverage-gate.mjs --results <dir> --base <ref> [--head <ref>] [--policy <file>]
//        [--out <dir>] [--report-only] [--floors=enforce|report]
//
// Reads every tier result (`<…>/<project>/<tier>/{manifest.json,lcov.info}`, written by
// scripts/coverage-run.mjs and downloaded from each job's coverage artifact), unions each project's
// gated tiers and prints the figures. Exit 0 = pass, 1 = a gate or integrity failure, 2 = usage.
// An unrecognised argument is a usage error, never ignored (AGENTS.md instrument rule).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { judgeChangedLines } from './lib/coverage/classify.mjs';
import { changedLines, parseDiff } from './lib/coverage/diff.mjs';
import {
  PolicyError,
  compareWithBase,
  floorsOf,
  hasShellFloor,
  loadPolicy,
  parsePolicy,
  policyAtMergeBase,
  projectFor,
} from './lib/coverage/policy.mjs';
import { changedLinesLines, floorLines, informationalLines, projectLine, reportOnly } from './lib/coverage/report.mjs';
import { allFigures, loadResults } from './lib/coverage/results.mjs';
import { VERDICT_FILE, commentBody, mergedVerdict, publishVerdict, rawRequester, upsertComment } from './lib/coverage/publish.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const USAGE =
  'usage: node scripts/coverage-gate.mjs --results <dir> --base <ref> [--head <ref>] [--policy <file>] ' +
  '[--out <dir>] [--report-only] [--floors=enforce|report] [--comment --pr <n>] [--publish] [--sha <head sha>] ' +
  '[--diff-file <file>] [--base-policy-file <file>]\n' +
  '       node scripts/coverage-gate.mjs --from-merge --sha <merge sha> --out <dir>';

function usage(message) {
  console.error(`coverage-gate: ${message}\n${USAGE}`);
  process.exit(2);
}

function parse(argv) {
  try {
    return parseArgs({
      args: argv,
      options: {
        results: { type: 'string' },
        base: { type: 'string' },
        head: { type: 'string', default: 'HEAD' },
        policy: { type: 'string', default: join(REPO_ROOT, 'scripts', 'coverage-policy.json') },
        out: { type: 'string' },
        'report-only': { type: 'boolean', default: false },
        comment: { type: 'boolean', default: false },
        publish: { type: 'boolean', default: false },
        pr: { type: 'string' },
        sha: { type: 'string' },
        'from-merge': { type: 'boolean', default: false },
        floors: { type: 'string', default: 'enforce' },
        // Test seam only: a saved `git diff --unified=0` instead of diffing --base…--head.
        'diff-file': { type: 'string' },
        // Test seam only: the base policy from a file (absent file = bootstrap) instead of git show.
        'base-policy-file': { type: 'string' },
      },
      strict: true,
      allowPositionals: false,
    }).values;
  } catch (e) {
    return usage(e.message);
  }
}

/** The forge, wired from the origin remote and the run's tokens (run token first, then CI_DIGEST_TOKEN). */
async function forge() {
  const { forgeEndpoint } = await import('./ci-status.mjs');
  const { forgeRequester } = await import('./feature-merged.mjs');
  const { tokenFallback } = await import('./lib/feature-locator.mjs');
  const { base, owner, repo } = forgeEndpoint();
  const env = process.env;
  const secrets = [env.GITHUB_TOKEN, env.CI_DIGEST_TOKEN].filter(Boolean);
  const tokens = [
    ['GITHUB_TOKEN', env.GITHUB_TOKEN],
    ['CI_DIGEST_TOKEN', env.CI_DIGEST_TOKEN],
  ];
  return {
    owner,
    repo,
    repoPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    call: tokenFallback(forgeRequester(base, secrets), tokens).call,
    raw: tokenFallback(rawRequester(base.replace(/\/api\/v1$/, '/api/packages'), secrets), tokens).call,
    scrub: (t) => secrets.reduce((x, k) => x.split(k).join('***'), String(t)),
  };
}

const warn = (what, e, scrub = String) =>
  console.log(`coverage-gate: warning: ${what} failed, the verdict stands: ${scrub(String(e?.message ?? e)).slice(0, 300)}`);

/** Push to main: fetch the merged PR head's verdict for the outcomes step. Always exits 0. */
async function fromMerge(values) {
  if (!values.sha) usage('--from-merge needs --sha');
  if (!values.out) usage('--from-merge needs --out');
  let f;
  try {
    f = await forge();
    const git = (args) => execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const r = await mergedVerdict({ ...f, git, sha: values.sha });
    if (r.skip) {
      console.log(`coverage-gate: ${r.skip}`);
      return 0;
    }
    mkdirSync(values.out, { recursive: true });
    writeFileSync(join(values.out, VERDICT_FILE), r.text);
    console.log(`coverage-gate: fetched the verdict of PR #${r.pr} head ${r.head.slice(0, 12)} into ${join(values.out, VERDICT_FILE)}`);
  } catch (e) {
    warn('fetching the merged verdict', e, f?.scrub);
  }
  return 0;
}

/** --comment / --publish: reporting only. Each failure is one warning line. */
async function report(values, verdict, pol) {
  if (!values.comment && !values.publish) return;
  let f;
  try {
    f = await forge();
  } catch (e) {
    if (values.comment) warn('the PR comment', e);
    if (values.publish) warn('publishing the verdict', e);
    return;
  }
  if (values.comment) {
    try {
      const how = await upsertComment({ ...f, pr: values.pr, body: commentBody(verdict, { aspiration: pol.aspiration }) });
      console.log(`coverage-gate: PR #${values.pr} comment ${how}`);
    } catch (e) {
      warn('the PR comment', e, f.scrub);
    }
  }
  if (values.publish) {
    try {
      if (!verdict.sha) throw new Error('no --sha and no GITHUB_SHA: nothing to key the package by');
      const path = await publishVerdict({ ...f, sha: verdict.sha, text: `${JSON.stringify(verdict, null, 2)}\n` });
      console.log(`coverage-gate: verdict published at packages${path}`);
    } catch (e) {
      warn('publishing the verdict', e, f.scrub);
    }
  }
}

async function main() {
  const values = parse(process.argv.slice(2));
  if (values['from-merge']) process.exit(await fromMerge(values));
  if (values.comment && !values.pr) usage('--comment needs --pr');
  if (!values.results) usage('--results is required');
  if (!values.base) usage('--base is required');
  if (!['enforce', 'report'].includes(values.floors)) usage('--floors must be enforce or report');
  if (!existsSync(values.results)) usage(`--results ${values.results} does not exist`);

  let pol;
  try {
    pol = loadPolicy(values.policy);
  } catch (e) {
    if (e instanceof PolicyError) {
      console.error(`FAIL policy: ${e.message}`);
      process.exit(1);
    }
    throw e;
  }

  const results = loadResults(values.results);
  for (const r of results.filter((x) => x.problem)) console.log(`NOTE ${r.problem}`);
  const figures = allFigures(
    pol,
    results.filter((x) => !x.problem),
  );

  if (values['report-only']) {
    console.log(reportOnly(figures));
    process.exit(0);
  }
  const { failed, lines, verdict } = enforce(values, pol, figures);
  console.log(lines.join('\n'));
  if (values.out) {
    mkdirSync(values.out, { recursive: true });
    writeFileSync(join(values.out, VERDICT_FILE), `${JSON.stringify(verdict, null, 2)}\n`);
  }
  await report(values, verdict, pol);
  process.exit(failed ? 1 : 0);
}

const pctOf = (f) => (f && f.lines ? Math.round(f.pct * 10) / 10 : null);

/** Judge the PR; returns the log lines and the verdict record (data-model "Coverage verdict"). */
function enforce(values, pol, figures) {
  // The projects this PR touches: files under their root, or matching their touchedBy.
  const changes = values['diff-file']
    ? parseDiff(readFileSync(values['diff-file'], 'utf8'))
    : changedLines({ base: values.base, head: values.head, cwd: REPO_ROOT });
  const touched = new Set();
  for (const file of changes.keys()) {
    const name = projectFor(pol, file);
    if (name) touched.add(name);
  }

  let failed = false;
  const out = [];
  const policyErrors = [];

  // Policy changes against the merge-base (FR-004, FR-014, FR-018) and decisions[] append-only.
  let basePolicy;
  try {
    if (values['base-policy-file']) {
      const f = values['base-policy-file'];
      basePolicy = existsSync(f) ? parsePolicy(readFileSync(f, 'utf8'), f) : null;
    } else {
      basePolicy = policyAtMergeBase({ base: values.base, head: values.head, cwd: REPO_ROOT });
    }
  } catch (e) {
    policyErrors.push(`the policy at the merge-base does not load: ${e.message}`);
  }
  if (basePolicy !== undefined) policyErrors.push(...compareWithBase(basePolicy, pol));
  for (const p of policyErrors) out.push(`FAIL policy: ${p}`);
  if (policyErrors.length) failed = true;

  const projects = [];
  for (const fig of figures) {
    const isTouched = touched.has(fig.name);
    const complete = fig.gated.lines > 0 && fig.problems.length === 0;
    const rec = {
      name: fig.name,
      judged: isTouched ? 'both' : complete ? 'floor-only' : 'not-affected',
      gated: {
        all: pctOf(fig.gated),
        nonShell: pctOf(fig.nonShell),
        shell: pctOf(fig.shell),
        byTier: Object.fromEntries(fig.tiers.map((t) => [t.tier, t.pct === null ? null : Math.round(t.pct * 10) / 10])),
      },
      floors: floorsOf(pol, fig.name),
      failures: [],
      informational: (fig.informational ?? []).map((i) => ({
        label: 'informational',
        tier: i.tier,
        state: i.state,
        ...(i.state === 'measured'
          ? {
              figure: Object.fromEntries(Object.entries(i.figure).map(([k, v]) => [k, pctOf(v)])),
              combined: Object.fromEntries(Object.entries(i.combined).map(([k, v]) => [k, pctOf(v)])),
              flaky: i.flaky,
            }
          : { reason: i.reason }),
      })),
    };
    const fail = (gate, message) => {
      out.push(`FAIL ${message}`);
      rec.failures.push({ gate, message });
      failed = true;
    };
    out.push(projectLine(fig));

    // Floors (US2): every project whose gated tiers ALL reported is judged, touched or not. An
    // untouched project with a partial result (mc-service-checks runs its unit tier on every PR, the
    // integration tier only on Rust changes) is not: its partial figure is not its gated figure.
    if (complete) {
      const floors = floorLines(fig, rec.floors, {
        shellSplit: hasShellFloor(pol, fig.name),
        margin: pol.raiseDueMargin,
        aspiration: pol.aspiration,
        enforce: values.floors === 'enforce',
      });
      for (const l of floors.lines) {
        if (l.startsWith('FAIL ')) fail('floor', l.slice(5));
        else out.push(l);
        if (l.startsWith('NOTE ') && l.includes('raise due')) (rec.raiseDue ??= []).push(l.slice(5));
      }
    } else if (fig.gated.lines > 0 && !isTouched) {
      out.push(`NOTE ${fig.name}: floor not judged — untouched, and its results are incomplete (${fig.problems.map((p) => p.text).join('; ')}).`);
    }

    if (isTouched) {
      // A touched project is judged only on complete, passing results (integrity).
      for (const p of fig.problems) fail('integrity', `${fig.name}: ${p.text}. The check never passes on a missing or failed result.`);
      const v = judgeChangedLines(pol, fig.name, fig.report, changes);
      for (const p of v.problems) fail('integrity', `${fig.name}: ${p}`);
      for (const l of changedLinesLines(fig.name, v)) {
        out.push(l);
        if (l.startsWith('FAIL ')) {
          rec.failures.push({ gate: 'changed-lines', message: l.slice(5) });
          failed = true;
        }
      }
      rec.changedLines = Object.fromEntries(
        v.verdicts.map((x) => [x.kind === 'shell' ? 'shell' : 'nonShell', { covered: x.covered, total: x.total, bar: x.bar, pass: x.pass }]),
      );
      rec.changedLines.uncovered = v.verdicts.flatMap((x) =>
        x.uncovered.map((u) => {
          const at = u.lastIndexOf(':');
          return { file: u.slice(0, at), line: Number(u.slice(at + 1)) };
        }),
      );
    }
    projects.push(rec);
  }
  if (touched.size === 0) out.push('No measured project is touched by this change: nothing to judge.');
  out.push(...informationalLines(figures));
  out.push(failed ? 'RESULT fail' : 'RESULT pass');
  return {
    failed,
    lines: out,
    verdict: {
      sha: values.sha ?? process.env.GITHUB_SHA ?? null,
      base: values.base,
      result: failed ? 'fail' : 'pass',
      projects,
      policyErrors,
    },
  };
}

await main();
