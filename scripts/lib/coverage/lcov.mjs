// Feature 114 (research R1): the LCOV reader/writer every coverage step and the coverage check share.
//
// A report is a Map<file, Map<line, hits>>. Only SF/DA/end_of_record carry meaning here; FN/FNDA/BRDA/LF/LH
// and the rest are accepted and ignored (LF/LH are recomputed on serialize). Built-ins only.
//
// FAIL LOUD. A malformed or empty report raises LcovError. The coverage check treats "no data" as a broken
// pipeline (FR-027), so a parser that returned an empty map for bad input would turn a broken step into a
// silent "nothing executable" — the false green this feature exists to remove.
import { readFileSync } from 'node:fs';
import { isAbsolute, join, matchesGlob, posix, relative, resolve, sep } from 'node:path';

export class LcovError extends Error {
  constructor(message) {
    super(message);
    this.name = 'LcovError';
  }
}

/** @param {string} text @returns {Map<string, Map<number, number>>} */
export function parse(text) {
  const report = new Map();
  let file = null;
  let lineNo = 0;
  for (const raw of String(text).split('\n')) {
    lineNo += 1;
    const line = raw.replace(/\r$/, '').trim();
    if (!line) continue;
    if (line.startsWith('SF:')) {
      if (file !== null) throw new LcovError(`line ${lineNo}: SF before end_of_record of ${file}`);
      file = line.slice(3);
      if (!report.has(file)) report.set(file, new Map());
    } else if (line === 'end_of_record') {
      if (file === null) throw new LcovError(`line ${lineNo}: end_of_record without SF`);
      file = null;
    } else if (line.startsWith('DA:')) {
      if (file === null) throw new LcovError(`line ${lineNo}: DA before SF`);
      const [l, h] = line.slice(3).split(',');
      const ln = Number(l);
      const hits = Number(h);
      if (!Number.isInteger(ln) || ln < 1 || !Number.isFinite(hits) || hits < 0) {
        throw new LcovError(`line ${lineNo}: malformed DA record "${line}"`);
      }
      const lines = report.get(file);
      lines.set(ln, (lines.get(ln) ?? 0) + hits);
    }
  }
  if (file !== null) throw new LcovError(`missing end_of_record for ${file}`);
  if (report.size === 0) throw new LcovError('no SF record: the report is empty');
  return sortReport(report);
}

/** @param {string} path */
export function readLcov(path) {
  try {
    return parse(readFileSync(path, 'utf8'));
  } catch (e) {
    if (e instanceof LcovError) throw new LcovError(`${path}: ${e.message}`);
    throw new LcovError(`${path}: ${e.code ?? e.message}`);
  }
}

const toPosix = (p) => p.split(sep).join('/');

/**
 * Rewrite every SF path to be repository-relative. An absolute path must lie inside repoRoot; a relative path is
 * taken as project-relative unless it already starts with the project root.
 */
export function normalize(report, { repoRoot, projectRoot }) {
  const root = posix.normalize(toPosix(projectRoot)).replace(/\/$/, '');
  const out = new Map();
  for (const [file, lines] of report) {
    let rel;
    if (isAbsolute(file)) {
      rel = toPosix(relative(resolve(repoRoot), resolve(file)));
      if (rel.startsWith('..') || isAbsolute(rel)) throw new LcovError(`${file} is outside the repository ${repoRoot}`);
    } else {
      const f = posix.normalize(toPosix(file)).replace(/^\.\//, '');
      rel = f === root || f.startsWith(`${root}/`) ? f : posix.join(root, f);
    }
    mergeLines(out, rel, lines);
  }
  return sortReport(out);
}

/** Per-line union: hits add up, so a line is covered when any input hit it (FR-002). */
export function union(...reports) {
  const out = new Map();
  for (const r of reports) for (const [file, lines] of r) mergeLines(out, file, lines);
  return sortReport(out);
}

/** Keep files under `root` matching any `measured` glob and no `exclude` glob (globs are project-relative). */
export function filter(report, { root, measured, exclude = [] }) {
  const prefix = `${toPosix(root).replace(/\/$/, '')}/`;
  const out = new Map();
  for (const [file, lines] of report) {
    if (!file.startsWith(prefix)) continue;
    const rel = file.slice(prefix.length);
    if (!measured.some((g) => matchesGlob(rel, g))) continue;
    if (exclude.some((g) => matchesGlob(rel, g))) continue;
    out.set(file, lines);
  }
  return out;
}

/** The first line of a `#[cfg(test)]` that opens a `mod` (attributes may sit between), or null. */
export function rustTestModuleStart(source) {
  const lines = source.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    if (!/^\s*#\[cfg\(test\)\]\s*$/.test(lines[i])) continue;
    let j = i + 1;
    while (j < lines.length && (/^\s*#\[/.test(lines[j]) || /^\s*$/.test(lines[j]))) j += 1;
    if (j < lines.length && /^\s*(pub(\([^)]*\))?\s+)?mod\s+\w+/.test(lines[j])) return i + 1;
  }
  return null;
}

/**
 * Inline unit tests live in a `#[cfg(test)] mod` at the BOTTOM of the tested file (testing-tiers convention), and
 * llvm-cov counts them as lines of src/*.rs. Drop every DA line from that module's first line to end of file (R5).
 * The convention it relies on is enforced by coverage-policy.guard.test.mjs, not assumed.
 */
export function dropRustTestModules(report, { repoRoot, readFile = (p) => readFileSync(p, 'utf8') }) {
  const out = new Map();
  for (const [file, lines] of report) {
    if (!file.endsWith('.rs')) {
      out.set(file, lines);
      continue;
    }
    const start = rustTestModuleStart(readFile(join(repoRoot, file)));
    out.set(file, start === null ? lines : new Map([...lines].filter(([ln]) => ln < start)));
  }
  return out;
}

/** {lines, hit} over files the predicate accepts. */
export function summarize(report, accept = () => true) {
  let lines = 0;
  let hit = 0;
  for (const [file, ls] of report) {
    if (!accept(file)) continue;
    for (const h of ls.values()) {
      lines += 1;
      if (h > 0) hit += 1;
    }
  }
  return { lines, hit };
}

export function serialize(report) {
  const parts = [];
  for (const [file, lines] of sortReport(report)) {
    parts.push(`SF:${file}`);
    let lh = 0;
    for (const [ln, h] of lines) {
      parts.push(`DA:${ln},${h}`);
      if (h > 0) lh += 1;
    }
    parts.push(`LF:${lines.size}`, `LH:${lh}`, 'end_of_record');
  }
  return `${parts.join('\n')}\n`;
}

function mergeLines(out, file, lines) {
  const target = out.get(file) ?? new Map();
  for (const [ln, h] of lines) target.set(ln, (target.get(ln) ?? 0) + h);
  out.set(file, target);
}

function sortReport(report) {
  return new Map(
    [...report.keys()].sort().map((f) => [f, new Map([...report.get(f)].sort((a, b) => a[0] - b[0]))]),
  );
}
