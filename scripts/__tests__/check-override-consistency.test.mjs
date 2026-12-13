// Guards scripts/check-override-consistency.mjs.
//
// Every entry in pnpm-workspace.yaml's `overrides:` map is a security control stored as a RANGE
// KEYED ON A RANGE: the key names the vulnerable span being excluded, the value names the patched
// floor being forced. Move one half without the other and the result still LOOKS remediated — the
// override no longer excludes the version its own key names.
//
// That is not hypothetical. PR #141 half-bumped the nx pair (package.json raised, nx.json left
// behind); the stale half won at runtime and the security update the PR existed for would not have
// taken effect. And it is now a standing risk here rather than a latent one: Renovate's built-in npm
// manager reads `fast-uri@<3.1.4` as an opaque DEPNAME and `>=3.1.4 <4` as the version, so every
// floor raise it proposes rewrites the value and leaves the key stale, by construction (measured on
// run 1704, 2026-08-13 — 12 deps extracted from this file, five with pending updates).
//
// The riskiest way to get this guard wrong is the opposite direction: three legitimate PLAIN PINS
// have no key half at all, and flagging them would be a gate that fails on correct input. Case (d)
// pins that.
//
// Every case runs against a throwaway directory through the `--dir` seam. Nothing here reads or
// writes the real pnpm-workspace.yaml.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const GATE = resolve(HERE, '..', 'check-override-consistency.mjs');

/**
 * Write a throwaway pnpm-workspace.yaml holding `overrides` and run the gate against it. `files` adds
 * other repo-relative files to the fixture (feature 117: the other override locations, the exemptions).
 */
function runAgainst(overridesYaml, files = {}) {
  const root = mkdtempSync(join(tmpdir(), 'overrides-'));
  writeFileSync(join(root, 'pnpm-workspace.yaml'), `packages:\n  - 'frontend/*'\n\noverrides:\n${overridesYaml}\n`);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  const res = spawnSync(process.execPath, [GATE, '--dir', root], { encoding: 'utf8' });
  return { status: res.status, out: `${res.stdout}${res.stderr}` };
}

test('(a) value raised, vulnerable-range key left stale — the half-bump', () => {
  const { status, out } = runAgainst("  fast-uri@<3.1.4: '>=3.1.5 <4'");
  assert.equal(status, 1, `expected a mismatch to fail the gate\n${out}`);
  assert.match(out, /fast-uri/, 'the failure must name the offending entry');
  assert.match(out, /3\.1\.4/, 'the failure must show the stale key bound');
  assert.match(out, /3\.1\.5/, 'the failure must show the raised value bound');
});

test('(b) key raised, patched-floor value left stale — the mismatch is symmetric', () => {
  const { status, out } = runAgainst("  fast-uri@<3.1.5: '>=3.1.4 <4'");
  assert.equal(status, 1, `a mismatch in the other direction must fail too\n${out}`);
  assert.match(out, /fast-uri/);
});

test('(c) both halves agreeing passes', () => {
  const { status, out } = runAgainst("  fast-uri@<3.1.4: '>=3.1.4 <4'");
  assert.equal(status, 0, `an agreeing pair must pass\n${out}`);
});

test('(c2) a compound vulnerable range compares only its exclusive upper bound', () => {
  const { status, out } = runAgainst("  js-yaml@>=3.0.0 <3.15.1: '>=3.15.1 <4'");
  assert.equal(status, 0, `only the '<' bound of a compound key is in scope\n${out}`);
});

test('(d) the three legitimate plain pins are out of scope, not violations', () => {
  // A guard that fails on correct input is worse than no guard. These have no key half at all.
  // Feature 117: a plain pin must still be BOUNDED (exact, caret, tilde or `>=A <B`), so postcss carries its cap.
  const { status, out } = runAgainst(
    ["  react-dom: 19.2.3", "  postcss: '>=8.5.18 <9'", "  '@expo/dom-webview': ^56.0.5"].join('\n'),
  );
  assert.equal(status, 0, `plain pins carry no vulnerable-range key and must pass\n${out}`);
});

test('(e) a scoped package name is split on the LAST @, not the first', () => {
  const agreeing = runAgainst("  '@scope/name@<1.2.3': '>=1.2.3 <2'");
  assert.equal(agreeing.status, 0, `a scoped keyed floor must parse and agree\n${agreeing.out}`);

  const mismatched = runAgainst("  '@scope/name@<1.2.3': '>=1.2.4 <2'");
  assert.equal(mismatched.status, 1, `a scoped keyed floor must still be checked\n${mismatched.out}`);
  assert.match(mismatched.out, /@scope\/name/, 'the scoped name must survive the split intact');
});

test('(f) a keyed floor whose value has no >= bound exits 2 rather than being silently skipped', () => {
  // Silently skipping the entry it cannot read is exactly how a gate comes to protect nothing.
  const { status, out } = runAgainst("  fast-uri@<3.1.4: '^3.1.4'");
  assert.equal(status, 2, `an unparseable value must be refused out loud\n${out}`);
  assert.match(out, /fast-uri/);
});

test('(g) --selftest proves detection independently of the real map', () => {
  const res = spawnSync(process.execPath, [GATE, '--selftest'], { encoding: 'utf8' });
  assert.equal(res.status, 0, `${res.stdout}${res.stderr}`);
});

test('(h) an unknown argument is a usage error, not a silent full scan', () => {
  const res = spawnSync(process.execPath, [GATE, '--nope'], { encoding: 'utf8' });
  assert.equal(res.status, 2, `${res.stdout}${res.stderr}`);
});

test('(i) the REAL override map is consistent today — the guard is green on arrival', () => {
  const res = spawnSync(process.execPath, [GATE], { encoding: 'utf8' });
  assert.equal(res.status, 0, `the live pnpm-workspace.yaml must pass\n${res.stdout}${res.stderr}`);
});

// ── Feature 081 US5a (T033) — the CAP rule ─────────────────────────────────────────────────────────
//
// The rule above checks the FLOOR half. Renovate attacks the other half: its npm manager reads a keyed
// override's value as a plain version range and "widens" its upper bound to admit the newest major, so
// `undici@<6.27.0: '>=6.27.0 <7'` arrives as `'>=6.27.0 <9'`. The floor is untouched, so the floor rule
// above stays green — and the override now hands any dependent that resolved into the vulnerable span
// a DIFFERENT MAJOR than it declared (research R2; fc3c47ae measured js-yaml 5 sneaking in this way).
// Measured 2026-10-18 on the Dependency Dashboard (item #29): six such proposals were pending, all six
// in the table below.
//
// THE RULE: a keyed floor's value cap (its exclusive `<` bound) may not exceed the key's major + 1.
// A cap tighter than the major is fine; a value with NO cap is reported by name and out of this rule's
// scope (four exist on `main` and pre-date it; capping them would churn the lockfile); a cap written in
// a form the gate cannot read (`<=`, `||`) is refused with exit 2, never skipped.

const LIVE_WIDENINGS = [
  // [key, the value on main, the value Renovate proposed on 2026-10-18]
  ['undici@<6.27.0', '>=6.27.0 <7', '>=6.27.0 <9'],
  ['undici@>=7.0.0 <7.29.1', '>=7.29.1 <8', '>=7.29.1 <9'],
  ['js-yaml@>=3.0.0 <3.15.1', '>=3.15.1 <4', '>=3.15.1 <6'],
  ['js-yaml@>=4.0.0 <4.3.1', '>=4.3.1 <5', '>=4.3.1 <6'],
  ['fast-uri@<3.1.5', '>=3.1.5 <4', '>=3.1.5 <5'],
  ['nanoid@>=3.0.0 <3.3.18', '>=3.3.18 <4', '>=3.3.18 <7'],
];

for (const [key, current, widened] of LIVE_WIDENINGS) {
  test(`(cap) the Renovate widening ${key}: '${widened}' FAILS the gate`, () => {
    const { status, out } = runAgainst(`  '${key}': '${widened}'`);
    assert.equal(status, 1, `a cap past the key's major must fail the gate\n${out}`);
    assert.match(out, /cap/i, 'the failure must say it is the CAP rule that fired');
    assert.ok(out.includes(key), `the failure must name the offending entry ${key}\n${out}`);
  });

  test(`(cap) the value on main, ${key}: '${current}', passes`, () => {
    const { status, out } = runAgainst(`  '${key}': '${current}'`);
    assert.equal(status, 0, `the major-bounded value must pass\n${out}`);
  });
}

test('(cap) a genuine FLOOR RAISE inside the major is still accepted — the security stream stays open', () => {
  const { status, out } = runAgainst("  undici@<6.28.0: '>=6.28.0 <7'");
  assert.equal(status, 0, `a floor raise with both halves moved and the cap kept must pass\n${out}`);
});

test('(cap) a cap tighter than the major passes', () => {
  const { status, out } = runAgainst("  undici@<6.27.0: '>=6.27.0 <6.30.0'");
  assert.equal(status, 0, `a cap below the next major admits no other major\n${out}`);
});

test('(cap) a plain pin is out of the cap rule\'s scope too', () => {
  const { status, out } = runAgainst(["  react-dom: 19.2.3", "  postcss: '>=8.5.18 <9'"].join('\n'));
  assert.equal(status, 0, `plain pins have no key major to cap against\n${out}`);
});

// Feature 117 (US2, research R4) moved this case: an uncapped floor used to be NAMED and passed, and the
// catch-up's breaking major (hono 5, PR #1222) came through exactly such an override. It now fails.
test('(cap) an UNCAPPED keyed floor FAILS and is named (feature 117)', () => {
  const { status, out } = runAgainst("  form-data@<4.0.6: '>=4.0.6'");
  assert.equal(status, 1, `expected exit 1 for uncapped floor form-data@<4.0.6\n${out}`);
  assert.match(out, /uncapped/i, 'the failure must say the override is uncapped');
  assert.ok(out.includes('form-data@<4.0.6'), `the failure must NAME the uncapped floor\n${out}`);
});

for (const value of ['>=6.27.0 <=8.0.0', '>=6.27.0 <7 || >=8.0.0']) {
  test(`(cap) a value cap the gate cannot read ('${value}') exits 2, never skipped`, () => {
    const { status, out } = runAgainst(`  undici@<6.27.0: '${value}'`);
    assert.equal(status, 2, `an unreadable cap must be refused out loud\n${out}`);
    assert.match(out, /undici/);
  });
}

// ── Feature 117 US2 (T013, research R4) — every override is bounded, or exempted with a reason ──────
//
// "Bounded" (data-model.md, Override): an exact version, a caret or tilde range (neither admits another
// major), or a range with an exclusive upper bound `<B`. An uncapped override fails unless
// security/override-cap-exemptions.yaml names it with a reason, a reviewed date and an owner. The gate
// reads every override location: both pnpm workspaces and each agent's [tool.uv] override-dependencies.

const EXEMPTIONS = 'security/override-cap-exemptions.yaml';
const exemption = ({ location = 'pnpm-workspace.yaml', key, reason = 'cannot cap: the fix only exists on the next major', reviewed = '2026-12-13', owner = 'owner' }) =>
  [`  - location: ${location}`, `    key: '${key}'`, reason === null ? null : `    reason: '${reason}'`, reviewed === null ? null : `    reviewed: '${reviewed}'`, owner === null ? null : `    owner: ${owner}`]
    .filter((l) => l !== null)
    .join('\n');
const exemptionsFile = (...entries) => `exemptions:\n${entries.map(exemption).join('\n')}\n`;

test('(117) an uncapped floor listed in the exemptions file passes', () => {
  const { status, out } = runAgainst("  form-data@<4.0.6: '>=4.0.6'", { [EXEMPTIONS]: exemptionsFile({ key: 'form-data@<4.0.6' }) });
  assert.equal(status, 0, `an exempted uncapped floor must pass\n${out}`);
  assert.match(out, /exempt/i, 'the pass line must say an exemption was applied');
});

for (const missing of ['reason', 'reviewed', 'owner']) {
  test(`(117) an exemption missing "${missing}" fails`, () => {
    const { status, out } = runAgainst("  form-data@<4.0.6: '>=4.0.6'", {
      [EXEMPTIONS]: exemptionsFile({ key: 'form-data@<4.0.6', [missing]: null }),
    });
    assert.equal(status, 1, `an incomplete exemption must fail the gate\n${out}`);
    assert.ok(out.includes(missing), `the failure must name the missing field ${missing}\n${out}`);
  });
}

test('(117) an exemption with a reviewed value that is not an ISO date fails', () => {
  const { status, out } = runAgainst("  form-data@<4.0.6: '>=4.0.6'", {
    [EXEMPTIONS]: exemptionsFile({ key: 'form-data@<4.0.6', reviewed: 'last week' }),
  });
  assert.equal(status, 1, `${out}`);
  assert.match(out, /reviewed/);
});

test('(117) an exemption matching no override fails as stale', () => {
  const { status, out } = runAgainst("  fast-uri@<3.1.5: '>=3.1.5 <4'", { [EXEMPTIONS]: exemptionsFile({ key: 'form-data@<4.0.6' }) });
  assert.equal(status, 1, `a stale exemption must fail the gate\n${out}`);
  assert.match(out, /stale/i);
  assert.ok(out.includes('form-data@<4.0.6'), out);
});

test('(117) an exemption for an override that is now bounded fails as stale', () => {
  const { status, out } = runAgainst("  form-data@<4.0.6: '>=4.0.6 <5'", { [EXEMPTIONS]: exemptionsFile({ key: 'form-data@<4.0.6' }) });
  assert.equal(status, 1, `an exemption nothing needs must fail as stale\n${out}`);
  assert.match(out, /stale/i);
});

test('(117) an uncapped `>=X` PLAIN pin fails, while an exact pin passes', () => {
  const uncapped = runAgainst("  postcss: '>=8.5.18'");
  assert.equal(uncapped.status, 1, `an uncapped plain pin must fail\n${uncapped.out}`);
  assert.ok(uncapped.out.includes('postcss'), uncapped.out);
  assert.match(uncapped.out, /uncapped/i);

  const exact = runAgainst('  react-dom: 19.3.0');
  assert.equal(exact.status, 0, `an exact pin is bounded\n${exact.out}`);
});

test('(117) tools/openwiki-generator/pnpm-workspace.yaml overrides are read', () => {
  const nested = 'tools/openwiki-generator/pnpm-workspace.yaml';
  const bad = runAgainst("  fast-uri@<3.1.5: '>=3.1.5 <4'", { [nested]: "overrides:\n  cross-spawn@<7.1.0: '>=7.1.0'\n" });
  assert.equal(bad.status, 1, `an uncapped floor in the generator workspace must fail\n${bad.out}`);
  assert.ok(bad.out.includes('cross-spawn@<7.1.0'), bad.out);
  assert.ok(bad.out.includes(nested), `the failure must name the location ${nested}\n${bad.out}`);

  const mismatch = runAgainst("  fast-uri@<3.1.5: '>=3.1.5 <4'", { [nested]: "overrides:\n  cross-spawn@<7.1.0: '>=7.1.1 <8'\n" });
  assert.equal(mismatch.status, 1, `the floor rule applies there too\n${mismatch.out}`);

  const good = runAgainst("  fast-uri@<3.1.5: '>=3.1.5 <4'", { [nested]: "overrides:\n  cross-spawn@<7.1.0: '>=7.1.0 <8'\n" });
  assert.equal(good.status, 0, good.out);
});

test('(117) agents/*/pyproject.toml override-dependencies without `<` fail; constraint-dependencies are ignored', () => {
  const pyproject = (overrides) =>
    `[project]\nname = "agent"\n\n[tool.uv]\noverride-dependencies = [${overrides.map((o) => `"${o}"`).join(', ')}]\nconstraint-dependencies = ["anthropic>=1"]\n`;
  const loc = 'agents/movie-assistant/pyproject.toml';

  const bad = runAgainst("  fast-uri@<3.1.5: '>=3.1.5 <4'", { [loc]: pyproject(['pillow>=13.0.0', 'filelock>=4.2.4,<5']) });
  assert.equal(bad.status, 1, `an uncapped Python override must fail\n${bad.out}`);
  assert.ok(bad.out.includes('pillow'), bad.out);
  assert.ok(!/filelock/.test(bad.out.split('\n').filter((l) => /✗|uncapped/i.test(l)).join('\n')), `a capped Python override must not be flagged\n${bad.out}`);
  assert.ok(!bad.out.includes('anthropic'), `constraint-dependencies are not overrides\n${bad.out}`);

  const good = runAgainst("  fast-uri@<3.1.5: '>=3.1.5 <4'", { [loc]: pyproject(['pillow>=13.0.0,<14', 'filelock==4.2.4']) });
  assert.equal(good.status, 0, `capped and exact Python overrides pass\n${good.out}`);

  const exempt = runAgainst("  fast-uri@<3.1.5: '>=3.1.5 <4'", {
    [loc]: pyproject(['pillow>=13.0.0']),
    [EXEMPTIONS]: exemptionsFile({ location: loc, key: 'pillow' }),
  });
  assert.equal(exempt.status, 0, `an exempted Python override passes\n${exempt.out}`);
});
