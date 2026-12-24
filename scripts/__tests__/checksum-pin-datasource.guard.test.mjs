// Item #1337 — every checksum-paired installer pin is proposed from a source that lists only RELEASED
// versions, so Renovate never proposes a version whose checksum is not yet published.
//
// rustup tags a release before it publishes it (1.29.4: tagged 2026-12-15, no rustup-init.sha256), and
// crates.io can publish a cargo-audit version before the GitHub release that carries its binary. A bump
// to such a version fails refresh-pinned-sha256.mjs --write (renovate/artifacts) and the required sast
// check, and the pin shares the `ci tooling` group, so ONE unreleased version holds back the whole group.
//
// The pins come from refresh-pinned-sha256.mjs's PINS, so a new checksum-paired installer is covered the
// moment it gets a PINS entry (that script's --check already fails a pin without one).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PINS } from '../refresh-pinned-sha256.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const renovate = JSON.parse(readFileSync(resolve(ROOT, 'renovate.json'), 'utf8'));

/** Datasources that list a version only once it is released with its assets. */
export const RELEASES_ONLY = new Set(['github-releases', 'custom.rustup-dist']);

const toRegExp = (pattern) => {
  const m = /^\/(.*)\/([a-z]*)$/.exec(pattern);
  return m ? new RegExp(m[1], m[2]) : new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
};

/** The custom managers that move `pin.version` in `pin.file`. */
export function managersFor(config, pin) {
  return (config.customManagers ?? []).filter(
    (m) =>
      (m.managerFilePatterns ?? []).some((p) => toRegExp(p).test(pin.file)) &&
      (m.matchStrings ?? []).some((s) => s.includes(`${pin.version}=`)),
  );
}

/** Problems with a config: a pin with no manager, or one proposed from a source that lists unreleased versions. */
export function checksumPinProblems(config, pins) {
  const problems = [];
  for (const pin of pins) {
    const managers = managersFor(config, pin);
    if (managers.length === 0) problems.push(`${pin.name}: no customManager moves ${pin.version} in ${pin.file}`);
    for (const m of managers) {
      if (!RELEASES_ONLY.has(m.datasourceTemplate)) {
        problems.push(
          `${pin.name}: datasource ${m.datasourceTemplate} can list a version before its checksum is published — use one of ${[...RELEASES_ONLY].join(', ')}`,
        );
      }
    }
  }
  return problems;
}

test('every checksum-paired pin is proposed from a releases-only datasource', () => {
  assert.ok(PINS.length >= 7, `expected the seven pinned installers, got ${PINS.length}`);
  assert.deepEqual(checksumPinProblems(renovate, PINS), []);
});

test('the check refuses github-tags and crate, and a pin no manager moves', () => {
  const pin = PINS.find((p) => p.name === 'rustup-init');
  const withDatasource = (d) => ({
    customManagers: renovate.customManagers.map((m) => (managersFor(renovate, pin).includes(m) ? { ...m, datasourceTemplate: d } : m)),
  });
  assert.match(checksumPinProblems(withDatasource('github-tags'), [pin]).join('\n'), /github-tags can list/);
  assert.match(checksumPinProblems(withDatasource('crate'), [pin]).join('\n'), /crate can list/);
  assert.match(checksumPinProblems({ customManagers: [] }, [pin]).join('\n'), /no customManager moves RUSTUP_VERSION/);
});

test('rustup is read from the file rustup self-update reads, which names only a released version', () => {
  const ds = renovate.customDatasources?.['rustup-dist'];
  assert.equal(ds?.defaultRegistryUrlTemplate, 'https://static.rust-lang.org/rustup/release-stable.toml');
  assert.equal(ds?.format, 'toml');
  assert.deepEqual(ds?.transformTemplates, ['{"releases": [{"version": version}]}']);
});

test('rustup is not held for ever by the cooldown: its timestamp-less datasource runs timestamp-optional', () => {
  // release-stable.toml has no release date. Under the global 3-day minimumReleaseAge and the default
  // timestamp-required, every rustup release would be pending for ever and nothing would report it.
  const behaviours = (renovate.packageRules ?? [])
    .filter((r) => (r.matchDatasources ?? []).includes('custom.rustup-dist') && r.minimumReleaseAgeBehaviour)
    .map((r) => r.minimumReleaseAgeBehaviour);
  assert.equal(behaviours.at(-1), 'timestamp-optional');
});

test('cargo-audit versions come from rustsec/rustsec releases, tag cargo-audit/vX.Y.Z', () => {
  const pin = PINS.find((p) => p.name === 'cargo-audit');
  for (const m of managersFor(renovate, pin)) {
    assert.equal(m.packageNameTemplate, 'rustsec/rustsec');
    const re = new RegExp(m.extractVersionTemplate);
    assert.equal(re.exec('cargo-audit/v0.23.0')?.groups?.version, '0.23.0');
    assert.equal(re.exec('rustsec/v0.30.0'), null, 'a sibling crate release must not be read as cargo-audit');
  }
});
