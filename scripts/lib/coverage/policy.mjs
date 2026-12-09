// Feature 114 (research R8): read and validate scripts/coverage-policy.json, the single source of the coverage
// floors, the changed-lines bars, the shell classification and each tier's status (FR-025).
// Field rules: specs/114-test-coverage-gates/data-model.md "Coverage policy", "Project", "Policy decision".
// Built-ins only.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { matchesGlob } from 'node:path';

export const PROJECTS = Object.freeze([
  'mcm-app',
  'design-system',
  'mc-service',
  'movie-assistant',
  'movie-mcp',
  'spreadsheet-mcp',
  'web-api-mcp',
]);
export const TIERS = Object.freeze(['unit', 'integration', 'golden', 'integration-live', 'e2e-web-gate']);
export const STATUSES = Object.freeze(['gated', 'informational', 'not-measured']);
const DECISION_FIELDS = /^(floor|floors\.shell|floors\.nonShell|initial-floor|tiers\.(unit|integration|golden|integration-live|e2e-web-gate))$/;

export class PolicyError extends Error {
  constructor(problems) {
    super(`invalid coverage policy:\n  ${problems.join('\n  ')}`);
    this.name = 'PolicyError';
    this.problems = problems;
  }
}

const isPct = (v) => Number.isInteger(v) && v >= 0 && v <= 100;
const isFloor = (v) => v === null || isPct(v);
const isGlobList = (v, allowEmpty) => Array.isArray(v) && (allowEmpty || v.length > 0) && v.every((g) => typeof g === 'string' && g.length > 0);

/** @returns {string[]} every problem found; empty when the policy is usable */
export function validatePolicy(pol) {
  const errs = [];
  if (!pol || typeof pol !== 'object') return ['policy is not an object'];
  if (!isPct(pol.bars?.changedLines)) errs.push('bars.changedLines must be an integer 0-100');
  if (!isPct(pol.bars?.changedLinesShell)) errs.push('bars.changedLinesShell must be an integer 0-100');
  if (!isPct(pol.raiseDueMargin)) errs.push('raiseDueMargin must be an integer 0-100');
  if (!isPct(pol.aspiration)) errs.push('aspiration must be an integer 0-100');
  const projects = pol.projects ?? {};
  for (const name of Object.keys(projects)) if (!PROJECTS.includes(name)) errs.push(`unknown project "${name}"`);
  for (const name of PROJECTS) {
    const p = projects[name];
    if (!p) {
      errs.push(`missing project "${name}"`);
      continue;
    }
    if (typeof p.root !== 'string' || !p.root || p.root.endsWith('/')) errs.push(`${name}.root must be a directory path`);
    if (!isGlobList(p.measured, false)) errs.push(`${name}.measured must be a non-empty glob list`);
    if (!isGlobList(p.exclude, true)) errs.push(`${name}.exclude must be a glob list`);
    if (!isGlobList(p.shell, true)) errs.push(`${name}.shell must be a glob list`);
    if (p.touchedBy !== undefined && !isGlobList(p.touchedBy, false)) errs.push(`${name}.touchedBy must be a non-empty glob list`);
    const hasFloor = Object.hasOwn(p, 'floor');
    const hasFloors = Object.hasOwn(p, 'floors');
    if (hasFloor === hasFloors) errs.push(`${name}: exactly one of floor / floors`);
    if (hasFloor && !isFloor(p.floor)) errs.push(`${name}.floor must be null or an integer 0-100`);
    if (hasFloors) {
      if (!isFloor(p.floors?.nonShell)) errs.push(`${name}.floors.nonShell must be null or an integer 0-100`);
      if (!isFloor(p.floors?.shell)) errs.push(`${name}.floors.shell must be null or an integer 0-100`);
    }
    const tiers = p.tiers ?? {};
    for (const [tier, status] of Object.entries(tiers)) {
      if (!TIERS.includes(tier)) errs.push(`${name}.tiers: unknown tier "${tier}"`);
      else if (!STATUSES.includes(status)) errs.push(`${name}.tiers.${tier}: status "${status}" is not one of ${STATUSES.join(', ')}`);
    }
    if (!Object.values(tiers).includes('gated')) errs.push(`${name}: no gated tier`);
  }
  (pol.decisions ?? []).forEach((d, i) => {
    const at = `decisions[${i}]`;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d?.date ?? '')) errs.push(`${at}.date must be YYYY-MM-DD`);
    if (typeof d?.by !== 'string' || !d.by.trim()) errs.push(`${at}.by must name who decided`);
    if (!PROJECTS.includes(d?.project)) errs.push(`${at}.project must be one of the seven projects`);
    if (!DECISION_FIELDS.test(d?.field ?? '')) errs.push(`${at}.field "${d?.field}" is not a floor or tier field`);
    if (!Object.hasOwn(d ?? {}, 'from') || !Object.hasOwn(d ?? {}, 'to')) errs.push(`${at} needs from and to`);
    if (typeof d?.reason !== 'string' || !d.reason.trim()) errs.push(`${at}.reason must say why`);
  });
  if (!Array.isArray(pol.decisions ?? [])) errs.push('decisions must be an array');
  return errs;
}

export function parsePolicy(text, source = 'coverage policy') {
  let pol;
  try {
    pol = JSON.parse(text);
  } catch (e) {
    throw new PolicyError([`${source}: ${e.message}`]);
  }
  const errs = validatePolicy(pol);
  if (errs.length) throw new PolicyError(errs);
  return pol;
}

export const loadPolicy = (path) => parsePolicy(readFileSync(path, 'utf8'), path);

const under = (root, file) => file.startsWith(`${root}/`);

/** The project a repository-relative file belongs to: by root, else by touchedBy. */
export function projectFor(pol, file) {
  for (const name of PROJECTS) if (under(pol.projects[name].root, file)) return name;
  for (const name of PROJECTS) if ((pol.projects[name].touchedBy ?? []).some((g) => matchesGlob(file, g))) return name;
  return null;
}

/** Is a repository-relative file measured by this project (under root, matching measured, not excluded)? */
export function isMeasured(pol, name, file) {
  const p = pol.projects[name];
  if (!under(p.root, file)) return false;
  const rel = file.slice(p.root.length + 1);
  return p.measured.some((g) => matchesGlob(rel, g)) && !p.exclude.some((g) => matchesGlob(rel, g));
}

export function isShell(pol, name, file) {
  const p = pol.projects[name];
  if (!under(p.root, file)) return false;
  const rel = file.slice(p.root.length + 1);
  return p.shell.some((g) => matchesGlob(rel, g));
}

export const tiersWithStatus = (pol, name, status) =>
  TIERS.filter((t) => (pol.projects[name].tiers ?? {})[t] === status);

/** {nonShell, shell?}: a single `floor` is reported as nonShell (it covers all of the project's files). */
export function floorsOf(pol, name) {
  const p = pol.projects[name];
  return Object.hasOwn(p, 'floors') ? { nonShell: p.floors.nonShell, shell: p.floors.shell } : { nonShell: p.floor };
}

/** Does the project hold shell files to their own floor (mcm-app), or judge all its files on one floor? */
export const hasShellFloor = (pol, name) => Object.hasOwn(pol.projects[name], 'floors');

// ── Feature 114 US2: the policy at the merge-base (research R8) ──────────────────────────────────

/** FR-012/FR-014: the unit-only measurements of 2026-12-07 an initial floor may not undercut silently. */
export const INITIAL_FLOOR_LOWER_BOUNDS = Object.freeze({
  'design-system': { floor: 89 },
  'mcm-app': { 'floors.nonShell': 67, 'floors.shell': 10 },
  'movie-assistant': { floor: 90 },
  'movie-mcp': { floor: 48 },
  'spreadsheet-mcp': { floor: 60 },
});

/** [field, value] for each floor a project records: `floor`, or `floors.nonShell` and `floors.shell`. */
function floorFields(p) {
  if (!p) return [];
  return Object.hasOwn(p, 'floors')
    ? [
        ['floors.nonShell', p.floors?.nonShell ?? null],
        ['floors.shell', p.floors?.shell ?? null],
      ]
    : [['floor', p.floor ?? null]];
}

const sameDecision = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The policy changes this PR makes that need a recorded decision (FR-004, FR-014, FR-018), and the
 * append-only rule. `base` is null at bootstrap (no policy at the merge-base). Returns problem strings.
 */
export function compareWithBase(base, head) {
  const problems = [];
  const baseDecisions = base?.decisions ?? [];
  const headDecisions = head.decisions ?? [];
  if (baseDecisions.length > headDecisions.length || baseDecisions.some((d, i) => !sameDecision(d, headDecisions[i]))) {
    problems.push('decisions[] is append-only: an earlier entry was edited or removed.');
  }
  const added = headDecisions.slice(baseDecisions.length);
  const decided = (project, field, from, to) =>
    added.some((d) => d.project === project && d.field === field && d.from === from && d.to === to);

  for (const name of PROJECTS) {
    const hp = head.projects[name];
    if (!base) {
      for (const [field, value] of floorFields(hp)) {
        const bound = INITIAL_FLOOR_LOWER_BOUNDS[name]?.[field];
        if (value === null || bound === undefined || value >= bound) continue;
        const ok = headDecisions.some((d) => d.project === name && d.field === 'initial-floor' && d.to === value);
        if (!ok) {
          problems.push(
            `initial floor of ${name} is ${value}, below its FR-014 lower bound ${bound}, with no initial-floor decision.`,
          );
        }
      }
      continue;
    }
    const bp = base.projects?.[name];
    const baseFloors = new Map(floorFields(bp));
    for (const [field, value] of floorFields(hp)) {
      const was = baseFloors.get(field) ?? null;
      if (was !== null && value !== null && value < was && !decided(name, field, was, value)) {
        problems.push(`floor of ${name} lowered ${was} → ${value} with no decisions[] entry.`);
      }
      if (was !== null && value === null && !decided(name, field, was, null)) {
        problems.push(`floor of ${name} removed (was ${was}) with no decisions[] entry.`);
      }
    }
    for (const tier of TIERS) {
      const was = bp?.tiers?.[tier] ?? 'not-measured';
      const now = hp?.tiers?.[tier] ?? 'not-measured';
      if (was !== now && bp && !decided(name, `tiers.${tier}`, was, now)) {
        problems.push(`tiers.${tier} of ${name} changed ${was} → ${now} with no decisions[] entry.`);
      }
    }
  }
  return problems;
}

/** The policy as it was at the merge-base of base…head, or null when it did not exist (bootstrap). */
export function policyAtMergeBase({ base, head = 'HEAD', cwd, path = 'scripts/coverage-policy.json' }) {
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const mergeBase = git('merge-base', base, head).trim();
  let text;
  try {
    text = git('show', `${mergeBase}:${path}`);
  } catch {
    return null;
  }
  return parsePolicy(text, `${path} at ${mergeBase.slice(0, 12)}`);
}
