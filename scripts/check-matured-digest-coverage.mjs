#!/usr/bin/env node
// Matured-digest coverage gate (feature 121, item #1313, FR-008).
//
// WHY. Since feature 121 a base image's digest is refreshed from the digest record, and only for a pin with a
// `# renovate-matured: <stamp>` line directly above it. The docker managers no longer refresh a digest under an
// unchanged tag. So a pin without a stamp is refreshed by NOTHING, and on this bot a missing update looks
// exactly like "nothing to update". This gate makes that a red build naming the line.
//
// RULES. Every image pinned by tag and digest in a Dockerfile or compose file
//   - has a stamp that is a real time, is read by renovate.json's digest-record manager, and agrees with every
//     other pin of the same tag and digest; or
//   - is listed in .forgejo/matured-digest-exclusions.json with a reason, and a later packageRule turns its
//     docker `digest` updates back on.
// And renovate.json still has the manager, the datasource and the rule that serve the record.
//
// It reads only the checkout: whether a stamp equals the RECORD's is what `digest-recorder.mjs restamp` checks.
//
// Usage: node scripts/check-matured-digest-coverage.mjs [--selftest]
// Exit: 0 covered / selftest passed · 1 a problem / selftest broken · 2 usage error.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dieOnArgvError, partitionArgs, wantsHelp } from './lib/argv-contract.mjs';
import { EXCLUSIONS_PATH, readExclusions, readPins } from './lib/digest-pins.mjs';
import { isMain } from './lib/is-main.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const USAGE = 'Usage: node scripts/check-matured-digest-coverage.mjs [--selftest]';
const FIX = 'run: node scripts/digest-recorder.mjs restamp --write';
const DATASOURCE = 'custom.digest-record';

const isTime = (stamp) => {
  const iso = stamp.replace(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/, '$1-$2-$3T$4:$5:$6Z');
  const t = new Date(iso);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 19) === iso.slice(0, 19);
};
const toRegExp = (pattern, flags) => new RegExp(pattern.startsWith('/') ? pattern.slice(1, pattern.lastIndexOf('/')) : pattern, flags);

/** Everything wrong with the repository at `root`, as printable lines. */
export function check(root) {
  const problems = [];
  const pins = readPins(root);
  const excluded = readExclusions(root);
  const renovate = JSON.parse(readFileSync(join(root, 'renovate.json'), 'utf8'));
  const rules = renovate.packageRules ?? [];

  const manager = (renovate.customManagers ?? []).find((m) => m.datasourceTemplate === DATASOURCE);
  if (!manager) problems.push(`renovate.json: customManagers has no ${DATASOURCE} entry, so no pin is refreshed`);
  // The datasource lives WHOLLY in renovate.yml's RENOVATE_CUSTOM_DATASOURCES (its URL names the forge and the
  // verified ref, which git cannot). Renovate merges customDatasources one level deep, so a digest-record entry
  // here REPLACES that one, URL and all, and every record lookup answers no-result (2026-12-21 to 12-26).
  if (renovate.customDatasources && Object.hasOwn(renovate.customDatasources, 'digest-record')) {
    problems.push("renovate.json: customDatasources must not define digest-record — it replaces renovate.yml's whole entry, URL included (Renovate merges one level deep), and every record lookup answers no-result");
  }
  const serving = rules.find((r) => r.matchDatasources?.includes(DATASOURCE));
  if (serving?.groupName !== 'digest pins' || serving?.minimumReleaseAge !== '3 days' || serving?.internalChecksFilter !== 'strict') {
    problems.push(`renovate.json: packageRules must route ${DATASOURCE} to "digest pins" with minimumReleaseAge "3 days" and internalChecksFilter "strict"`);
  }

  for (const [image, reason] of excluded) {
    if (typeof reason !== 'string' || !reason.trim()) problems.push(`${EXCLUSIONS_PATH}: ${image} has no reason`);
    if (!pins.some((p) => p.image === image)) {
      problems.push(`${EXCLUSIONS_PATH}: ${image} excludes no pin of this repository; remove it`);
      continue;
    }
    const name = image.replace(/:[^:/]*$/, '');
    const names = [name, name.replace(/^docker\.io\//, ''), name.replace(/^docker\.io\/library\//, '')];
    const off = rules.findLastIndex((r) => r.enabled === false && r.matchManagers?.includes('dockerfile') && r.matchUpdateTypes?.includes('digest'));
    const on = rules.findLastIndex((r) => r.enabled === true && r.matchUpdateTypes?.includes('digest') && r.matchPackageNames?.some((n) => names.includes(n)));
    if (on <= off) problems.push(`${EXCLUSIONS_PATH}: ${image} would never be refreshed: add a later renovate.json packageRule that enables its docker \`digest\` updates`);
  }

  const stamps = new Map();
  const extracted = new Map();
  for (const pin of pins) {
    if (excluded.has(pin.image)) continue;
    const at = `${pin.path}:${pin.line} ${pin.image}`;
    if (!pin.stamp) {
      problems.push(`${at} has no \`# renovate-matured: <14 digits>\` line directly above it, so nothing refreshes it — ${FIX}`);
      continue;
    }
    if (!isTime(pin.stamp)) problems.push(`${at}: stamp ${pin.stamp} is not a time — ${FIX}`);
    const key = `${pin.image}@${pin.digest}`;
    const first = stamps.get(key) ?? stamps.set(key, { stamp: pin.stamp, at }).get(key);
    if (first.stamp !== pin.stamp) problems.push(`${at} and ${first.at} pin one digest with different stamps — ${FIX}`);
    if (!manager) continue;
    if (!extracted.has(pin.path)) {
      const text = readFileSync(join(root, pin.path), 'utf8');
      const reads = manager.managerFilePatterns.some((p) => toRegExp(p).test(pin.path));
      const hits = reads ? manager.matchStrings.flatMap((m) => [...text.matchAll(new RegExp(m, 'g'))]) : [];
      extracted.set(pin.path, new Set(hits.map((h) => text.slice(0, h.index + h[0].length).split('\n').length)));
    }
    if (!extracted.get(pin.path).has(pin.line)) problems.push(`${at}: renovate.json's digest-record manager would not read this pin`);
  }
  return { problems, pins: pins.length, excluded: excluded.size };
}

/** Prove the gate still detects what it exists for, against planted files and this repository's renovate.json. */
function selftest() {
  const digest = `sha256:${'a'.repeat(64)}`;
  const expect = (label, dockerfile, bad) => {
    const root = mkdtempSync(join(tmpdir(), 'matured-selftest-'));
    try {
      mkdirSync(join(root, '.forgejo'));
      writeFileSync(join(root, EXCLUSIONS_PATH), '{"exclusions":[]}');
      writeFileSync(join(root, 'renovate.json'), readFileSync(join(REPO_ROOT, 'renovate.json')));
      writeFileSync(join(root, 'Dockerfile'), dockerfile);
      const ok = check(root).problems.length > 0 === bad;
      console.log(`${ok ? '✓' : '✗'} ${label}`);
      return ok;
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };
  return [
    expect('a stamped pin passes', `# renovate-matured: 20261219173903\nFROM node:26@${digest}\n`, false),
    expect('an unstamped pin is caught', `FROM node:26@${digest}\n`, true),
    expect('a stamp separated from its pin is caught', `# renovate-matured: 20261219173903\n\nFROM node:26@${digest}\n`, true),
  ].every(Boolean);
}

function main(argv) {
  if (wantsHelp(argv)) {
    console.log(USAGE);
    return 0;
  }
  let flags;
  try {
    ({ flags } = partitionArgs(argv, { accepted: ['--selftest'], usage: USAGE }));
  } catch (err) {
    dieOnArgvError(err, { hard: false });
    return 2;
  }
  if (flags.has('--selftest')) return selftest() ? 0 : 1;
  const { problems, pins, excluded } = check(REPO_ROOT);
  for (const p of problems) console.error(`✗ ${p}`);
  if (problems.length) return 1;
  console.log(`✓ matured-digest coverage: ${pins} pins, every one served from the digest record${excluded ? ` or excluded (${excluded} image(s))` : ''}`);
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
