// Feature 114 (FR-006 to FR-009): the changed-lines gate for one project.
//
// Changed executable lines = the PR's changed lines (diff.mjs) ∩ the project's gated line set, i.e.
// the DA lines its gated tiers list. A changed line no gated tier lists is not executable (a blank,
// a comment, a docstring), unless the whole FILE is absent from every result: then the measurement
// pipeline is broken, and that is a failure, never "nothing executable" (research R7).
// Shell and non-shell lines are judged separately, each on its own bar, and both must pass.
//
// One measured exception (feature 122, PR #1331): cargo-llvm-cov emits a file only if it holds a
// coverage region, and Rust regions live only in function bodies. A `mod.rs` of `pub mod` lines, or
// a file that only declares a struct, is absent from every LCOV by construction, and failing it called
// a working pipeline broken. Such a file counts as no executable lines, and only when
// (a) it is Rust, (b) after comments and strings are removed it has no `fn`, no `#[derive` and no
// macro call (each of which can produce regions), and (c) the project's results list other files, so a
// pipeline that produced nothing still fails. Every other absent file still fails.
import { existsSync, readFileSync } from 'node:fs';
import { isMeasured, isShell } from './policy.mjs';

/** Strips Rust comments and string/char literals, so a `fn` in a comment is not counted as code. */
function rustCode(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ')
    .replace(/r#*"[\s\S]*?"#*/g, '""')
    .replace(/"(?:\\.|[^"\\])*"/g, '""');
}

/** True when a Rust source cannot hold an llvm-cov region: no function, derive or macro call. */
export function rustHasNoRegions(source) {
  const code = rustCode(source);
  return !/\bfn\b/.test(code) && !/#\s*\[\s*derive\b/.test(code) && !/\b[A-Za-z_][A-Za-z0-9_]*!\s*[([{]/.test(code);
}

/** Reads a changed file from the checkout (the gate runs at the repository root); null if absent. */
const readCheckout = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : null);

/**
 * @param pol      the policy
 * @param name     the project
 * @param report   the project's gated union (Map<file, Map<line, hits>>)
 * @param changes  Map<file, Set<line>> (all files; this filters to the project's measured ones)
 * @returns {{verdicts: Array<{kind, covered, total, uncovered: string[], bar, pass}>, problems: string[]}}
 */
export function judgeChangedLines(pol, name, report, changes, readSource = readCheckout) {
  const problems = [];
  const groups = { 'non-shell': { covered: 0, total: 0, uncovered: [] }, shell: { covered: 0, total: 0, uncovered: [] } };
  for (const [file, lines] of [...changes].sort(([a], [b]) => a.localeCompare(b))) {
    if (!isMeasured(pol, name, file)) continue;
    const measured = report.get(file);
    if (!measured) {
      const source = file.endsWith('.rs') && report.size > 0 ? readSource(file) : null;
      if (source !== null && rustHasNoRegions(source)) continue; // declarations only: nothing executable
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
