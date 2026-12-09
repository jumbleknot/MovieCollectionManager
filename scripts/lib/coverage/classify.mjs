// Feature 114 (FR-006 to FR-009): the changed-lines gate for one project.
//
// Changed executable lines = the PR's changed lines (diff.mjs) ∩ the project's gated line set, i.e.
// the DA lines its gated tiers list. A changed line no gated tier lists is not executable (a blank,
// a comment, a docstring), unless the whole FILE is absent from every result: then the measurement
// pipeline is broken, and that is a failure, never "nothing executable" (research R7).
// Shell and non-shell lines are judged separately, each on its own bar, and both must pass.
import { isMeasured, isShell } from './policy.mjs';

/**
 * @param pol      the policy
 * @param name     the project
 * @param report   the project's gated union (Map<file, Map<line, hits>>)
 * @param changes  Map<file, Set<line>> (all files; this filters to the project's measured ones)
 * @returns {{verdicts: Array<{kind, covered, total, uncovered: string[], bar, pass}>, problems: string[]}}
 */
export function judgeChangedLines(pol, name, report, changes) {
  const problems = [];
  const groups = { 'non-shell': { covered: 0, total: 0, uncovered: [] }, shell: { covered: 0, total: 0, uncovered: [] } };
  for (const [file, lines] of [...changes].sort(([a], [b]) => a.localeCompare(b))) {
    if (!isMeasured(pol, name, file)) continue;
    const measured = report.get(file);
    if (!measured) {
      problems.push(
        `changed file ${file} is not in any coverage result — the measurement pipeline is broken, not "nothing executable".`,
      );
      continue;
    }
    const g = groups[isShell(pol, name, file) ? 'shell' : 'non-shell'];
    for (const ln of [...lines].sort((a, b) => a - b)) {
      if (!measured.has(ln)) continue;
      g.total += 1;
      if (measured.get(ln) > 0) g.covered += 1;
      else g.uncovered.push(`${file}:${ln}`);
    }
  }
  const bars = { 'non-shell': pol.bars.changedLines, shell: pol.bars.changedLinesShell };
  const verdicts = [];
  for (const kind of ['non-shell', 'shell']) {
    const g = groups[kind];
    if (g.total === 0) continue;
    verdicts.push({ kind, ...g, bar: bars[kind], pass: (100 * g.covered) / g.total >= bars[kind] });
  }
  return { verdicts, problems };
}
