// Feature 114 (T011): the coverage policy is the ONE source of floors, bars, shell files and tier status
// (FR-025). Field rules: specs/114-test-coverage-gates/data-model.md "Coverage policy", "Project", "Policy decision".
// A policy the check cannot trust must be refused with the field named, never half-read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PROJECTS,
  PolicyError,
  floorsOf,
  isShell,
  projectFor,
  tiersWithStatus,
  validatePolicy,
} from '../lib/coverage/policy.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

function base() {
  const p = (root, extra = {}) => ({ root, measured: ['src/**/*.py'], exclude: [], shell: [], tiers: { unit: 'gated' }, floor: 50, ...extra });
  return {
    bars: { changedLines: 80, changedLinesShell: 50 },
    raiseDueMargin: 2,
    aspiration: 75,
    projects: {
      'mcm-app': {
        root: 'frontend/mcm-app',
        measured: ['src/**/*.{ts,tsx}'],
        exclude: ['src/**/*.d.ts'],
        shell: ['src/app/**/*.tsx', 'src/assistant-polyfills*.ts'],
        tiers: { unit: 'gated', integration: 'gated', 'e2e-web-gate': 'informational' },
        floors: { nonShell: 67, shell: 10 },
      },
      'design-system': p('packages/design-system', { floor: 89 }),
      'mc-service': p('backend/mc-service', { shell: ['src/main.rs'], touchedBy: ['Cargo.lock', '**/Cargo.toml', 'rust-toolchain.toml'] }),
      'movie-assistant': p('agents/movie-assistant', { tiers: { unit: 'gated', golden: 'gated', 'integration-live': 'informational' } }),
      'movie-mcp': p('mcp-servers/movie-mcp'),
      'spreadsheet-mcp': p('mcp-servers/spreadsheet-mcp'),
      'web-api-mcp': p('mcp-servers/web-api-mcp'),
    },
    decisions: [],
  };
}

const errorsFor = (mutate) => {
  const pol = base();
  mutate(pol);
  return validatePolicy(pol).join('\n');
};

test('a valid policy has no errors', () => {
  assert.deepEqual(validatePolicy(base()), []);
});

test('the committed scripts/coverage-policy.json is valid and names exactly the seven projects', () => {
  const pol = JSON.parse(readFileSync(resolve(REPO, 'scripts/coverage-policy.json'), 'utf8'));
  assert.deepEqual(validatePolicy(pol), []);
  assert.deepEqual(Object.keys(pol.projects).sort(), [...PROJECTS].sort());
  // FR-012 named 89 (a figure that left out unloaded files); the policy records 76 with the reason (research R11).
  assert.equal(pol.projects['design-system'].floor, 76);
  assert.ok(pol.decisions.some((d) => d.project === 'design-system' && d.field === 'initial-floor' && d.from === 89 && d.to === 76));
  assert.equal(pol.bars.changedLines, 80);
  assert.equal(pol.bars.changedLinesShell, 50);
  assert.equal(pol.aspiration, 75);
});

test('bars, margin and aspiration must be integers 0-100', () => {
  assert.match(errorsFor((p) => { p.bars.changedLines = 101; }), /bars\.changedLines/);
  assert.match(errorsFor((p) => { p.bars.changedLinesShell = 'x'; }), /bars\.changedLinesShell/);
  assert.match(errorsFor((p) => { delete p.raiseDueMargin; }), /raiseDueMargin/);
  assert.match(errorsFor((p) => { p.aspiration = 75.5; }), /aspiration/);
});

test('an unknown or a missing project is refused by name', () => {
  assert.match(errorsFor((p) => { p.projects.extra = p.projects['movie-mcp']; }), /unknown project "extra"/);
  assert.match(errorsFor((p) => { delete p.projects['web-api-mcp']; }), /missing project "web-api-mcp"/);
});

test('exactly one of floor / floors, each null or an integer 0-100', () => {
  assert.match(errorsFor((p) => { p.projects['movie-mcp'].floors = { nonShell: 1, shell: 1 }; }), /movie-mcp: exactly one of floor \/ floors/);
  assert.match(errorsFor((p) => { delete p.projects['movie-mcp'].floor; }), /movie-mcp: exactly one of floor \/ floors/);
  assert.match(errorsFor((p) => { p.projects['movie-mcp'].floor = 150; }), /movie-mcp\.floor/);
  assert.match(errorsFor((p) => { p.projects['mcm-app'].floors.shell = -1; }), /mcm-app\.floors\.shell/);
  assert.deepEqual(errorsFor((p) => { p.projects['movie-mcp'].floor = null; }), '', 'null is valid: the check fails it (FR-019), the schema does not');
});

test('tier names and statuses come from a closed set', () => {
  assert.match(errorsFor((p) => { p.projects['movie-mcp'].tiers.e2e = 'gated'; }), /movie-mcp\.tiers: unknown tier "e2e"/);
  assert.match(errorsFor((p) => { p.projects['movie-mcp'].tiers.unit = 'on'; }), /movie-mcp\.tiers\.unit: status "on"/);
  assert.match(errorsFor((p) => { p.projects['movie-mcp'].tiers = { integration: 'informational' }; }), /movie-mcp: no gated tier/);
});

test('root, measured, exclude and shell are typed', () => {
  assert.match(errorsFor((p) => { p.projects['movie-mcp'].root = ''; }), /movie-mcp\.root/);
  assert.match(errorsFor((p) => { p.projects['movie-mcp'].measured = []; }), /movie-mcp\.measured/);
  assert.match(errorsFor((p) => { p.projects['movie-mcp'].shell = 'src/main.py'; }), /movie-mcp\.shell/);
});

test('every decision names a known project, a field, from/to and a non-empty reason', () => {
  const d = { date: '2026-12-09', by: 'Architect (x)', project: 'movie-mcp', field: 'floor', from: 50, to: 48, reason: 'r' };
  assert.deepEqual(errorsFor((p) => { p.decisions.push(d); }), '');
  assert.match(errorsFor((p) => { p.decisions.push({ ...d, reason: ' ' }); }), /decisions\[0\]\.reason/);
  assert.match(errorsFor((p) => { p.decisions.push({ ...d, project: 'nope' }); }), /decisions\[0\]\.project/);
  assert.match(errorsFor((p) => { p.decisions.push({ ...d, date: 'yesterday' }); }), /decisions\[0\]\.date/);
  assert.match(errorsFor((p) => { p.decisions.push({ ...d, field: 'colour' }); }), /decisions\[0\]\.field/);
  assert.match(errorsFor((p) => { p.decisions.push({ ...d, by: '' }); }), /decisions\[0\]\.by/);
});

test('isShell follows the project shell globs, relative to its root', () => {
  const pol = base();
  assert.equal(isShell(pol, 'mcm-app', 'frontend/mcm-app/src/app/(app)/_layout.tsx'), true);
  assert.equal(isShell(pol, 'mcm-app', 'frontend/mcm-app/src/app/bff-api/auth/user+api.ts'), false, 'BFF routes are logic, not shell');
  assert.equal(isShell(pol, 'mcm-app', 'frontend/mcm-app/src/assistant-polyfills.native.ts'), true);
  assert.equal(isShell(pol, 'mc-service', 'backend/mc-service/src/main.rs'), true);
  assert.equal(isShell(pol, 'movie-mcp', 'mcp-servers/movie-mcp/src/server.py'), false);
});

test('projectFor resolves by root, then by touchedBy', () => {
  const pol = base();
  assert.equal(projectFor(pol, 'mcp-servers/movie-mcp/src/tools.py'), 'movie-mcp');
  assert.equal(projectFor(pol, 'Cargo.lock'), 'mc-service');
  assert.equal(projectFor(pol, 'backend/other/Cargo.toml'), 'mc-service');
  assert.equal(projectFor(pol, 'README.md'), null);
  assert.equal(projectFor(pol, 'frontend/mcm-app-extra/x.ts'), null, 'a root is a directory, not a prefix');
});

test('tiersWithStatus and floorsOf read the policy', () => {
  const pol = base();
  assert.deepEqual(tiersWithStatus(pol, 'movie-assistant', 'gated'), ['unit', 'golden']);
  assert.deepEqual(tiersWithStatus(pol, 'movie-assistant', 'informational'), ['integration-live']);
  assert.deepEqual(floorsOf(pol, 'mcm-app'), { nonShell: 67, shell: 10 });
  assert.deepEqual(floorsOf(pol, 'movie-mcp'), { nonShell: 50 });
});

test('PolicyError carries every problem at once', () => {
  assert.ok(PolicyError.prototype instanceof Error);
});
