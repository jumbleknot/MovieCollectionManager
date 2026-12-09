// Feature 114: text rendering of the coverage check's figures (job log, and the basis of the PR comment).

const one = (n) => (n === null || n === undefined ? 'n/a' : `${n.toFixed(1)}%`);
export const figure = (f) => `${one(f.pct)} (${f.hit}/${f.lines})`;

/** One line per project: `<name> gated …[ non-shell … shell …] [unit x%, integration y%][ — problem; …]`. */
export function projectLine(fig) {
  const parts = [fig.name];
  if (fig.gated.lines > 0) {
    parts.push(`gated ${figure(fig.gated)}`);
    if (fig.nonShell) parts.push(`non-shell ${figure(fig.nonShell)}`, `shell ${figure(fig.shell)}`);
    if (fig.tiers.length) parts.push(`[${fig.tiers.map((t) => `${t.tier} ${one(t.pct)}`).join(', ')}]`);
  } else {
    parts.push('not measured');
  }
  if (fig.problems.length) parts.push(`— ${fig.problems.map((p) => p.text).join('; ')}`);
  return parts.join(' ');
}

export function reportOnly(figures) {
  return [
    'coverage (report only: figures are printed, nothing is gated yet)',
    ...figures.map(projectLine),
    ...informationalLines(figures),
  ].join('\n');
}

const share = (covered, total) => {
  const v = (100 * covered) / total;
  return `${Number.isInteger(v) ? v : v.toFixed(1)}%`;
};

/** The changed-lines verdict lines for one project (contracts/coverage-check.md, SC-008). */
export function changedLinesLines(name, { verdicts }) {
  if (verdicts.length === 0) return [`PASS ${name} changed lines: no changed executable lines`];
  const out = [];
  for (const v of verdicts) {
    const head = `${name} changed lines (${v.kind}): ${v.covered} of ${v.total} covered (${share(v.covered, v.total)}) — bar ${v.bar}%`;
    if (v.pass) {
      out.push(`PASS ${head}`);
      continue;
    }
    out.push(`FAIL ${head}. Uncovered:`, ...v.uncovered.map((u) => `  ${u}`), '  Add a unit or integration test that runs these lines.');
  }
  return out;
}

/**
 * The floor verdicts for one complete project (FR-010, FR-011, FR-015, FR-016, FR-019, FR-026).
 * `enforce: false` (--floors=report) prints the same verdicts as REPORT and never fails.
 */
export function floorLines(fig, floors, { shellSplit, margin, aspiration, enforce }) {
  const lines = [];
  let failed = false;
  const parts = shellSplit
    ? [
        ['non-shell', fig.nonShell, floors.nonShell],
        ['shell', fig.shell, floors.shell],
      ]
    : [[null, fig.gated, floors.nonShell]];
  const tiers = fig.tiers.map((t) => `${t.tier} ${one(t.pct)}`).join(', ');
  for (const [kind, f, floor] of parts) {
    const label = kind ? `${fig.name} floor (${kind})` : `${fig.name} floor`;
    if (!f || f.lines === 0) continue;
    if (floor === null || floor === undefined) {
      lines.push(`${enforce ? 'FAIL' : 'REPORT'} ${fig.name}: no recorded floor in scripts/coverage-policy.json${kind ? ` (${kind})` : ''} — measured ${one(f.pct)}.`);
      if (enforce) failed = true;
      continue;
    }
    if (f.pct < floor) {
      lines.push(
        `${enforce ? 'FAIL' : 'REPORT'} ${label}: gated ${one(f.pct)} < floor ${floor}% (${tiers}). Restore coverage, or lower the floor with a decisions[] entry in scripts/coverage-policy.json.`,
      );
      if (enforce) failed = true;
      continue;
    }
    lines.push(`PASS ${label}: gated ${one(f.pct)} ≥ floor ${floor}% (aspiration ${aspiration}%)`);
    if (f.pct >= floor + margin) {
      lines.push(
        `NOTE ${fig.name}${kind ? ` (${kind})` : ''}: gated ${one(f.pct)} ≥ floor ${floor}% + ${margin} — raise due at close-out (to ${Math.floor(f.pct)}).`,
      );
    }
  }
  return { lines, failed };
}

const fig2 = (f) => (f.all ? figure(f.all) : `non-shell ${figure(f.nonShell)}, shell ${figure(f.shell)}`);

/** "Informational (no gate, no target)" rows (FR-036 to FR-039); [] when no project has such a tier. */
export function informationalLines(figures) {
  const rows = [];
  for (const fig of figures) {
    for (const inf of fig.informational ?? []) {
      if (inf.state !== 'measured') {
        rows.push(`${fig.name} ${inf.tier}: not measured: ${inf.reason}`);
        continue;
      }
      const sep = inf.figure.all ? ', ' : '; ';
      let row = `${fig.name} ${inf.tier}: informational ${fig2(inf.figure)}${sep}combined ${fig2(inf.combined)}`;
      if (inf.flaky > 0) row += ` (run had ${inf.flaky} failures/flaky)`;
      else if (inf.outcome !== 'passed') row += ' (run had failures)';
      rows.push(row);
    }
  }
  return rows.length ? ['Informational (no gate, no target)', ...rows] : [];
}
