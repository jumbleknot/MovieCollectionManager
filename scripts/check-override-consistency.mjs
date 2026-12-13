#!/usr/bin/env node
// Override-floor consistency gate — both halves of every security override must move together.
//
// WHY THIS EXISTS. Every entry in pnpm-workspace.yaml's `overrides:` map is a security control, and
// each keyed one is stored as a RANGE KEYED ON A RANGE:
//
//     fast-uri@<3.1.4: '>=3.1.4 <4'
//               ^^^^^     ^^^^^
//               the vulnerable span excluded, and the patched floor forced
//
// Raise the value to `>=3.1.5 <4` and leave the key at `<3.1.4` and you get an override that reads
// as remediated but no longer excludes the version its own key names. That failure has already been
// paid for once in this repository in its other instance: PR #141 raised package.json's nx version
// and left nx.json behind, the stale half won at runtime, and the security update the PR existed for
// would not have taken effect. check-toolchain-consistency.mjs is the guard that caught it. This is
// the same guard for the other lockstep pair.
//
// AND IT IS NOT A HYPOTHETICAL HERE. Renovate's built-in npm manager already extracts this file (12
// deps, measured on run 1704, 2026-08-13) — but it reads `fast-uri@<3.1.4` as an opaque DEPNAME and
// `>=3.1.4 <4` as the version. The key half is invisible to it. So every floor RAISE the bot
// proposes is a half-bump by construction, and this gate is what stops one being reviewable as
// correct. It runs on pull requests for exactly that reason.
//
// THE RULE — for every override whose KEY carries an `@<range>` suffix:
//
//     the key's EXCLUSIVE UPPER bound (the version after `<`)
//       must equal
//     the value's INCLUSIVE LOWER bound (the version after `>=`)
//
// SCOPE, and the single most likely way to get this wrong: three legitimate PLAIN PINS
// (`react-dom`, `postcss`, `@expo/dom-webview`) have no key half at all. They are out of the rule's
// scope, not violations — a gate that fails on correct input is worse than no gate. The package-name
// split therefore uses the LAST `@`, so a scoped name (`@scope/name@<1.2.3`) parses and a bare
// scoped pin (`@expo/dom-webview`) does not look like a keyed floor.
//
// A half that cannot be parsed is refused OUT LOUD (exit 2), never skipped. Silently passing over
// the entry it cannot read is how a gate comes to protect nothing.
//
// THE CAP RULE (feature 081 US5a, research R2) — the OTHER half of the value. Renovate's npm manager
// reads a keyed override's value as a plain version range and "widens" its upper bound to admit the
// newest major: `undici@<6.27.0: '>=6.27.0 <7'` arrives as `'>=6.27.0 <9'`. The floor is untouched, so
// the rule above stays green, and no advisory is any closer to closed. What the widening DOES is hand a
// dependent that resolved into the vulnerable span a different MAJOR than it declared — a silent
// cross-major substitution of a transitive (fc3c47ae measured js-yaml 5 arriving exactly this way).
// Six such proposals were pending on the dashboard on 2026-10-18. So, for every keyed floor:
//
//     the value's exclusive upper bound (its cap)   must be   <=  (the key's major) + 1
//
// where the key's major is the major of the key's own `<` bound (equal to the floor, by the rule
// above). A cap TIGHTER than the next major is fine. A value not written as `>=A` or `>=A <B` (a `<=`
// cap, a `||` union, a caret) is refused with exit 2: the gate cannot say what such a cap admits, and
// guessing is how a widening gets through.
//
// EVERY OVERRIDE IS BOUNDED (feature 117, research R4). A value with NO cap admits every future major.
// Such floors used to be NAMED and passed; the catch-up of 2026-12-11 took a breaking major (hono 5,
// PR #1222) through exactly that kind of override. Now an uncapped override FAILS (exit 1), unless
// security/override-cap-exemptions.yaml lists its location and key with a `reason`, a `reviewed` ISO
// date and an `owner`. Bounded means: an exact version, a caret or tilde range (neither admits another
// major), or a range with an exclusive `<` cap. That applies to keyed floors, to plain pins written
// `>=X`, and to every override location:
//   - pnpm-workspace.yaml `overrides:` (the root workspace);
//   - tools/openwiki-generator/pnpm-workspace.yaml `overrides:` (its own workspace);
//   - agents/*/pyproject.toml `[tool.uv] override-dependencies` (a `<` or `==` bound, PEP 508).
//     `constraint-dependencies` only narrow, so they are not overrides.
// An exemption that is incomplete, or that matches no uncapped override (stale), fails too.
//
// Usage:
//   node scripts/check-override-consistency.mjs             # scan; exit 0 clean / 1 mismatch
//   node scripts/check-override-consistency.mjs --selftest  # prove detection; exit 0/1
//   node scripts/check-override-consistency.mjs --dir <d>   # scan a different repo root (tests)
//
// Exit codes: 0 clean · 1 mismatch found / selftest broken · 2 bad args, unreadable or unparseable.

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WORKSPACE_FILE = 'pnpm-workspace.yaml';
const GENERATOR_WORKSPACE_FILE = 'tools/openwiki-generator/pnpm-workspace.yaml';
const EXEMPTIONS_FILE = 'security/override-cap-exemptions.yaml';

/**
 * Split an override key into its package name and its vulnerable-range suffix.
 *
 * Returns `null` for a PLAIN PIN — a key with no range half, which this gate does not govern.
 * The split is on the LAST `@` so that `@scope/name@<1.2.3` yields `@scope/name`, while a bare
 * `@expo/dom-webview` (whose only `@` is the scope marker at index 0) is correctly a plain pin.
 */
export function parseOverrideKey(key) {
  const at = key.lastIndexOf('@');
  if (at <= 0) return null;
  return { name: key.slice(0, at), vulnerableRange: key.slice(at + 1) };
}

/** The version after `<` in a range — the exclusive upper bound. `null` when absent. */
export function exclusiveUpperBound(range) {
  const m = String(range).match(/<\s*(\d+(?:\.\d+)*)/);
  return m ? m[1] : null;
}

/** The version after `>=` in a range — the inclusive lower bound. `null` when absent. */
export function inclusiveLowerBound(range) {
  const m = String(range).match(/>=\s*(\d+(?:\.\d+)*)/);
  return m ? m[1] : null;
}

/**
 * The ONLY value shapes the cap rule can read: `>=A` (uncapped) or `>=A <B`. Anything else — `<=`,
 * `||`, `^`, `~`, a hyphen range — admits versions this gate cannot bound, so it is refused.
 */
const VALUE_FORM = /^\s*>=\s*\d+(?:\.\d+)*\s*(?:<\s*\d+(?:\.\d+)*\s*)?$/;

/** The major of a dotted version string. */
export function majorOf(version) {
  return Number(String(version).split('.')[0]);
}

/** `3.1.4` → [3,1,4]; shorter forms pad with zeros so `4` and `4.0.0` compare equal. */
function parseVersion(v) {
  const [a = 0, b = 0, c = 0] = String(v).split('.').map(Number);
  return [a, b, c];
}

/**
 * Ordered comparison: negative when `x < y`, 0 when equal, positive when `x > y`.
 *
 * EXPORTED FOR REUSE, NOT FOR THIS GATE'S BENEFIT. scripts/override-lever.mjs (feature 058) needs to
 * ask whether an override's permitted range already admits a published fix, which is the same
 * version arithmetic this file already does. Exporting it keeps ONE definition of how a version is
 * parsed and ordered; a second dialect elsewhere is precisely how two halves of a pair drift apart,
 * which is the class of fault this gate exists to catch.
 *
 * This does not widen, narrow or otherwise change what this gate accepts — `sameVersion` below is
 * now expressed in terms of it and behaves identically, which this file's own tests prove.
 */
export function compareVersions(x, y) {
  const a = parseVersion(x);
  const b = parseVersion(y);
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function sameVersion(x, y) {
  return compareVersions(x, y) === 0;
}

/**
 * Compare both halves of every keyed floor in an `overrides` map.
 *
 * @returns {{mismatches: Array, unparseable: Array, checked: number, skipped: number}}
 */
export function findOverrideMismatches(overrides) {
  const mismatches = [];
  const unparseable = [];
  const capViolations = [];
  const uncapped = [];
  let checked = 0;
  let skipped = 0;

  for (const [key, value] of Object.entries(overrides ?? {})) {
    const parsed = parseOverrideKey(key);
    if (!parsed) {
      skipped += 1; // plain pin — no key half, so out of the floor and cap rules by design
      const bound = plainPinBound(value);
      if (bound === 'unbounded') uncapped.push({ name: key, key, value });
      else if (bound === null) unparseable.push({ key, value, problem: `the plain pin '${value}' is not an exact version, a caret or tilde range, or '>=A [<B]', so the gate cannot say whether it is bounded` });
      continue;
    }

    const keyUpper = exclusiveUpperBound(parsed.vulnerableRange);
    const valueLower = inclusiveLowerBound(value);

    if (keyUpper === null) {
      unparseable.push({ key, value, problem: `the vulnerable-range key '${parsed.vulnerableRange}' carries no '<' upper bound, so its half cannot be compared` });
      continue;
    }
    if (valueLower === null) {
      unparseable.push({ key, value, problem: `the patched-floor value '${value}' carries no '>=' lower bound, so its half cannot be compared` });
      continue;
    }

    if (!VALUE_FORM.test(String(value))) {
      unparseable.push({ key, value, problem: `the value '${value}' is not of the form '>=A' or '>=A <B', so the cap rule cannot say which majors it admits` });
      continue;
    }

    checked += 1;
    if (!sameVersion(keyUpper, valueLower)) {
      mismatches.push({ name: parsed.name, key, value, keyUpper, valueLower });
    }

    const cap = exclusiveUpperBound(value);
    if (cap === null) {
      uncapped.push({ name: parsed.name, key, value });
      continue;
    }
    const keyMajor = majorOf(keyUpper);
    const maxCap = `${keyMajor + 1}`;
    if (compareVersions(cap, maxCap) > 0) {
      capViolations.push({ name: parsed.name, key, value, cap, keyMajor, maxCap });
    }
  }

  return { mismatches, unparseable, capViolations, uncapped, checked, skipped };
}

/**
 * Is a PLAIN pin bounded (feature 117)? 'bounded' for an exact version, a caret or tilde range, or
 * `>=A <B`; 'unbounded' for `>=A` with no cap; null for any other form (refused, never guessed).
 */
export function plainPinBound(value) {
  const v = String(value).trim();
  if (/^v?\d+(?:\.\d+){0,2}(?:-[0-9A-Za-z.-]+)?$/.test(v)) return 'bounded';
  if (/^[\^~]\s*\d+(?:\.\d+){0,2}(?:-[0-9A-Za-z.-]+)?$/.test(v)) return 'bounded';
  if (VALUE_FORM.test(v)) return exclusiveUpperBound(v) === null ? 'unbounded' : 'bounded';
  return null;
}

/**
 * The `[tool.uv] override-dependencies` of a pyproject.toml, as `{ key, value }` (key = the package
 * name, value = its PEP 508 specifier). A minimal reader: this repository writes the array on one line
 * or across lines of double-quoted strings, which is all it accepts.
 */
export function readPythonOverrides(text) {
  const section = /^\[tool\.uv\]\s*$([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(text)?.[1] ?? '';
  const arr = /^override-dependencies\s*=\s*\[([\s\S]*?)\]/m.exec(section)?.[1];
  if (arr === undefined) return [];
  return [...arr.matchAll(/"([^"]+)"/g)].map(([, dep]) => {
    const m = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*(.*)$/.exec(dep);
    return { key: m ? m[1] : dep, value: m ? m[2].trim() : '' };
  });
}

/** A Python override is bounded when its specifier carries a `<` cap (not `<=`) or an exact `==`. */
export function pythonBounded(specifier) {
  const parts = String(specifier).split(',').map((p) => p.trim());
  return parts.some((p) => /^<(?!=)\s*\d/.test(p) || /^===?\s*\d/.test(p));
}

/** Every override location present under a root: [{ location, overrides|python }]. */
export function readAllOverrideLocations(root) {
  const out = [{ location: WORKSPACE_FILE, overrides: readOverrides(root) }];
  if (existsSync(join(root, GENERATOR_WORKSPACE_FILE))) {
    out.push({ location: GENERATOR_WORKSPACE_FILE, overrides: readOverrides(root, GENERATOR_WORKSPACE_FILE) });
  }
  const agents = join(root, 'agents');
  if (existsSync(agents)) {
    for (const e of readdirSync(agents, { withFileTypes: true })) {
      const rel = `agents/${e.name}/pyproject.toml`;
      if (!e.isDirectory() || !existsSync(join(root, rel))) continue;
      out.push({ location: rel, python: readPythonOverrides(readFileSync(join(root, rel), 'utf8')) });
    }
  }
  return out;
}

/**
 * The exemptions file, validated. Returns { entries, invalid } where invalid lists readable problems.
 * An absent file is no exemptions.
 */
export function readExemptions(root) {
  const path = join(root, EXEMPTIONS_FILE);
  if (!existsSync(path)) return { entries: [], invalid: [] };
  let doc;
  try {
    doc = parseYaml(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new Error(`could not parse ${path}: ${e.message}`);
  }
  const list = doc?.exemptions ?? [];
  if (!Array.isArray(list)) throw new Error(`${path}: \`exemptions\` must be a list`);
  const entries = [];
  const invalid = [];
  list.forEach((e, i) => {
    const where = `${EXEMPTIONS_FILE} entry #${i + 1} (${e?.location ?? '?'} ${e?.key ?? '?'})`;
    const missing = ['location', 'key', 'reason', 'reviewed', 'owner'].filter((f) => typeof e?.[f] !== 'string' || e[f].trim() === '');
    if (missing.length) invalid.push(`${where} is missing ${missing.join(', ')} — every exemption needs a location, key, reason, reviewed date and owner`);
    else if (!/^\d{4}-\d{2}-\d{2}$/.test(e.reviewed)) invalid.push(`${where} has reviewed '${e.reviewed}', which is not an ISO YYYY-MM-DD date`);
    else entries.push(e);
  });
  return { entries, invalid };
}

/**
 * Split the uncapped overrides by the exemptions: { unexempted, exempted, stale }. An exemption is
 * stale when no uncapped override at its location carries its key (removed, or now bounded).
 */
export function applyExemptions(uncapped, exemptions) {
  const id = (location, key) => `${location}\u0000${key}`;
  const exemptIds = new Set(exemptions.map((e) => id(e.location, e.key)));
  const uncappedIds = new Set(uncapped.map((u) => id(u.location, u.key)));
  return {
    unexempted: uncapped.filter((u) => !exemptIds.has(id(u.location, u.key))),
    exempted: uncapped.filter((u) => exemptIds.has(id(u.location, u.key))),
    stale: exemptions.filter((e) => !uncappedIds.has(id(e.location, e.key))),
  };
}

/** Read and parse the `overrides` map from a repository root. Throws with a readable message. */
export function readOverrides(root, file = WORKSPACE_FILE) {
  const path = join(root, file);
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (e) {
    throw new Error(`could not read ${path}: ${e.message}`);
  }
  let doc;
  try {
    doc = parseYaml(text);
  } catch (e) {
    throw new Error(`could not parse ${path}: ${e.message}`);
  }
  return doc?.overrides ?? {};
}

function reportMismatch(m) {
  return (
    `✗ override key/value mismatch: ${m.name}\n` +
    `    key   ${m.key}    excludes below ${m.keyUpper}\n` +
    `    value ${m.value}    forces at/above ${m.valueLower}\n` +
    `  The key still names ${m.keyUpper} as the vulnerable boundary while the floor forces ${m.valueLower}. ` +
    'Raise both halves together — an override that excludes a range it no longer forces is a half-remediation.'
  );
}

function reportCap(c) {
  return (
    `✗ override cap widened past its major: ${c.name}\n` +
    `    key   ${c.key}    is a major-${c.keyMajor} floor\n` +
    `    value ${c.value}    caps at <${c.cap}, which admits majors above ${c.keyMajor}\n` +
    `  The cap may be at most <${c.maxCap}. A wider cap fixes no advisory (the floor is unchanged) and silently hands ` +
    'every dependent in the vulnerable span a major it never declared. If Renovate proposed this, reject it: ' +
    'its npm manager reads the value as a direct range (research R2, feature 081). A genuine floor raise moves ' +
    'both halves and keeps the cap.'
  );
}

function runScan(root) {
  let locations;
  let exemptions;
  try {
    locations = readAllOverrideLocations(root);
    exemptions = readExemptions(root);
  } catch (e) {
    console.error(`✗ override-consistency gate could not run: ${e.message}`);
    process.exit(2);
  }

  const mismatches = [];
  const unparseable = [];
  const capViolations = [];
  const uncapped = [];
  let checked = 0;
  let skipped = 0;
  let python = 0;
  for (const loc of locations) {
    if (loc.python) {
      for (const o of loc.python) {
        python += 1;
        if (!pythonBounded(o.value)) uncapped.push({ location: loc.location, name: o.key, key: o.key, value: o.value });
      }
      continue;
    }
    const r = findOverrideMismatches(loc.overrides);
    const at = (x) => ({ ...x, location: loc.location });
    mismatches.push(...r.mismatches.map(at));
    unparseable.push(...r.unparseable.map(at));
    capViolations.push(...r.capViolations.map(at));
    uncapped.push(...r.uncapped.map(at));
    checked += r.checked;
    skipped += r.skipped;
  }

  if (unparseable.length) {
    console.error(`✗ override-consistency gate could not run: ${unparseable.length} override(s) could not be read:`);
    for (const u of unparseable) console.error(`  ${u.location}: ${u.key}: ${JSON.stringify(u.value)} — ${u.problem}`);
    console.error('\nA half this gate cannot parse is refused rather than skipped: silently passing over it would leave the control unguarded.');
    process.exit(2);
  }

  const { unexempted, exempted, stale } = applyExemptions(uncapped, exemptions.entries);
  if (mismatches.length || capViolations.length || unexempted.length || stale.length || exemptions.invalid.length) {
    if (mismatches.length) {
      console.error(`✗ override-consistency gate FAILED: ${mismatches.length} of ${checked} keyed floor(s) disagree:`);
      for (const m of mismatches) console.error(`[${m.location}] ${reportMismatch(m)}`);
    }
    if (capViolations.length) {
      console.error(`✗ override-consistency gate FAILED: ${capViolations.length} of ${checked} keyed floor(s) cap past their major:`);
      for (const c of capViolations) console.error(`[${c.location}] ${reportCap(c)}`);
    }
    if (unexempted.length) {
      console.error(`✗ override-consistency gate FAILED: ${unexempted.length} uncapped override(s) admit every future major:`);
      for (const u of unexempted) {
        console.error(`✗ uncapped override: ${u.location}: ${u.key} = ${JSON.stringify(u.value)}`);
      }
      console.error(
        '  Cap each below its next major (`>=A <B`, or a `<` bound in a Python specifier), checking that the lockfile ' +
          `resolution is unchanged — or, when it cannot be capped, list its location and key in ${EXEMPTIONS_FILE} ` +
          'with a reason, a reviewed date and an owner. An uncapped override is how a breaking major arrives unasked (feature 117).',
      );
    }
    for (const msg of exemptions.invalid) console.error(`✗ invalid exemption: ${msg}`);
    for (const e of stale) {
      console.error(`✗ stale exemption: ${EXEMPTIONS_FILE} lists ${e.location} ${e.key}, but no uncapped override there carries that key — remove the entry`);
    }
    process.exit(1);
  }

  const exemptNote = exempted.length ? `; ${exempted.length} uncapped override(s) exempt by ${EXEMPTIONS_FILE}: ${exempted.map((u) => `${u.location} ${u.key}`).join(', ')}` : '';
  console.log(
    `✓ override-consistency gate passed (${checked} keyed floor(s) agree and none caps past its major; ` +
      `${skipped} plain pin(s) and ${python} Python override(s) are bounded; ${locations.length} location(s) read${exemptNote})`,
  );
}

function selftest() {
  const fails = [];
  const t = (label, cond) => { if (!cond) fails.push(label); };
  const only = (overrides) => findOverrideMismatches(overrides);

  // (a) value raised, key left stale — the half-bump this gate exists for.
  const a = only({ 'fast-uri@<3.1.4': '>=3.1.5 <4' });
  t('(a) a raised value with a stale key is a mismatch', a.mismatches.length === 1 && a.mismatches[0].name === 'fast-uri');

  // (b) key raised, value left stale — the mismatch is symmetric.
  const b = only({ 'fast-uri@<3.1.5': '>=3.1.4 <4' });
  t('(b) a raised key with a stale value is a mismatch', b.mismatches.length === 1);

  // (c) both halves agreeing.
  t('(c) an agreeing pair is clean', only({ 'fast-uri@<3.1.4': '>=3.1.4 <4' }).mismatches.length === 0);

  // (c2) a compound vulnerable range — only the `<` bound is in scope.
  const c2 = only({ 'js-yaml@>=3.0.0 <3.15.1': '>=3.15.1 <4' });
  t('(c2) a compound key compares only its `<` bound', c2.mismatches.length === 0 && c2.checked === 1);

  // (d) the three legitimate plain pins — out of scope, NOT violations.
  const d = only({ 'react-dom': '19.2.3', postcss: '>=8.5.18', '@expo/dom-webview': '^56.0.5' });
  t('(d) plain pins are skipped, not flagged', d.mismatches.length === 0 && d.checked === 0 && d.skipped === 3);

  // (e) a scoped name splits on the LAST `@`.
  t('(e) a scoped keyed floor parses on the last @', parseOverrideKey('@scope/name@<1.2.3')?.name === '@scope/name');
  t('(e) a bare scoped pin is not mistaken for a keyed floor', parseOverrideKey('@expo/dom-webview') === null);
  t('(e) a scoped keyed floor is still checked', only({ '@scope/name@<1.2.3': '>=1.2.4 <2' }).mismatches.length === 1);

  // (f) a value with no `>=` bound is refused out loud, never silently skipped.
  const f = only({ 'fast-uri@<3.1.4': '^3.1.4' });
  t('(f) an unparseable value is reported, not skipped', f.unparseable.length === 1 && f.mismatches.length === 0 && f.checked === 0);

  // Bound extraction, pinned directly.
  t('exclusiveUpperBound reads the < bound', exclusiveUpperBound('>=3.0.0 <3.15.1') === '3.15.1');
  t('inclusiveLowerBound reads the >= bound', inclusiveLowerBound('>=3.15.1 <4') === '3.15.1');
  t('a version with fewer parts still compares equal', only({ 'x@<4': '>=4.0.0' }).mismatches.length === 0);

  // (cap) feature 081 US5a — the value's cap may not admit a major above the key's.
  const capWiden = only({ 'undici@<6.27.0': '>=6.27.0 <9' });
  t('(cap) a cap widened past the key major is flagged', capWiden.capViolations?.length === 1 && capWiden.capViolations[0].name === 'undici');
  t('(cap) the major-bounded value is clean', only({ 'undici@<6.27.0': '>=6.27.0 <7' }).capViolations?.length === 0);
  t('(cap) a floor raise inside the major is clean', only({ 'undici@<6.28.0': '>=6.28.0 <7' }).capViolations?.length === 0);
  t('(cap) a plain pin is out of scope', only({ 'react-dom': '19.2.3' }).capViolations?.length === 0);
  // Feature 117: an uncapped floor is no longer passed; findOverrideMismatches reports it as uncapped and
  // runScan fails it unless exempted.
  const uncapped = only({ 'form-data@<4.0.6': '>=4.0.6' });
  t('(117) an uncapped floor is reported uncapped (no cap violation)', uncapped.capViolations?.length === 0 && uncapped.uncapped?.length === 1);
  t('(117) an uncapped `>=X` plain pin is reported uncapped', only({ postcss: '>=8.5.18' }).uncapped?.length === 1);
  t('(117) exact, caret, tilde and capped plain pins are bounded', only({ a: '19.3.0', b: '^58.0.2', c: '~1.2.3', d: '>=8.5.18 <9' }).uncapped.length === 0);
  t('(117) an unreadable plain pin is refused', only({ a: '*' }).unparseable.length === 1);
  t('(117) Python: `>=X` is uncapped, `<` and `==` are bounded', !pythonBounded('>=13.0.0') && pythonBounded('>=13.0.0,<14') && pythonBounded('==4.2.4') && !pythonBounded('<=5'));
  const py = readPythonOverrides('[project]\nname="x"\n\n[tool.uv]\noverride-dependencies = ["pillow>=13.0.0", "filelock>=4.2.4"]\nconstraint-dependencies = ["anthropic<2"]\n');
  t('(117) Python override-dependencies are read; constraint-dependencies are not', py.length === 2 && py[0].key === 'pillow' && py[0].value === '>=13.0.0');
  const ex = applyExemptions([{ location: 'L', key: 'a' }, { location: 'L', key: 'b' }], [{ location: 'L', key: 'a' }, { location: 'L', key: 'gone' }]);
  t('(117) exemptions split uncapped into exempted / unexempted, and name a stale one', ex.exempted.length === 1 && ex.unexempted.length === 1 && ex.stale.length === 1 && ex.stale[0].key === 'gone');
  t('(cap) a `<=` cap is refused as unparseable', only({ 'undici@<6.27.0': '>=6.27.0 <=8.0.0' }).unparseable.length === 1);
  t('(cap) a `||` value is refused as unparseable', only({ 'undici@<6.27.0': '>=6.27.0 <7 || >=8.0.0' }).unparseable.length === 1);

  if (fails.length) {
    console.error('✗ check-override-consistency --selftest FAILED:\n  - ' + fails.join('\n  - '));
    process.exit(1);
  }
  console.log('✓ check-override-consistency --selftest passed (half-bump detection in both directions, plain-pin scoping, scoped names, unparseable halves, the major cap, uncapped overrides, Python overrides, exemptions)');
}

function main() {
  const args = process.argv.slice(2);
  let root = REPO_ROOT;
  const rest = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--dir') {
      root = args[++i];
      if (!root) {
        console.error('--dir requires a directory argument.');
        process.exit(2);
      }
    } else {
      rest.push(args[i]);
    }
  }
  const unknown = rest.filter((a) => a !== '--selftest');
  if (unknown.length) {
    console.error(`Unknown argument(s): ${unknown.join(', ')}. Usage: check-override-consistency.mjs [--selftest] [--dir <d>]`);
    process.exit(2);
  }
  if (rest.includes('--selftest')) selftest();
  else runScan(root);
}

// RUN ONLY WHEN INVOKED DIRECTLY. This body used to be top-level, which meant IMPORTING this file
// for its parsers ran the whole scan against the repo and could `process.exit` out of the importing
// process — taking an unrelated test runner or gate down with it, and reporting the exit as that
// caller's result. Nothing had noticed, because the file's own test invokes it as a SUBPROCESS and
// feature 058's override-lever.mjs is its first importer: the failure surfaced immediately there as
// "Unknown argument(s): --report" from a gate that had never heard of `--report`.
//
// Same guard as check-sast-findings.mjs. CLI behaviour is byte-for-byte unchanged — this file's own
// tests shell out exactly as before and must still pass, which is the proof that exporting parsers
// for reuse did not weaken the gate.
const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) main();
