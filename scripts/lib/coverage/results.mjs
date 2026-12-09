// Feature 114: load the downloaded coverage artifacts and compute each project's figures.
//
// Layout: any depth under the results directory, `<…>/<project>/<tier>/{manifest.json,lcov.info}`,
// written by scripts/coverage-run.mjs. Project and tier are read from the MANIFEST, not the path, so
// however download-artifact nests the artifacts the result is attributed correctly. Two results for
// the same project and tier (for example mc-service integration from two jobs) are unioned.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { filter, parse, summarize, union } from './lcov.mjs';
import { PROJECTS, TIERS, hasShellFloor, isShell } from './policy.mjs';

/** A result tier name → the policy tier it counts toward (the BFF container half is integration). */
export const policyTier = (tier) => (tier === 'integration-container' ? 'integration' : tier);

function* manifests(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* manifests(p);
    else if (e.name === 'manifest.json') yield p;
  }
}

/**
 * [{project, tier, policyTier, outcome, source, reason?, report|null, path}] for every manifest found.
 * An unreadable manifest is returned as {problem} so the caller reports it rather than skipping it.
 */
export function loadResults(dir) {
  const out = [];
  for (const path of manifests(dir)) {
    let m;
    try {
      m = JSON.parse(readFileSync(path, 'utf8'));
    } catch (e) {
      out.push({ problem: `unreadable manifest ${path}: ${e.message}`, path });
      continue;
    }
    const lcovPath = join(path, '..', 'lcov.info');
    let report = null;
    if (existsSync(lcovPath)) {
      try {
        report = parse(readFileSync(lcovPath, 'utf8'));
      } catch (e) {
        out.push({ problem: `unreadable LCOV ${lcovPath}: ${e.message}`, path });
        continue;
      }
    }
    // R13: a Jest suite that failed to LOAD is not a passing tier, whatever the outcome says — its
    // files simply vanish from the report. coverage-run.mjs records it; the gate holds it regardless.
    const outcome = m.outcome === 'passed' && m.suites?.runtimeErrors > 0 ? 'errored' : m.outcome;
    out.push({ ...m, outcome, policyTier: policyTier(m.tier), report, path });
  }
  return out;
}

const pct = ({ lines, hit }) => (lines === 0 ? null : (100 * hit) / lines);

/**
 * One project's figures from its results under the policy.
 * Returns {name, gated:{lines,hit,pct}, nonShell?, shell?, tiers:[{tier, hit, pct}], problems:[…], tierStatus}
 */
export function projectFigures(pol, name, results) {
  const p = pol.projects[name];
  const mine = results.filter((r) => r.project === name);
  const problems = [];
  const gatedTiers = TIERS.filter((t) => p.tiers?.[t] === 'gated');

  for (const t of gatedTiers) {
    const rs = mine.filter((r) => r.policyTier === t);
    if (rs.length === 0) {
      problems.push({ kind: 'missing', tier: t, text: `no coverage result from tier ${t}` });
      continue;
    }
    for (const r of rs) {
      if (r.outcome !== 'passed') {
        problems.push({
          kind: 'failed',
          tier: r.tier,
          text: `tests ${r.outcome === 'errored' ? 'errored' : 'failed'} in tier ${r.tier} (manifest outcome=${r.outcome})`,
        });
      } else if (!r.report) {
        problems.push({ kind: 'missing', tier: r.tier, text: `tier ${r.tier} passed but wrote no LCOV` });
      }
    }
  }

  const keep = (report) => filter(report, { root: p.root, measured: p.measured, exclude: p.exclude ?? [] });
  const usable = mine.filter((r) => r.outcome === 'passed' && r.report && p.tiers?.[r.policyTier] === 'gated');
  // A container result (V8 through source maps, research R4) has its own line semantics: it lists
  // lines Istanbul does not count, such as imports. It may only MARK lines an in-process result of
  // the same project already measures, so Istanbul's executable set stays the one denominator.
  const inProcess = union(...usable.filter((r) => r.source !== 'container').map((r) => keep(r.report)));
  const onlyMeasured = (report) => {
    const out = new Map();
    for (const [file, lines] of report) {
      const known = inProcess.get(file);
      if (!known) continue;
      const kept = new Map([...lines].filter(([ln]) => known.has(ln)));
      if (kept.size) out.set(file, kept);
    }
    return out;
  };
  const byTier = new Map();
  for (const r of usable) {
    const rep = r.source === 'container' ? onlyMeasured(keep(r.report)) : keep(r.report);
    byTier.set(r.policyTier, union(byTier.get(r.policyTier) ?? new Map(), rep));
  }
  const gatedReport = union(...byTier.values());

  const gated = summarize(gatedReport);
  const fig = { name, gated: { ...gated, pct: pct(gated) }, problems, report: gatedReport, tiers: [] };
  if (hasShellFloor(pol, name)) {
    const shell = summarize(gatedReport, (f) => isShell(pol, name, f));
    const nonShell = summarize(gatedReport, (f) => !isShell(pol, name, f));
    fig.shell = { ...shell, pct: pct(shell) };
    fig.nonShell = { ...nonShell, pct: pct(nonShell) };
  }
  // A tier's contribution: the lines IT covers, over the project's gated denominator.
  for (const t of gatedTiers) {
    const r = byTier.get(t);
    if (!r) continue;
    let hit = 0;
    for (const [file, lines] of r) for (const [ln, h] of lines) if (h > 0 && gatedReport.get(file)?.has(ln)) hit += 1;
    fig.tiers.push({ tier: t, hit, pct: gated.lines ? (100 * hit) / gated.lines : null });
  }
  // Informational tiers (US5, FR-036 to FR-039): reported beside the gated figure, never judged.
  // A container (V8) result is held to the gated line set, like the container half above.
  const split = (report) =>
    hasShellFloor(pol, name)
      ? {
          nonShell: withPct(summarize(report, (f) => !isShell(pol, name, f))),
          shell: withPct(summarize(report, (f) => isShell(pol, name, f))),
        }
      : { all: withPct(summarize(report)) };
  fig.informational = [];
  for (const t of TIERS.filter((x) => p.tiers?.[x] === 'informational')) {
    const rs = mine.filter((r) => r.policyTier === t);
    const withReport = rs.filter((r) => r.report);
    if (withReport.length === 0) {
      const reason = rs.find((r) => r.reason)?.reason ?? (rs.length ? `tier ${t} wrote no LCOV` : `no result from tier ${t}`);
      fig.informational.push({ tier: t, state: 'not-measured', reason });
      continue;
    }
    let rep = union(...withReport.map((r) => keep(r.report)));
    if (withReport.some((r) => r.source === 'container')) {
      const out = new Map();
      for (const [file, lines] of rep) {
        const known = gatedReport.get(file);
        if (!known) continue;
        const kept = new Map([...lines].filter(([ln]) => known.has(ln)));
        if (kept.size) out.set(file, kept);
      }
      rep = out;
    }
    const failures = withReport.reduce((n, r) => n + (r.flaky ?? 0), 0);
    fig.informational.push({
      tier: t,
      state: 'measured',
      figure: split(rep),
      combined: split(union(gatedReport, rep)),
      outcome: withReport.every((r) => r.outcome === 'passed') ? 'passed' : 'failed',
      flaky: failures,
    });
  }
  return fig;
}

const withPct = (s) => ({ ...s, pct: pct(s) });

export const allFigures = (pol, results) => PROJECTS.map((name) => projectFigures(pol, name, results));
