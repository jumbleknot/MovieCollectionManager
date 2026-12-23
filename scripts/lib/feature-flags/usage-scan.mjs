// Feature 122: where each part's code and tests use feature flags (research R8, R13; gate contract rules
// literal-flag-name, unknown-constant, both-states, combination).
//
// The scan is textual and deliberately narrow:
//   - a flag is "used" by a part when that part's non-test code names a generated constant (FLAG_*) in a file that
//     refers to the part's generated registry module;
//   - a test covers a state when the part's test code carries the marker [flag:<name>=<state>].
// Code may name a flag only through its constant, so a quoted flag-name literal in non-test code is itself a
// finding, which is what keeps this scan honest.

import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';

import { OUTPUTS } from '../../generate-feature-flags.mjs';

const SKIP_DIRS = new Set(['node_modules', 'target', '.venv', 'venv', 'dist', 'build', '.expo', '__pycache__', 'coverage', 'web-build', 'android', 'ios', '.nx']);
const GENERATED = new Set([...Object.values(OUTPUTS.production), ...Object.values(OUTPUTS.testSupport)]);

export const FLAG_NAME_LITERAL = /(['"`])(mcm\.[a-z0-9-]+\.[a-z0-9-]+)\1/g;
export const MARKER = /\[flag:(mcm\.[a-z0-9-]+\.[a-z0-9-]+)=([a-z0-9-]+)\]/g;
const CONSTANT = /\bFLAG_[A-Z0-9_]+\b/g;

const isTsTest = (p) =>
  /\.(test|spec)\.tsx?$/.test(p) || /\/(unit-tests|__tests__|__mocks__)\//.test(p) || p.startsWith('frontend/mcm-app/tests/') || p.startsWith('frontend/mcm-app/e2e/');

/** The scanned trees. `partOf(path, isTest)` says which part a file belongs to. */
const TREES = [
  {
    root: 'backend/mc-service',
    dirs: ['src', 'tests'],
    exts: ['.rs'],
    registry: /feature_flags::registry|feature_flags_registry/,
    isTest: (p) => p.startsWith('backend/mc-service/tests/'),
    partOf: () => 'mc-service',
  },
  {
    root: 'agents/movie-assistant',
    dirs: ['src', 'tests'],
    exts: ['.py'],
    registry: /\bflag_registry\b/,
    isTest: (p) => p.startsWith('agents/movie-assistant/tests/'),
    partOf: () => 'assistant',
  },
  {
    root: 'frontend/mcm-app',
    dirs: ['src', 'tests', 'e2e'],
    exts: ['.ts', '.tsx', '.yaml', '.yml'],
    registry: /feature-flags\.(test-support\.)?generated/,
    isTest: isTsTest,
    // The BFF runs inside mcm-app: its code lives under src/bff-server/, its tests there or in the integration tier.
    partOf: (p, test) => (/\/src\/bff-server\//.test(p) || (test && (/\/tests\/integration\//.test(p) || /bff-server/.test(p))) ? 'bff' : 'app'),
  },
];

function walk(root, rel, exts, out) {
  const abs = join(root, rel);
  if (!existsSync(abs)) return;
  for (const name of readdirSync(abs)) {
    if (SKIP_DIRS.has(name) || name.startsWith('.')) continue;
    const child = join(abs, name);
    const st = statSync(child);
    if (st.isDirectory()) walk(root, relative(root, child), exts, out);
    else if (exts.some((e) => name.endsWith(e))) out.push(relative(root, child).split('\\').join('/'));
  }
}

/**
 * Every scanned unit: { file, part, test, text, startLine, registry }. A Rust source file is split at its first
 * `#[cfg(test)]` (test modules sit at the end of a file: coverage-policy guard 4), so its tests count as tests.
 * YAML files are scanned only as tests (Maestro flows), never as code.
 */
export function scanUnits(root) {
  const units = [];
  for (const t of TREES) {
    const files = [];
    for (const d of t.dirs) walk(root, `${t.root}/${d}`, t.exts, files);
    for (const file of files.sort()) {
      if (GENERATED.has(file)) continue;
      const text = readFileSync(join(root, file), 'utf8');
      const yaml = /\.ya?ml$/.test(file);
      const test = t.isTest(file);
      if (yaml && !test) continue;
      const registry = t.registry.test(text);
      if (file.endsWith('.rs') && !test) {
        const lines = text.split('\n');
        const at = lines.findIndex((l) => /^\s*#\[cfg\(test\)\]\s*$/.test(l));
        if (at >= 0) {
          units.push({ file, part: t.partOf(file, false), test: false, text: lines.slice(0, at).join('\n'), startLine: 1, registry });
          units.push({ file, part: t.partOf(file, true), test: true, text: lines.slice(at).join('\n'), startLine: at + 1, registry });
          continue;
        }
      }
      units.push({ file, part: t.partOf(file, test), test, text, startLine: 1, registry });
    }
  }
  return units;
}

/** Each match of `re` in a unit, with its 1-based line. */
export function matchesIn(unit, re) {
  const out = [];
  const lines = unit.text.split('\n');
  lines.forEach((line, i) => {
    for (const m of line.matchAll(re)) out.push({ match: m, line: unit.startLine + i, text: line });
  });
  return out;
}

export const constantsIn = (unit) => (unit.registry ? matchesIn(unit, CONSTANT).filter((m) => m.match[0] !== 'FLAGS') : []);
