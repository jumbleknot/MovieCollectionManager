// Feature 123 (T011) — guard: only PRODUCTION declares an expected flag environment (FR-005).
//
// Each part checks that its Unleash client token reads the environment named by
// UNLEASH_EXPECTED_ENVIRONMENT. Production must declare `production`, or the 2026-12-24 incident (a
// development-scoped token, every production flag change silently ignored) goes unreported again.
// Local development and CI use development tokens BY DESIGN, so nothing else may declare one: a
// declaration there would turn every local and CI start into an error line (US2).
//
// If this fails because the deployment layout changed, update the lists at the cause; do not
// delete the guard.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { parse } from 'yaml';

const ROOT = resolve(import.meta.dirname, '..', '..');
const DOCKER = join(ROOT, 'infrastructure-as-code', 'docker');
const PRODUCTION = ['bff', 'mc-service', 'agents'].map((p) => join(DOCKER, p, 'compose.prod.yaml'));
const VAR = 'UNLEASH_EXPECTED_ENVIRONMENT';

function walk(dir, keep) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : walk(path, keep);
    return keep(name) ? [path] : [];
  });
}

/** A service's environment as a map, from either compose form (map or `KEY=value` list). */
function environmentOf(service) {
  const env = service?.environment;
  if (!env) return {};
  if (Array.isArray(env)) {
    return Object.fromEntries(
      env.map((e) => [String(e).split('=')[0], String(e).split('=').slice(1).join('=')]),
    );
  }
  return env;
}

test('each production compose file declares production beside the flag token', () => {
  for (const file of PRODUCTION) {
    const services = parse(readFileSync(file, 'utf8')).services ?? {};
    const withToken = Object.entries(services).filter(
      ([, s]) => 'UNLEASH_API_TOKEN' in environmentOf(s),
    );
    assert.ok(withToken.length > 0, `${relative(ROOT, file)}: no service sets UNLEASH_API_TOKEN`);
    for (const [name, service] of withToken) {
      assert.equal(
        String(environmentOf(service)[VAR] ?? '').trim(),
        'production',
        `${relative(ROOT, file)} service ${name}: ${VAR} must be "production"`,
      );
    }
  }
});

test('no other compose file declares an expected flag environment', () => {
  const others = walk(DOCKER, (n) => /^compose.*\.ya?ml$/.test(n)).filter(
    (f) => !PRODUCTION.includes(f),
  );
  assert.ok(others.length > 0, 'found no non-production compose files: the walk is broken');
  const offenders = others
    .filter((f) => readFileSync(f, 'utf8').includes(VAR))
    .map((f) => relative(ROOT, f));
  assert.deepEqual(offenders, [], `only compose.prod.yaml may set ${VAR}`);
});

test('no CI workflow declares an expected flag environment', () => {
  const workflows = walk(join(ROOT, '.forgejo', 'workflows'), (n) => /\.ya?ml$/.test(n));
  assert.ok(workflows.length > 0, 'found no workflows: the walk is broken');
  const offenders = workflows
    .filter((f) => readFileSync(f, 'utf8').includes(VAR))
    .map((f) => relative(ROOT, f));
  assert.deepEqual(
    offenders,
    [],
    `CI uses development tokens by design; no workflow may set ${VAR}`,
  );
});
