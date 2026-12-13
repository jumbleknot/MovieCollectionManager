// Feature 117 (T042): the written automerge policy (research R10, data-model "Auto-merge policy",
// contracts/dependency-automerge-policy.schema.json). The policy decides what merges without a person, so the guard
// holds its shape, its order, and above all that it can never merge a change to the code that judges it (FR-032).
// Feature 118 (T003, T007, T032): version 2 names each account once (`accounts`) and the dashboard item
// (`dashboardItem`); the bot is never the repository owner and never doubles as another account.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv/dist/2020.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const POLICY_PATH = '.forgejo/dependency-automerge-policy.json';
const CONTRACT_SCHEMA = 'specs/118-dependency-bot-identity/contracts/dependency-automerge-policy.schema.json';
const RUNTIME_SCHEMA = 'scripts/schemas/dependency-automerge-policy.schema.json';
const read = (p) => readFileSync(resolve(ROOT, p), 'utf8');

const policy = JSON.parse(read(POLICY_PATH));
const lib = await import('../lib/automerge-policy.mjs');
const { parseOrigin, readOrigin } = await import('../lib/forge-credential.mjs');

test('the policy validates against the contract schema, and the runtime copy is the contract unchanged', () => {
  assert.equal(read(RUNTIME_SCHEMA), read(CONTRACT_SCHEMA), `${RUNTIME_SCHEMA} must be a byte copy of the contract`);
  const validate = new Ajv({ allErrors: true, strict: false }).compile(JSON.parse(read(CONTRACT_SCHEMA)));
  assert.ok(validate(policy), JSON.stringify(validate.errors, null, 2));
});

test('the controller\'s built-in validator agrees with ajv, on the policy and on broken copies of it', () => {
  const ajv = new Ajv({ allErrors: true, strict: false }).compile(JSON.parse(read(CONTRACT_SCHEMA)));
  const schema = JSON.parse(read(RUNTIME_SCHEMA));
  const broken = [
    { ...policy, majors: 'allow' },
    { ...policy, version: 1 },
    { ...policy, ledgerItem: 0 },
    { ...policy, ledgerItem: '1253' },
    { ...policy, extra: true },
    // Feature 118: `author` gave way to `accounts`; a version-1 shape is refused, and so is any missing account.
    { ...Object.fromEntries(Object.entries(policy).filter(([k]) => k !== 'accounts')), author: 'jumbleknot' },
    { ...policy, author: 'jumbleknot' },
    ...['dependencyBot', 'automerge', 'ciDigest'].map((k) => ({ ...policy, accounts: Object.fromEntries(Object.entries(policy.accounts ?? {}).filter(([a]) => a !== k)) })),
    { ...policy, accounts: { ...policy.accounts, dependencyBot: '-bad login' } },
    { ...policy, accounts: { ...policy.accounts, extra: 'x' } },
    { ...policy, dashboardItem: 0 },
    Object.fromEntries(Object.entries(policy).filter(([k]) => k !== 'dashboardItem')),
    { ...policy, eligible: [] },
    { ...policy, eligible: [{ id: 'x', updateTypes: ['patch'] }] },
    { ...policy, eligible: [{ id: 'x', branch: 'renovate/a', branchPattern: 'renovate/*', updateTypes: ['patch'] }] },
    { ...policy, eligible: [{ id: 'x', branch: 'renovate/a', updateTypes: ['major'] }] },
    { ...policy, eligible: [{ id: 'X', branch: 'renovate/a', updateTypes: ['patch'] }] },
    { ...policy, eligible: [{ id: 'x', branch: 'feature/a', updateTypes: ['patch'] }] },
    { ...policy, order: ['a', 'a'] },
    Object.fromEntries(Object.entries(policy).filter(([k]) => k !== 'neverAutomerge')),
  ];
  assert.deepEqual(lib.validatePolicy(policy, schema), []);
  for (const b of broken) {
    assert.equal(ajv(b), false, `ajv accepted a broken policy: ${JSON.stringify(b).slice(0, 120)}`);
    assert.notDeepEqual(lib.validatePolicy(b, schema), [], `the built-in validator accepted what ajv refused: ${JSON.stringify(b).slice(0, 160)}`);
  }
});

test('every order id is an eligible id, and lock file maintenance is last', () => {
  const ids = policy.eligible.map((e) => e.id);
  assert.deepEqual([...policy.order].sort(), [...ids].sort(), 'order and eligible name the same ids');
  const lfm = policy.eligible.filter((e) => e.updateTypes.includes('lockFileMaintenance')).map((e) => e.id);
  assert.equal(lfm.length, 1, 'one lock-file-maintenance entry');
  assert.equal(policy.order.at(-1), lfm[0], 'lock file maintenance merges last (FR-014)');
  assert.equal(policy.order[0], 'security', 'security fixes merge first (R10)');
});

test('no eligible entry admits a major, and majors is "never"', () => {
  assert.equal(policy.majors, 'never');
  for (const e of policy.eligible) assert.ok(!e.updateTypes.includes('major'), e.id);
});

test('neverPackages names the images whose minor migrates a prod database: Langfuse (ADR-0002), Keycloak, Unleash', () => {
  assert.ok(Array.isArray(policy.neverPackages), 'the policy has no neverPackages list');
  for (const name of ['langfuse/langfuse', 'langfuse/langfuse-worker', 'quay.io/keycloak/keycloak', 'unleashorg/unleash-server']) assert.ok(policy.neverPackages.includes(name), `${name} missing from neverPackages`);
});

test('version 2: ledgerItem and dashboardItem are positive integers; every account is a login', () => {
  assert.equal(policy.version, 2, 'policy version must be 2');
  assert.ok(Number.isInteger(policy.ledgerItem) && policy.ledgerItem > 0);
  assert.ok(Number.isInteger(policy.dashboardItem) && policy.dashboardItem > 0, 'dashboardItem must be a positive integer');
  assert.equal('author' in policy, false, 'unexpected property author: accounts replaced it (feature 118)');
  assert.ok(policy.accounts, 'missing accounts');
  for (const k of ['dependencyBot', 'automerge', 'ciDigest']) assert.match(policy.accounts[k] ?? '', /^[A-Za-z0-9][A-Za-z0-9_.-]*$/, `accounts.${k} is a login`);
});

/** Every repository file the controller loads, following relative imports from scripts/dependency-automerge.mjs. */
function importClosure(entry) {
  const seen = new Set();
  const walk = (rel) => {
    if (seen.has(rel)) return;
    seen.add(rel);
    const abs = resolve(ROOT, rel);
    for (const m of read(rel).matchAll(/(?:from|import\()\s*'(\.[^']+)'/g)) {
      walk(relative(ROOT, resolve(dirname(abs), m[1])).split('\\').join('/'));
    }
  };
  walk(entry);
  return [...seen];
}

test('neverAutomerge covers the policy, renovate.json, the controller workflow, and every file the controller loads', () => {
  const covered = (p) => policy.neverAutomerge.some((g) => lib.globMatch(g, p));
  const must = [
    POLICY_PATH,
    'renovate.json',
    '.forgejo/workflows/dependency-automerge.yml',
    RUNTIME_SCHEMA,
    ...(existsSync(resolve(ROOT, 'scripts/dependency-automerge.mjs')) ? importClosure('scripts/dependency-automerge.mjs') : ['scripts/dependency-automerge.mjs']),
  ];
  assert.ok(must.some((p) => p.startsWith('scripts/lib/')), 'the closure reaches scripts/lib/');
  assert.deepEqual(must.filter((p) => !covered(p)), [], 'a PR changing any of these must never merge itself');
});

test('a never-automerge path wins over an allowed path, and the glob matcher reads ** and * as documented', () => {
  assert.ok(lib.globMatch('**/package.json', 'package.json'));
  assert.ok(lib.globMatch('**/package.json', 'frontend/mcm-app/package.json'));
  assert.ok(!lib.globMatch('scripts/ci-install-*.sh', 'scripts/sub/ci-install-x.sh'));
  assert.ok(lib.globMatch('.forgejo/workflows/*.yml', '.forgejo/workflows/app-ci.yml'));
  assert.ok(policy.allowedPaths.some((g) => lib.globMatch(g, '.forgejo/workflows/dependency-automerge.yml')), 'the workflow dir is allowed for action bumps');
  assert.ok(policy.neverAutomerge.some((g) => lib.globMatch(g, '.forgejo/workflows/dependency-automerge.yml')), '... but the controller workflow never is');
});

test('no literal dashboard item remains: the scripts read dashboardItem from the policy (feature 118, FR-026)', () => {
  for (const file of ['scripts/dependency-batch.mjs', 'scripts/renovate-health.mjs']) {
    assert.doesNotMatch(read(file), /=\s*29\b/, `literal dashboard item in ${file}: read policy.dashboardItem instead`);
  }
});

/** The repository owner from `origin`, or jumbleknot when there is no origin to read (a bare CI checkout). */
function repositoryOwner() {
  try {
    return parseOrigin(readOrigin()).owner;
  } catch {
    return 'jumbleknot';
  }
}

test('the live accounts are distinct, and the dependency bot is not the repository owner (feature 118, FR-010, FR-022)', () => {
  const { dependencyBot, automerge, ciDigest } = policy.accounts;
  assert.notEqual(dependencyBot, automerge, 'distinct: dependencyBot must not be the automerge account');
  assert.notEqual(dependencyBot, ciDigest, 'distinct: dependencyBot must not be the CI digest account');
  assert.notEqual(dependencyBot, repositoryOwner(), 'dependencyBot must not be the repository owner');
});
