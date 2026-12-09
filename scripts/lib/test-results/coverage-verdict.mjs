// Feature 114 (contracts/coverage-check.md "Proposal outcomes on merge"): the coverage check's verdict,
// coverage-verdict.json, as rows per project. Not a test report, so it is not tallied: it renders its
// own table (gated figure, floor, result) and the informational figures, labelled as such (FR-041).
export const name = 'coverage-verdict';

const pct = (v) => (v === null || v === undefined ? '—' : `${v}%`);
const split = (a, b) => (b === undefined ? pct(a) : `${pct(a)} / shell ${pct(b)}`);

export function convert(text) {
  let doc;
  try { doc = JSON.parse(text); } catch { throw new Error('the coverage verdict is not JSON'); }
  if (!Array.isArray(doc?.projects)) throw new Error('not a coverage verdict: no projects');
  return doc.projects.map((p) => ({
    project: p.name,
    gated: p.gated?.nonShell !== null && p.gated?.nonShell !== undefined ? split(p.gated.nonShell, p.gated.shell) : pct(p.gated?.all),
    floor: p.floors && 'nonShell' in p.floors ? split(p.floors.nonShell, p.floors.shell) : pct(p.floors?.floor),
    result: p.failures?.length ? 'fail' : p.judged === 'not-affected' ? 'not judged' : 'pass',
    informational: (p.informational ?? []).map((i) =>
      i.state === 'measured'
        ? `${p.name} · ${i.tier}: ${Object.entries(i.figure ?? {}).map(([k, v]) => `${k} ${pct(v)}`).join(', ')}; combined ${Object.entries(i.combined ?? {}).map(([k, v]) => `${k} ${pct(v)}`).join(', ')}`
        : `${p.name} · ${i.tier}: not measured: ${i.reason ?? 'no result'}`,
    ),
  }));
}

/** The comment lines for the rows. */
export function table(rows) {
  const info = rows.flatMap((r) => r.informational);
  return [
    '| Project | Gated | Floor | Result |',
    '| --- | ---: | ---: | --- |',
    ...rows.map((r) => `| ${r.project} | ${r.gated} | ${r.floor} | ${r.result} |`),
    ...(info.length ? ['', 'Informational (no gate, no target):', ...info.map((l) => `- informational: ${l}`)] : []),
  ];
}
