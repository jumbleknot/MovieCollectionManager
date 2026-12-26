// Feature 057 — guards on the dependency bot's workflow that no other gate covers.
//
// Two faults in this pair of files were invisible because nothing checked them, and both were
// asserted correct by a COMMENT rather than by a test:
//
//   #160  The job had no `setup-node`. It is the only workflow in the repository without one, so it
//         silently inherited the runner container's bundled Node 22 while renovate@44.14.12+ declares
//         `engines.node ^24.11.0`. Every run since 2026-08-09 exited 1 on
//         "Unsupported node environment" (measured: run 1704, 2026-08-13).
//
//   #153  `renovate.yml`'s cron and `renovate.json`'s permitted branch-creation window never
//         intersected, so routine updates deferred forever. The cron carried the comment
//         "matches the renovate.json schedule window", which was the bug stated as a fact.
//
//   #194  The customManager that keeps nx.json's `installation.version` in step with package.json's
//         `nx` carried the comment "Both files therefore move in one PR". It was false as configured
//         and every nx bump arrived as a HALF bump (measured: PR #193, 2026-08-14, nx.json 22.7.8 /
//         package.json 22.7.7). Third time in this one pair of files that a COMMENT stood in for a
//         check, which is why the grouping is now asserted below rather than described.
//
// Correcting prose fixes today and prevents nothing, so the durable artifact is this test.
// Pure file parsing — no network, no bot, no runner.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { ruleMatches, resolvedGroupName as resolveGroupName } from '../lib/renovate-package-rules.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const WORKFLOW = resolve(REPO_ROOT, '.forgejo/workflows/renovate.yml');
const CONFIG = resolve(REPO_ROOT, 'renovate.json');

const workflow = parseYaml(readFileSync(WORKFLOW, 'utf8'));
const steps = workflow?.jobs?.renovate?.steps ?? [];
const config = JSON.parse(readFileSync(CONFIG, 'utf8'));

/**
 * Standard and daylight offsets for the bot's declared timezone, as hours to ADD to local time to
 * reach UTC. Hard-coded rather than derived because the whole point is to check both halves of the
 * year at once, which a single `Intl` lookup at test time cannot do — it would silently only ever
 * exercise whichever offset is in force on the day the suite runs.
 */
const TIMEZONE_OFFSETS = { 'America/New_York': { EDT: 4, EST: 5 }, UTC: { UTC: 0 } };

/** Expand one cron field over `min..max`. Supports `*`, `N`, `A-B` and comma lists — and nothing else. */
function expandCronField(field, min, max) {
  const values = new Set();
  for (const part of field.split(',')) {
    if (part === '*') {
      for (let v = min; v <= max; v += 1) values.add(v);
    } else if (/^\d+$/.test(part)) {
      values.add(Number(part));
    } else if (/^\d+-\d+$/.test(part)) {
      const [lo, hi] = part.split('-').map(Number);
      for (let v = lo; v <= hi; v += 1) values.add(v);
    } else {
      // Loudly, rather than quietly treating an unhandled form as "matches nothing" — a guard that
      // silently skips the expression it cannot read is the fault this file exists to prevent.
      throw new Error(`unsupported cron field '${part}' — extend expandCronField before using it`);
    }
  }
  return values;
}

/** The set of `dayOfWeek:hour` slots a 5-field cron expression fires in. Day 0 = Sunday. */
function cronSlots(expression) {
  const fields = expression.trim().split(/\s+/);
  assert.equal(fields.length, 5, `expected a 5-field cron expression, got '${expression}'`);
  const [, hourField, , , dowField] = fields;
  const slots = new Set();
  for (const dow of expandCronField(dowField, 0, 6)) {
    for (const hour of expandCronField(hourField, 0, 23)) slots.add(`${dow}:${hour}`);
  }
  return slots;
}

/** The same slot set for a LOCAL-time window, shifted into UTC by `offsetHours` (with day rollover). */
function windowSlotsInUtc(expression, offsetHours) {
  const slots = new Set();
  for (const slot of cronSlots(expression)) {
    const [dow, hour] = slot.split(':').map(Number);
    const shifted = hour + offsetHours;
    slots.add(`${(dow + Math.floor(shifted / 24) + 7) % 7}:${((shifted % 24) + 24) % 24}`);
  }
  return slots;
}

test('the renovate job pins its own Node rather than inheriting the container runtime', () => {
  const nodeIndex = steps.findIndex((s) => typeof s?.uses === 'string' && s.uses.includes('actions/setup-node'));
  assert.notEqual(
    nodeIndex,
    -1,
    'renovate.yml has no actions/setup-node step, so the job runs on whatever Node the runner container bundles',
  );

  const nodeStep = steps[nodeIndex];
  const pinned = nodeStep.with?.['node-version'];
  assert.ok(
    pinned !== undefined && String(pinned).trim() !== '',
    'the setup-node step declares no explicit node-version, which reintroduces the inherited-runtime fault it exists to fix',
  );

  // pnpm is installed by `npm install -g` (scripts/install-pnpm.sh), and npm installs into the global
  // prefix of whichever Node is on PATH, so ordering is the requirement rather than a preference:
  // installing Node after it leaves pnpm under the container's Node 22. (Until item #992 this step was
  // `corepack enable`, bound to PATH's Node the same way; Node 26 bundles no corepack.)
  const pnpmIndex = steps.findIndex((s) => typeof s?.run === 'string' && s.run.includes('scripts/install-pnpm.sh'));
  assert.notEqual(pnpmIndex, -1, 'expected a scripts/install-pnpm.sh step to order the Node install against');
  assert.ok(
    nodeIndex < pnpmIndex,
    `setup-node must precede the pnpm install (found setup-node at step ${nodeIndex}, pnpm at ${pnpmIndex})`,
  );
});

test('scheduled lock file maintenance is enabled and carries its OWN explicit window', () => {
  // Feature 058 / item #184. THE MEASURED FAULT: Renovate proposes only when the current RANGE does
  // not satisfy the newest version, and it reasons about the MANIFEST range rather than the lockfile
  // resolution. So an override whose range already permits a published fix looks already-fixed to it
  // while the lockfile stays pinned below — and nothing is proposed at all.
  //
  //   fast-uri  override >=3.1.4 <4 permitted 3.1.5, lockfile pinned 3.1.4.
  //             fix published 2026-07-31, advisory 2026-08-03, gate red TEN DAYS,
  //             and a four-week acceptance written — for what a lockfile refresh would have cleared.
  //   nanoid    the same shape, eight days later, reddening main.
  //
  // `lockFileMaintenance` is the direct remedy: it refreshes WITHIN existing ranges, so a transitive
  // fix an override already permits gets picked up with no config change and no human in the loop.
  //
  // AND THE OBVIOUS WAY TO ENABLE IT SILENTLY DOES NOTHING. Verified against renovate@44.29.3's own
  // config resolver, not from documentation: the option's DEFAULT object already carries
  // `schedule: ["before 4am on monday"]`, and a child config's value beats the inherited top-level
  // `schedule`. Measured:
  //
  //   defaults only                                        -> ["before 4am on monday"]
  //   top-level schedule + lockFileMaintenance{enabled}     -> ["before 4am on monday"]   <-- THE TRAP
  //   ... + lockFileMaintenance{schedule}                   -> ["* 2-4 * * 5"]
  //
  // "before 4am on monday" in America/New_York is Monday 04:00-08:00 UTC (EDT) / 05:00-09:00 (EST).
  // The crons are `0 3 * * *` and `0 7 * * 5`. NEITHER intersects under EITHER offset — so enabling
  // it without its own key yields a feature that is ON and can NEVER FIRE, reporting nothing. That
  // is #153 exactly: the fault feature 057 existed to fix, in a new place.
  const lfm = config.lockFileMaintenance;
  assert.ok(
    lfm && lfm.enabled === true,
    'renovate.json does not enable lockFileMaintenance, so nothing refreshes the lockfile on a ' +
      'schedule. A transitive fix already permitted by an override range will be proposed by ' +
      'NOTHING — which is the fast-uri/nanoid failure, not a hypothetical one.',
  );
  assert.ok(
    Array.isArray(lfm.schedule) && lfm.schedule.length > 0,
    'lockFileMaintenance is enabled but declares NO schedule of its own, so it inherits the option ' +
      "default [\"before 4am on monday\"] — NOT the top-level `schedule` key, which does not " +
      'propagate here. That window intersects neither workflow cron under either DST offset, so the ' +
      'refresh is enabled and can never run, and nothing reports it. Declare the window explicitly.',
  );
});

test('the lock file maintenance window intersects a workflow cron under BOTH DST offsets', () => {
  // Same arithmetic as the branch-creation window below, applied to the second schedule. Split into
  // its own test so a failure names WHICH window drifted — the two are independent and either can
  // rot alone.
  const crons = (workflow?.on?.schedule ?? []).map((entry) => entry.cron);
  const offsets = TIMEZONE_OFFSETS[config.timezone];
  assert.ok(offsets, `unknown timezone '${config.timezone}' — add it to TIMEZONE_OFFSETS`);

  const windows = config.lockFileMaintenance?.schedule ?? [];
  assert.ok(windows.length > 0, 'lockFileMaintenance declares no schedule (see the test above)');

  for (const [label, offsetHours] of Object.entries(offsets)) {
    const permitted = new Set();
    for (const window of windows) {
      for (const slot of windowSlotsInUtc(window, offsetHours)) permitted.add(slot);
    }
    const intersecting = crons.filter((cron) => [...cronSlots(cron)].some((slot) => permitted.has(slot)));
    assert.ok(
      intersecting.length > 0,
      `under ${label} (UTC+${offsetHours} from ${config.timezone}) no workflow cron fires inside the ` +
        'lockFileMaintenance window.\n' +
        `  workflow crons (UTC):        ${crons.join(' , ')}\n` +
        `  lockFileMaintenance window:  ${windows.join(' , ')} @ ${config.timezone}\n` +
        `  permitted UTC dow:hour:      ${[...permitted].sort().join(' ')}\n` +
        '  The refresh is enabled and the bot is never awake inside its window, so the lockfile is ' +
        'never refreshed and nothing says so.',
    );
  }
});

test('a workflow cron falls inside the permitted branch-creation window under BOTH DST offsets', () => {
  const crons = (workflow?.on?.schedule ?? []).map((entry) => entry.cron);
  assert.ok(crons.length > 0, 'renovate.yml declares no scheduled trigger at all');

  const offsets = TIMEZONE_OFFSETS[config.timezone];
  assert.ok(
    offsets,
    `renovate.json declares timezone '${config.timezone}', whose offsets this guard does not know — add them to TIMEZONE_OFFSETS`,
  );

  const windows = config.schedule ?? [];
  assert.ok(windows.length > 0, 'renovate.json declares no schedule window');

  // Forgejo/GitHub Actions cron is UTC-only and does NOT observe daylight saving, so a trigger that
  // lands inside the window in summer can fall outside it in winter. Both halves must hold, or the
  // bot goes quiet for half the year in a way nothing reports.
  for (const [label, offsetHours] of Object.entries(offsets)) {
    const permitted = new Set();
    for (const window of windows) {
      for (const slot of windowSlotsInUtc(window, offsetHours)) permitted.add(slot);
    }

    const intersecting = crons.filter((cron) => [...cronSlots(cron)].some((slot) => permitted.has(slot)));
    assert.ok(
      intersecting.length > 0,
      `under ${label} (UTC+${offsetHours} from ${config.timezone}) no workflow cron fires inside the permitted window.\n` +
        `  workflow crons (UTC):   ${crons.join(' , ')}\n` +
        `  renovate.json schedule: ${windows.join(' , ')} @ ${config.timezone}\n` +
        `  permitted UTC dow:hour: ${[...permitted].sort().join(' ')}\n` +
        '  The bot is never awake inside its own window, so every non-security update defers forever.',
    );
  }
});

test('item #1338: one window cannot open more PRs than prHourlyLimit — it spans ONE clock hour on ONE weekday', () => {
  // prHourlyLimit is per clock hour. The controller dispatches renovate.yml inside the window, so a
  // window of N hours lets N runs each spend a fresh budget: `* 2-4 * * 5` allowed 3 x 6 = 18 PRs.
  for (const [what, windows] of [['schedule', config.schedule], ['lockFileMaintenance.schedule', config.lockFileMaintenance?.schedule]]) {
    const slots = new Set();
    for (const w of windows ?? []) for (const slot of windowSlotsInUtc(w, 0)) slots.add(slot);
    assert.equal(
      slots.size, 1,
      `renovate.json ${what} ${JSON.stringify(windows)} permits ${slots.size} clock hours a week; each hour a bot run falls in ` +
        `gets a fresh prHourlyLimit (${config.prHourlyLimit}) budget, so one window could open ${slots.size * config.prHourlyLimit} PRs. Keep it to one hour on one weekday.`,
    );
  }
});

// ---------------------------------------------------------------------------------------------
// Item #194 — nx must be proposed as ONE unit, across BOTH managers and BOTH update tracks.
// ---------------------------------------------------------------------------------------------
//
// nx lives in two files and Renovate reads them with two DIFFERENT managers:
//
//   nx.json      installation.version   <- the `customManagers` regex entry, manager `custom.regex`
//   package.json devDependencies.nx     <- the built-in `npm` manager
//
// The Nx WRAPPER wins at runtime, so a bump that moves only one of them makes the manifest fiction:
// PR #141 moved package.json and not nx.json; PR #193 moved nx.json and not package.json.
//
// THE MECHANISM, measured against renovate@44.30.0's own `applyPackageRules` rather than reasoned
// about (`config:recommended` -> `group:monorepos` puts BOTH halves in `nx monorepo` by sourceUrl):
//
//   before the fix   nx.json half   -> "nx monorepo"        package.json half -> "js patch/minor"
//                    ... and on the major track            package.json half -> "js majors (review individually)"
//
// The `js patch/minor` and `js majors` rules match `matchManagers: ["npm"]`. A customManager's
// manager is `custom.regex`, NOT `npm` — renovate@44's ManagersMatcher matches custom managers as
// `custom.${manager}`. Because LATER packageRules override earlier ones, those two rules pulled only
// the package.json half back out of the shared group, onto its own branch. Two groups, two branches,
// one half-bump — from the manager that existed to prevent exactly that.
//
// This guard models the one semantic that matters, "later rules win", over the repository's OWN
// packageRules. It deliberately does NOT credit the upstream `group:monorepos` preset: relying on an
// external preset to hold this pair together is what the fix replaced, and a preset can change under
// us without a commit here. So the requirement asserted is stronger than Renovate's resolved answer —
// this repository's config must state the grouping itself.

/** The repo's own packageRules only — presets are deliberately excluded (see above). */
const packageRules = config.packageRules ?? [];

// ruleMatches() and the "last matching groupName wins" resolution live in scripts/lib/renovate-package-rules.mjs
// (feature 081 US10), shared with tamagui-version-lockstep.guard.test.mjs so both guards resolve through ONE model.
const resolvedGroupName = (dep) => resolveGroupName(packageRules, dep);

// The nx family as the pipeline presents it. The two HALVES are the pair item #194 is about; the
// @nx/* PLUGINS are here because grouping only `nx` would have fixed the half-bump by splitting the
// Nx core from its own plugins instead — core in `nx monorepo`, plugins left in `js patch/minor` —
// which is the same defect wearing a different pair.
//
// `manager: 'custom.regex'` is how renovate@44's ManagersMatcher sees a customManager (it matches
// `custom.${manager}`), and matching on the dep NAME is faithful because fetch.js normalises
// `dep.packageName ??= dep.depName` BEFORE applying package rules — verified, because
// `matchPackageNames` reads packageName and matches NOTHING when it is absent, so a rule that looked
// correct would silently never fire.
const NX_FAMILY = [
  { label: 'nx.json installation.version', manager: 'custom.regex', packageFile: 'nx.json', depName: 'nx' },
  { label: 'package.json nx', manager: 'npm', packageFile: 'package.json', depName: 'nx' },
  { label: 'package.json @nx/expo', manager: 'npm', packageFile: 'package.json', depName: '@nx/expo' },
  { label: 'package.json @nx/playwright', manager: 'npm', packageFile: 'package.json', depName: '@nx/playwright' },
];

for (const updateType of ['patch', 'minor', 'major']) {
  test(`the whole nx family is proposed in ONE group on the ${updateType} track`, () => {
    const groups = NX_FAMILY.map((member) => ({
      ...member,
      groupName: resolvedGroupName({ ...member, datasource: 'npm', updateType }),
    }));

    const shown = groups
      .map((g) => `    ${g.label.padEnd(30)} manager=${g.manager.padEnd(13)} group=${JSON.stringify(g.groupName)}`)
      .join('\n');

    for (const g of groups) {
      assert.notEqual(
        g.groupName,
        null,
        `on the ${updateType} track, no packageRule in renovate.json groups ${g.label}:\n${shown}\n` +
          '  An ungrouped member gets its OWN branch, so nx arrives as a half-bump and ' +
          'check-toolchain-consistency.mjs reds the `naming` job. Item #194.',
      );
    }

    const distinct = [...new Set(groups.map((g) => g.groupName))];
    assert.equal(
      distinct.length,
      1,
      `on the ${updateType} track the nx family resolves to ${distinct.length} DIFFERENT groups:\n${shown}\n` +
        '  Different groups means different branches. For the nx.json/package.json pair that is a HALF\n' +
        '  BUMP — the two disagreeing makes the manifest fiction, because the Nx WRAPPER is what\n' +
        '  actually runs (PR #193 moved nx.json alone; PR #141 moved package.json alone). For the\n' +
        '  @nx/* plugins it splits the Nx core from its plugins across two PRs.\n' +
        "  The usual cause is a rule matching only `npm`: a customManager's manager is `custom.regex`,\n" +
        '  and LATER rules win, so a broad npm rule placed after the nx rule pulls those halves back\n' +
        '  out. Item #194.',
    );
  });
}

test('the nx grouping rule does NOT swallow unrelated npm packages', () => {
  // The control. Without this, widening the nx rule until everything landed in one group would pass
  // every assertion above while quietly collapsing `js patch/minor` into `nx monorepo` — a guard that
  // only checks "these are together" cannot tell grouping from a blanket override.
  for (const updateType of ['patch', 'minor', 'major']) {
    const group = resolvedGroupName({
      manager: 'npm',
      packageFile: 'package.json',
      depName: 'typescript',
      datasource: 'npm',
      updateType,
    });
    assert.notEqual(
      group,
      'nx major',
      `typescript resolves to the nx group on the ${updateType} track, so the nx rule is matching far ` +
        'more than nx — every unrelated JS dep would ride along in the nx PR.',
    );
  }
});

test('the nx grouping rule covers both managers and is ordered LAST of the rules that group nx', () => {
  // Feature 117 US3: nx no longer has one all-track rule. On patch and minor both halves ride `patch and minor`, on
  // major both ride `nx major`. What stays load-bearing is the nx.json half: on EVERY track the last rule that groups
  // it must name custom.regex explicitly, or it strands that half on its own branch (PR #141).
  const expected = { patch: 'patch and minor', minor: 'patch and minor', major: 'nx major' };
  for (const [updateType, group] of Object.entries(expected)) {
    const custom = { manager: 'custom.regex', packageFile: 'nx.json', depName: 'nx', datasource: 'npm', updateType };
    const npm = { ...custom, manager: 'npm', packageFile: 'package.json' };
    assert.equal(resolvedGroupName(npm), group, `nx (package.json, ${updateType}) resolved to ${resolvedGroupName(npm)}`);
    assert.equal(resolvedGroupName(custom), group, `nx (nx.json, ${updateType}) resolved to ${resolvedGroupName(custom)}`);
    const last = packageRules.filter((r) => ruleMatches(r, custom) && r.groupName !== undefined).at(-1);
    assert.ok(last?.matchManagers?.includes('custom.regex'),
      `on the ${updateType} track the last rule grouping nx.json's half does not name custom.regex:\n  ${JSON.stringify(last)}`);
  }

  // The rule is only meaningful while the customManager it re-joins still exists.
  const nxManager = (config.customManagers ?? []).find((m) => m.depNameTemplate === 'nx');
  assert.ok(
    nxManager,
    'renovate.json has no customManager with depNameTemplate "nx", so nx.json\'s installation.version\n' +
      '  is not read at all and only package.json moves — PR #141 exactly.',
  );
  assert.ok(
    (nxManager.managerFilePatterns ?? []).some((p) => p.includes('nx\\.json')),
    'the nx customManager no longer targets nx.json',
  );
});

// ---------------------------------------------------------------------------------------------
// Item #204 — the Playwright pair must be proposed as ONE unit, for the same reason nx must.
// ---------------------------------------------------------------------------------------------
//
// Playwright lives in two files that Renovate reads with two DIFFERENT managers:
//
//   pnpm-lock.yaml            @playwright/test          <- the built-in `npm` manager
//   .forgejo/workflows/       mcr.microsoft.com/        <- a `customManagers` regex entry,
//     app-ci.yml                playwright:v<x>-noble      manager `custom.regex`
//
// The image TAG selects the baked browser build. On PR #199 (2026-08-15) a lock-file-maintenance PR
// moved the lockfile 1.60.0 -> 1.62.1 and left both tags at v1.60.0-noble: the browser was not at
// the path the runner looked in, ZERO tests ran, and the suite reported no counts at all rather than
// failures. That is worse than a break — `failed=0 passed=0` is only distinguishable from success by
// a gate that knows to look.
//
// The SAME splitting mechanism as nx applies here, so the same assertions are needed: `js
// patch/minor` and `js majors` match `matchManagers: ["npm"]`, a customManager's manager is
// `custom.regex`, and LATER rules win — so a grouping rule placed before them has its npm half
// pulled straight back out onto its own branch.

const PLAYWRIGHT_PAIR = [
  { label: 'app-ci.yml image tag', manager: 'custom.regex', packageFile: '.forgejo/workflows/app-ci.yml', depName: '@playwright/test' },
  { label: 'pnpm-lock @playwright/test', manager: 'npm', packageFile: 'package.json', depName: '@playwright/test' },
];

for (const updateType of ['patch', 'minor', 'major']) {
  test(`both halves of the Playwright pin are proposed in ONE group on the ${updateType} track`, () => {
    const groups = PLAYWRIGHT_PAIR.map((member) => ({
      ...member,
      groupName: resolvedGroupName({ ...member, datasource: 'npm', updateType }),
    }));

    const shown = groups
      .map((g) => `    ${g.label.padEnd(28)} manager=${g.manager.padEnd(13)} group=${JSON.stringify(g.groupName)}`)
      .join('\n');

    for (const g of groups) {
      assert.notEqual(
        g.groupName,
        null,
        `on the ${updateType} track, no packageRule in renovate.json groups ${g.label}:\n${shown}\n` +
          '  An ungrouped member gets its OWN branch, so the image tag and the lockfile can land in\n' +
          '  separate PRs — and the drifted half runs ZERO tests rather than failing. Item #204.',
      );
    }

    const distinct = [...new Set(groups.map((g) => g.groupName))];
    assert.equal(
      distinct.length,
      1,
      `on the ${updateType} track the Playwright pair resolves to ${distinct.length} DIFFERENT groups:\n${shown}\n` +
        '  Different groups means different branches, which is a half-bump: the image tag selects the\n' +
        '  baked browser build, so a lockfile that moves without it produces `failed=0 passed=0` and\n' +
        "  a generic \"app-e2e failed\" 35 minutes later (PR #199).\n" +
        "  The usual cause is a rule matching only `npm`: a customManager's manager is `custom.regex`,\n" +
        '  and LATER rules win, so a broad npm rule placed after this one pulls the lockfile half back\n' +
        '  out. Item #204.',
    );
  });
}

test('the Playwright grouping rule covers both managers and is ordered LAST of the rules that group it', () => {
  // Feature 117 US3: on patch and minor the pair rides `patch and minor`, on major `playwright major`. On every track
  // the last rule grouping the image-tag half must name custom.regex explicitly, or the tag strands (item #204).
  const expected = { patch: 'patch and minor', minor: 'patch and minor', major: 'playwright major' };
  for (const [updateType, group] of Object.entries(expected)) {
    const custom = { manager: 'custom.regex', packageFile: '.forgejo/workflows/app-ci.yml', depName: '@playwright/test', datasource: 'npm', updateType };
    const npm = { ...custom, manager: 'npm', packageFile: 'frontend/mcm-app/package.json' };
    assert.equal(resolvedGroupName(npm), group, `@playwright/test (lockfile, ${updateType}) resolved to ${resolvedGroupName(npm)}`);
    assert.equal(resolvedGroupName(custom), group, `@playwright/test (image tag, ${updateType}) resolved to ${resolvedGroupName(custom)}`);
    const last = packageRules.filter((r) => ruleMatches(r, custom) && r.groupName !== undefined).at(-1);
    assert.ok(last?.matchManagers?.includes('custom.regex'),
      `on the ${updateType} track the last rule grouping the image tag does not name custom.regex:\n  ${JSON.stringify(last)}`);
  }

  // The rule is only meaningful while the customManager it re-joins still exists.
  const manager = (config.customManagers ?? []).find((m) => m.depNameTemplate === '@playwright/test');
  assert.ok(
    manager,
    'renovate.json has no customManager with depNameTemplate "@playwright/test", so the image tag in\n' +
      '  app-ci.yml is extracted by NOTHING — the github-actions manager reads `uses:` and container\n' +
      '  images, not an image inside a `run:` shell block. Only the lockfile half would move.',
  );
  assert.ok(
    (manager.managerFilePatterns ?? []).some((p) => p.includes('app-ci')),
    'the Playwright customManager no longer targets .forgejo/workflows/app-ci.yml',
  );
  assert.equal(
    manager.datasourceTemplate,
    'npm',
    'the Playwright customManager must use the npm datasource so both halves carry ONE depName and a\n' +
      '  single matchPackageNames re-joins them. A docker datasource splits the pair\'s name and drags\n' +
      '  the tag into the `docker base images` group and `docker:pinDigests`.',
  );
});

test('the Playwright grouping rule does NOT swallow @nx/playwright or unrelated npm packages', () => {
  // The control. Without it, widening the rule until everything shared one group would satisfy every
  // assertion above while collapsing the config. @nx/playwright is the specific hazard: it belongs to
  // the nx family, and a `/playwright/` pattern would steal it and split the Nx core from its plugins.
  for (const updateType of ['patch', 'minor', 'major']) {
    const nxPlaywright = resolvedGroupName({
      manager: 'npm', packageFile: 'package.json', depName: '@nx/playwright', datasource: 'npm', updateType,
    });
    assert.equal(
      nxPlaywright,
      // Feature 117: the nx family's group is `patch and minor` off the major track, `nx major` on it.
      updateType === 'major' ? 'nx major' : resolvedGroupName({ manager: 'npm', packageFile: 'package.json', depName: 'nx', datasource: 'npm', updateType }),
      `@nx/playwright resolves to ${JSON.stringify(nxPlaywright)} on the ${updateType} track, not the nx ` +
        'group — the Playwright rule is matching by substring and has stolen an nx plugin.',
    );

    // Off the major track every JS patch/minor shares `patch and minor` by design (feature 117); the control is the
    // major track, where the pair has its own group.
    if (updateType !== 'major') continue;
    const unrelated = resolvedGroupName({
      manager: 'npm', packageFile: 'package.json', depName: 'typescript', datasource: 'npm', updateType,
    });
    assert.notEqual(
      unrelated,
      resolvedGroupName({ manager: 'npm', packageFile: 'package.json', depName: '@playwright/test', datasource: 'npm', updateType }),
      `typescript shares the Playwright group on the ${updateType} track, so the rule matches far more ` +
        'than Playwright and every unrelated JS dep would ride along in its PR.',
    );
  }
});

// ---------------------------------------------------------------------------------------------
// Item #218 — the queue must DRAIN, not merely be permitted to move.
//
// Both assertions below exist because the config can be entirely valid, land inside its window, and
// still propose nothing for the tail of the queue. That is not hypothetical: between 2026-08-13 and
// 2026-08-22 the bot ran inside its window twice and `lockFileMaintenance` — the channel that clears
// a CVE finding the manifest range ALREADY permits — never once produced a branch. The single PR it
// ever produced (#199) came from a human ticking `unlimit-branch` on the Dependency Dashboard.
//
// Measured against renovate@44's own dist, byte-identical 44.30.3 (which created #199) → 44.39.2:
//
//   workers/repository/process/sort.js
//     sortOrder = ["pin","digest","patch","minor","major","lockFileMaintenance"]
//     `lockFileMaintenance` is LAST — behind even majors. Only isVulnerabilityAlert or a positive
//     prPriority moves it.
//
//   workers/global/limits.js → handleConcurrentLimits()
//     the hourly PR limit is checked FIRST, for EVERY key, so spending prHourlyLimit also makes
//     isLimitReached("Branches") true.
//
//   workers/repository/update/branch/index.js:148
//     !branchExists && isLimitReached("Branches") → returns "branch-limit-reached" BEFORE the branch
//     is created. A crowded-out update therefore leaves NOTHING behind, and the six nightly runs that
//     follow cannot resume it — they return "not-scheduled" (:244) before branch creation too.

test('lockFileMaintenance carries a positive prPriority, or Renovate sorts it dead last', () => {
  // UN-NARROWED rules only. A rule scoped by matchFileNames to ONE lockfile channel is a deliberate
  // per-channel demotion (the OpenWiki generator's, 2026-11-12) and is pinned by its own test below;
  // the invariant here is that the channel AS A WHOLE outranks routine work.
  const rules = packageRules.filter(
    (rule) =>
      rule.prPriority !== undefined &&
      Array.isArray(rule.matchUpdateTypes) &&
      rule.matchUpdateTypes.includes('lockFileMaintenance') &&
      rule.matchFileNames === undefined,
  );

  assert.equal(
    rules.length,
    1,
    `expected exactly ONE packageRule setting prPriority for lockFileMaintenance, found ${rules.length}.\n` +
      "  Renovate's sortOrder hard-codes lockFileMaintenance LAST, behind even majors, so without a\n" +
      '  positive prPriority it is reached only in a week when nothing else is pending — which has\n' +
      '  never happened here. Two rolling groups (cargo-deps, js-patchminor) regenerate weekly and\n' +
      '  sort ahead of it.\n' +
      '  NOTE: prPriority is `parents: ["packageRules"]` — setting it inside the lockFileMaintenance\n' +
      '  block instead looks right and is SILENTLY INERT.',
  );

  const [rule] = rules;
  assert.ok(
    Number.isInteger(rule.prPriority) && rule.prPriority > 0,
    `the lockFileMaintenance rule sets prPriority=${JSON.stringify(rule.prPriority)}, which does not ` +
      'outrank the default 0 that every routine update carries.',
  );

  assert.equal(
    config.lockFileMaintenance?.prPriority,
    undefined,
    'lockFileMaintenance.prPriority is set. That is the plausible-looking placement and it does NOT\n' +
      '  work: prPriority is parents:["packageRules"], so Renovate ignores it there. It IS reported by\n' +
      '  renovate-config-validator (WARN, exit 1) — but NOTHING in CI runs that validator, so this\n' +
      '  assertion is what actually catches it. Move it to a packageRules entry with matchUpdateTypes.',
  );
  assert.equal(
    rule.matchPackageNames,
    undefined,
    'the lockFileMaintenance rule narrows by matchPackageNames. A lockFileMaintenance upgrade is\n' +
      '  built by updates/flatten.js with NO dep attached, so matchPackageNames matches nothing and\n' +
      '  the rule never fires — the failure this whole item is about, in a new place.',
  );
});

test('the OpenWiki generator lock refresh is demoted BELOW routine work, narrowed to its own file', () => {
  // 2026-11-12. A fourth lockFileMaintenance channel at 5 took four of five weekly slots and left
  // `docker digest pins` none. The generator runs only on manual dispatch (feature 098), so its
  // refresh is the one that can wait — but it must stay ENABLED (the next rebuild installs from it),
  // and the demotion must be narrowed, or it would demote every lockfile channel with it.
  const top = packageRules.findIndex(
    (r) => (r.matchUpdateTypes ?? []).includes('lockFileMaintenance') && r.matchFileNames === undefined,
  );
  const demote = packageRules.findIndex(
    (r) =>
      (r.matchUpdateTypes ?? []).includes('lockFileMaintenance') &&
      (r.matchFileNames ?? []).includes('tools/openwiki-generator/package.json'),
  );
  assert.ok(demote >= 0, 'no rule demotes the OpenWiki generator lock refresh');
  const rule = packageRules[demote];
  assert.deepEqual(rule.matchFileNames, ['tools/openwiki-generator/package.json'],
    'the demotion is not narrowed to the generator manifest alone — it would demote other lockfile channels');
  assert.equal(rule.matchPackageNames, undefined,
    'matchPackageNames never matches a lockFileMaintenance upgrade (no dep attached), so the rule would never fire');
  assert.ok(Number.isInteger(rule.prPriority) && rule.prPriority < 0,
    `the generator refresh sits at ${rule.prPriority}; it must sort BELOW the routine channels (0)`);
  assert.ok(demote > top, 'the demotion precedes the prPriority 5 rule, which would override it');
  assert.notEqual(rule.enabled, false, 'the generator refresh was disabled rather than demoted');
});

test('the weekly PR budget reaches past the rolling groups that sort ahead of the tail', () => {
  // The two rolling groups are proposed essentially every week and sort as patch/minor, i.e. ahead
  // of majors and of lockFileMaintenance. A budget of 2 is spent on exactly those two, every week,
  // for ever. The floor is 2 (them) + 1 (lockFileMaintenance) + 1 (any one of the standing tail),
  // which is what makes the queue drain rather than merely rotate.
  const ROLLING_GROUPS_PLUS_HEADROOM = 4;

  assert.ok(
    Number.isInteger(config.prHourlyLimit) && config.prHourlyLimit >= ROLLING_GROUPS_PLUS_HEADROOM,
    `prHourlyLimit is ${JSON.stringify(config.prHourlyLimit)}, below the floor of ` +
      `${ROLLING_GROUPS_PLUS_HEADROOM}.\n` +
      '  This limit does NOT only gate PR creation: handleConcurrentLimits() checks it first for\n' +
      '  every key, so spending it also blocks BRANCH creation, and a starved update leaves nothing\n' +
      '  behind for a later run to finish. With one in-window run per week, this number IS the\n' +
      "  weekly throughput, and it must exceed the arrival rate or the tail is invisible rather\n" +
      '  than deferred (item #218).',
  );

  assert.ok(
    Number.isInteger(config.prConcurrentLimit) && config.prConcurrentLimit > config.prHourlyLimit,
    `prConcurrentLimit (${JSON.stringify(config.prConcurrentLimit)}) must stay above prHourlyLimit ` +
      `(${JSON.stringify(config.prHourlyLimit)}), or it — not the hourly budget — becomes the binding\n` +
      '  constraint and one run can never spend its allowance. It is deliberately the backstop that\n' +
      '  bounds review debt; raising the hourly budget past it would silently do nothing.',
  );
});

// ---------------------------------------------------------------------------------------------
// Version-lock SCOPE. Both assertions below exist because a lock that is correct but scoped to one
// file is not a lock — and this repository has now paid for that twice.
//
// renovate.json already records the first: "React is version-locked to the Expo SDK across the WHOLE
// workspace, not just the app… the previous app-only ignore let Renovate bump those two, splitting
// React." That fix was applied to react/react-dom/react-test-renderer and `react-native` ITSELF was
// left behind in the app-scoped rule. Measured 2026-08-21, PR #217: react-native 0.85.3 -> 0.87.0 in
// packages/design-system/package.json, which the app-scoped rule does not reach. RN 0.87 narrowed the
// press-event type and produced 15 typecheck errors.
//
// The property being asserted is deliberately "what does this dep resolve to IN EACH package file",
// not "does a rule mentioning react-native exist" — the broken config would have passed the latter.

/** The `enabled` a dep resolves to: last matching rule that sets one wins, as Renovate resolves it. */
/**
 * The version ceiling a dep ends up under: the LAST matching rule that names one wins, as Renovate
 * resolves it. `null` means unconstrained — which is the correct answer for almost every dep, and is
 * what the control test asserts so a widened rule cannot pass unnoticed.
 */
function resolvedAllowedVersions(dep) {
  let allowed = null;
  for (const rule of packageRules) {
    if (!ruleMatches(rule, dep)) continue;
    if (rule.allowedVersions !== undefined) allowed = rule.allowedVersions;
  }
  return allowed;
}

function resolvedEnabled(dep) {
  let enabled = true;
  for (const rule of packageRules) {
    if (!ruleMatches(rule, dep)) continue;
    if (rule.enabled !== undefined) enabled = rule.enabled;
  }
  return enabled;
}

/**
 * The versioning scheme a dep ends up under: the LAST matching rule that names one wins, as Renovate
 * resolves it. `null` means "not overridden", which is the correct answer for every docker dep whose
 * tags are semver-shaped — Renovate's own `docker` default reads those, and stating a scheme for them
 * would be noise pretending to be rigour. Only the date-tagged family needs an override (feature 063).
 */
function resolvedVersioning(dep) {
  let versioning = null;
  for (const rule of packageRules) {
    if (!ruleMatches(rule, dep)) continue;
    if (rule.versioning !== undefined) versioning = rule.versioning;
  }
  return versioning;
}

const RN_FAMILY = ['react-native', 'react-native-reanimated', 'react-native-worklets', '@react-native/babel-preset'];
// The Expo SDK companions. The three UNPREFIXED names are the point: `expo`, `/^expo-/` and
// `/^@expo//` — every pattern the app-scoped rule carries — miss all three, so they were locked in no
// manifest at all. @expo/dom-webview is here because it is declared in pnpm-workspace.yaml, which a
// matchFileNames rule scoped to the app cannot reach. Measured 2026-08-27 on item #29: all four were
// queued in `js majors` for 56 -> 57 while `expo` itself stayed pinned at ^56.0.8.
const EXPO_FAMILY = ['expo', 'expo-router', '@expo/dom-webview', 'babel-preset-expo', 'jest-expo', 'eslint-config-expo'];
// NOT SDK-pinned and must stay updatable — asserted so a future widening of the Expo lock cannot
// swallow them silently. `/^@expo//` needs a slash after `@expo`; these separate with a hyphen.
const EXPO_FALSE_FRIENDS = ['@expo-google-fonts/inter', '@expo-google-fonts/outfit'];
const WORKSPACE_MANIFESTS = [
  'package.json',
  'frontend/mcm-app/package.json',
  'packages/design-system/package.json',
  'pnpm-workspace.yaml',
];

for (const packageFile of WORKSPACE_MANIFESTS) {
  test(`the React Native family is version-locked in ${packageFile}, not just in the app`, () => {
    for (const depName of RN_FAMILY) {
      const enabled = resolvedEnabled({ manager: 'npm', packageFile, depName, datasource: 'npm', updateType: 'minor' });
      assert.equal(
        enabled,
        false,
        `${depName} is UPDATABLE in ${packageFile}.\n` +
          '  RN is version-locked to the Expo SDK across the WHOLE workspace — upgrades go through\n' +
          '  `expo install` / the expo upgrade skill, never a raw Renovate bump. A rule scoped with\n' +
          '  matchFileNames to the app leaves every other manifest open, which is how\n' +
          '  react-native 0.85.3 -> 0.87.0 reached PR #217 via packages/design-system.',
      );
    }
  });
}

for (const packageFile of WORKSPACE_MANIFESTS) {
  test(`the Expo SDK companion family is version-locked in ${packageFile}, not just in the app`, () => {
    for (const depName of EXPO_FAMILY) {
      const enabled = resolvedEnabled({ manager: 'npm', packageFile, depName, datasource: 'npm', updateType: 'major' });
      assert.equal(
        enabled,
        false,
        `${depName} is UPDATABLE in ${packageFile}.\n` +
          '  The Expo SDK companions are version-locked to the SDK across the WHOLE workspace —\n' +
          '  upgrades go through `expo install` / the expo upgrade skill together with `expo` and\n' +
          '  `react-native`, never a raw Renovate bump. babel-preset-expo, jest-expo and\n' +
          '  eslint-config-expo carry no expo prefix, so every pattern in the app-scoped rule misses\n' +
          '  them; @expo/dom-webview is declared in pnpm-workspace.yaml, which that rule cannot reach.\n' +
          '  Measured 2026-08-27 (item #29): all four were queued 56 -> 57 while expo stayed on ^56.',
      );
    }
  });
}

test('the Expo lock does NOT swallow @expo-google-fonts, which is not SDK-pinned', () => {
  for (const depName of EXPO_FALSE_FRIENDS) {
    const enabled = resolvedEnabled({
      manager: 'npm',
      packageFile: 'frontend/mcm-app/package.json',
      depName,
      datasource: 'npm',
      updateType: 'major',
    });
    assert.equal(
      enabled,
      true,
      `${depName} is DISABLED, but it is a font package with no tie to the Expo SDK matrix.\n` +
        '  A lock wide enough to catch it is wider than the defect it was written for, and it will\n' +
        '  silently stop proposing updates for it — the failure mode of an over-broad ignore.',
    );
  }
});

// ---------------------------------------------------------------------------------------------
// pnpm HAS ONE SOURCE — item #225, resolved structurally by item #992. Until #992 the version lived in
// package.json's `packageManager` AND in frontend/mcm-app/Dockerfile's two `corepack prepare pnpm@X`
// pins (a customManager extracted them, and the `pnpm pin` group held the halves together). Measured
// twice as a half-bump: PR #217 and PR #263 left the Dockerfile behind and reddened `guardrails / naming`.
//
// Node 26 bundles no corepack, so every image and CI job now runs scripts/install-pnpm.sh, which
// installs exactly what `packageManager` names. The pair these tests used to hold together is gone —
// so they now assert that it STAYS gone: a re-introduced pin would re-create the two-half shape.

const pnpmDep = (manager, packageFile, updateType) => ({
  manager,
  packageFile,
  depName: 'pnpm',
  datasource: 'npm',
  updateType,
});
const PNPM_IMAGES = ['frontend/mcm-app/Dockerfile', '.devcontainer/toolchain.Dockerfile'];

test('pnpm has ONE source: no image names a pnpm version, each installs it from packageManager', () => {
  for (const rel of PNPM_IMAGES) {
    const text = readFileSync(resolve(REPO_ROOT, rel), 'utf8')
      .split('\n')
      .filter((line) => !/^\s*#/.test(line))
      .join('\n');
    assert.doesNotMatch(
      text,
      /pnpm@\d/,
      `${rel} names a pnpm version. That is a second copy of package.json \`packageManager\`, the shape that\n` +
        '  half-bumped on PR #217 and PR #263. Install it with scripts/install-pnpm.sh instead.',
    );
    assert.match(text, /install-pnpm\.sh/, `${rel} no longer provisions pnpm with scripts/install-pnpm.sh`);
    assert.doesNotMatch(text, /corepack\s+(enable|prepare)/, `${rel} calls corepack, which Node 26 does not bundle (item #992)`);
  }
  const manager = (config.customManagers ?? []).find((m) => m.depNameTemplate === 'pnpm');
  assert.equal(
    manager,
    undefined,
    'renovate.json carries a pnpm customManager again. It can only exist to extract a second copy of the\n' +
      '  pnpm version, which is the two-half shape item #992 removed.',
  );
});

// ...and CI installs it ONE way, with ONE extra rule on the shared host. Every job runs
// scripts/install-pnpm.sh, which reads `packageManager`, so the VERSION cannot drift. Where the job
// runs decides WHERE pnpm goes:
//
//   container jobs (`ubuntu-latest` = an ephemeral node:22-bookworm container, root) → install-pnpm.sh
//     as is. `npm install --global` writes into a container that is thrown away with the job.
//   host jobs (`runs-on: kvm` = the `kvm:host` label: directly on the persistent CI host as the
//     unprivileged `ci` user, docs/runbooks/Server-Setup-Runbook.md) → install-pnpm.sh with
//     PNPM_PREFIX under `${{ runner.temp }}`, AFTER setup-node, and removed by an `always()` step
//     (item #1144). That host's $HOME, and so ~/.cache/act/tool_cache and ~/setup-pnpm, is shared
//     with another project's runner (same `ci` user). Measured 2026-11-25: its global install of pnpm
//     12.22.0 into the tool-cache Node failed our check-pnpm-version and skipped a deploy. This was
//     pnpm/action-setup until then, on the belief that it "installs into a per-job location"; it
//     installs into ~/setup-pnpm, which is shared. So on the host: no pnpm/action-setup, no global
//     install, no setup-node `cache: pnpm` (it needs pnpm on PATH BEFORE setup-node, and the pnpm
//     store on a persistent host is already on disk).
//
// pnpm must be installed BEFORE its first use, which includes setup-node's `cache: pnpm` (it runs
// `pnpm store path`). PNPM_COMMAND matches pnpm in COMMAND position only, so prose inside an `echo`
// (prod-apk's disk report) is not a use.
const WORKFLOW_DIR = resolve(REPO_ROOT, '.forgejo/workflows');
const PNPM_COMMAND = /(^\s*|ci-log-step\.sh\s+\S+\s+|&&\s*|\|\|\s*|;\s*|\$\(\s*)pnpm\s/m;
const HOST_RUNNERS = new Set(['kvm']);
const JOB_PRIVATE = /^\$\{\{\s*runner\.temp\s*\}\}\//;
const GLOBAL_INSTALL = /\bnpm\s+(i|install|add)\b[^\n]*\s(-g|--global)\b|\bcorepack\s+enable\b/;

function pnpmInstallFindings(dir = WORKFLOW_DIR) {
  const findings = [];
  for (const file of readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).sort()) {
    const doc = parseYaml(readFileSync(resolve(dir, file), 'utf8'));
    for (const [job, def] of Object.entries(doc?.jobs ?? {})) {
      const onHost = HOST_RUNNERS.has(String(def?.['runs-on'] ?? ''));
      const want = onHost
        ? '`sh scripts/install-pnpm.sh` with PNPM_PREFIX under ${{ runner.temp }}, after setup-node (a kvm:host job)'
        : '`sh scripts/install-pnpm.sh` (a container job)';
      const jobSteps = def?.steps ?? [];
      const at = (i) => `${file} › ${job} › step ${i + 1}${jobSteps[i]?.name ? ` (${jobSteps[i].name})` : ''}`;
      const prefixOf = (step) => String(step?.env?.PNPM_PREFIX ?? def?.env?.PNPM_PREFIX ?? doc?.env?.PNPM_PREFIX ?? '');
      let installedAt = -1;
      let setupNodeAt = -1;
      jobSteps.forEach((step, i) => {
        const run = String(step?.run ?? '');
        const viaAction = /(^|\/)pnpm\/action-setup@/.test(String(step?.uses ?? ''));
        const viaScript = /scripts\/install-pnpm\.sh/.test(run);
        const isSetupNode = /(^|\/)actions\/setup-node@/.test(String(step?.uses ?? ''));
        if (isSetupNode && setupNodeAt === -1) setupNodeAt = i;
        if (viaAction) findings.push(`${at(i)} uses pnpm/action-setup — install with ${want}`);
        if (onHost && viaScript && !JOB_PRIVATE.test(prefixOf(step))) {
          findings.push(`${at(i)} runs install-pnpm.sh on the shared host without a job-private PNPM_PREFIX — install with ${want}`);
        }
        if (onHost && viaScript && setupNodeAt === -1 && jobSteps.some((s) => /(^|\/)actions\/setup-node@/.test(String(s?.uses ?? '')))) {
          findings.push(`${at(i)} installs pnpm BEFORE setup-node, whose tool-cache bin would then shadow it — install with ${want}`);
        }
        if (onHost && GLOBAL_INSTALL.test(run)) findings.push(`${at(i)} installs globally on the shared host (npm -g / corepack enable)`);
        if (onHost && isSetupNode && /pnpm/.test(String(step?.with?.cache ?? ''))) {
          findings.push(`${at(i)} sets setup-node \`cache: pnpm\` on the shared host — drop it; pnpm is installed after setup-node`);
        }
        if ((viaAction || viaScript) && installedAt === -1) installedAt = i;
        const needsPnpm = PNPM_COMMAND.test(run) || /pnpm/.test(String(step?.with?.cache ?? ''));
        if (needsPnpm && !viaScript && installedAt === -1) {
          findings.push(`${at(i)} needs pnpm, but no earlier step installs it — add ${want} before it`);
        }
      });
      if (onHost && installedAt !== -1) {
        const cleanup = jobSteps.find((s) => /rm -rf "\$PNPM_PREFIX"/.test(String(s?.run ?? '')));
        if (!cleanup) findings.push(`${file} › ${job}: no step removes "$PNPM_PREFIX" at the end of the job`);
        else {
          if (!/always\(\)/.test(String(cleanup.if ?? ''))) findings.push(`${file} › ${job}: the "$PNPM_PREFIX" cleanup must be \`if: always()\``);
          if (!JOB_PRIVATE.test(prefixOf(cleanup))) findings.push(`${file} › ${job}: the cleanup removes something other than the job-private prefix`);
        }
      }
    }
  }
  return findings;
}

test('CI installs pnpm ONE way per runner kind, before its first use', () => {
  const findings = pnpmInstallFindings();
  assert.deepEqual(findings, [], `pnpm is provisioned the wrong way, or too late:\n  ${findings.join('\n  ')}`);
});

test('the pnpm-installer rule rejects each wrong shape (control)', async () => {
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const d = mkdtempSync(resolve(tmpdir(), 'pnpm-installer-'));
  const AS = '      - uses: pnpm/action-setup@abc\n';
  const SCRIPT = '      - run: sh scripts/install-pnpm.sh\n';
  const NODE = '      - uses: actions/setup-node@abc\n        with: { node-version: 26.13.1, cache: pnpm }\n';
  const HNODE = '      - uses: actions/setup-node@abc\n        with: { node-version: 26.13.1 }\n';
  const PRIV = '      - env:\n          PNPM_PREFIX: ${{ runner.temp }}/mcm-pnpm\n        run: sh scripts/install-pnpm.sh\n';
  const SHARED = '      - env:\n          PNPM_PREFIX: /home/ci/pnpm\n        run: sh scripts/install-pnpm.sh\n';
  const CLEAN = '      - if: always()\n        env:\n          PNPM_PREFIX: ${{ runner.temp }}/mcm-pnpm\n        run: rm -rf "$PNPM_PREFIX"\n';
  const CLEAN_ON_SUCCESS = '      - env:\n          PNPM_PREFIX: ${{ runner.temp }}/mcm-pnpm\n        run: rm -rf "$PNPM_PREFIX"\n';
  const GLOBAL = '      - run: npm install -g pnpm@12.22.0\n';
  const USE = '      - run: pnpm install --frozen-lockfile\n';
  const ECHO = '      - run: echo "the pnpm setup step below needs npm"\n';
  const job = (runsOn, body) => `jobs:\n  j:\n    runs-on: ${runsOn}\n    steps:\n${body}`;
  const cases = [
    ['container + script first', job('ubuntu-latest', SCRIPT + NODE + USE), 0],
    ['host + setup-node, private script, cleanup', job('kvm', HNODE + PRIV + USE + CLEAN), 0],
    ['prose mentioning pnpm is not a use', job('ubuntu-latest', ECHO + SCRIPT + USE), 0],
    ['container + action-setup', job('ubuntu-latest', AS + NODE + USE), 1],
    ['host + action-setup (it installs into the shared ~/setup-pnpm)', job('kvm', AS + HNODE + USE), 1],
    ['host + script with no prefix (global install)', job('kvm', HNODE + SCRIPT + USE + CLEAN), 1],
    ['host + script with a prefix outside runner.temp', job('kvm', HNODE + SHARED + USE + CLEAN), 1],
    ['host + private script BEFORE setup-node', job('kvm', PRIV + HNODE + USE + CLEAN), 1],
    ['host + setup-node cache: pnpm', job('kvm', NODE + PRIV + USE + CLEAN), 1],
    ['host + no cleanup', job('kvm', HNODE + PRIV + USE), 1],
    ['host + cleanup only on success', job('kvm', HNODE + PRIV + USE + CLEAN_ON_SUCCESS), 1],
    ['host + an npm -g step', job('kvm', HNODE + PRIV + GLOBAL + USE + CLEAN), 1],
    ['cache: pnpm before the install', job('ubuntu-latest', NODE + SCRIPT + USE), 1],
    ['pnpm used with no install', job('ubuntu-latest', USE), 1],
  ];
  for (const [label, yml, expected] of cases) {
    for (const f of readdirSync(d)) writeFileSync(resolve(d, f), '');
    writeFileSync(resolve(d, 'w.yml'), yml);
    // 0 = clean; 1 = at least one finding (a wrong shape may legitimately trip more than one rule).
    const n = pnpmInstallFindings(d).length;
    assert.equal(Math.min(n, 1), expected, `${label}: ${JSON.stringify(pnpmInstallFindings(d))}`);
  }
});

for (const updateType of ['patch', 'minor', 'major']) {
  test(`pnpm resolves to \`ci tooling\` off the major track, and to its own \`pnpm major\` on it (${updateType})`, () => {
    // Feature 117 US3: the pnpm pin is CI tooling. A major still arrives as its own PR instead of riding with unrelated
    // JS majors whose red it would be confused with (PR #263).
    assert.equal(resolvedGroupName(pnpmDep('npm', 'package.json', updateType)), updateType === 'major' ? 'pnpm major' : 'ci tooling');
  });
}

test('item #1300 gap 3: the controller workflow\'s pins get their own person-gated group; other workflows keep theirs', async () => {
  const CONTROLLER = '.forgejo/workflows/dependency-automerge.yml';
  const dep = (packageFile, depName, updateType, datasource = 'github-tags') => ({ manager: 'github-actions', datasource, packageFile, depName, updateType });
  for (const updateType of ['patch', 'minor']) {
    assert.equal(resolvedGroupName(dep(CONTROLLER, 'node', updateType, 'node-version')), 'automerge controller', `the controller's Node ${updateType}`);
    assert.equal(resolvedGroupName(dep('.forgejo/workflows/app-ci.yml', 'node', updateType, 'node-version')), 'ci tooling', `app-ci's Node ${updateType} stays routine`);
    assert.equal(resolvedGroupName(dep(CONTROLLER, 'actions/checkout', updateType)), 'automerge controller');
  }
  for (const updateType of ['digest', 'pinDigest']) {
    assert.equal(resolvedGroupName(dep(CONTROLLER, 'actions/setup-node', updateType)), 'automerge controller', `a ${updateType} in the controller workflow`);
    assert.equal(resolvedGroupName(dep('.forgejo/workflows/guardrails.yml', 'actions/setup-node', updateType)), 'digest pins');
  }
  // The group's branch is in no policy entry, so the controller never merges it (it stays person-gated).
  const { readPolicyFile, entryFor } = await import('../lib/automerge-policy.mjs');
  assert.equal(entryFor('renovate/automerge-controller', readPolicyFile()), null);
});

test('the pnpm grouping rule does NOT swallow unrelated npm packages', () => {
  for (const depName of ['express', '@ai-sdk/openai']) {
    const group = resolvedGroupName({
      manager: 'npm',
      packageFile: 'frontend/mcm-app/package.json',
      depName,
      datasource: 'npm',
      updateType: 'minor',
    });
    assert.equal(
      group,
      'patch and minor',
      `${depName} resolves to ${JSON.stringify(group)} — the pnpm rule has widened past its own pin.`,
    );
  }
});

// ---------------------------------------------------------------------------------------------
// @copilotkit/* ships BREAKING changes in MINOR bumps — item #266. Same defect as the cargo 0.x rule
// below, with a version number that does not advertise it: there the version string says "0.x" and
// warns you, here the package is past 1.0 and the minor looks routine.
//
// Measured 2026-08-28, PR #263 (item #265): @copilotkit/react-native 1.67.1 -> 1.69.0 removed the
// `useRenderToolRegistry` export and generative-UI `render({ args })` started passing PARTIAL args.
// The PR also carried @ai-sdk/openai and pnpm — both routine — and one breaking member made the whole
// thing unmergeable and unsplittable, weekly, for as long as the migration takes.
//
// As with the RN and Expo locks, the property asserted is what a dep RESOLVES to, not that a rule
// mentioning copilotkit exists: a rule placed before the broad `js patch/minor` rule would pass the
// latter and be silently overridden.

const COPILOTKIT_MEMBERS = ['@copilotkit/react-native', '@copilotkit/runtime'];
const copilotkitDep = (depName, updateType) => ({
  manager: 'npm',
  packageFile: 'frontend/mcm-app/package.json',
  depName,
  datasource: 'npm',
  updateType,
});

for (const updateType of ['minor', 'major']) {
  test(`a @copilotkit/* ${updateType} bump is reviewed individually, not batched as routine`, () => {
    const routine = resolvedGroupName(copilotkitDep('@ai-sdk/openai', updateType));
    for (const depName of COPILOTKIT_MEMBERS) {
      const group = resolvedGroupName(copilotkitDep(depName, updateType));
      assert.notEqual(
        group,
        routine,
        `${depName} resolves to ${JSON.stringify(group)} on the ${updateType} track — the same group as a\n` +
          `  routine npm package (${JSON.stringify(routine)}).\n` +
          '  CopilotKit ships BREAKING changes in minor bumps (PR #263: useRenderToolRegistry removed,\n' +
          '  render({args}) became partial), so one member arrives red and blocks every routine bump\n' +
          '  batched with it — every week, because Renovate regenerates the branch.',
      );
      assert.ok(group, `${depName} resolves to NO group at all on the ${updateType} track`);
    }
  });
}

test('the copilotkit rule requires dashboard approval, or it re-proposes a red PR every week', () => {
  const rule = packageRules.find((r) => (r.matchPackageNames ?? []).some((p) => p.includes('copilotkit')));
  assert.ok(rule, 'no packageRule mentions @copilotkit at all');
  assert.equal(
    rule.dependencyDashboardApproval,
    true,
    'the copilotkit rule does not require dashboard approval. A breaking upgrade cannot be made green\n' +
      '  by config, so without approval it arrives red every week and spends the weekly PR budget\n' +
      '  (item #218) on an upgrade known to need hand-holding — exactly what the cargo 0.x rule avoids.',
  );
});

test('the copilotkit rule is ordered LAST of the rules that group it', () => {
  const rules = packageRules.filter(
    (rule) => ruleMatches(rule, copilotkitDep('@copilotkit/runtime', 'minor')) && rule.groupName !== undefined,
  );
  assert.ok(rules.length > 0, 'no packageRule assigns @copilotkit/* a groupName at all');

  const last = rules[rules.length - 1];
  assert.ok(
    (last.matchPackageNames ?? []).some((p) => p.includes('copilotkit')),
    'the LAST rule to group @copilotkit/* is\n' +
      `  ${JSON.stringify({ matchManagers: last.matchManagers, groupName: last.groupName })}\n` +
      '  which is a BROAD npm rule, not the copilotkit rule. Later packageRules override earlier ones,\n' +
      '  so a copilotkit rule placed before `js patch/minor` / `js majors` is pulled straight back out —\n' +
      '  the trap that half-bumped the nx pair twice (PR #141, #193) and stranded the Playwright tag (#204).',
  );
});

test('the copilotkit gate leaves the PATCH track routine, so a security patch is not approval-gated', () => {
  // Deliberate, and the reason is not "patches are safe": vulnerabilityAlerts is schedule-exempt so a
  // known-vulnerable dep gets a PR within a day, and approval-gating every track would take that back.
  // The cargo 0.x rule gates `minor` only for the same shape of reason.
  const group = resolvedGroupName(copilotkitDep('@copilotkit/runtime', 'patch'));
  assert.equal(
    group,
    'patch and minor',
    `a @copilotkit/* PATCH resolves to ${JSON.stringify(group)} rather than the routine group.\n` +
      '  Gating the patch track puts a SECURITY remediation behind a human dashboard tick, undoing the\n' +
      '  schedule-exemption vulnerabilityAlerts exists for. Gate the breaking tracks, not this one.',
  );
});

// @ag-ui/* moves ONLY with CopilotKit. @copilotkit/runtime, /core and /shared 1.79.1 pin @ag-ui/client
// EXACTLY at 1.0.2, and the BFF hands the app's own HttpAgent to the runtime. Measured 2026-11-14,
// PR #1010: a lone @ag-ui/client 1.0.2 -> 1.0.4 PATCH installed a second copy and mcm-app:typecheck
// failed TS2322 (HttpAgent not assignable to AbstractAgent, separate `_debug` declarations). So unlike
// @copilotkit/* itself, EVERY track is gated — a lone @ag-ui patch cannot be made green.
for (const updateType of ['patch', 'minor', 'major']) {
  test(`an @ag-ui/client ${updateType} bump rides the approval-gated copilotkit branch`, () => {
    const dep = copilotkitDep('@ag-ui/client', updateType);
    assert.equal(
      resolvedGroupName(dep),
      'copilotkit (review individually)',
      `@ag-ui/client resolves to ${JSON.stringify(resolvedGroupName(dep))} on the ${updateType} track.\n` +
        '  CopilotKit pins @ag-ui/client exactly, so bumping the app\'s copy alone installs a second one and\n' +
        '  the BFF stops typechecking (PR #1010). It must share the copilotkit branch.',
    );
    assert.equal(
      resolvedRuleValue(dep, 'dependencyDashboardApproval'),
      true,
      `@ag-ui/client is not approval-gated on the ${updateType} track, so a red lone bump is re-proposed weekly.`,
    );
  });
}

// ---------------------------------------------------------------------------------------------
// test-renderer WAS HELD below 1.3 until React reached 19.3 — feature 081 US5c (PR #798), item #254.
// Feature 087 (SDK 58) brought React 19.3, so the hold is LIFTED (research R12) and these assert it is
// gone: 1.3+ now arrives in the routine groups like any other npm dependency. The guard is updated at
// its cause, not deleted: a ceiling or a private group reappearing here would hold test-renderer again.

const testRendererDep = (updateType) => ({
  manager: 'npm',
  packageFile: 'frontend/mcm-app/package.json',
  depName: 'test-renderer',
  datasource: 'npm',
  updateType,
});

test('(087) test-renderer is no longer held: no ceiling, and the routine group on every track', () => {
  for (const updateType of ['patch', 'minor', 'major']) {
    assert.equal(
      resolvedAllowedVersions(testRendererDep(updateType)),
      null,
      `test-renderer ${updateType} still carries a ceiling. React is on 19.3 since feature 087, so the hold is lifted.`,
    );
    const expected = updateType === 'major' ? 'js majors (review individually)' : 'patch and minor';
    assert.equal(resolvedGroupName(testRendererDep(updateType)), expected, `test-renderer ${updateType} left the routine group`);
  }
});

test('the copilotkit rule does NOT swallow unrelated npm packages', () => {
  // `@tamagui/core` was the third control until feature 081 US10 gave the Tamagui family its own
  // `tamagui` group on purpose (asserted by tamagui-version-lockstep.guard.test.mjs). It is replaced
  // by another routine npm dependency of the app, so this still checks three unrelated packages.
  for (const depName of ['@ai-sdk/openai', 'express', 'axios']) {
    const group = resolvedGroupName(copilotkitDep(depName, 'minor'));
    assert.equal(
      group,
      'patch and minor',
      `${depName} resolves to ${JSON.stringify(group)} — the copilotkit rule has widened past its family.`,
    );
  }
});

test('a cargo 0.x minor bump is treated as breaking, not as routine', () => {
  // For a 0.x crate a MINOR bump is a semver-major in effect, but Renovate classifies it as `minor`
  // and it lands in the routine `cargo deps` group. Measured 2026-08-21, PR #216: base64 0.22 -> 0.23
  // and reqwest 0.12 -> 0.13 arrived as routine. reqwest 0.13 feature-gated RequestBuilder::form, so
  // the integration test targets stopped compiling, and it added a SECOND reqwest to the graph — which
  // backend/mc-service/Cargo.toml's own comment explicitly forbids.
  const zeroVer = { manager: 'cargo', packageFile: 'backend/mc-service/Cargo.toml', depName: 'reqwest', datasource: 'crate', updateType: 'minor', currentVersion: '0.12.28' };
  const oneVer = { ...zeroVer, depName: 'serde', currentVersion: '1.0.228' };

  const zeroGroup = resolvedGroupName(zeroVer);
  const oneGroup = resolvedGroupName(oneVer);

  assert.notEqual(
    zeroGroup,
    oneGroup,
    `a 0.x crate resolves to ${JSON.stringify(zeroGroup)}, the same group as a 1.x crate ` +
      `(${JSON.stringify(oneGroup)}).\n` +
      '  A 0.x minor is a BREAKING change and must not ride in the routine group, where it arrives red\n' +
      '  every week and blocks the genuinely-routine bumps batched with it.',
  );

  const rule = packageRules.find(
    (r) => r.matchManagers?.includes('cargo') && r.matchCurrentVersion !== undefined,
  );
  assert.ok(rule, 'no cargo rule discriminates on matchCurrentVersion, so 0.x cannot be told from 1.x');
  assert.equal(
    rule.dependencyDashboardApproval,
    true,
    'the 0.x cargo rule does not require dashboard approval. Without it these re-propose every week\n' +
      '  and spend the weekly PR budget (item #218) on upgrades known to need hand-holding.',
  );
});

test('reqwest 0.x minors sit in their own approval group, apart from the other cargo 0.x minors', () => {
  // Measured 2026-12-14: axum-keycloak-auth 0.8.4 still requires reqwest ^0.12, so reqwest 0.13 cannot go
  // green, and Renovate approves a whole group or nothing. Sharing the `cargo 0.x breaking` row kept
  // base64 0.23 and metrics 0.25 from ever being proposed. When the hold is lifted (reqwest rejoins the
  // cargo group), update this test to assert the new premise rather than deleting it.
  const dep = (depName, currentVersion) => ({ manager: 'cargo', packageFile: 'backend/mc-service/Cargo.toml', depName, datasource: 'crate', updateType: 'minor', currentVersion });
  const reqwest = dep('reqwest', '0.12.28');
  const base64 = dep('base64', '0.22.1');

  assert.equal(resolvedGroupName(reqwest), 'reqwest 0.x breaking (blocked by axum-keycloak-auth)');
  assert.equal(resolvedGroupName(base64), 'cargo 0.x breaking (review individually)',
    'the reqwest rule has widened past reqwest and pulled another 0.x crate out of the cargo group');
  for (const d of [reqwest, base64]) {
    const approval = packageRules.filter((r) => ruleMatches(r, d) && r.dependencyDashboardApproval !== undefined).at(-1);
    assert.equal(approval?.dependencyDashboardApproval, true, `${d.depName} 0.x minor is no longer approval-gated`);
  }
});

// ---------------------------------------------------------------------------------------------
// hashicorp/vault WAS HELD BELOW 1.19 from PR #289 (2026-08-30) until 081 US8c (2026-10-20), and this is a SECURITY decision, not a
// currency one. Renovate's `docker base images` group proposed 1.18 -> 1.21 and reddened
// `infra-image-scan / infra-image-scan`. Measured with the gate's own criteria
// (`trivy --severity CRITICAL --ignore-unfixed`) against the exact digest the PR pinned:
//
//   vault:1.18  4 findings / 3 unique advisories — ALL THREE allowlisted (seed entries)
//     CVE-2025-68121 (stdlib) · CVE-2026-31789 (libcrypto3, libssl3) · CVE-2026-33186 (grpc)
//   vault:1.21  5 findings / 4 unique advisories — NONE suppressed
//     CVE-2026-31789 (libcrypto3, libssl3) · CVE-2026-33186 (grpc)  ← carried over, still unfixed
//     CVE-2026-33815 · CVE-2026-33816 (github.com/jackc/pgx/v5)     ← NEW in 1.21
//     (CVE-2025-68121 IS cleared by 1.21 — the Go retoolchain — so the bump is net +1 advisory)
//
// TWO independent reasons it went red, and both matter. (1) The three allowlist entries are keyed to
// the regex `hashicorp/vault:1\.18`, which cannot match `hashicorp/vault:1.21@sha256:...` — the
// matcher is an UNANCHORED `new RegExp(e.image).test(f.image)`, which is also why appending a digest
// does NOT break the other entries (`grafana/otel-lgtm:latest`, `opensearchproject/opensearch:2`
// all still match). (2) The two pgx Criticals are genuinely new and
// allowlisted nowhere.
//
// This was ALREADY MEASURED AND WRITTEN DOWN by feature 036, in the allowlist justifications the
// seed entries carry: "Bump to 1.21.4 would clear THIS one (Go retoolchained) but NOT the sibling
// libcrypto3/grpc Crits, and 1.21.4 adds NEW pgx Criticals (Trivy-verified)". The bump walked into a
// documented trap. The standing decision there — "no fully-clean upstream tag yet; internal-only +
// dormant. Re-triage when a clean vault tag ships" — is what this rule now ENFORCES rather than
// merely records.
//
// `allowedVersions` rather than `enabled: false`, deliberately: digest refreshes WITHIN 1.18 are
// still wanted (docker:pinDigests keeps the pin honest), and only the version move is blocked.
// Widening the allowlist to bless 1.21 was rejected — that makes a red gate green by accepting a
// strictly worse image, which is the one thing an allowlist must never be used for.

// UPDATED AT THE CAUSE 2026-10-20 — feature 081 US8c (T063). THE HOLD IS DISCHARGED, and replaced by
// an approval gate rather than by nothing (the opensearch/langfuse shape, feature 071/072). Re-scanned
// with the gate's own criteria (aquasec/trivy:0.74.0, `--severity CRITICAL --ignore-unfixed`, DB
// 2026-10-19), the newest tag of each line:
//
//   vault:1.18    (current)  3 unique fixable Criticals — stdlib, libcrypto3/libssl3, grpc (all seed-allowlisted)
//   vault:1.21.4  (newest 1.x, community 1.x ends here)  4 — libcrypto3/libssl3, grpc, pgx ×2 (unchanged since #289)
//   vault:2.2.0   (newest 2.x)  ZERO Criticals of any kind — libcrypto3 3.5.8-r0, grpc v1.83.2, pgx v5.10.0,
//                 stdlib go1.27.2. It clears libcrypto3 + grpc WITHOUT adding pgx: the lift condition the
//                 `<1.19` rule's own description named.
//
// So the refs moved to 2.2, the three `hashicorp/vault:1\.18` seed allowlist entries were DELETED (they
// would match nothing — an UNMATCHED entry fails the gate), and the ceiling was lifted. The real
// requirement was never "never move vault", it was "not by accident into a worse image" — the scan gate
// now carries the second half (no vault entry is allowlisted, so any new fixable Critical blocks), and a
// MAJOR (a raft-storage, stateful move) needs a dashboard tick. A hold replaced by nothing and a hold
// replaced by an approval gate look identical from the absence of `allowedVersions`, so the successor
// is what is asserted.
const vaultDep = (updateType) => ({
  manager: 'docker-compose', datasource: 'docker', depName: 'hashicorp/vault', updateType,
});

test('(081 US8c) the vault hold is DISCHARGED — replaced by approval on a major, not by nothing', () => {
  for (const updateType of ['patch', 'minor', 'major']) {
    assert.equal(
      resolvedAllowedVersions(vaultDep(updateType)),
      null,
      `vault ${updateType} still carries a version ceiling — the refs are on 2.2 (scan-clean, T063), so a ` +
        'ceiling now blocks the version actually deployed.',
    );
  }
  assert.equal(
    resolvedRuleValue(vaultDep('major'), 'dependencyDashboardApproval'),
    true,
    'a vault MAJOR no longer requires dashboard approval. Vault persists raft storage in prod, and the last ' +
      'unreviewed vault move (PR #289, 1.18 -> 1.21) walked into a strictly worse image.',
  );
  for (const updateType of ['patch', 'minor']) {
    assert.equal(
      resolvedRuleValue(vaultDep(updateType), 'dependencyDashboardApproval'),
      undefined,
      `a vault ${updateType} requires dashboard approval — the within-major stream is the security patch ` +
        'stream for the running image, and the infra-image-scan gate already blocks a worse one.',
    );
  }
});

test('(081 US8c) the premise of the lift still holds: vault refs are on 2.x, digest-pinned, and nothing allowlists vault', () => {
  // The lift is justified ONLY by the scan of the 2.x line. If a ref drifts back to 1.x, the ceiling's
  // reason returns; if a vault allowlist entry reappears, the scan gate no longer carries the hold.
  for (const file of [
    'infrastructure-as-code/docker/vault/compose.yaml',
    'infrastructure-as-code/docker/vault/compose.prod.yaml',
  ]) {
    const refs = [...readFileSync(resolve(REPO_ROOT, file), 'utf8').matchAll(/image:\s*(hashicorp\/vault:\S+)/g)].map((m) => m[1]);
    assert.equal(refs.length, 1, `${file} should carry exactly one hashicorp/vault ref, found ${refs.length}`);
    assert.match(refs[0], /^hashicorp\/vault:2\.\d+(\.\d+)?@sha256:[0-9a-f]{64}$/,
      `${file}: ${refs[0]} is not a digest-pinned 2.x ref — the hold was lifted on the 2.x scan alone.`);
  }
  const allowlist = parseYaml(readFileSync(resolve(REPO_ROOT, 'security/infra-images/allowlist.yaml'), 'utf8')) ?? [];
  const vaultEntries = allowlist.filter((e) => /vault/.test(String(e?.image)));
  assert.deepEqual(vaultEntries, [],
    'security/infra-images/allowlist.yaml suppresses a vault finding again — with the ceiling lifted, the ' +
      'scan gate is the ONLY thing stopping a worse vault image, and an allowlist entry switches it off.');
});

// UPDATED AT THE CAUSE, item #407 (2026-09-10). This control used to name
// `opensearchproject/opensearch` among the images with no ceiling. That image now has one of its own
// (`<3`), so the assertion had to change — but NOT by deleting it, and not by weakening it to "has
// some ceiling". The property being controlled is that VAULT's hold has not widened past vault, so
// opensearch is replaced by images that genuinely carry no ceiling, and the images that now do carry
// one are asserted to carry the RIGHT one in their own tests below. A control that quietly drops the
// case that broke it stops being a control.
test('the vault hold does NOT leak onto other docker images — the control', () => {
  for (const depName of ['postgres', 'redis', 'quay.io/keycloak/keycloak', 'grafana/otel-lgtm', 'caddy']) {
    assert.equal(
      resolvedAllowedVersions({ manager: 'docker-compose', datasource: 'docker', depName, updateType: 'minor' }),
      null,
      `${depName} picked up vault's version hold — the rule has widened past its own image.`,
    );
  }
  // 081 US8c: the vault rule's successor is a MAJOR approval gate. It must not widen either — caddy and
  // otel-lgtm are stateless and their majors are deliberately not approval-gated.
  for (const depName of ['caddy', 'grafana/otel-lgtm']) {
    assert.equal(
      resolvedRuleValue({ manager: 'docker-compose', datasource: 'docker', depName, updateType: 'major' }, 'dependencyDashboardApproval'),
      undefined,
      `${depName} picked up vault's major-approval gate — the rule has widened past its own image.`,
    );
  }
});

// opensearch and langfuse were BOTH held pending item #407 — a stateful major whose only argument for
// moving is a CVE. The ceiling is asserted on the RESOLVED value, per the rule this file states for
// itself: in every half-bump this repository has paid for, a mechanism existed that looked sufficient
// and was silently overridden by a later, broader packageRule.
//
// UPDATED AT THE CAUSE 2026-09-13 — the two holds no longer have the same shape, and that asymmetry is
// now the thing worth asserting.
//
//   opensearch  STILL HELD at <3. Its Phase 0 gate cleared only ONE of its two advisories: the
//               bcprov seed-baseline entry is gone on 3.x, the netty one is present on 2.x and 3.x
//               alike. The call is open — specs/071-opensearch-3-major/research.md.
//   langfuse    DISCHARGED. Its gate cleared cleanly (`next: 16.3.3`, the fixed version), the images
//               moved to :4, and both suppressions were deleted in the same change.
//
// The langfuse ceiling was not simply removed. `allowedVersions` said never; the real requirement was
// always "not by accident", so the next langfuse MAJOR now needs a dependency-dashboard tick instead.
// These tests assert that successor, because a hold replaced by nothing and a hold replaced by an
// approval gate look identical from the absence of `allowedVersions`.
const heldImage = (depName, updateType) => ({
  manager: 'docker-compose', datasource: 'docker', depName, updateType,
});

test('(071) the opensearch hold is DISCHARGED — replaced by approval, not by nothing', () => {
  // Both holds are now lifted, and both were REPLACED rather than removed. A hold deliberately
  // discharged and a hold someone deleted are indistinguishable from the absence of `allowedVersions`,
  // so the successor gate is what gets asserted.
  for (const updateType of ['patch', 'minor', 'major']) {
    assert.equal(
      resolvedAllowedVersions(heldImage('opensearchproject/opensearch', updateType)),
      null,
      `opensearch ${updateType} still carries a version ceiling — feature 071 moved the image to 3.x, so a ` +
        'ceiling below 3 now blocks the version that is actually deployed.',
    );
  }
  assert.equal(
    resolvedRuleValue(heldImage('opensearchproject/opensearch', 'major'), 'dependencyDashboardApproval'),
    true,
    'an opensearch MAJOR no longer requires dashboard approval. ADR-0002 exists because a stateful major ' +
      'landing in a Friday window with a CVE argument attached is how a data migration gets waved through.',
  );
  assert.equal(
    resolvedRuleValue(heldImage('opensearchproject/opensearch', 'patch'), 'dependencyDashboardApproval'),
    undefined,
    'an opensearch PATCH requires dashboard approval — the within-major patch stream IS the security patch ' +
      'stream for the running image and must stay automatic.',
  );
});

test('(072) the langfuse hold is DISCHARGED — replaced by approval, not by nothing', () => {
  // Two different states produce no `allowedVersions`: a hold deliberately discharged, and a hold
  // someone deleted. They must not be indistinguishable, which is why the successor is asserted.
  for (const depName of ['langfuse/langfuse', 'langfuse/langfuse-worker']) {
    for (const updateType of ['patch', 'minor', 'major']) {
      assert.equal(
        resolvedAllowedVersions(heldImage(depName, updateType)),
        null,
        `${depName} ${updateType} still carries a version ceiling — feature 072 moved the images to :4, ` +
          'so a ceiling below 4 now blocks the version that is actually deployed.',
      );
    }
    assert.equal(
      resolvedRuleValue(heldImage(depName, 'major'), 'dependencyDashboardApproval'),
      true,
      `${depName} major no longer requires dashboard approval. ADR-0002 exists because a stateful major ` +
        'landing in a Friday window with a CVE argument attached is how a data migration gets waved ' +
        'through; the approval gate is what replaced the ceiling.',
    );
    assert.equal(
      resolvedRuleValue(heldImage(depName, 'patch'), 'dependencyDashboardApproval'),
      undefined,
      `${depName} patch requires dashboard approval — the within-major patch stream IS the security ` +
        'patch stream for the running image and must stay automatic.',
    );
  }
});

test('(407) the hold blocks the MAJOR but still admits patches and digest refreshes', () => {
  // The whole reason this is `allowedVersions` and not `enabled: false`: the within-major patch
  // stream IS the security patch stream for the images actually running, and blocking it would
  // trade one suppressed Critical for an unpatchable image.
  // BOTH halves are gone now: langfuse was discharged by feature 072 and opensearch by feature 071, and
  // each is asserted in its own test above. What remains worth pinning is that NO ceiling survives on the
  // two images that are now deployed past it — a stale `<3` or `<4` would block the running version.
  for (const depName of ['opensearchproject/opensearch', 'langfuse/langfuse', 'langfuse/langfuse-worker']) {
    assert.equal(
      resolvedAllowedVersions(heldImage(depName, 'minor')),
      null,
      `${depName} still carries a ceiling, which would now block the version actually deployed`,
    );
  }
});

test('(407) both halves of langfuse still resolve IDENTICALLY — they share a database', () => {
  // The ceiling is gone but the PAIRING is not, and it was never about the ceiling: the server and the
  // worker are one deployment against one database, so a major on one without the other is a broken
  // stack rather than an untidy half-bump. Asserted on the successor gate as well as the ceiling, so
  // the two halves cannot drift apart through whichever mechanism is current.
  for (const key of ['allowedVersions', 'dependencyDashboardApproval']) {
    assert.equal(
      resolvedRuleValue(heldImage('langfuse/langfuse', 'major'), key),
      resolvedRuleValue(heldImage('langfuse/langfuse-worker', 'major'), key),
      `the langfuse server and worker resolve to DIFFERENT ${key}. They are one deployment sharing one\n` +
        '  database, so a major on one without the other is a broken stack, not an untidy half-bump.',
    );
  }
});

test('(407) the opensearch/langfuse holds do NOT leak onto other docker images — the control', () => {
  for (const depName of ['postgres', 'redis', 'clickhouse/clickhouse-server', 'quay.io/keycloak/keycloak', 'grafana/otel-lgtm']) {
    assert.equal(
      resolvedAllowedVersions(heldImage(depName, 'major')),
      null,
      `${depName} picked up the item #407 hold — the rule has widened past its own images.\n` +
        '  clickhouse is in this list on purpose: it rides the same `docker base images (major)` group\n' +
        '  that prompted the hold, so a rule keyed to the group rather than the image would catch it here.',
    );
  }
});

// Feature 120 (proposal #1269, research R4). The dashboard's `postgres v19` row was a bump of the ONE line in
// infrastructure-as-code/docker/postgres/Dockerfile — which every database built — to 19, under the image name
// mcm-postgres:18. Ticked, it would have moved five production databases at once onto a server that refuses their
// data volumes. The databases instead moved one stack at a time to mcm-postgres:19, built from its own directory,
// and the 18 Dockerfile was held below 19 meanwhile.
//
// UPDATED AT THE CAUSE — feature 120 US6. Every database runs 19 and the 18 Dockerfile is deleted, so its hold is
// discharged with it. Asserted as a SUCCESSOR, not as an absence (the item #407 lesson above): no rule may still
// name the deleted file, the 19 Dockerfile carries no ceiling (its 19.x patches and digests flow), and its next
// major — 20, the same data migration again — still waits for a dashboard tick.
const postgresDockerfile = (packageFile, updateType) => ({
  manager: 'dockerfile', datasource: 'docker', depName: 'postgres', packageName: 'postgres', packageFile, updateType,
});

test('(120 US6) the 18 Dockerfile hold is discharged with its file; the 19 Dockerfile is patch-automatic and major-gated', () => {
  const stale = (config.packageRules ?? []).filter((r) =>
    (r.matchFileNames ?? []).some((f) => f === 'infrastructure-as-code/docker/postgres/Dockerfile'));
  assert.deepEqual(stale.map((r) => r.allowedVersions ?? r.description?.[0]), [],
    'a Renovate rule still names infrastructure-as-code/docker/postgres/Dockerfile, deleted by feature 120 US6');
  for (const updateType of ['patch', 'minor', 'major']) {
    assert.equal(
      resolvedAllowedVersions(postgresDockerfile('infrastructure-as-code/docker/postgres-19/Dockerfile', updateType)),
      null,
      `the mcm-postgres:19 Dockerfile carries a version ceiling (${updateType}): its patch stream must flow`,
    );
  }
  assert.equal(
    resolvedRuleValue(postgresDockerfile('infrastructure-as-code/docker/postgres-19/Dockerfile', 'major'), 'dependencyDashboardApproval'),
    true,
    'a postgres major on the 19 Dockerfile is no longer approval-gated: the next major is a data migration too',
  );
  assert.equal(
    resolvedRuleValue(postgresDockerfile('infrastructure-as-code/docker/postgres-19/Dockerfile', 'patch'), 'dependencyDashboardApproval'),
    undefined,
    'a postgres PATCH on the 19 Dockerfile requires approval: the patch stream is the security stream and stays automatic',
  );
});

// python's MINOR is a TOOLCHAIN decision, not a base-image sweep — decided 2026-09-05 on PR #362.
// The first `docker base images` PR after the timestamp fixes moved all eight `FROM python:3.13-slim`
// lines (agent gateway + three MCP servers, build and runtime stages) to 3.14-slim. Renovate was within
// bounds — every pyproject says `requires-python >=3.13` — but `.python-version` stayed 3.13 and the four
// uv.lock files were resolved on 3.13, so production would have run a different interpreter than the
// one the code is developed and locked against. The move happens deliberately, with `.python-version`
// and a re-lock, under a spec (backlog item filed the same day); until then the image is held at the
// pinned minor. `allowedVersions` rather than `enabled: false`, exactly as for vault: the weekly digest
// REFRESH of 3.13-slim is wanted (that is the security patch stream), only the minor move is blocked.
// RAISE THE CEILING when `.python-version` moves — the two must agree, and this guard is the reminder.
// T004 (feature 067) — the SAME dependency is seen by three managers, so every assertion below has to
// be runnable for each of them rather than for `dockerfile` alone. `pyenv` reads `.python-version` and
// `dockerfile` reads the eight `FROM` lines; both emit depName `python` on the DOCKER datasource
// (renovate@44 `modules/manager/pyenv/extract.js`), which is what makes them one dependency and is why
// a rule keyed on datasource+packageName reaches both. `docker-compose` has no python site today and is
// modelled so that adding one cannot silently fall back into the routine base-image sweep.
const pythonDep = (manager, updateType, packageFile = 'agents/movie-assistant/Dockerfile') => ({
  manager, datasource: 'docker', depName: 'python', packageName: 'python', packageFile, updateType,
});
const pythonImage = (updateType, packageFile = 'agents/movie-assistant/Dockerfile') =>
  pythonDep('dockerfile', updateType, packageFile);
const pythonPin = (updateType) => pythonDep('pyenv', updateType, 'agents/movie-assistant/.python-version');
// Feature 117 US3: the interpreter's group. Off the major track the pin and every python image ride the routine
// `docker images` group TOGETHER; on the major track they share `python major`. Either way, one group per track.
const interpreterGroup = (updateType) => (updateType === 'major' ? 'python major' : 'docker images');

test('the python base image is held at the pinned minor on every update track', () => {
  const pinned = readFileSync(resolve(REPO_ROOT, 'agents/movie-assistant/.python-version'), 'utf8').trim();
  const m = /^(\d+)\.(\d+)$/.exec(pinned);
  assert.ok(m, `.python-version is '${pinned}', not a MAJOR.MINOR pin`);
  const ceiling = `<${m[1]}.${Number(m[2]) + 1}`;
  // Feature 067: run this for the pyenv PIN as well as the dockerfile images. The ceiling exists to
  // keep the two equal, so proving it reaches the images while saying nothing about the pin's own site
  // would leave exactly half the invariant unguarded — and the pin is the half that decides.
  for (const updateType of ['patch', 'minor', 'major']) {
    for (const [label, dep] of [['pin', pythonPin(updateType)], ['image', pythonImage(updateType)]]) {
      assert.equal(
        resolvedAllowedVersions(dep),
        ceiling,
        `python ${label} ${updateType} resolves allowedVersions ${JSON.stringify(resolvedAllowedVersions(dep))}, ` +
          `expected '${ceiling}' from .python-version=${pinned}.\n` +
          '  Without it a base-image sweep chooses the interpreter minor for four services while the\n' +
          '  toolchain pin and the uv.lock files stay behind (PR #362, 2026-09-05).',
      );
    }
  }
});

// Feature 067. Two assertions in OPPOSITE directions, and both are needed.
//
// The CONTROL: the interpreter group must not widen past the interpreter. A rule keyed on
// datasource+packageName is one careless edit away from claiming every docker image, and the symptom
// would be silent — unrelated images quietly rerouted out of the sweep a reviewer expects them in.
//
// The COVERAGE: `docker-compose` has NO python site in this repository today (nothing under
// infrastructure-as-code/ references the python image). It is asserted precisely BECAUSE no lookup can
// exercise it: a python image added to a compose file later must join the interpreter group rather than
// fall back into `docker base images`. This is also the reason the rule carries no `matchManagers` —
// narrowing it to pyenv+dockerfile would pass every assertion here except this one.
// Feature 067 — the fourth python site, and a DELIBERATE divergence recorded rather than done silently
// (the shape renovate.json already uses for backend/mc-service/Dockerfile's `rust:alpine3.21`).
//
// Each of the four pyproject.toml files declares `requires-python = ">=3.13"`, which renovate's pep621
// manager extracts as depName `python` on the PYTHON-VERSION datasource — same name as the interpreter,
// different dependency. It is a FLOOR, not a pin: `>=3.13` already admits 3.14, so it needs no change
// when the interpreter moves, and joining it to the toolchain group would convert a compatibility
// statement into a deployment decision.
//
// It is excluded today by the datasource difference alone — which is exactly why it is asserted here.
// An exclusion that holds by coincidence is one edit to `matchDatasources` away from not holding, and
// nothing would report it. Backlog item #366 named three python sites; this is the fourth it missed.
// Feature 067, FR-006/FR-011 — the assertion rule resolution CANNOT provide.
//
// A configured ceiling constrains what the BOT proposes and is completely silent about a hand edit —
// and a hand edit is exactly how the deferred 3.13 -> 3.14 move would otherwise have been made. So
// this reads the real files: the eight `FROM python:` tags must name the same minor as the pin, and
// they must all carry ONE digest. Modelled on 'the devcontainer bakes the SAME Rust the workflows
// resolve' above, which exists for the identical reason.
const PYTHON_IMAGE_DOCKERFILES = [
  'agents/movie-assistant/Dockerfile',
  'mcp-servers/movie-mcp/Dockerfile',
  'mcp-servers/spreadsheet-mcp/Dockerfile',
  'mcp-servers/web-api-mcp/Dockerfile',
];

/** Every `FROM python:<tag>@<digest>` in the four service images, with the file it came from. */
function pythonImageRefs() {
  const refs = [];
  for (const file of PYTHON_IMAGE_DOCKERFILES) {
    const text = readFileSync(resolve(REPO_ROOT, file), 'utf8');
    for (const m of text.matchAll(/^FROM\s+python:(\S+?)(?:@(sha256:[a-f0-9]{64}))?\s/gm)) {
      refs.push({ file, tag: m[1], digest: m[2] ?? null });
    }
  }
  return refs;
}

test('every python image tag agrees with the pin in .python-version', () => {
  const pinned = readFileSync(resolve(REPO_ROOT, 'agents/movie-assistant/.python-version'), 'utf8').trim();
  const refs = pythonImageRefs();
  // The count is asserted first: a regex that silently matched nothing would make every assertion
  // below vacuously true, which is the failure mode this whole test exists to catch.
  assert.equal(
    refs.length,
    8,
    `found ${refs.length} python image references across ${PYTHON_IMAGE_DOCKERFILES.length} Dockerfiles, expected 8.\n` +
      '  Either a service was added/removed (update this list) or the pattern stopped matching.',
  );
  const disagreeing = refs.filter((r) => !r.tag.startsWith(`${pinned}-`));
  assert.deepEqual(
    disagreeing.map((r) => `${r.file}: python:${r.tag}`),
    [],
    `.python-version pins ${pinned} but these image references name a different minor.\n` +
      '  Development and production would run different interpreters — the drift PR #362 introduced\n' +
      '  (2026-09-05) and item #366 exists to make impossible.',
  );
});

test('all eight python image references carry ONE identical digest', () => {
  const refs = pythonImageRefs();
  const undigested = refs.filter((r) => r.digest === null);
  assert.deepEqual(
    undigested.map((r) => `${r.file}: python:${r.tag}`),
    [],
    'a python image reference lost its digest pin, so the tag is no longer content-addressed.',
  );
  const digests = new Set(refs.map((r) => r.digest));
  assert.equal(
    digests.size,
    1,
    `the eight python references carry ${digests.size} different digests: ${[...digests].join(', ')}.\n` +
      '  One tag resolving to several images means the four services do not run the same interpreter\n' +
      '  build, which no version-level check would ever notice.',
  );
});

test('the requires-python FLOOR acquires neither the interpreter group nor its ceiling', () => {
  const floor = {
    manager: 'pep621', datasource: 'python-version', depName: 'python', packageName: 'python',
    packageFile: 'agents/movie-assistant/pyproject.toml', updateType: 'minor',
  };
  assert.equal(
    resolvedAllowedVersions(floor),
    null,
    `the requires-python floor picked up ceiling ${JSON.stringify(resolvedAllowedVersions(floor))}.\n` +
      '  A floor is a range, not a pin; bounding it above would stop declaring what the code supports.',
  );
  assert.ok(
    !['python major', 'docker images'].includes(resolvedGroupName(floor)),
    'the requires-python floor was captured by the interpreter group.\n' +
      '  It must stay out: moving the interpreter does not change what the services SUPPORT.',
  );
});

test('the python toolchain group does NOT widen onto other docker images — the control', () => {
  // Feature 117: off the major track every docker image shares `docker images` by design, so the control is the
  // major track, where the interpreter has its own group.
  for (const depName of ['node', 'postgres', 'redis', 'ghcr.io/astral-sh/uv', 'hashicorp/vault']) {
    const dep = { ...pythonImage('major'), depName, packageName: depName };
    assert.notEqual(
      resolvedGroupName(dep),
      'python major',
      `${depName} was captured by the python toolchain group — the rule has widened past its own dependency.`,
    );
  }
});

test('a python image in ANY file joins the interpreter group, including a compose file with no site today', () => {
  const dep = pythonDep('docker-compose', 'minor', 'infrastructure-as-code/docker/hypothetical/compose.yaml');
  assert.equal(
    resolvedGroupName(dep),
    interpreterGroup('minor'),
    'a python image seen by the docker-compose manager does not share the interpreter pin\'s group.\n' +
      '  The interpreter group must not be scoped by manager: a python image added to a compose file\n' +
      '  would then have its minor chosen by a base-image sweep, which is exactly PR #362.',
  );
});

test('the python hold does NOT leak onto other docker images — the control', () => {
  for (const depName of ['node', 'postgres', 'redis', 'ghcr.io/astral-sh/uv']) {
    const dep = { ...pythonImage('minor'), depName, packageName: depName };
    assert.equal(resolvedAllowedVersions(dep), null, `${depName} picked up python's version hold`);
  }
});

// UPDATED AT THE CAUSE, feature 067 (item #366). This test used to assert that python rode the
// `docker base images` group. That was the interim state after PR #362 and this feature deliberately
// reverses it: an interpreter minor decided inside a sweep of unrelated infrastructure images is a
// decision nobody made. The test is NOT deleted — the half that matters, that a digest refresh is
// never stranded, is the #350 protection and is kept here and hardened below.
test('a python VERSION update leaves the base-image sweep for its own group', () => {
  // Feature 117: the interpreter's minor now rides `docker images` WITH its pin (one group per track, asserted
  // below); the digest refresh still never shares that branch.
  assert.equal(resolvedGroupName(pythonImage('minor')), interpreterGroup('minor'));
  assert.equal(resolvedGroupName(pythonPin('minor')), interpreterGroup('minor'));
  assert.equal(resolvedGroupName(pythonImage('digest')), 'digest pins');
});

// Feature 067 — THE ORDERING GUARD, and the only check that catches it.
//
// The `python toolchain` rule must sit AFTER `docker base images` and BEFORE `docker digest pins`.
// Measured 2026-09-07 across three local `RENOVATE_DRY_RUN=lookup` runs differing only in that rule's
// position: placed AFTER `docker digest pins`, all eight digest refreshes migrate off
// `renovate/docker-digest-pins` (branch tally 37 -> 29) onto `renovate/python-toolchain` (9 -> 17),
// where they share a branch AND the `${packageFile}:${depName}:${currentValue}` de-duplication key
// with the eight minor updates. That is the condition items #308 and #350 measured as a SILENT drop —
// the python base image digest then never refreshes, and nothing reports it.
//
// A reorder is invisible to renovate-config-validator, to CI, and to a reading of the diff. This test
// is the whole defence. Do not weaken it to "the rule exists".
test('a python DIGEST refresh keeps its own branch, whatever the version track is doing', () => {
  for (const updateType of ['digest', 'pinDigest']) {
    assert.equal(
      resolvedGroupName(pythonImage(updateType)),
      'digest pins',
      `python ${updateType} resolves group ${JSON.stringify(resolvedGroupName(pythonImage(updateType)))}, ` +
        "expected 'digest pins'.\n" +
        '  If this says `python toolchain`, the toolchain rule has been ordered AFTER the digest-pin\n' +
        '  rule and the two updates now collide on one branch — the #308/#350 silent drop, which\n' +
        '  left the python base image digest never refreshing at all.',
    );
  }
});

// The interpreter is ONE dependency across two managers, so a group that reaches only one half is the
// half-bump this repository has already paid for four times (nx #141/#193, Playwright #204, pnpm #225).
// Asserting `dockerfile` alone would prove nothing about the pin, which is the site that decides.
test('the interpreter pin and every python image move in ONE group, on every version track', () => {
  for (const updateType of ['patch', 'minor', 'major']) {
    for (const [label, dep] of [['pyenv pin', pythonPin(updateType)], ['dockerfile image', pythonImage(updateType)]]) {
      assert.equal(
        resolvedGroupName(dep),
        interpreterGroup(updateType),
        `the ${label} resolves group ${JSON.stringify(resolvedGroupName(dep))} on the ${updateType} track, ` +
          `expected ${JSON.stringify(interpreterGroup(updateType))}.\n` +
          '  Without it the interpreter minor for four services arrives inside `docker base images`,\n' +
          '  alongside node/postgres/mongo — which is how PR #362 chose it (2026-09-05).',
      );
    }
  }
});

test('vault still rides the routine docker group (`docker images` since feature 117), so a digest refresh is not stranded', () => {
  // Written for the `<1.19` hold (which blocked a VERSION move, not the image) and kept after its lift
  // (081 US8c): if this ever resolves to null, vault has fallen out of the grouped PR and its digest pin
  // would drift alone.
  assert.equal(resolvedGroupName(vaultDep('patch')), 'docker images');
});

// ---------------------------------------------------------------------------------------------
// THE EIGHT FORMERLY-FLOATING INFRA IMAGES — feature 063 / item #297.
//
// THE DEFECT. `docker:pinDigests` gives reproducibility but not a VERSION. Eight third-party infra
// images were referenced as `:latest`, `:latest-debug`, or with no tag at all, so Renovate had
// nothing to order and filed every change as `updateType: digest`. Two consequences, both measured:
// a rebuild that crossed a major was indistinguishable from a security patch at review time, and an
// allowlist entry keyed to a floating ref could never be discharged by an upgrade, because the key
// matches for ever.
//
// WHAT IS ASSERTED, AND WHY IT IS NOT A FIXTURE. The `from` version of every row below is read out
// of the COMPOSE FILES THEMSELVES, not declared here. That is what makes this a test: today those
// files say `latest`, which parses to no version under any scheme, so `updateType()` returns
// `digest` and every row fails. It also means a future revert to a floating tag reddens this file
// rather than passing quietly against a stale constant.
//
// The `to` versions ARE synthetic, deliberately — asserting what Renovate would propose requires its
// network step, and a guard that pretended to know the next published tag would be asserting its own
// fixture. The property under test is the CLASSIFICATION of a move, which is pure.

const INFRA_COMPOSE_FILES = [
  'infrastructure-as-code/docker/keycloak/compose.yaml',
  'infrastructure-as-code/docker/observability/compose.yaml',
  'infrastructure-as-code/docker/observability/compose.prod.yaml',
];

/**
 * Every third-party `image:` reference in those files as { repository, tag, location }.
 *
 * The ref grammar is the same one scripts/infra-image-scan.mjs had to be corrected for (item #297's
 * first half): strip `@<digest>` FIRST, and treat a colon as a tag separator only when it falls
 * after the last `/`, or `host:5000/repo` parses its registry PORT as the tag. Reimplemented here
 * rather than imported so this guard does not start depending on the scanner it sits beside.
 */
function infraComposeRefs() {
  const refs = [];
  for (const file of INFRA_COMPOSE_FILES) {
    const lines = readFileSync(resolve(REPO_ROOT, file), 'utf8').split(/\r?\n/);
    lines.forEach((l, i) => {
      const m = /^\s*image:\s*["']?([^"'#\s]+)/.exec(l);
      if (!m || m[1].includes('${')) return;
      const withoutDigest = m[1].split('@')[0];
      const lastColon = withoutDigest.lastIndexOf(':');
      const lastSlash = withoutDigest.lastIndexOf('/');
      const hasTag = lastColon > lastSlash;
      refs.push({
        repository: hasTag ? withoutDigest.slice(0, lastColon) : withoutDigest,
        tag: hasTag ? withoutDigest.slice(lastColon + 1) : 'latest', // no tag IS `latest`
        location: `${file}:${i + 1}`,
      });
    });
  }
  return refs;
}

const composeRefs = infraComposeRefs();
const tagsFor = (repository) => composeRefs.filter((r) => r.repository === repository).map((r) => r.tag);

const dockerDep = (depName, updateType = 'minor') => ({
  manager: 'docker-compose', datasource: 'docker', depName, updateType,
});

/**
 * Parse a docker tag to { major, minor, patch } under a resolved versioning scheme, or `null` when
 * the tag carries no orderable version. **`null` is the whole defect**: `latest` parses to null
 * under every scheme, which is precisely why Renovate can only call the change a digest.
 */
function parseTag(tag, versioning) {
  if (versioning === null) {
    // Renovate's `docker` default. The optional `-<suffix>` is its compatibility stream — a
    // `1.20.1-debug` tag is version 1.20.1 within the `debug` stream, and only ever compares
    // against other `-debug` tags. Covers every semver-shaped tag this repository uses.
    const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-.+)?$/.exec(tag);
    return m ? { major: +m[1], minor: +m[2], patch: +m[3] } : null;
  }
  if (versioning.startsWith('regex:')) {
    const m = new RegExp(versioning.slice('regex:'.length)).exec(tag);
    if (!m?.groups) return null;
    // renovate@44's regex versioning requires at least one of major/minor/patch and treats an absent
    // group as zero. All three are present in the scheme this repository declares.
    return { major: +(m.groups.major ?? 0), minor: +(m.groups.minor ?? 0), patch: +(m.groups.patch ?? 0) };
  }
  throw new Error(`versioning scheme '${versioning}' is not modelled — extend parseTag() before using it.`);
}

/** The updateType Renovate reports for from -> to. `digest` when either side carries no version. */
function updateType(fromTag, toTag, versioning) {
  const a = parseTag(fromTag, versioning);
  const b = parseTag(toTag, versioning);
  if (!a || !b) return 'digest'; // nothing orderable — an opaque content change
  if (b.major !== a.major) return 'major';
  if (b.minor !== a.minor) return 'minor';
  if (b.patch !== a.patch) return 'patch';
  return 'digest';
}

/**
 * Does a resolved `allowedVersions` permit a tag? Models the `/regex/` form only, and throws on
 * anything else — a range like vault's `<1.19` is a different question, and silently answering
 * "permitted" for a form this helper cannot read is the fail-open shape the whole file avoids.
 */
function allowedVersionsPermits(allowed, tag) {
  if (allowed === null) return true; // unconstrained
  if (allowed.startsWith('/') && allowed.lastIndexOf('/') > 0) {
    return new RegExp(allowed.slice(1, allowed.lastIndexOf('/'))).test(tag);
  }
  // The `<X[.Y[.Z]]` upper bound — the OTHER form renovate.json actually uses (`hashicorp/vault`
  // `<1.19`, `python` `<3.15`, and the item #407 holds `<3` / `<4`). Renovate's docker versioning
  // falls back to npm semver syntax for these and logs it ("Falling back to npm semver syntax"), so
  // the bound is zero-extended: `<3` means `< 3.0.0`, which admits every 2.x and rejects 3.0.0.
  //
  // Added 2026-09-10. Until then this function threw on the npm form, so the vault and python
  // ceilings had only ever been asserted by string equality — nothing checked what they PERMIT.
  // Deliberately still narrow: only a single `<` bound is understood, and anything else keeps
  // throwing rather than silently guessing. A helper that quietly returns true for a form it does
  // not model is a false green in the guard, which is the failure this file exists to prevent.
  const bound = /^<\s*(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(allowed);
  if (bound) {
    const target = [bound[1], bound[2] ?? '0', bound[3] ?? '0'].map(Number);
    const parsed = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(String(tag));
    if (!parsed) return false; // an unorderable tag is not admitted by an ordered bound
    const actual = [parsed[1], parsed[2] ?? '0', parsed[3] ?? '0'].map(Number);
    for (let i = 0; i < 3; i += 1) {
      if (actual[i] !== target[i]) return actual[i] < target[i];
    }
    return false; // exactly equal to an exclusive upper bound
  }
  throw new Error(`allowedVersions '${allowed}' is not a regex or '<' form — extend allowedVersionsPermits().`);
}

// The instrument, before the assertions that lean on it. The `<` branch above was written for the
// item #407 holds and immediately re-used to judge vault and python, so a bug in it would read as
// "the holds are correct" across four rules at once.
test('allowedVersionsPermits models the `<` bound it was just taught — the instrument check', () => {
  const cases = [
    ['<3', '2.19.6', true], ['<3', '2.19.7', true], ['<3', '3.0.0', false], ['<3', '3.1.0', false],
    ['<4', '3.9.9', true], ['<4', '4.0.0', false],
    ['<1.19', '1.18.5', true], ['<1.19', '1.19.0', false], ['<1.19', '1.21.4', false],
    ['<3.15', '3.14.2', true], ['<3.15', '3.15.0', false],
    ['<3', 'v2.9.0', true], // a leading `v` is tolerated, as mailpit's tags carry one
  ];
  for (const [allowed, tag, expected] of cases) {
    assert.equal(
      allowedVersionsPermits(allowed, tag), expected,
      `allowedVersionsPermits(${JSON.stringify(allowed)}, ${JSON.stringify(tag)}) should be ${expected}`,
    );
  }
  assert.throws(
    () => allowedVersionsPermits('>=2 <3', '2.1.0'),
    /extend allowedVersionsPermits/,
    'a compound range must THROW rather than be guessed at — a wrong true here is a false green.',
  );
});

// Contract C1 (specs/063-infra-image-version-pins/contracts/renovate-rules.md). The table's rows are
// WORKED EXAMPLES recorded at pin time; the property they illustrate is that a bump of each image
// classifies as patch/minor/major rather than as an opaque digest. The guard therefore evaluates the
// tag REALLY in the compose files today and synthesises the bump from it.
//
// CORRECTED 2026-09-05 (PR #362). The first version of this guard asserted the row's literal `from`
// tag was present in the compose files ("contract C1 says curlimages/curl is on 8.21.0"). That made
// the FIRST legitimate Renovate bump of any of the six images — curl 8.21.0 -> 8.22.0, the first
// `docker base images` PR after the timestamp fixes — red on `guardrails / naming`, and would have
// done so on every future bump for ever: a guard failing because the thing it protects moved, which
// is the shape AGENTS.md says to fix at the cause, never delete. The classification property was and
// is intact; only the anchor was wrong.
const C1_ROWS = [
  { repository: 'axllent/mailpit', bump: 'major', example: 'v1.31.0 -> v2.0.0' },
  { repository: 'axllent/mailpit', bump: 'minor', example: 'v1.31.0 -> v1.32.0' },
  { repository: 'curlimages/curl', bump: 'patch', example: '8.21.0 -> 8.21.1' },
  { repository: 'grafana/otel-lgtm', bump: 'minor', example: '0.32.0 -> 0.33.0' },
  { repository: 'openpolicyagent/opa', bump: 'major', example: '1.20.1 -> 2.0.0' },
  { repository: 'unleashorg/unleash-server', bump: 'major', example: '8.1.0 -> 9.0.0' },
];

/** Synthesise the tag Renovate would propose for a `bump` of `tag`, keeping its prefix and suffix. */
function bumpTag(tag, bump, versioning) {
  const v = parseTag(tag, versioning);
  if (!v) return null;
  const next =
    bump === 'major' ? { major: v.major + 1, minor: 0, patch: 0 }
    : bump === 'minor' ? { major: v.major, minor: v.minor + 1, patch: 0 }
    : { major: v.major, minor: v.minor, patch: v.patch + 1 };
  // Replace the first x.y.z run in the tag so `v1.31.0` keeps its `v` and `1.20.1-debug` its `-debug`.
  return tag.replace(/\d+\.\d+\.\d+/, `${next.major}.${next.minor}.${next.patch}`);
}

for (const { repository, bump, example } of C1_ROWS) {
  test(`${repository}: a ${bump} bump of the tag in use resolves to update type '${bump}', not an opaque digest (C1 example ${example})`, () => {
    const tags = [...new Set(tagsFor(repository))];
    assert.ok(tags.length > 0, `${repository} is no longer referenced by any compose file — contract C1 names it`);
    for (const from of tags) {
      const versioning = resolvedVersioning(dockerDep(repository, bump));
      assert.notEqual(
        parseTag(from, versioning),
        null,
        `${repository}:${from} carries no orderable version under ${versioning}.\n` +
          '  A floating tag has no version to classify, so every change to this image arrives as\n' +
          '  `updateType: digest` and a major rebuild is indistinguishable from a security patch.',
      );
      const to = bumpTag(from, bump, versioning);
      assert.equal(
        updateType(from, to, versioning),
        bump,
        `${repository} ${from} -> ${to} did not classify as ${bump}.`,
      );
    }
  });
}

test('no formerly-floating infra image resolves to a digest-only update type', () => {
  // The C1 table's last row, applied to every reference rather than to the six it names. `-debug` is
  // included: a variant left floating is still a reference nobody can classify. Two date-tagged
  // object-store images left this list with feature 069 (no longer pulled), and their from-source
  // successor left the repository with feature 080. A stale name here is not harmless: the loop below
  // would silently iterate over nothing for it, which reads as coverage of an image that does not exist.
  const FORMERLY_FLOATING = [
    'axllent/mailpit', 'curlimages/curl', 'grafana/otel-lgtm',
    'openpolicyagent/opa', 'unleashorg/unleash-server',
  ];
  for (const ref of composeRefs.filter((r) => FORMERLY_FLOATING.includes(r.repository))) {
    const versioning = resolvedVersioning(dockerDep(ref.repository));
    assert.notEqual(
      parseTag(ref.tag, versioning),
      null,
      `${ref.repository}:${ref.tag} (${ref.location}) carries no orderable version under ` +
        `${versioning === null ? 'the docker default' : versioning}, so Renovate can only report a\n` +
        '  digest change. This is the defect item #297 was filed for.',
    );
  }
});

// ---------------------------------------------------------------------------------------------
// openpolicyagent/opa MOVES AS ONE UNIT — contract C2/C3, FR-005/FR-006.
//
// This is the ONLY genuine pairing risk in the eight. Two DIFFERENT tags (`1.20.1` and
// `1.20.1-debug`) in two different files under ONE dependency name, so nothing about the file
// layout forces them to move together. curl, otel-lgtm and unleash each carry an IDENTICAL ref in
// both observability files — Renovate sees one dependency with two locations and rewrites both by
// construction — so that shape is asserted ONCE below as a control, not three times as if it were
// three risks.
//
// The half-bump shape this repository has now paid for four times (#194 nx, #204 Playwright, #225
// pnpm, the vault allowlist key in PR #289) is why the assertion is on the RESOLVED value rather
// than on the presence of a rule: in every one of those four, a mechanism existed that looked
// sufficient and was silently overridden by a later, broader rule.

// The pair as the COMPOSE FILES declare it — DERIVED, not written down. This constant used to read
// `['1.20.1', '1.20.1-debug']`, which made every opa bump a guard failure by construction: PR #362
// (1.20.1 → 1.20.2) reddened `guardrails / naming` on precisely the change this guard exists to
// BLESS. A guard that fails because the thing it protects moved correctly teaches the reader to
// edit the guard, which is how the next real half-bump gets waved through.
//
// What is load-bearing is the PAIRING — two refs, one plain and one `-debug`, on the SAME version —
// not which version that happens to be today. So the version is read from the tree and the pairing
// is asserted below. Divergence, a disappeared half, or a third variant still fail, as they must.
const OPA_TAGS = [...new Set(tagsFor('openpolicyagent/opa'))].sort();

test('openpolicyagent/opa is referenced as exactly one plain + one -debug ref on the SAME version', () => {
  assert.equal(
    OPA_TAGS.length,
    2,
    `openpolicyagent/opa resolves to ${OPA_TAGS.length} distinct tag(s) (${JSON.stringify(OPA_TAGS)}), not the ` +
      'plain + -debug pair. Either a ref was dropped, or a third variant was introduced that the ceiling ' +
      'below was never written for.',
  );
  const plain = OPA_TAGS.filter((t) => !t.endsWith('-debug'));
  const debug = OPA_TAGS.filter((t) => t.endsWith('-debug'));
  assert.equal(plain.length, 1, `expected exactly one non-debug opa ref, got ${JSON.stringify(plain)}`);
  assert.equal(debug.length, 1, `expected exactly one -debug opa ref, got ${JSON.stringify(debug)}`);
  assert.equal(
    debug[0],
    `${plain[0]}-debug`,
    `the two opa refs are HALF-BUMPED: ${JSON.stringify(plain[0])} and ${JSON.stringify(debug[0])} are different ` +
      'versions. They are one dependency name to Renovate, so this can only have come from a hand edit — and ' +
      'the two are the same build, so running them at different versions is the defect C2 exists to stop.',
  );
});

test('both openpolicyagent/opa refs resolve to the same group and the same version ceiling', () => {
  for (const updateTypeTrack of ['patch', 'minor', 'major']) {
    const dep = dockerDep('openpolicyagent/opa', updateTypeTrack);
    // Feature 117: majors are not routine (FR-013), so a major is ungrouped. The plain and -debug refs are ONE
    // dependency name with two locations, so even ungrouped they share one branch (the control test below).
    assert.equal(
      resolvedGroupName(dep),
      updateTypeTrack === 'major' ? null : 'docker images',
      `opa (${updateTypeTrack}) fell out of the grouped PR — the plain and -debug refs would then ` +
        'be proposed on separate branches and could land half-bumped.',
    );
    assert.equal(
      resolvedEnabled(dep),
      true,
      `opa (${updateTypeTrack}) is DISABLED — an image excluded from updates cannot be patched at all.`,
    );
  }
  // One dependency name, so one resolved ceiling by construction — asserted because the ceiling is
  // what constrains WHICH tags may be proposed, and a per-variant ceiling would let them diverge.
  const ceilings = new Set(['patch', 'minor', 'major'].map((u) => resolvedAllowedVersions(dockerDep('openpolicyagent/opa', u))));
  assert.equal(ceilings.size, 1, `opa resolves to more than one version ceiling: ${JSON.stringify([...ceilings])}`);
});

test('openpolicyagent/opa may only be proposed the plain and -debug variants it actually uses', () => {
  const allowed = resolvedAllowedVersions(dockerDep('openpolicyagent/opa'));
  assert.notEqual(
    allowed,
    null,
    'openpolicyagent/opa is unconstrained. It publishes 3573 tags including -dev, -rootless and\n' +
      '  -static builds; this repository uses exactly two of them. An unconstrained ceiling lets\n' +
      '  Renovate propose a variant nothing here runs.',
  );

  // Permit-what-is-used rather than deny-what-is-known-bad: a denylist of `-dev`/`-rootless` goes
  // stale the moment upstream invents a third suffix, and C3's pre-release markers are open-ended.
  for (const tag of [...OPA_TAGS, '2.0.0', '2.0.0-debug']) {
    assert.ok(allowedVersionsPermits(allowed, tag), `opa ceiling rejects '${tag}', which is a variant in use (or its successor).`);
  }
  for (const tag of ['1.20.1-dev', '1.20.1-rootless', '1.20.1-static', '1.20.1-static-debug', '1.21.0-rc1', '1.21.0-alpha.1', '1.21.0-beta', 'nightly', 'edge', '1.20.1-debug-static']) {
    assert.ok(!allowedVersionsPermits(allowed, tag), `opa ceiling PERMITS '${tag}', which nothing here runs (FR-006 / contract C3).`);
  }

  // Both refs are really present, in the two files — the pairing itself is asserted by the
  // dedicated test above (it cannot be re-asserted here: OPA_TAGS is now DERIVED from these same
  // refs, so comparing the two would be a tautology that passes on an empty tree).
  assert.equal(
    tagsFor('openpolicyagent/opa').length,
    2,
    'openpolicyagent/opa is no longer referenced exactly twice across the infra compose files — a ceiling ' +
      'guarding refs that are not there proves nothing.',
  );
});

test('the opa ceiling does NOT leak onto other docker images — the control', () => {
  for (const depName of ['postgres', 'redis', 'grafana/otel-lgtm', 'curlimages/curl', 'hashicorp/vault']) {
    const allowed = resolvedAllowedVersions(dockerDep(depName));
    assert.notEqual(
      allowed,
      '/^\\d+\\.\\d+\\.\\d+(-debug)?$/',
      `${depName} picked up opa's variant restriction — the rule has widened past its own image.`,
    );
  }
});

test('the identically-referenced images are one dependency with two locations — the control', () => {
  // Not several risks. Each of these carries the SAME ref string in compose.yaml and compose.prod.yaml,
  // so Renovate rewrites both locations in one go and no configuration is needed to pair them.
  // Asserted so that if someone ever makes local and prod diverge, the claim above stops being true
  // loudly rather than silently.
  //
  // Two date-tagged object-store images left this list with feature 069 and their from-source
  // successor with feature 080. rustfs/rustfs is referenced in THREE files (backups too), so it is
  // asserted separately below rather than squeezed into this two-file shape.
  for (const repository of ['curlimages/curl', 'grafana/otel-lgtm', 'unleashorg/unleash-server']) {
    const tags = new Set(tagsFor(repository));
    assert.equal(
      tags.size,
      1,
      `${repository} carries different tags across the observability files (${JSON.stringify([...tags])}).\n` +
        '  It is no longer structurally paired, and now needs the same explicit handling as opa.',
    );
    assert.equal(tagsFor(repository).length, 2, `${repository} is expected in both observability files`);
    // Unleash left `docker images` for a reviewed group of its own (its minor migrates the prod database): one
    // group either way, so both locations still move in one PR.
    assert.equal(resolvedGroupName(dockerDep(repository)), repository === 'unleashorg/unleash-server' ? 'unleash' : 'docker images');
  }
});

test('the formerly-floating references stay in the routine `docker images` group, Unleash in its own reviewed one', () => {
  // C2's first row. They must not be stranded into per-image PRs on the single CI runner. Feature 117: on the patch
  // and minor tracks; a major is not routine (FR-013) and is proposed on its own. unleashorg/unleash-server is the
  // one exception: its minor migrates the prod database, so it has the reviewed `unleash` group (asserted with
  // keycloak's below) and must not drift back into the group the automerge policy admits.
  for (const updateTypeTrack of ['patch', 'minor']) {
    assert.equal(resolvedGroupName(dockerDep('unleashorg/unleash-server', updateTypeTrack)), 'unleash', `unleash (${updateTypeTrack}) is back in a routine group`);
  }
  for (const repository of ['axllent/mailpit', 'curlimages/curl', 'grafana/otel-lgtm', 'openpolicyagent/opa']) {
    for (const updateTypeTrack of ['patch', 'minor']) {
      assert.equal(resolvedGroupName(dockerDep(repository, updateTypeTrack)), 'docker images', `${repository} (${updateTypeTrack}) is not grouped`);
    }
    assert.ok(!ROUTINE_GROUPS.includes(resolvedGroupName(dockerDep(repository, 'major'))), `${repository} major rides a routine group`);
  }
});

// ---------------------------------------------------------------------------------------------
// rustfs/rustfs — feature 080 (item #560). Upstream, pulled by digest, proposed by Renovate.
//
// Item #560 was a supply chain with NO working update channel: renovate.json carried a rule for the
// previous object-store build, and prose about a customManager that did not exist, so the rule
// matched nothing and nothing ever proposed anything. A RULE is therefore not the property. The property is that Renovate
// EXTRACTS the dependency from every file that pins it — (b) below — and that the rule which governs
// it resolves to the supply-chain cooldown — (a).

const RUSTFS = 'rustfs/rustfs';

test('(080a) a packageRule names rustfs/rustfs, and it resolves to at least the 3-day cooldown', () => {
  const named = packageRules.filter((r) => (r.matchPackageNames ?? []).includes(RUSTFS));
  assert.ok(named.length >= 1, `no packageRule names ${RUSTFS} — its update channel is undeclared (item #560's shape)`);
  const global = resolvedMinimumReleaseAge(dockerDep('some/unrelated-image'));
  const days = (v) => {
    const m = /^(\d+) days?$/.exec(String(v));
    assert.ok(m, `minimumReleaseAge ${JSON.stringify(v)} is not the "<n> days" form this guard models`);
    return Number(m[1]);
  };
  assert.ok(days(global) >= 3, `the global cooldown resolved to ${global}`);
  const own = resolvedMinimumReleaseAge(dockerDep(RUSTFS));
  assert.ok(days(own) >= days(global), `${RUSTFS} resolves to ${own}, shorter than the ${global} global`);
});

test('(080a) rustfs/rustfs is ONE tag across every compose ref, and an orderable one', () => {
  const files = gitTrackedImageFiles(RUSTFS);
  const tags = new Set();
  for (const f of files) {
    for (const m of readFileSync(resolve(REPO_ROOT, f), 'utf8').matchAll(/^\s*image:\s*rustfs\/rustfs:([^@\s]+)@sha256:[0-9a-f]{64}\s*$/gm)) tags.add(m[1]);
  }
  assert.equal(tags.size, 1, `rustfs/rustfs carries different tags: ${JSON.stringify([...tags])}`);
  assert.notEqual(parseTag([...tags][0], resolvedVersioning(dockerDep(RUSTFS))), null, 'the rustfs tag is not orderable');
});

/** Tracked files with an `image:` line naming `repo` — measured from git, not listed by hand. */
function gitTrackedImageFiles(repo) {
  const r = spawnSync('git', ['ls-files', '-z'], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 1 << 26 });
  assert.equal(r.status, 0, r.stderr);
  const re = new RegExp(`^\\s*image:\\s*["']?${repo.replace('/', '\\/')}[:@]`, 'm');
  return r.stdout.split('\0').filter(Boolean)
    .filter((f) => /\.ya?ml$/.test(f))
    .filter((f) => existsSync(resolve(REPO_ROOT, f)) && re.test(readFileSync(resolve(REPO_ROOT, f), 'utf8')));
}

test('(080b) every compose file that pins rustfs/rustfs is VISIBLE to Renovate', () => {
  // Modelled on infra-image-scan.test.mjs's "(412) every compose file carrying an image ref is
  // VISIBLE to Renovate": a manager that matches no file fails silently and looks exactly like a
  // manager with no work.
  const DEFAULT = ['/(^|/)(?:docker-)?compose[^/]*\\.ya?ml$/'];
  const patterns = (config['docker-compose']?.managerFilePatterns ?? DEFAULT).map((p) => {
    const m = /^\/(.*)\/([a-z]*)$/.exec(p);
    assert.ok(m, `managerFilePatterns entry ${JSON.stringify(p)} is not the /regex/ form this guard models`);
    return new RegExp(m[1], m[2]);
  });
  const ignored = (f) => (config.ignorePaths ?? []).some((g) => {
    const re = new RegExp(`^${g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\//g, '(?:.*/)?').replace(/\*\*/g, '.*').replace(/\*/g, '[^/]*')}`);
    return re.test(f);
  });
  const files = gitTrackedImageFiles(RUSTFS);
  assert.ok(files.length >= 3, `the instrument found only ${files.length} file(s) pinning ${RUSTFS}: ${files.join(', ')}`);
  const invisible = files.filter((f) => !patterns.some((re) => re.test(f)) || ignored(f));
  assert.deepEqual(invisible, [], `Renovate never extracts ${RUSTFS} from:\n${invisible.map((f) => `  ${f}`).join('\n')}`);
});

// ---------------------------------------------------------------------------------------------
// TRIVY IS PINNED — item #303, and it is the SAME defect class as item #297.
//
// Both Trivy installs fetched an unpinned install script from a MOVING BRANCH and then installed
// whatever version was latest that day:
//
//   curl -fsSL https://raw.githubusercontent.com/aquasecurity/trivy/main/contrib/install.sh \
//     | sh -s -- -b "$HOME/.local/bin"
//
// Two floating references on one line, in the tool that decides whether a Critical blocks a deploy.
// The script came from `main` and was piped straight into `sh`; no tag was passed, and the script's
// own usage says "If tag is missing, then the latest will be used".
//
// WORSE THAN THE COMPOSE FILES WERE. `docker:pinDigests` at least made the infra images reproducible
// while unclassifiable. This had NEITHER property — no version and no digest underneath it.
//
// The concrete cost, paid during #297: the local sweep that produced the stale-suppression evidence
// ran aquasec/trivy:0.74.0 while CI ran an unknown version, so two scans of byte-identical images
// could not be compared with confidence — purely because one side's scanner had no version.
//
// Asserted on the RESOLVED state rather than on the presence of a version string, because this
// repository has four recorded cases (#194, #204, #225, PR #289) where a mechanism existed, looked
// sufficient, and was silently overridden by something broader.

// Three since spec 084 US3: app-ci's `app-image-scan` scans the PR's images, and must use the scanner
// the deploy gate will, or a green PR says nothing about the deploy.
const TRIVY_WORKFLOWS = [
  '.forgejo/workflows/infra-image-scan.yml',
  '.forgejo/workflows/cd-deploy.yml',
  '.forgejo/workflows/app-ci.yml',
];
const TRIVY_INSTALLER = 'scripts/ci-install-trivy.sh';

/**
 * The Trivy install as configured in one workflow: { present, passesVersion, pipesVendorScript }.
 *
 * Since item #1127 the (version, sha256) pin lives in scripts/ci-install-trivy.sh ALONE, and each
 * workflow calls it with only a <bindir>. A workflow that names a version again has re-grown a second
 * pin — the drift the single source exists to end — so this reports that too.
 */
function trivyInstall(file) {
  const text = readFileSync(resolve(REPO_ROOT, file), 'utf8');
  const executable = text.split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join('\n');
  // The INVOCATION — not a `paths:` filter entry naming the same file.
  const call = /\bbash[ \t]+scripts\/ci-install-trivy\.sh(?:[ \t]+("[^"]*"|'[^']*'|[^\s"']+))*/.exec(executable);
  const args = call
    ? [...call[0].replace(/^\bbash[ \t]+scripts\/ci-install-trivy\.sh/, '').matchAll(/[ \t]+("[^"]*"|'[^']*'|[^\s"']+)/g)].map((m) => m[1])
    : [];
  // The vendor's contrib/install.sh piped into sh: what this replaced. It fetched from get.trivy.dev
  // and exited SILENTLY on a non-200 (PR #929, runs 6696 and 6702), on top of running fetched code.
  const pipesVendorScript = /aquasecurity\/trivy\/[^\s"']*\/contrib\/install\.sh|get\.trivy\.dev/.test(executable);
  return { present: Boolean(call), args, namesVersion: /TRIVY_VERSION|\bv\d+\.\d+\.\d+\b/.test(args.join(' ')) || /TRIVY_VERSION=/.test(executable), pipesVendorScript };
}

for (const file of TRIVY_WORKFLOWS) {
  test(`${file} installs Trivy through ci-install-trivy.sh, which alone holds the pin`, () => {
    const t = trivyInstall(file);
    assert.ok(t.present, `${file} no longer installs Trivy through ${TRIVY_INSTALLER} — update the guard rather than deleting it.`);
    assert.ok(
      !t.pipesVendorScript,
      `${file} runs Trivy's contrib/install.sh again. On a failed download it logs the HTTP status at\n` +
        '  DEBUG level and exits with no message (PR #929), and it is fetched code piped into sh.',
    );
    assert.equal(t.args.length, 1, `${file} passes ${JSON.stringify(t.args)} to ${TRIVY_INSTALLER}; it takes only a <bindir>`);
    assert.ok(
      !t.namesVersion,
      `${file} names a Trivy version again. Item #1127 moved the pin into ${TRIVY_INSTALLER} so the gates and\n` +
        '  the deploy scan cannot disagree — a second pin here would let one move without the other.',
    );
  });
}

test('item #1127: the Trivy pin is a version tag with sha256s taken for THAT version', () => {
  const text = readFileSync(resolve(REPO_ROOT, TRIVY_INSTALLER), 'utf8');
  const v = (name) => new RegExp(`^${name}=(\\S+)$`, 'm').exec(text)?.[1] ?? null;
  assert.match(String(v('TRIVY_VERSION')), /^v\d+\.\d+\.\d+$/, 'the scanner deciding whether a Critical blocks a deploy must be a version someone chose');
  for (const sha of ['TRIVY_SHA256_LINUX_64BIT', 'TRIVY_SHA256_LINUX_ARM64']) {
    assert.match(String(v(sha)), /^[0-9a-f]{64}$/, `${TRIVY_INSTALLER}: ${sha} is not a sha256`);
  }
  assert.equal(
    v('TRIVY_SHA256_FOR'), v('TRIVY_VERSION'),
    `${TRIVY_INSTALLER}: TRIVY_VERSION is ${v('TRIVY_VERSION')} but its checksums were taken for ${v('TRIVY_SHA256_FOR')}.\n` +
      '  Run: node scripts/refresh-pinned-sha256.mjs --write (downloads, hashes, matches the publisher).',
  );
});

test('Renovate tracks the Trivy pin in the installer, and its matchString cannot reach a checksum', () => {
  // A pin with nothing maintaining it trades a floating reference for a rotting one.
  const managers = config.customManagers ?? [];
  const trivy = managers.filter((m) => (m.depNameTemplate ?? '') === 'aquasecurity/trivy');
  assert.equal(trivy.length, 1, 'expected exactly one customManager tracking aquasecurity/trivy');
  assert.equal(trivy[0].datasourceTemplate, 'github-releases', 'Trivy releases are GitHub releases, not an npm package');

  const patterns = trivy[0].managerFilePatterns ?? trivy[0].fileMatch ?? [];
  assert.ok(
    patterns.some((p) => new RegExp(p.replace(/^\/|\/$/g, '')).test(TRIVY_INSTALLER)),
    `the Trivy customManager does not cover ${TRIVY_INSTALLER}, so the pin would rot`,
  );
  // A manager whose matchString misses is indistinguishable from no manager at all (#194).
  const text = readFileSync(resolve(REPO_ROOT, TRIVY_INSTALLER), 'utf8');
  const captured = trivy[0].matchStrings.map((ms) => new RegExp(ms).exec(text)?.groups?.currentValue).filter(Boolean);
  assert.deepEqual(captured, [/^TRIVY_VERSION=(\S+)$/m.exec(text)[1]], `the Trivy customManager must capture TRIVY_VERSION in ${TRIVY_INSTALLER}, and only it`);
  for (const ms of trivy[0].matchStrings) assert.doesNotMatch(ms, /SHA256/, `a Renovate matchString reaches a checksum: ${ms}`);
});

// ── Docker Hub's tag API is capped at TEN pages, and one 403 costs every timestamp ─────────────

test('the Run Renovate step caps Docker Hub tag paging at 10 pages, or every Docker Hub update is pending for ever', () => {
  // MEASURED 2026-09-05 from inside the dev container once hub.docker.com was allowlisted (PR #355):
  // Docker Hub's anonymous /v2/repositories/<repo>/tags API answers 200 for pages 1-10 (page_size 100)
  // and **403 from page 11** — a 1000-tag cap. `library/node` has 9080 tags. Renovate's default
  // `dockerMaxPages` is 20, so on a cold cache (every CI run) it requests page 11, gets 403, and
  // `_getDockerHubTags` returns null — the WHOLE timestamped result for that image is discarded and
  // the datasource falls back to the registry tag list, which carries no timestamps. Under renovate@44's
  // `minimumReleaseAgeBehaviour=timestamp-required` default that makes every Docker Hub tag and digest
  // `pendingChecks` for ever — the reason `docker base images` and `docker digest pins` sat permanently
  // in Pending Status Checks while looking like a 3-day cooldown. With RENOVATE_DOCKER_MAX_PAGES=10 and a
  // fresh cache the same lookup logged zero "no releaseTimestamp" markings and pending became temporal.
  // `dockerMaxPages` is globalOnly, so it cannot live in renovate.json — the env var on this step is
  // the only place it can be set, and this is what keeps it from being tidied away.
  const run = steps.find((s) => typeof s?.run === 'string' && /npx --yes\b.*\srenovate@("\$\(cat \.forgejo\/renovate-version\)"|\d+(\.\d+\.\d+)?)\s*$/.test(s.run.trim()));
  assert.ok(run, 'renovate.yml has no `npx --yes renovate@<version>` step to carry the env');
  const raw = String(run.env?.RENOVATE_DOCKER_MAX_PAGES ?? '');
  assert.match(raw, /^\d+$/, `RENOVATE_DOCKER_MAX_PAGES is ${JSON.stringify(raw)} on the Run Renovate step — unset means Renovate's default of 20, which walks into Docker Hub's page-11 403`);
  const pages = Number(raw);
  assert.ok(pages >= 1 && pages <= 10, `RENOVATE_DOCKER_MAX_PAGES=${pages}: Docker Hub returns 403 from page 11, so anything above 10 discards every timestamp; anything below 1 fetches nothing`);
});

// ── The .pnpmfile.cjs hook needs Renovate's allowScripts (item #1223) ───────────────────────────

test('Renovate runs the .pnpmfile.cjs hook, and still runs no package install script', () => {
  const hook = existsSync(resolve(REPO_ROOT, '.pnpmfile.cjs'));
  const run = steps.find((s) => s?.name === 'Run Renovate');
  assert.ok(run, 'renovate.yml has no "Run Renovate" step to carry the env');
  assert.equal(
    run.env?.RENOVATE_ALLOW_SCRIPTS,
    hook ? 'true' : undefined,
    hook
      ? 'RENOVATE_ALLOW_SCRIPTS is not "true", so Renovate passes --ignore-pnpmfile and every JavaScript lockfile PR fails the frozen install'
      : '.pnpmfile.cjs is gone, so RENOVATE_ALLOW_SCRIPTS has no reason left: remove it',
  );
  // allowScripts alone keeps `--ignore-scripts`. `ignoreScripts: false`, at any level, would drop it.
  assert.doesNotMatch(
    readFileSync(CONFIG, 'utf8'),
    /"ignoreScripts"\s*:\s*false/,
    'renovate.json turns package install scripts on in a job that holds RENOVATE_TOKEN',
  );
  assert.equal(run.env?.RENOVATE_IGNORE_SCRIPTS, undefined, 'RENOVATE_IGNORE_SCRIPTS overrides the safe default');
});

// ── Item #268: a dispatched run's mode must be READABLE, from proven parts only ─────────────────

test('a dispatched run publishes its RESOLVED mode as a commit status before Renovate runs', () => {
  const raw = readFileSync(WORKFLOW, 'utf8');

  // ONE assignment, at job level. Every earlier introspective route (step-name interpolation, a
  // jobs endpoint, logs) is measured-dead on this forge (item #268, run 2161), so the status step
  // and the Renovate step must read the SAME resolved value — a per-step copy of the expression
  // could drift, and the status would then report a mode the run does not have.
  const jobEnv = workflow?.jobs?.renovate?.env ?? {};
  const modeExpr = String(jobEnv.RENOVATE_DRY_RUN ?? '');
  assert.ok(
    modeExpr.includes('workflow_dispatch') && modeExpr.includes('inputs.dryRun') && modeExpr.includes("'full'"),
    'RENOVATE_DRY_RUN is not assigned at the job level from the dispatch input — the mode status and the run can then disagree',
  );
  for (const s of steps) {
    assert.ok(
      !(s?.env && 'RENOVATE_DRY_RUN' in s.env),
      `step ${JSON.stringify(s?.name)} re-declares RENOVATE_DRY_RUN — one assignment, two consumers, or the published mode can drift from the real one`,
    );
  }

  // The publish step: dispatch-only (a scheduled run is live by construction, and a nightly status
  // on main's tip would be noise), posting context `renovate/mode` via the statuses endpoint the
  // digest already proved writable with github.token (guardrails #1627).
  const publishIndex = steps.findIndex((s) => typeof s?.run === 'string' && s.run.includes('renovate/mode'));
  assert.notEqual(publishIndex, -1, 'no step publishes the renovate/mode commit status — a dispatched run has no readable mode (item #268)');
  const publish = steps[publishIndex];
  assert.ok(String(publish.if ?? '').includes('workflow_dispatch'), 'the mode status must be scoped to workflow_dispatch — scheduled runs are live by construction');
  assert.ok(publish.run.includes('/statuses/'), 'the mode step does not post to the statuses endpoint');
  assert.ok(publish.run.includes('RENOVATE_DRY_RUN'), 'the mode step does not read the resolved RENOVATE_DRY_RUN, so it would report the sent value rather than the resolved one — the exact event_payload.inputs mistake');

  // BEFORE Renovate runs, so a LIVE dispatch is distinguishable early enough to abandon (item
  // #268's fourth criterion), not diagnosed after the fact.
  // `renovate@` alone would now also match the item #309 config-validation step that runs just
  // before this one. The ordering being asserted is against the step that ACTS, so exclude it.
  const renovateIndex = steps.findIndex(
    (s) => typeof s?.run === 'string' && s.run.includes('renovate@') && !s.run.includes('renovate-config-validator'),
  );
  assert.notEqual(renovateIndex, -1, 'could not locate the Renovate step to order against');
  assert.ok(publishIndex < renovateIndex, 'the mode status is published after Renovate runs, so a live dispatch cannot be recognised early');

  // The claim this replaces must stay dead: step names render ${{ }} RAW on this forge.
  assert.ok(
    !raw.includes('step name below also carries the mode'),
    'the false step-name claim (item #268) has been reintroduced',
  );
});

// ── Item #309: renovate.json's own config must be VALIDATED in CI ───────────────────────────────
//
// The tests above are enumerative: each asserts the RESOLVED behaviour of a hazard that has already
// fired. That shape cannot catch the UNKNOWN-KEY class — a Renovate major renaming a config key
// (v41 renamed customManagers' `fileMatch` to `managerFilePatterns`), or a plain typo in a new
// rule. Neither fails loudly; the config silently manages nothing, which is the same "absence reads
// as health" mechanism behind #153, #218 and #268. `renovate-config-validator` catches exactly that
// class — but only when it is actually RUN, and only when it is run with the two flags below.
//
// MEASURED 2026-08-30, renovate@44.52.0, against this repository's own renovate.json:
//   `renovate-config-validator renovate.json`                       → "Validating as GLOBAL config",
//        managerFilePatterns→fileMatch reported as WARN, **exit 0**  ← the mutation passes
//   `renovate-config-validator --strict --no-global renovate.json`  → "as repo config", **exit 1**
// Both flags are load-bearing, so both are asserted rather than left to whoever writes the step.

const GUARDRAILS = resolve(REPO_ROOT, '.forgejo/workflows/guardrails.yml');
const guardrails = parseYaml(readFileSync(GUARDRAILS, 'utf8'));

const WORKFLOWS_WITH_RENOVATE = [
  ['.forgejo/workflows/renovate.yml', workflow],
  ['.forgejo/workflows/guardrails.yml', guardrails],
];

/** Every step in either workflow that invokes the config validator, with the job it lives in. */
function validatorSteps() {
  const out = [];
  for (const [file, wf] of WORKFLOWS_WITH_RENOVATE) {
    for (const [jobName, job] of Object.entries(wf?.jobs ?? {})) {
      for (const step of job?.steps ?? []) {
        if (typeof step?.run === 'string' && step.run.includes('renovate-config-validator')) {
          out.push({ file, jobName, job, step });
        }
      }
    }
  }
  return out;
}

/**
 * Every `renovate@<major>` reference in an executed command, across both workflows.
 *
 * Read from the PARSED steps, not the raw text: comments in renovate.yml cite `renovate@44.14.12`
 * and `renovate@44.29.3` as historical measurements, and a guard that scanned prose would either
 * be satisfied by a comment or broken by one.
 */
/** Item #1126 — the ONE place the Renovate version lives, and how every call site must read it. */
const RENOVATE_VERSION_FILE = '.forgejo/renovate-version';
const RENOVATE_VERSION_REF = '"$(cat .forgejo/renovate-version)"';

/** Every `renovate@<spec>` in a step's `run:`, with where it is. `spec` is the raw text after the @. */
function renovateRefs() {
  const refs = [];
  for (const [file, wf] of WORKFLOWS_WITH_RENOVATE) {
    for (const [jobName, job] of Object.entries(wf?.jobs ?? {})) {
      for (const step of job?.steps ?? []) {
        if (typeof step?.run !== 'string') continue;
        for (const m of step.run.matchAll(/renovate@("[^"]*"|\S+)/g)) {
          refs.push({ file, jobName, step: step.name ?? '(unnamed)', spec: m[1] });
        }
      }
    }
  }
  return refs;
}

test('renovate.json is config-validated on every pull request, strictly and as a REPO config', () => {
  const inGuardrails = validatorSteps().filter((v) => v.file === '.forgejo/workflows/guardrails.yml');
  assert.ok(
    inGuardrails.length > 0,
    'no job in guardrails.yml runs renovate-config-validator, so an unknown or renamed config key\n' +
      '  can merge — it does not fail loudly, it silently manages nothing (item #309).\n' +
      '  guardrails.yml is the placement that gates the EDIT: branch protection requires `guardrails*`,\n' +
      '  so any job added there is a required context by construction, with no operator step.',
  );

  for (const { jobName, job, step } of inGuardrails) {
    assert.match(
      step.run,
      /--strict\b/,
      `guardrails job '${jobName}' runs the validator without --strict. Measured: without it a\n` +
        '  managerFilePatterns→fileMatch rename is reported as a WARN and the command EXITS 0, so the\n' +
        '  gate is green on exactly the class it was added for.',
    );
    assert.match(
      step.run,
      /--no-global\b/,
      `guardrails job '${jobName}' runs the validator without --no-global, so the file is validated\n` +
        '  as a GLOBAL self-hosted config ("Validating renovate.json as global config") rather than as\n' +
        '  the repo config Renovate will actually read.',
    );
    assert.match(step.run, /renovate\.json/, `guardrails job '${jobName}' does not name renovate.json`);

    // Unconditional. A path-gated or `if:`-gated validator that quietly does not run is the very
    // shape this repository keeps being bitten by — and it is not needed: measured 2026-08-30, a
    // COLD `npx --yes --package renovate@44 -- renovate-config-validator` (a ~240 MB pull) took
    // 27 s wall-clock, against a `naming` job that already runs `pnpm install --frozen-lockfile`.
    assert.equal(job.if, undefined, `guardrails job '${jobName}' is conditional, so the validator can silently not run`);
    assert.equal(step.if, undefined, `the validator step in '${jobName}' is conditional, so it can silently not run`);
    assert.equal(job.needs, undefined, `guardrails job '${jobName}' has a needs: gate, so an upstream skip would skip the validator`);
  }
});

test('the validator job pins the same Node as the run that reads the same config', () => {
  const inGuardrails = validatorSteps().filter((v) => v.file === '.forgejo/workflows/guardrails.yml');
  assert.ok(inGuardrails.length > 0, 'no guardrails job runs the validator, so there is no Node pin to compare');
  const { job } = inGuardrails[0];
  const nodeOf = (j) => (j?.steps ?? []).find((s) => String(s?.uses ?? '').startsWith('actions/setup-node'))?.with?.['node-version'];

  const validatorNode = nodeOf(job);
  const runNode = nodeOf(workflow?.jobs?.renovate);
  assert.ok(
    validatorNode,
    'the validator job does not pin its own Node. renovate@44 raised `engines.node` to ^24.11.0\n' +
      '  INSIDE the pinned major, and the runner container ships Node 22 — the #160 shape, which\n' +
      '  reddened every renovate run for four days because that job had no setup-node either.',
  );
  assert.equal(
    String(validatorNode),
    String(runNode),
    `the validator runs on Node ${validatorNode} while the real Renovate run uses ${runNode} — the\n` +
      '  validator would then be certifying a config against a runtime the run does not have.',
  );
});

test('the weekly run validates the config BEFORE it acts on it', () => {
  // The PR gate above catches an EDIT. It cannot catch a semantic change that arrives with a
  // renovate@44 MINOR — the same class of drift as #160, config edition — because nothing in the
  // repository changed. Validating inside the weekly run is what covers that, and it must come
  // first: a config the running Renovate would reject should stop the run, not be discovered from
  // its output a week later.
  const idx = (pred) => steps.findIndex((s) => typeof s?.run === 'string' && pred(s.run));
  const validateIndex = idx((r) => r.includes('renovate-config-validator'));
  const runIndex = idx((r) => r.includes('renovate@') && !r.includes('renovate-config-validator'));

  assert.notEqual(validateIndex, -1, 'the weekly renovate run does not validate renovate.json first (item #309, option 2)');
  assert.notEqual(runIndex, -1, 'could not locate the Renovate step to order against');
  assert.ok(validateIndex < runIndex, 'renovate.json is validated AFTER Renovate has already acted on it');
});

test('item #1126: every renovate@ the CI runs reads ONE exact version from .forgejo/renovate-version', () => {
  const refs = renovateRefs();
  assert.ok(
    refs.length >= 3,
    `expected at least three renovate@ invocations (the guardrails validator, the weekly pre-run\n` +
      `  validation, and the run itself) — found ${refs.length}.`,
  );
  const stray = refs.filter((r) => r.spec !== RENOVATE_VERSION_REF);
  assert.deepEqual(
    stray.map((r) => `${r.file} · ${r.jobName} · ${r.step} → renovate@${r.spec}`),
    [],
    `every renovate@ must read ${RENOVATE_VERSION_REF}. A literal version or major beside it is a\n` +
      '  second pin Renovate cannot see, and a validator on a different release than the run validates a\n' +
      '  config grammar the run may not use (v41 renamed fileMatch).',
  );
  const version = readFileSync(resolve(REPO_ROOT, RENOVATE_VERSION_FILE), 'utf8');
  assert.match(version, /^\d+\.\d+\.\d+\n?$/, `${RENOVATE_VERSION_FILE} must hold one exact x.y.z version and nothing else`);
});

test('item #1126: Renovate tracks its own version, so the bot proposes its own upgrades', () => {
  const managers = (config.customManagers ?? []).filter((m) => m.depNameTemplate === 'renovate');
  assert.equal(managers.length, 1, 'expected exactly one customManager tracking renovate itself');
  assert.equal(managers[0].datasourceTemplate, 'npm');
  const patterns = managers[0].managerFilePatterns ?? [];
  assert.ok(
    patterns.some((p) => new RegExp(p.replace(/^\/|\/$/g, '')).test(RENOVATE_VERSION_FILE)),
    `the renovate customManager does not cover ${RENOVATE_VERSION_FILE}`,
  );
  const text = readFileSync(resolve(REPO_ROOT, RENOVATE_VERSION_FILE), 'utf8');
  const captured = managers[0].matchStrings.map((ms) => new RegExp(ms).exec(text)?.groups?.currentValue).filter(Boolean);
  assert.deepEqual(captured, [text.trim()], `the renovate customManager must capture the version in ${RENOVATE_VERSION_FILE}`);
});

test('(2026-11-13) every renovate@<major> install waits the same 3-day cooldown as what it proposes', () => {
  // The 2026-11-13 window run died on `E404 renovate-44.237.3.tgz`: that release was two minutes old,
  // listed by npm's index, and its tarball not yet served. `--before` keeps every invocation off releases
  // younger than 3 days (the repository's cooldown), and the SAME expression everywhere keeps the
  // validators reading the release the run will use.
  const BEFORE = /--before="\$\(node -e 'process\.stdout\.write\(new Date\(Date\.now\(\)-3\*864e5\)\.toISOString\(\)\)'\)"/;
  const missing = [];
  for (const [file, wf] of WORKFLOWS_WITH_RENOVATE) {
    for (const [jobName, job] of Object.entries(wf?.jobs ?? {})) {
      for (const step of job?.steps ?? []) {
        if (typeof step?.run !== 'string' || !/renovate@/.test(step.run)) continue;
        const beforeAt = step.run.search(BEFORE);
        const pkgAt = step.run.search(/renovate@/);
        if (beforeAt === -1 || beforeAt > pkgAt) missing.push(`${file} · ${jobName} · ${step.name ?? '(unnamed)'}`);
      }
    }
  }
  assert.ok(renovateRefs().length >= 3, 'expected the three renovate@ invocations');
  assert.deepEqual(
    missing,
    [],
    'these renovate@<major> installs lack the 3-day `--before` (placed BEFORE the package spec, which is\n' +
      `  where npx reads its own flags), so they can resolve a release minutes old:\n    ${missing.join('\n    ')}`,
  );
});

test('the claim that nothing in CI runs the validator is gone from renovate.json', () => {
  const raw = readFileSync(CONFIG, 'utf8');
  assert.ok(
    !/NOTHING in CI runs/i.test(raw),
    "renovate.json still says the validator runs nowhere in CI. It now does — a comment standing in\n" +
      '  for a check is the shape this repository has been bitten by repeatedly (#194, #204, #290).',
  );
});

// ── Item #307: merge-gating and lockfile-generating toolchains must not float or rot ────────────
//
// Item #303 fixed ONE instance of this class (Trivy) and named the principle: a floating reference
// means no version, no version means no classification and no reproducibility — and a pin with
// nothing maintaining it trades a floating reference for a rotting one. The 2026-08-30 sweep found
// the same class live in four more toolchains, every one of which either GATES A MERGE or
// GENERATES the lockfiles Renovate merges weekly. These assert the resolved state of each.

const APP_CI = resolve(REPO_ROOT, '.forgejo/workflows/app-ci.yml');
const CD_DEPLOY = resolve(REPO_ROOT, '.forgejo/workflows/cd-deploy.yml');
const TOOLCHAIN_DOCKERFILE = resolve(REPO_ROOT, '.devcontainer/toolchain.Dockerfile');
const RUST_TOOLCHAIN = resolve(REPO_ROOT, 'rust-toolchain.toml');

const readIf = (p) => {
  try {
    return readFileSync(p, 'utf8');
  } catch {
    return null;
  }
};
const appCiText = readFileSync(APP_CI, 'utf8');
const guardrailsText = readFileSync(GUARDRAILS, 'utf8');
const renovateText = readFileSync(WORKFLOW, 'utf8');
const toolchainDockerfile = readFileSync(TOOLCHAIN_DOCKERFILE, 'utf8');
// Item #1114: the sast job's Rust tooling moved out of guardrails.yml into this installer.
const RUST_AUDIT_INSTALLER = 'scripts/ci-install-rust-audit.sh';
const rustAuditInstallerText = readFileSync(resolve(REPO_ROOT, RUST_AUDIT_INSTALLER), 'utf8');
// Item #1119: the ONE rustup bootstrap — app-ci and renovate.yml call it directly, sast through the above.
const RUSTUP_INSTALLER = 'scripts/ci-install-rustup.sh';
const rustupInstallerText = readFileSync(resolve(REPO_ROOT, RUSTUP_INSTALLER), 'utf8');

const customManagers = config.customManagers ?? [];
const managerPatterns = (m) => m.managerFilePatterns ?? m.fileMatch ?? [];
const managerCovers = (m, file) => managerPatterns(m).some((p) => new RegExp(p.replace(/^\/|\/$/g, '')).test(file));
const managerFor = (depName) => customManagers.filter((m) => (m.depNameTemplate ?? '') === depName);
/** Does the manager's regex actually capture a currentValue in this text? A manager whose
 *  matchString misses is indistinguishable from no manager at all — how #194 survived review. */
const capturesIn = (m, text) =>
  (m.matchStrings ?? []).map((ms) => new RegExp(ms, 'm').exec(text)?.groups?.currentValue).find(Boolean) ?? null;

// ── Rust ────────────────────────────────────────────────────────────────────────────────────────

test('a rust-toolchain.toml pins an EXACT Rust version, so no unchosen compiler arrives', () => {
  const text = readIf(RUST_TOOLCHAIN);
  assert.ok(
    text,
    'there is no rust-toolchain.toml. Rust releases every ~6 weeks and new clippy lints red\n' +
      '  existing code, so `rustup … stable` means a compiler nobody chose arrives unannounced in\n' +
      '  `mc-service-checks` and `guardrails / sast` on some unrelated PR — the #160 shape.',
  );
  const channel = /^\s*channel\s*=\s*"([^"]+)"/m.exec(text)?.[1];
  assert.match(
    String(channel),
    /^\d+\.\d+\.\d+$/,
    `rust-toolchain.toml's channel is '${channel}', not an exact version. "stable" in a toolchain\n` +
      '  file is the same floating reference with an extra file in front of it.',
  );
  // app-ci's mc-service-checks needs clippy and the repo formats with rustfmt; declaring them here
  // is what lets the `--component clippy` literal come out of the workflow.
  const components = /components\s*=\s*\[([^\]]*)\]/.exec(text)?.[1] ?? '';
  for (const c of ['clippy', 'rustfmt']) {
    assert.match(components, new RegExp(`"${c}"`), `rust-toolchain.toml does not declare the ${c} component`);
  }
});

// Every CI job bootstraps rustup through ONE script since item #1119 (#1114 did it for sast):
// a sha256-verified rustup-init, never sh.rustup.rs piped to sh. So the recipe is checked once, in
// the script, and each workflow is checked for routing through it.
const RUSTUP_WORKFLOWS = [
  [RUSTUP_INSTALLER, rustupInstallerText],
];

const rustupInstallLine = (text) =>
  // Comment lines excluded: the installer's header names sh.rustup.rs as what it replaced.
  text.split('\n').find((l) => !/^\s*#/.test(l) && (l.includes('sh.rustup.rs') || /rustup-init"?\s+-y\b/.test(l)));

test('item #1119: every CI job installs rustup through the verified bootstrap, none by curl | sh', () => {
  for (const [file, text] of [['.forgejo/workflows/app-ci.yml', appCiText], ['.forgejo/workflows/renovate.yml', renovateText]]) {
    assert.match(text, /^\s*bash scripts\/ci-install-rustup\.sh$/m, `${file} no longer installs rustup through ${RUSTUP_INSTALLER}`);
  }
  assert.match(rustAuditInstallerText, /ci-install-rustup\.sh/, `${RUST_AUDIT_INSTALLER} no longer delegates rustup to ${RUSTUP_INSTALLER}`);
  // Any workflow, not just these three: a new Rust job copying the old recipe is the regression.
  const dir = resolve(REPO_ROOT, '.forgejo/workflows');
  for (const name of readdirSync(dir).filter((n) => /\.ya?ml$/.test(n))) {
    const piped = readFileSync(resolve(dir, name), 'utf8').split('\n')
      .filter((l) => !/^\s*#/.test(l) && /curl[^\n]*sh\.rustup\.rs[^\n]*\|/.test(l));
    assert.deepEqual(piped, [], `${name} pipes sh.rustup.rs into a shell again — use bash ${RUSTUP_INSTALLER}`);
  }
});

for (const [file, text] of RUSTUP_WORKFLOWS) {
  test(`${file}'s rustup install defers to rust-toolchain.toml rather than taking stable`, () => {
    const line = rustupInstallLine(text);
    assert.ok(line, `${file} no longer installs Rust by this recipe — update the guard rather than deleting it.`);
    assert.match(
      line,
      /--default-toolchain\s+none\b/,
      `${file} installs a toolchain at rustup-init time instead of leaving it to rust-toolchain.toml.\n` +
        `    ${line.trim()}\n` +
        '  With `--default-toolchain none` the first cargo invocation inside the repo resolves the\n' +
        '  pinned channel (and its components) from the file, so the file is the single source.',
    );
    assert.doesNotMatch(line, /\bstable\b/, `${file}'s rustup install still names a floating channel`);
  });
}

test('the devcontainer bakes the SAME Rust the workflows resolve, so local clippy is CI clippy', () => {
  const pinned = /^\s*channel\s*=\s*"([^"]+)"/m.exec(readIf(RUST_TOOLCHAIN) ?? '')?.[1] ?? null;
  const line = toolchainDockerfile.split('\n').find((l) => l.includes('--default-toolchain'));
  assert.ok(line, 'the toolchain image no longer installs Rust by this recipe');
  assert.doesNotMatch(
    line,
    /--default-toolchain\s+stable\b/,
    'the toolchain image bakes `stable`, so the image and CI drift apart silently — and a baked\n' +
      '  image is the one place where "whatever was newest on build day" persists for months.',
  );
  const baked = /--default-toolchain\s+(\S+)/.exec(line)?.[1];
  assert.ok(pinned, 'rust-toolchain.toml pins nothing, so "the devcontainer agrees" would compare nothing to nothing');
  assert.equal(baked, pinned, `the devcontainer bakes Rust ${baked} while rust-toolchain.toml pins ${pinned}`);
});

test('Renovate tracks the Rust pin in BOTH files, as one dependency in one branch', () => {
  // rust-toolchain.toml needs NO customManager: renovate@44 ships a built-in `rust-toolchain`
  // manager (managerFilePatterns /(^|/)rust-toolchain(\.toml)?$/) emitting depName `rust` on the
  // `rust-version` datasource. A custom manager over the same file would DOUBLE-MANAGE it — two
  // depNames for one package, two branches, both editing the same line — which is exactly why
  // renovate.json declines to add one over pnpm-workspace.yaml.
  const overToolchainFile = customManagers.filter((m) => managerCovers(m, 'rust-toolchain.toml'));
  assert.deepEqual(
    overToolchainFile.map((m) => m.depNameTemplate),
    [],
    'a customManager covers rust-toolchain.toml, which renovate@44 already extracts with its\n' +
      '  built-in `rust-toolchain` manager — that is double-management, not belt and braces.',
  );

  // The devcontainer half DOES need one: no built-in manager reads a Dockerfile RUN line.
  const rust = managerFor('rust');
  assert.equal(rust.length, 1, 'expected exactly one customManager tracking the devcontainer Rust pin');
  assert.equal(
    rust[0].datasourceTemplate,
    'rust-version',
    'the devcontainer pin must use the SAME datasource the built-in manager emits (`rust-version`),\n' +
      "  or it is a different dependency that happens to share a name — and the two halves then\n" +
      '  never meet in one branch.',
  );
  assert.ok(managerCovers(rust[0], '.devcontainer/toolchain.Dockerfile'), 'the Rust customManager does not cover the toolchain Dockerfile');
  assert.ok(capturesIn(rust[0], toolchainDockerfile), "the Rust customManager's matchStrings capture no currentValue in the toolchain Dockerfile");
});

const rustDep = (manager) => ({
  manager,
  datasource: 'rust-version',
  depName: 'rust',
  packageName: 'rust',
  packageFile: manager === 'rust-toolchain' ? 'rust-toolchain.toml' : '.devcontainer/toolchain.Dockerfile',
  updateType: 'minor',
});

test('the rust toolchain rule covers BOTH managers and is ordered LAST of the rules that group it', () => {
  const halves = ['rust-toolchain', 'custom.regex'].map(rustDep);
  const groups = halves.map((d) => resolvedGroupName(d));
  assert.equal(
    new Set(groups).size,
    1,
    'the two halves of the Rust pin resolve to DIFFERENT groups, so they land on different\n' +
      `  branches and one half rots: ${JSON.stringify(groups)}. Extraction is not grouping (#194, #204, #225).`,
  );
  assert.ok(groups[0], 'the Rust pin resolves to no group at all, so nothing holds the two files together');

  // Name the failure mode rather than leaving it to "the groups differ": on EVERY update track both halves must share
  // a named group. Feature 117 US3: off the major track that is `ci tooling`, on it `rust major`. A track where one
  // half falls through groups half the pin and strands the rest — nx (#141/#193) twice, Playwright (#204), pnpm (#225).
  for (const updateType of ['patch', 'minor', 'major']) {
    const both = ['rust-toolchain', 'custom.regex'].map((m) => resolvedGroupName({ ...rustDep(m), updateType }));
    assert.deepEqual(both, Array(2).fill(updateType === 'major' ? 'rust major' : 'ci tooling'),
      `on the ${updateType} track the Rust pin's halves resolve to ${JSON.stringify(both)}`);
  }
});

test('the rust toolchain rule does NOT swallow the mc-service base image — the control', () => {
  // backend/mc-service/Dockerfile's `rust:alpine3.21` is depName `rust` on the DOCKER datasource.
  // It is an ACCEPTED DIVERGENCE (item #307, criterion 1): docker versioning cannot parse
  // `alpine3.21`, so Renovate can only churn its digest, and re-tagging it is a change under
  // `backend/`, which is SDD-gated. What must not happen is the toolchain rule claiming it and
  // proposing a Rust *release* number as a *docker tag*.
  const image = { manager: 'dockerfile', datasource: 'docker', depName: 'rust', packageName: 'rust', packageFile: 'backend/mc-service/Dockerfile', updateType: 'minor' };
  assert.notEqual(
    resolvedGroupName(image),
    resolvedGroupName(rustDep('rust-toolchain')),
    'the rust toolchain group has swallowed the `rust` DOCKER image, which is a different\n' +
      '  dependency with a different version grammar.',
  );
});

// ── semgrep ─────────────────────────────────────────────────────────────────────────────────────

const SAST_SCAN = resolve(REPO_ROOT, 'scripts/sast-scan.mjs');
const sastScanText = readFileSync(SAST_SCAN, 'utf8');

test('Renovate tracks the semgrep pin, so the scanner that blocks a merge does not rot', () => {
  const pin = /SEMGREP_PIN\s*=\s*'([\d.]+)'/.exec(sastScanText)?.[1];
  assert.match(String(pin), /^\d+\.\d+\.\d+$/, `SEMGREP_PIN is '${pin}', not an exact version`);

  const semgrep = managerFor('semgrep');
  assert.equal(
    semgrep.length,
    1,
    'semgrep is PINNED but extracted by nothing — a rotting pin. Tool-version drift here has the\n' +
      '  cost #303 measured for Trivy: local and CI scans of identical inputs stop being comparable,\n' +
      '  and a scanner update can change findings on a PR that changed nothing.',
  );
  assert.equal(semgrep[0].datasourceTemplate, 'pypi', 'semgrep is installed with `uvx semgrep@<pin>`, so it comes from PyPI');
  assert.ok(managerCovers(semgrep[0], 'scripts/sast-scan.mjs'), 'the semgrep customManager does not cover scripts/sast-scan.mjs');
  assert.equal(capturesIn(semgrep[0], sastScanText), pin, "the semgrep customManager's matchStrings do not capture SEMGREP_PIN");
});

test('item #1120: pip-audit is pinned, injected only through the pin, and tracked by Renovate', () => {
  const pin = /PIP_AUDIT_PIN\s*=\s*'([\d.]+)'/.exec(sastScanText)?.[1];
  assert.match(String(pin), /^\d+\.\d+\.\d+$/, `PIP_AUDIT_PIN is '${pin}', not an exact version`);
  // Every `--with` that injects pip-audit goes through pipAuditWith() — a bare `'--with', 'pip-audit'`
  // is exactly the newest-every-scan shape this item removed.
  assert.doesNotMatch(sastScanText, /'--with',\s*'pip-audit'/, 'sast-scan.mjs injects an UNPINNED pip-audit again');
  assert.match(sastScanText, /\['--with', `pip-audit==\$\{PIP_AUDIT_PIN\}`\]/, 'pipAuditWith() no longer pins pip-audit to PIP_AUDIT_PIN');

  const m = managerFor('pip-audit');
  assert.equal(m.length, 1, 'pip-audit is PINNED but extracted by nothing — a rotting pin');
  assert.equal(m[0].datasourceTemplate, 'pypi', 'pip-audit is injected from PyPI');
  assert.ok(managerCovers(m[0], 'scripts/sast-scan.mjs'), 'the pip-audit customManager does not cover scripts/sast-scan.mjs');
  assert.equal(capturesIn(m[0], sastScanText), pin, "the pip-audit customManager's matchStrings do not capture PIP_AUDIT_PIN");
});

// ── cargo-audit ─────────────────────────────────────────────────────────────────────────────────

// The two spellings this repository uses: `cargo-audit@X` (the devcontainer's `cargo install` list)
// and `CARGO_AUDIT_VERSION=X` (the CI installer, item #1114).
const cargoAuditVersionIn = (text) => /cargo-audit@(\d+\.\d+\.\d+)|^CARGO_AUDIT_VERSION=(\d+\.\d+\.\d+)$/m.exec(text)?.slice(1).find(Boolean) ?? null;

test('cargo-audit is version-pinned wherever it is installed, and both sites agree', () => {
  // The sast job installs it ONLY through the installer — a `cargo install` creeping back into the
  // workflow would compile it again, unpinned by the checksum below.
  assert.match(guardrailsText, /ci-log-step\.sh sast-install-rust-cargo-audit bash -e \/dev\/stdin <<'CI_LOG_STEP'\n\s*bash scripts\/ci-install-rust-audit\.sh\n/,
    'the sast job no longer installs cargo-audit through scripts/ci-install-rust-audit.sh');
  assert.doesNotMatch(guardrailsText, /cargo"?\s+install[^\n]*cargo-audit/, 'guardrails compiles cargo-audit again (item #1114)');
  assert.doesNotMatch(guardrailsText, /curl[^\n]*sh\.rustup\.rs[^\n]*\|/, 'guardrails pipes sh.rustup.rs into sh again (item #1114)');

  const ciVersion = cargoAuditVersionIn(rustAuditInstallerText);
  assert.ok(ciVersion, `${RUST_AUDIT_INSTALLER} pins no CARGO_AUDIT_VERSION — this is the tool that decides whether a Rust advisory blocks the merge`);
  const devLine = /cargo-audit@?\S*/.exec(toolchainDockerfile)?.[0] ?? '';
  const devVersion = cargoAuditVersionIn(devLine);
  assert.ok(devVersion, `the devcontainer installs cargo-audit unpinned ('${devLine.trim()}'), so a local scan and the CI scan can disagree`);
  assert.equal(ciVersion, devVersion, `CI installs cargo-audit ${ciVersion} while the devcontainer bakes ${devVersion}`);
});

test('Renovate tracks the cargo-audit pin in both files', () => {
  const ca = managerFor('cargo-audit');
  assert.equal(ca.length, 1, 'expected exactly one customManager tracking cargo-audit');
  // Item #1337: GitHub RELEASES of rustsec/rustsec, not crates.io — crates.io can list a version before
  // the release that carries the binary and digest the installer pins.
  assert.equal(ca[0].datasourceTemplate, 'github-releases', 'cargo-audit versions are its rustsec/rustsec GitHub releases');
  assert.equal(ca[0].packageNameTemplate, 'rustsec/rustsec');
  for (const [file, text] of [
    [RUST_AUDIT_INSTALLER, rustAuditInstallerText],
    ['.devcontainer/toolchain.Dockerfile', toolchainDockerfile],
  ]) {
    assert.ok(managerCovers(ca[0], file), `the cargo-audit customManager does not cover ${file}, so that pin would rot while the other moved`);
    assert.ok(capturesIn(ca[0], text), `the cargo-audit customManager's matchStrings capture no currentValue in ${file}`);
  }
});

test('item #1114: each pinned sha256 in the Rust installer was taken for the version it pins', () => {
  // Renovate moves `*_VERSION` alone (its managers match nothing else). The `*_SHA256_FOR` beside
  // each checksum is what a bump PR cannot update, so the pair disagreeing is THE signal that the
  // checksum is stale — caught here, offline, instead of as a download failure in CI.
  for (const [what, file, text, version, shaFor, sha, where] of [
    ['rustup-init', RUSTUP_INSTALLER, rustupInstallerText, 'RUSTUP_VERSION', 'RUSTUP_INIT_SHA256_FOR', 'RUSTUP_INIT_SHA256', 'static.rust-lang.org/rustup/archive/<V>/x86_64-unknown-linux-gnu/rustup-init.sha256'],
    ['cargo-audit', RUST_AUDIT_INSTALLER, rustAuditInstallerText, 'CARGO_AUDIT_VERSION', 'CARGO_AUDIT_SHA256_FOR', 'CARGO_AUDIT_SHA256', "the cargo-audit/v<V> release's x86_64-unknown-linux-musl asset digest on github.com/rustsec/rustsec"],
  ]) {
    const v = (name) => new RegExp(`^${name}=(\\S+)$`, 'm').exec(text)?.[1] ?? null;
    assert.match(String(v(sha)), /^[0-9a-f]{64}$/, `${file}: ${sha} is not a sha256`);
    assert.equal(
      v(shaFor), v(version),
      `${file}: ${version} is ${v(version)} but ${sha} was taken for ${v(shaFor)}.\n` +
        `  A ${what} bump needs its checksum too — copy it from ${where}, then set ${shaFor}.`,
    );
  }
  // And the managers really do leave the checksum half alone — otherwise this guard would be moot.
  const managers = [...managerFor('cargo-audit'), ...managerFor('rust-lang/rustup')];
  assert.equal(managers.length, 2, 'expected one customManager each for cargo-audit and rust-lang/rustup');
  for (const m of managers) {
    for (const ms of m.matchStrings) assert.doesNotMatch(ms, /SHA256/, `a Renovate matchString reaches a checksum: ${ms}`);
    const [file, text] = m.depNameTemplate === 'rust-lang/rustup'
      ? [RUSTUP_INSTALLER, rustupInstallerText] : [RUST_AUDIT_INSTALLER, rustAuditInstallerText];
    assert.ok(managerCovers(m, file), `the ${m.depNameTemplate} customManager does not cover ${file}`);
    assert.ok(capturesIn(m, text), `the ${m.depNameTemplate} customManager captures nothing in ${file}`);
  }
  // The rustup pin lives in ONE file (item #1119): a second copy would let the bump move one of them.
  assert.doesNotMatch(rustAuditInstallerText, /^RUSTUP_VERSION=/m, `${RUST_AUDIT_INSTALLER} carries its own rustup pin again`);
});

// ── uv ──────────────────────────────────────────────────────────────────────────────────────────
//
// uv has the widest blast radius of the four: it is pre-1.0, it moves fast, and it is the generator
// for the `uv.lock` files the weekly lockFileMaintenance channel merges. A generator-version change
// can alter lockfile output in the one workflow whose output merges weekly.

const APP_DOCKERFILES = [
  'agents/movie-assistant/Dockerfile',
  'mcp-servers/movie-mcp/Dockerfile',
  'mcp-servers/spreadsheet-mcp/Dockerfile',
  'mcp-servers/web-api-mcp/Dockerfile',
];

const UV_FILES = [
  ...APP_DOCKERFILES.map((f) => [f, readFileSync(resolve(REPO_ROOT, f), 'utf8')]),
  ['.forgejo/workflows/guardrails.yml', guardrailsText],
  ['.forgejo/workflows/app-ci.yml', appCiText],
  ['.forgejo/workflows/cd-deploy.yml', readFileSync(CD_DEPLOY, 'utf8')],
  ['.forgejo/workflows/renovate.yml', renovateText],
  ['.devcontainer/toolchain.Dockerfile', toolchainDockerfile],
];

/** Every uv version this repository asks for, from either install shape, with where it came from. */
function uvVersionRefs() {
  const refs = [];
  for (const [file, text] of UV_FILES) {
    for (const m of text.matchAll(/astral\.sh\/uv\/([^/\s]+)\/install\.sh/g)) refs.push({ file, how: 'install script URL', version: m[1] });
    // Item #308: the image refs are a third shape of the same pin, and must carry the same version.
    for (const m of text.matchAll(/ghcr\.io\/astral-sh\/uv:([^@\s]+)/g)) refs.push({ file, how: 'image tag', version: m[1] });
    // Line-window scan rather than one big regex: a `[\s\S]*?` across a YAML step happily runs into
    // the NEXT step and reports its keys as this one's, which is how a guard reads green while the
    // thing it names is absent.
    const lines = text.split('\n');
    lines.forEach((line, i) => {
      if (!/uses:\s*astral-sh\/setup-uv@/.test(line)) return;
      const indent = line.search(/\S/);
      let version = null;
      for (let j = i + 1; j < lines.length; j += 1) {
        const l = lines[j];
        if (l.trim() === '') continue;
        const ind = l.search(/\S/);
        if (ind < indent || (ind <= indent && /^\s*-\s/.test(l))) break; // out of this step
        const v = /^\s*version:\s*['"]?([^'"\s#]+)/.exec(l);
        if (v) {
          version = v[1];
          break;
        }
      }
      refs.push({ file, how: 'setup-uv input', version });
    });
  }
  return refs;
}

test('no unversioned uv installer is fetched and piped to sh — the #303 Trivy shape', () => {
  for (const [file, text] of UV_FILES) {
    assert.ok(
      !/astral\.sh\/uv\/install\.sh/.test(text),
      `${file} pipes the MOVING uv install script into sh. Whatever is on that URL at run time\n` +
        '  executes on the runner, and the tool it installs generates the uv.lock files Renovate\n' +
        '  merges weekly. Byte-for-byte the shape item #303 removed for Trivy.',
    );
  }
});

test('every astral-sh/setup-uv step names a version rather than resolving latest', () => {
  for (const [file, text] of UV_FILES) {
    const uses = (text.match(/uses:\s*astral-sh\/setup-uv@/g) ?? []).length;
    if (!uses) continue;
    const versioned = uvVersionRefs().filter((r) => r.file === file && r.how === 'setup-uv input' && r.version);
    assert.equal(
      versioned.length,
      uses,
      `${file} has ${uses} astral-sh/setup-uv step(s) but ${versioned.length} with a \`version:\` input.\n` +
        '  The ACTION is digest-pinned; the uv it installs is not — it resolves latest at run time.',
    );
  }
});

test('every uv reference in the repository resolves to the SAME version', () => {
  const refs = uvVersionRefs();
  assert.ok(refs.length >= 8, `expected uv to be pinned at every site — found only ${refs.length} references`);
  for (const r of refs) assert.ok(r.version, `${r.file} has an unpinned uv ${r.how}`);
  const versions = [...new Set(refs.map((r) => r.version))];
  assert.equal(
    versions.length,
    1,
    'uv versions disagree across the repository:\n' +
      refs.map((r) => `    ${r.file} · ${r.how} → ${r.version}`).join('\n') +
      '\n  uv is the single source of truth decided by item #307: one version string, one Renovate\n' +
      '  customManager, one group. Disagreement here is the pnpm half-bump (#225) in a new place.',
  );
  assert.match(versions[0], /^\d+\.\d+\.\d+$/, `uv is pinned to '${versions[0]}', which is not an exact version`);
});

test('Renovate tracks the uv pin at every site, as one dependency', () => {
  const uv = managerFor('astral-sh/uv');
  assert.equal(uv.length, 1, 'expected exactly one customManager tracking astral-sh/uv');
  assert.equal(uv[0].datasourceTemplate, 'github-releases', 'uv releases are GitHub releases');

  // The sites no BUILT-IN manager reads: install-script URLs and Actions inputs.
  for (const [file, text] of UV_FILES.filter(([f]) => !APP_DOCKERFILES.includes(f))) {
    assert.ok(managerCovers(uv[0], file), `the uv customManager does not cover ${file}, so that pin would rot while the others moved`);
    assert.ok(capturesIn(uv[0], text), `the uv customManager's matchStrings capture no currentValue in ${file}`);
  }

  // ...and NOT the app Dockerfiles, which the built-in `dockerfile` manager already reads (item
  // #308). Covering them here would double-manage the image refs — two depNames for one tool, two
  // branches, both editing the same line. The `uv pin` packageRule is what joins the two managers;
  // a second extractor is not.
  for (const file of APP_DOCKERFILES) {
    assert.ok(
      !managerCovers(uv[0], file),
      `the uv customManager also covers ${file}, which the built-in dockerfile manager already extracts`,
    );
  }
});

const uvDep = (manager, depName = 'astral-sh/uv', datasource = 'github-releases') => ({
  manager,
  datasource,
  depName,
  packageName: depName,
  packageFile: '.forgejo/workflows/guardrails.yml',
  updateType: 'minor',
});

test('the uv rule groups the custom manager with the docker image refs item #308 will add', () => {
  // Item #307 DECIDES uv's single source of truth and #308 consumes it. The image refs
  // (`ghcr.io/astral-sh/uv:<version>`) are seen by the built-in DOCKER manager — a different
  // manager AND a different datasource — so `docker base images` would claim them and strand the
  // custom-manager half. The group is wired here so #308 is a re-tag, not a re-think.
  const custom = resolvedGroupName(uvDep('custom.regex'));
  const image = resolvedGroupName(uvDep('dockerfile', 'ghcr.io/astral-sh/uv', 'docker'));
  assert.ok(custom, 'the uv custom-manager half resolves to no group at all');

  // Same naming as the Rust and nx rules: on EVERY track both halves share a named group (feature 117: `ci tooling`
  // off the major track, `uv major` on it). Expressed through matchPackageNames rather than matchManagers, because
  // the two halves carry DIFFERENT depNames (`astral-sh/uv` vs `ghcr.io/astral-sh/uv`).
  for (const updateType of ['patch', 'minor', 'major']) {
    const halves = [{ ...uvDep('custom.regex'), updateType }, { ...uvDep('dockerfile', 'ghcr.io/astral-sh/uv', 'docker'), updateType }];
    assert.deepEqual(halves.map(resolvedGroupName), Array(2).fill(updateType === 'major' ? 'uv major' : 'ci tooling'),
      `on the ${updateType} track the uv halves resolve to ${JSON.stringify(halves.map(resolvedGroupName))}`);
  }
  const uvRules = packageRules.filter((r) => ruleMatches(r, uvDep('custom.regex')) && r.groupName !== undefined);
  const lastUv = uvRules[uvRules.length - 1];
  assert.ok(lastUv, 'no packageRule assigns uv a groupName at all');
  assert.ok(
    (lastUv.matchPackageNames ?? []).length >= 2,
    'the LAST rule to group uv names only one packageName, so it cannot reach both the custom-manager\n' +
      `  half and the docker half: ${JSON.stringify(lastUv.matchPackageNames)}`,
  );

  assert.equal(
    custom,
    image,
    `the uv halves resolve to different groups (${custom} vs ${image}), so a uv bump would arrive as\n` +
      '  two PRs editing the same tool — the nx (#141/#193), Playwright (#204) and pnpm (#225) shape.',
  );
});

// PR #347 (2026-09-04) — the uv group half-bumped WITH the grouping rule in place. The github-releases
// half moved to 0.12.8; the four `ghcr.io/astral-sh/uv` image refs stayed at 0.12.7. Mechanism, from
// renovate@44.62.0's own dist: `minimumReleaseAgeBehaviour` defaults to `timestamp-required`, the
// docker datasource has release timestamps ONLY for Docker Hub (`tag_last_pushed`), so a ghcr.io
// release is `pendingChecks` for ever under a cooldown — and `generateBranchConfig` (updates/generate.js)
// REMOVES pending upgrades from a branch that has any non-pending ones ("Branch is not pending,
// removing pending upgrades"). One clock for both halves is the only state in which "one version
// string, many sites" can hold, and the only clock ghcr.io can keep is none.
function resolvedMinimumReleaseAge(dep) {
  let value;
  for (const rule of packageRules) {
    if (!ruleMatches(rule, dep)) continue;
    if (Object.hasOwn(rule, 'minimumReleaseAge')) value = rule.minimumReleaseAge;
  }
  return value;
}

test('both uv halves resolve to NO release-age cooldown — the one clock ghcr.io can keep (PR #347)', () => {
  const custom = resolvedMinimumReleaseAge(uvDep('custom.regex'));
  const image = resolvedMinimumReleaseAge(uvDep('dockerfile', 'ghcr.io/astral-sh/uv', 'docker'));
  for (const [half, value] of [
    ['custom-manager (github-releases)', custom],
    ['docker image (ghcr.io)', image],
  ]) {
    assert.equal(
      value,
      null,
      `the uv ${half} half resolves minimumReleaseAge to ${JSON.stringify(value)}, not null.\n` +
        '  With a cooldown, the ghcr.io half has no releaseTimestamp to age against and Renovate 44\n' +
        '  (minimumReleaseAgeBehaviour=timestamp-required) marks it pending for ever, then drops it from\n' +
        '  the group branch — PR #347 moved eight sites and left the four image tags behind.',
    );
  }
  // The grouping rule and the cooldown rule must be the SAME rule: a later rule that re-groups uv
  // without restating the cooldown would inherit the 3-day catch-all and re-open the half-bump.
  const uvRules = packageRules.filter((r) => ruleMatches(r, uvDep('custom.regex')) && r.groupName !== undefined);
  const lastUv = uvRules[uvRules.length - 1];
  assert.ok(Object.hasOwn(lastUv, 'minimumReleaseAge'), 'the rule that groups uv does not itself set minimumReleaseAge');
});

test('the uv rule does NOT swallow other docker base images — the control', () => {
  const other = { manager: 'dockerfile', datasource: 'docker', depName: 'python', packageName: 'python', packageFile: 'agents/movie-assistant/Dockerfile', updateType: 'minor' };
  assert.notEqual(resolvedGroupName(other), resolvedGroupName(uvDep('custom.regex')), 'the uv group has swallowed an unrelated docker image');
});

// ── Item #308: the #297 floating-reference class in the APP Dockerfiles ─────────────────────────

test('no app Dockerfile references a :latest image', () => {
  // A digest-pinned `:latest` is reproducible but UNCLASSIFIABLE: every update arrives as an opaque
  // digest churn in `docker base images`, which is the state feature 063 / item #297 removed for
  // the infra images. `latest` is not a version, so its updates cannot be patch/minor/major.
  for (const file of APP_DOCKERFILES.concat(['backend/mc-service/Dockerfile', 'frontend/mcm-app/Dockerfile'])) {
    const text = readFileSync(resolve(REPO_ROOT, file), 'utf8');
    for (const [i, line] of text.split('\n').entries()) {
      if (line.trimStart().startsWith('#')) continue; // prose, including build/run examples
      assert.ok(
        !/(^|\s|=)[\w./-]+:latest(@sha256:[0-9a-f]+)?/.test(line),
        `${file}:${i + 1} references a :latest image —\n    ${line.trim()}\n` +
          '  Pin a version tag so its updates are classified (item #308).',
      );
    }
  }
});

test('every FROM and COPY --from in an app Dockerfile is digest-pinned', () => {
  // `python:3.13-slim` carried NO digest at all: the build resolved whatever 3.13.x-slim was
  // current at build time — unreproducible AND unclassified. `docker:pinDigests` was in `extends`
  // the whole time and could never act on it; see the `docker digest pins` rule in renovate.json
  // for the measured mechanism.
  for (const file of APP_DOCKERFILES) {
    const text = readFileSync(resolve(REPO_ROOT, file), 'utf8');
    for (const [i, line] of text.split('\n').entries()) {
      if (line.trimStart().startsWith('#')) continue;
      const m = /^\s*(?:FROM|COPY\s+--from=)\s*([^\s]+)/.exec(line);
      if (!m || !m[1].includes(':')) continue; // a bare stage name (`--from=build`) is not an image
      assert.match(
        m[1],
        /@sha256:[0-9a-f]{64}$/,
        `${file}:${i + 1} names an image with no digest —\n    ${line.trim()}\n` +
          '  The build then resolves whatever that tag points at on build day.',
      );
    }
  }
});

test('a pinDigest update gets its OWN branch, or it collides with a version update and is dropped', () => {
  // MEASURED (see the rule's own description): with every docker update on one branch,
  // branchify.js de-duplicates on `${packageFile}:${depName}:${currentValue}` and DROPS the second
  // newValue — so `python:3.13-slim`'s pin lost to `3.14-slim` on every run, logged at INFO and
  // reported nowhere. Eight collisions became zero once pinDigest had its own group.
  const pin = { manager: 'dockerfile', datasource: 'docker', depName: 'python', packageName: 'python', packageFile: 'agents/movie-assistant/Dockerfile', updateType: 'pinDigest' };
  const version = { ...pin, updateType: 'minor' };
  assert.notEqual(
    resolvedGroupName(pin),
    resolvedGroupName(version),
    'a pinDigest update shares a branch with the same dep\'s version update, so the pin is silently\n' +
      '  discarded every run — `docker:pinDigests` present in `extends` and doing nothing.',
  );

  // Item #350 REVERSED the original control here. This assertion used to demand that a digest
  // REFRESH stay on `docker base images`, on the reasoning that separating it would split routine
  // churn out for no reason. Then `python:3.13-slim` got its pin (feature 063), its weekly refresh
  // became a `digest` update, and it collided with the still-pending `3.14-slim` version update on
  // the same key — the same `Ignoring upgrade collision`, eight times per run, and the digest never
  // refreshed. A refresh is the one docker update that ALWAYS shares its key with any version update
  // of the same image, so it needs its own namespace as much as the initial pin does.
  assert.equal(
    resolvedGroupName({ ...pin, updateType: 'digest' }),
    resolvedGroupName(pin),
    'a digest REFRESH rides a different branch from the initial pin, so once an image is pinned its\n' +
      '  refresh collides with any version update of the same image and is dropped (item #350).',
  );
  assert.notEqual(
    resolvedGroupName({ ...pin, updateType: 'digest' }),
    resolvedGroupName(version),
    'a digest refresh shares a branch with the same dep\'s version update — the #350 collision.',
  );
});

// Item #349. The docker datasource has a releaseTimestamp ONLY for Docker Hub (`tag_last_pushed`);
// renovate@44's `minimumReleaseAgeBehaviour` defaults to `timestamp-required`, so under the 3-day
// cooldown every ghcr.io / quay.io tag and digest is `pendingChecks` FOR EVER, and generate.js drops it
// from any group that also holds a ready upgrade. Measured 2026-09-04: keycloak (quay.io) silently
// stranded in `docker base images`; the uv image half stranded in `uv pin` (PR #347). Waiting on a
// timestamp a registry can never supply is not a cooldown, so those registries run timestamp-optional.
function resolvedRuleValue(dep, key) {
  let value;
  for (const rule of packageRules) {
    if (!ruleMatches(rule, dep)) continue;
    if (Object.hasOwn(rule, key)) value = rule[key];
  }
  return value;
}

const composeDep = (depName, updateType = 'patch') => ({
  manager: 'docker-compose',
  datasource: 'docker',
  depName,
  packageName: depName,
  packageFile: 'infrastructure-as-code/docker/keycloak/compose.yaml',
  updateType,
});

test('registries that never carry a release timestamp run timestamp-optional (item #349)', () => {
  const keycloak = composeDep('quay.io/keycloak/keycloak');
  const uvImage = { ...composeDep('ghcr.io/astral-sh/uv'), manager: 'dockerfile', packageFile: 'agents/movie-assistant/Dockerfile' };
  // `digest` left this list with feature 121 (FR-009): the digest record gives such a pin a first-seen time, so its
  // refresh waits the 3 days like any other. matured-digest-config.guard.test.mjs holds that half.
  for (const dep of [keycloak, { ...keycloak, updateType: 'pinDigest' }, uvImage]) {
    assert.equal(
      resolvedRuleValue(dep, 'minimumReleaseAgeBehaviour'),
      'timestamp-optional',
      `${dep.depName} (${dep.updateType}) resolves minimumReleaseAgeBehaviour to ` +
        `${JSON.stringify(resolvedRuleValue(dep, 'minimumReleaseAgeBehaviour'))}. Its registry never supplies a\n` +
        '  releaseTimestamp, so under timestamp-required it is pending for ever and silently dropped from\n' +
        '  any mixed group — keycloak in `docker base images`, the uv image in `uv pin` (PR #347).',
    );
  }
});

test('Docker Hub images KEEP timestamp-required — their cooldown is real (item #349 control)', () => {
  // NARROWED AT THE CAUSE — item #412. This control used to say "Docker Hub tags AND DIGESTS carry
  // `tag_last_pushed`, so the cooldown there is temporal". The first half is true and is what this
  // test still protects. The second half was false, and measurably so: renovate ages a digest-class
  // update against `newestMatchingVersionTimestamp` from the VERSION lookup, never against the tag's
  // own `tag_last_pushed`, so three Docker Hub deps were `pendingChecks` for ever (see the sibling
  // test below). The rule that fixes them is scoped to pinDigest/digest precisely so that THIS
  // assertion keeps holding — the guard was updated where its premise was wrong, not relaxed.
  //
  // `composeDep` defaults to updateType `patch`, i.e. a VERSION update. That is the subject here.
  for (const depName of ['postgres', 'node', 'quay-lookalike/keycloak']) {
    for (const updateType of ['patch', 'minor', 'major']) {
      assert.equal(
        resolvedRuleValue(composeDep(depName, updateType), 'minimumReleaseAgeBehaviour'),
        undefined,
        `${depName} (${updateType}) resolves minimumReleaseAgeBehaviour to a rule value; a Docker Hub ` +
          'VERSION update must keep the real, temporal 3-day cooldown (feature 034)',
      );
    }
  }
});

test('a digest-class docker update is NOT stalled on a timestamp it cannot have (item #412)', () => {
  // The fault this pins is silent and permanent, which is why it survived for months with
  // `docker:pinDigests` in `extends`: no timestamp + the DEFAULT `timestamp-required` makes
  // `isPending` true for ever (util/minimum-release-age.js — nothing makes a missing timestamp
  // appear), and generateBranchConfig then drops the pending upgrade from a branch that holds a
  // ready one. Measured 2026-09-12 with CI's own RENOVATE_DOCKER_MAX_PAGES=10: clickhouse and
  // mongodb pinDigest, and `rust` digest — the last already pinned, so what was stalled was its
  // digest REFRESH, the item #303 class reopened.
  //
  // Docker Hub is the interesting case and the reason this is asserted separately from the ghcr.io /
  // quay.io rule: those registries never time-stamp ANYTHING, whereas Docker Hub time-stamps version
  // releases and not these.
  // NARROWED AT THE CAUSE — feature 121. A Dockerfile's or compose file's digest REFRESH no longer comes from the docker
  // managers at all: it is served from the digest record, where every digest has a time. The exemption stays for
  // the two cases the record does not cover: a first pin (pinDigest), and a digest outside those files.
  for (const depName of ['clickhouse/clickhouse-server', 'mongodb/mongodb-community-server', 'rust', 'node']) {
    for (const [updateType, manager] of [['pinDigest', 'docker-compose'], ['pinDigest', 'dockerfile'], ['digest', 'github-actions']]) {
      assert.equal(
        resolvedRuleValue({ ...composeDep(depName, updateType), manager }, 'minimumReleaseAgeBehaviour'),
        'timestamp-optional',
        `${depName} (${updateType}) does not resolve to timestamp-optional, so a digest update with no ` +
          'obtainable timestamp is pendingChecks for ever and is proposed NEVER, reporting nothing',
      );
    }
  }
});

test('the timestamp-optional WARN is remapped below WARN, or it lands in Repository Problems weekly', () => {
  // Under timestamp-optional Renovate logs ONCE per run at WARN. WARNs are what the Dependency
  // Dashboard's "Repository Problems" section is built from, and renovate-health.mjs reads that
  // section as the channel-death signal (item #311). A permanent, expected warning there would
  // either be tuned out — the failure mode §5 of the runbook exists to prevent — or fire the health
  // digest every week. Renovate 44.46.7's notes point at logLevelRemap for exactly this message.
  const message =
    'Some release(s) did not have a releaseTimestamp, but as we\'re running with ' +
    'minimumReleaseAgeBehaviour=timestamp-optional, proceeding. See debug logs for more information';
  const remaps = config.logLevelRemap ?? [];
  const hit = remaps.find((r) => {
    const m = /^\/(.*)\/([a-z]*)$/.exec(r.matchMessage ?? '');
    return m ? new RegExp(m[1], m[2]).test(message) : r.matchMessage === message;
  });
  assert.ok(hit, 'no logLevelRemap entry matches the timestamp-optional warning');
  assert.ok(['info', 'debug', 'trace'].includes(hit.newLogLevel), `the remap sends it to ${hit.newLogLevel}, still WARN-or-worse`);
});

test('the uv image refs ride `ci tooling` with the uv binary, not `docker images` (feature 117; formerly `uv pin`)', () => {
  // The re-tag is what makes this bite: `ghcr.io/astral-sh/uv` is now a real version the docker
  // manager can classify, so `docker base images` would claim it and a uv bump would arrive as two
  // PRs editing the same tool. Item #307 wired the group; this asserts the re-tag landed inside it.
  const image = { manager: 'dockerfile', datasource: 'docker', depName: 'ghcr.io/astral-sh/uv', packageName: 'ghcr.io/astral-sh/uv', packageFile: 'agents/movie-assistant/Dockerfile', updateType: 'minor' };
  assert.equal(resolvedGroupName(image), 'ci tooling', `the uv image refs resolve to ${resolvedGroupName(image)}`);
});

// ── Maestro CLI pin (item #224) ──────────────────────────────────────────────
//
// The install step pipes a FIXED url into bash, which reads as pinned. Its own source branches on
// $MAESTRO_VERSION: unset takes `releases/latest/download/maestro.zip`, set takes
// `releases/download/cli-$MAESTRO_VERSION/`. So the URL was pinned and the ARTIFACT was not, and
// every mobile-agent-flows run installed whatever shipped that day. Same class as the floating Trivy
// tag (#303) and the floating uv (#307).
//
// Both halves are asserted, because either alone is worthless: a pin no manager tracks goes stale,
// and a manager whose regex misses is indistinguishable from no manager — the failure that let the
// nx half-bump through twice.

// Item #1147 moved the pin out of app-ci.yml into scripts/ci-install-maestro.sh, as a (version,
// sha256) pair like Trivy's. The vendor installer it replaced also installed into the shared
// ~/.maestro and appended `export PATH=…` to ~/.bashrc and ~/.zshrc on every run (644 copies each on
// the host runner by 2026-11-26). The home-dir half is host-runner-shared-state.guard.test.mjs; this
// half is the pin and the manager that keeps it current.
const MAESTRO_INSTALLER = 'scripts/ci-install-maestro.sh';

test('the Maestro install is pinned to a version and checksum rather than resolving latest at run time', () => {
  const appCi = readFileSync(resolve(REPO_ROOT, '.forgejo/workflows/app-ci.yml'), 'utf8');
  const executable = appCi.split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join('\n');
  assert.match(executable, /\bbash[ \t]+scripts\/ci-install-maestro\.sh[ \t]+"\$[A-Z_]+"/, `app-ci.yml no longer installs Maestro through ${MAESTRO_INSTALLER}`);
  assert.doesNotMatch(executable, /get\.maestro\.mobile\.dev/, 'app-ci.yml runs the vendor Maestro installer again (it writes ~/.bashrc and ~/.zshrc)');
  assert.doesNotMatch(executable, /MAESTRO_VERSION=/, 'app-ci.yml names a Maestro version again; the pin lives in the installer alone');

  const text = readFileSync(resolve(REPO_ROOT, MAESTRO_INSTALLER), 'utf8');
  const v = (name) => new RegExp(`^${name}=(\\S+)$`, 'm').exec(text)?.[1] ?? null;
  assert.match(String(v('MAESTRO_VERSION')), /^\d+\.\d+\.\d+$/);
  assert.match(String(v('MAESTRO_SHA256')), /^[0-9a-f]{64}$/, `${MAESTRO_INSTALLER}: MAESTRO_SHA256 is not a sha256`);
  assert.equal(
    v('MAESTRO_SHA256_FOR'), v('MAESTRO_VERSION'),
    `${MAESTRO_INSTALLER}: MAESTRO_VERSION is ${v('MAESTRO_VERSION')} but its checksum was taken for ${v('MAESTRO_SHA256_FOR')}.\n` +
      '  Run: node scripts/refresh-pinned-sha256.mjs --write (downloads, hashes, matches the publisher).',
  );
});

test('a customManager keeps the Maestro pin current, and its regex actually captures it', () => {
  const manager = (config.customManagers ?? []).find((m) => m.depNameTemplate === 'mobile-dev-inc/maestro');
  assert.ok(manager, 'expected a customManagers entry for mobile-dev-inc/maestro');
  assert.equal(manager.datasourceTemplate, 'github-releases');
  // The repository tags releases `cli-2.10.0`. Without stripping that prefix Renovate has nothing
  // comparable to the bare version in the installer and proposes NOTHING — silently.
  assert.ok(manager.extractVersionTemplate, 'the cli- tag prefix must be stripped or the manager no-ops');
  assert.match('cli-2.10.0', new RegExp(manager.extractVersionTemplate));

  const patterns = manager.managerFilePatterns ?? [];
  assert.ok(patterns.some((p) => new RegExp(p.replace(/^\/|\/$/g, '')).test(MAESTRO_INSTALLER)), `the Maestro customManager does not cover ${MAESTRO_INSTALLER}`);
  const text = readFileSync(resolve(REPO_ROOT, MAESTRO_INSTALLER), 'utf8');
  const found = manager.matchStrings.flatMap((str) => [...text.matchAll(new RegExp(str, 'g'))]);
  assert.equal(found.length, 1, 'the manager matchString must capture the pin that is actually in the installer');
  assert.equal(found[0].groups.currentValue, /^MAESTRO_VERSION=(\S+)$/m.exec(text)[1]);
  for (const ms of manager.matchStrings) assert.doesNotMatch(ms, /SHA256/, `a Renovate matchString reaches a checksum: ${ms}`);
});

// ── Docker Compose plugin pin (item #1147) ───────────────────────────────────
//
// Four host-runner jobs curl'd `releases/latest` into the shared ~/.docker/cli-plugins. Now each
// installs scripts/ci-install-compose.sh's (version, sha256) pin into its private DOCKER_CONFIG.
const COMPOSE_INSTALLER = 'scripts/ci-install-compose.sh';

test('no workflow installs a floating Docker Compose; the pin is a version tag with checksums taken for it', () => {
  for (const f of readdirSync(resolve(REPO_ROOT, '.forgejo/workflows')).filter((x) => /\.ya?ml$/.test(x))) {
    const executable = readFileSync(resolve(REPO_ROOT, '.forgejo/workflows', f), 'utf8').split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join('\n');
    assert.doesNotMatch(executable, /docker\/compose\/releases\/(latest|download)\//, `${f} downloads Compose itself; use ${COMPOSE_INSTALLER}`);
  }
  const text = readFileSync(resolve(REPO_ROOT, COMPOSE_INSTALLER), 'utf8');
  const v = (name) => new RegExp(`^${name}=(\\S+)$`, 'm').exec(text)?.[1] ?? null;
  assert.match(String(v('COMPOSE_VERSION')), /^v\d+\.\d+\.\d+$/);
  for (const sha of ['COMPOSE_SHA256_LINUX_X86_64', 'COMPOSE_SHA256_LINUX_AARCH64']) {
    assert.match(String(v(sha)), /^[0-9a-f]{64}$/, `${COMPOSE_INSTALLER}: ${sha} is not a sha256`);
  }
  assert.equal(
    v('COMPOSE_SHA256_FOR'), v('COMPOSE_VERSION'),
    `${COMPOSE_INSTALLER}: COMPOSE_VERSION is ${v('COMPOSE_VERSION')} but its checksums were taken for ${v('COMPOSE_SHA256_FOR')}.\n` +
      '  Run: node scripts/refresh-pinned-sha256.mjs --write (downloads, hashes, matches the publisher).',
  );
});

test('Renovate tracks the Compose pin in the installer, and its matchString cannot reach a checksum', () => {
  const managers = (config.customManagers ?? []).filter((m) => (m.depNameTemplate ?? '') === 'docker/compose');
  assert.equal(managers.length, 1, 'expected exactly one customManager tracking docker/compose');
  assert.equal(managers[0].datasourceTemplate, 'github-releases');
  const patterns = managers[0].managerFilePatterns ?? [];
  assert.ok(patterns.some((p) => new RegExp(p.replace(/^\/|\/$/g, '')).test(COMPOSE_INSTALLER)), `the Compose customManager does not cover ${COMPOSE_INSTALLER}`);
  const text = readFileSync(resolve(REPO_ROOT, COMPOSE_INSTALLER), 'utf8');
  const captured = managers[0].matchStrings.map((ms) => new RegExp(ms).exec(text)?.groups?.currentValue).filter(Boolean);
  assert.deepEqual(captured, [/^COMPOSE_VERSION=(\S+)$/m.exec(text)[1]], `the Compose customManager must capture COMPOSE_VERSION in ${COMPOSE_INSTALLER}, and only it`);
  for (const ms of managers[0].matchStrings) assert.doesNotMatch(ms, /SHA256/, `a Renovate matchString reaches a checksum: ${ms}`);
});

// ── Item #487 — the weekly CVE sweep must decide before Renovate opens the PRs it will block ─────
//
// Two crons fired at the same minute on a forge with ONE runner: `renovate.yml`'s window run, which
// CREATES infra-touching PRs, and `infra-image-scan.yml`'s full weekly sweep, which decides whether
// they can merge. Measured 2026-09-18:
//
//   07:01:45  PR #475 created        07:02:16  PR #478 created
//   07:02:22  run 3521 starts        — the sweep, on main
//   07:46     RED — three amqp091-go CRITICALs on grafana/otel-lgtm:0.32.1, published 09-16
//
// `main` had been failing its weekly CVE gate for 44 minutes by the time anyone could know, and
// #478 (node/rust/keycloak digest pins, no bearing on otel-lgtm) was unmergeable from creation on
// someone else's CVE. Running the sweep FIRST makes Friday deterministic.

const SWEEP_WORKFLOW = resolve(REPO_ROOT, '.forgejo/workflows/infra-image-scan.yml');
const sweepWorkflow = parseYaml(readFileSync(SWEEP_WORKFLOW, 'utf8'));

/** Absolute hour-of-week (0 = Sunday 00:00) for every slot a cron fires in. */
const absoluteHours = (expression) =>
  [...cronSlots(expression)].map((slot) => {
    const [dow, hour] = slot.split(':').map(Number);
    return dow * 24 + hour;
  });

test('(#487) the weekly CVE sweep runs STRICTLY EARLIER than the Renovate window', () => {
  const sweepCrons = (sweepWorkflow?.on?.schedule ?? []).map((e) => e.cron);
  assert.ok(sweepCrons.length > 0, 'infra-image-scan.yml declares no scheduled trigger at all');

  // The Renovate WINDOW run only — the nightly `0 3 * * *` is the schedule-EXEMPT security channel
  // and is a different job, which routine updates defer past. Comparing against it would be
  // comparing against the wrong cron.
  const windowCrons = (workflow?.on?.schedule ?? [])
    .map((e) => e.cron)
    .filter((c) => !cronSlots(c).size || [...cronSlots(c)].length <= 1);
  assert.ok(
    windowCrons.length > 0,
    'renovate.yml has no single-slot (window) cron — the nightly fires 7 slots, the window exactly 1',
  );

  const latestSweep = Math.max(...sweepCrons.flatMap(absoluteHours));
  const earliestWindow = Math.min(...windowCrons.flatMap(absoluteHours));

  assert.ok(
    latestSweep < earliestWindow,
    'the weekly CVE sweep must fire STRICTLY BEFORE the Renovate window, so `main`\'s CVE posture ' +
      'is known before Renovate opens a branch that would inherit a failure (item #487).\n' +
      `  infra-image-scan crons (UTC): ${sweepCrons.join(' , ')}  → latest hour-of-week ${latestSweep}\n` +
      `  renovate window crons  (UTC): ${windowCrons.join(' , ')}  → earliest hour-of-week ${earliestWindow}`,
  );

  // The gap must budget for QUEUE DEPTH, not for the job. The sweep itself takes ~3 minutes, but
  // the capacity-1 runner may be inside a ~35-minute `app-e2e`, and a heavy weekly build
  // (devcontainer-image 06:00, timeout-minutes: 60) sits between them. (Feature 080 deleted the
  // other one that used to sit there.)
  assert.ok(
    earliestWindow - latestSweep >= 2,
    `only ${earliestWindow - latestSweep}h between the sweep and the window — too tight to absorb a ` +
      'queued app-e2e, let alone the two 60-minute Friday image builds in between',
  );
});

// ── Item #1129 — the security cadence ─────────────────────────────────────────────────────────
//
// Security PRs are schedule-exempt, so they arrive on whichever run comes first: worst case, one
// interval between runs, plus vulnerabilityAlerts.minimumReleaseAge. Decided with item #925's
// queue-wait figures: at most 24 h. The security cron must also never fire inside the routine window:
// a run there does routine updates too, ahead of the Friday CVE sweep (item #487). `0 */6 * * *` is
// exactly that mistake, at 06:00 UTC under EDT and 09:00 UTC under EST.
const AGE_HOURS = { hour: 1, hours: 1, day: 24, days: 24 };

test('(#1129) security PRs land within 24 h: cron interval + minimumReleaseAge, and the cron stays out of the routine window', () => {
  const security = (workflow?.on?.schedule ?? []).map((e) => e.cron).filter((c) => cronSlots(c).size > 1);
  assert.equal(security.length, 1, `expected exactly one multi-slot (security) cron in renovate.yml, got ${JSON.stringify(security)}`);
  const [cron] = security;
  const [, hourField, dom, month, dow] = cron.trim().split(/\s+/);
  assert.deepEqual([dom, month, dow], ['*', '*', '*'], `the security cron '${cron}' must fire every day`);
  const hours = [...expandCronField(hourField, 0, 23)].sort((a, b) => a - b);
  const gaps = hours.map((h, i) => ((hours[(i + 1) % hours.length] - h + 24) % 24) || 24);
  const interval = Math.max(...gaps);

  const m = /^(\d+)\s*(hours?|days?)$/.exec(String(config.vulnerabilityAlerts?.minimumReleaseAge ?? ''));
  assert.ok(m, `vulnerabilityAlerts.minimumReleaseAge '${config.vulnerabilityAlerts?.minimumReleaseAge}' is not "<n> hours|days"`);
  const age = Number(m[1]) * AGE_HOURS[m[2]];
  assert.ok(
    interval + age <= 24,
    `a security fix can wait ${interval} h for a run + ${age} h minimumReleaseAge = ${interval + age} h; item #1129 decided <= 24 h`,
  );

  for (const [label, offset] of Object.entries(TIMEZONE_OFFSETS[config.timezone] ?? {})) {
    const routine = new Set((config.schedule ?? []).flatMap((w) => [...windowSlotsInUtc(w, offset)]));
    const inside = [...cronSlots(cron)].filter((s) => routine.has(s));
    assert.deepEqual(inside, [], `under ${label} the security cron '${cron}' fires inside the routine window at ${inside.join(', ')} (dow:hour UTC)`);
  }
});

test('(#487) both crons are UTC-fixed, so DST cannot narrow the gap', () => {
  // Actions cron is UTC-only and does not observe DST. The renovate.json WINDOW is local-time and
  // does drift — but the distance between these two UTC crons cannot. This asserts the property the
  // gap calculation above rests on: neither file expresses its cron in local time.
  const all = [
    ...(sweepWorkflow?.on?.schedule ?? []).map((e) => e.cron),
    ...(workflow?.on?.schedule ?? []).map((e) => e.cron),
  ];
  for (const cron of all) {
    assert.equal(cron.trim().split(/\s+/).length, 5, `'${cron}' is not a 5-field UTC cron`);
  }
  // And the ordering reason is written down where the next editor will see it, so a later
  // "tidy the crons together" cannot silently undo it.
  const sweepText = readFileSync(SWEEP_WORKFLOW, 'utf8');
  assert.match(
    sweepText,
    /item #487/,
    'infra-image-scan.yml must state WHY its cron is where it is — an unexplained time gets tidied',
  );
});

// ── Item #486 — how the four weekly PR slots are allocated ───────────────────────────────────────
//
// `prHourlyLimit` is 4 with ONE in-window run a week, so it IS the weekly throughput. Three
// lockFileMaintenance channels (pnpm, cargo-deps, python-deps) at prPriority 5 took three of those
// four slots every week, measured over three consecutive windows. `docker base images` — the channel
// carrying base-image security bumps for the same images `infra-image-scan` blocks merges over —
// was SIXTH in the rate-limited queue, i.e. a ~six-week wait.

const rulesWithPriority = () =>
  (config.packageRules ?? []).map((r, i) => ({ i, ...r })).filter((r) => r.prPriority !== undefined);

const ruleFor = (groupName) => (config.packageRules ?? []).find((r) => r.groupName === groupName);

test('(#486) docker base images outranks routine work but NOT the lockfile refresh', () => {
  // Feature 117 US3 re-derived the allocation. The group rules match patch and minor only, so lockFileMaintenance no
  // longer inherits a group name and is ONE branch; the routine set is four groups plus that branch, five in all,
  // within prHourlyLimit (6). prPriority now orders creation: the lockfile refresh first (it keeps the gates green),
  // then `ci tooling`, then the docker images and digest refreshes (#486's security stream), then patch and minor.
  const lfm = (config.packageRules ?? []).find((r) => (r.matchUpdateTypes ?? []).includes('lockFileMaintenance'));
  assert.ok(lfm, 'the lockFileMaintenance prPriority rule is gone');
  const prio = Object.fromEntries(['ci tooling', 'docker images', 'digest pins', 'patch and minor'].map((g) => [g, ruleFor(g)?.prPriority]));
  for (const [g, v] of Object.entries(prio)) {
    assert.equal(typeof v, 'number', `the \`${g}\` rule carries no prPriority`);
    assert.ok(v > 0 && v < lfm.prPriority, `\`${g}\` (${v}) must outrank majors (0) and stay below lock file maintenance (${lfm.prPriority})`);
  }
  assert.ok(prio['docker images'] > prio['patch and minor'], 'docker images must outrank patch and minor (item #486)');
  assert.ok(prio['ci tooling'] >= prio['docker images'], 'ci tooling is the first routine group (research R5)');
  assert.ok(config.prHourlyLimit >= 5, 'five routine branches must fit one window');
});

test('(#486) every later docker rule that takes its own groupName RESETS the priority', () => {
  // Renovate merges packageRules in order and a later rule overrides only the keys it SETS. A later
  // docker rule with its own groupName and no prPriority would silently INHERIT `docker base
  // images`' priority and compete for the very slot this change exists to secure — defeating it
  // while every other assertion here still passed.
  const docker = ruleFor('docker images');
  const dockerIndex = (config.packageRules ?? []).indexOf(docker);
  assert.ok(dockerIndex >= 0);
  // Feature 117: only a rule that can match one of the same update types can inherit from it.
  const overlaps = (rule) => !rule.matchUpdateTypes || rule.matchUpdateTypes.some((u) => docker.matchUpdateTypes.includes(u));

  const leaked = [];
  (config.packageRules ?? []).forEach((rule, i) => {
    if (i <= dockerIndex) return;
    if (!rule.groupName || rule.groupName === 'docker images' || !overlaps(rule)) return;
    // Only rules that can match what rule `dockerIndex` matched can inherit from it.
    const matchesDocker = (rule.matchDatasources ?? []).includes('docker');
    const matchesAnyManager = !rule.matchDatasources && !rule.matchManagers && rule.matchUpdateTypes;
    if (!matchesDocker && !matchesAnyManager) return;
    if (rule.prPriority === undefined) leaked.push(`[${i}] ${rule.groupName}`);
  });

  assert.deepEqual(
    leaked,
    [],
    'these rules take a groupName away from `docker images` but set no prPriority, so they ' +
      `inherit ${docker.prPriority} and compete for its slot:\n  ${leaked.join('\n  ')}\n` +
      'Set "prPriority" explicitly on each, with a pointer to the docker images rule.',
  );
});

test('(#486) the allocation decision is RECORDED, not just enacted', () => {
  // The item's first acceptance criterion. A priority number with no rationale beside it is the
  // thing the next reader "tidies away", and `renovate.json` carries its reasoning inline by
  // convention throughout.
  const raw = readFileSync(CONFIG, 'utf8');
  assert.match(raw, /item #486/, 'renovate.json must record WHY the slots are allocated as they are');
  assert.ok(rulesWithPriority().length >= 3, 'expected the lockfile rule plus the two explicit resets');
});

// 2026-11-12. The leak test above checks rules by their matchDatasources, so it missed two
// inheritances: a rule that names docker packages WITHOUT a datasource (`uv pin`), and the major
// branch, which keeps groupName `docker base images` and is only split off by separateMajorMinor.
// These assert the RESOLVED priority per dependency instead, which is what Renovate acts on.
// Renovate 44 sets a branch's prPriority from `upgrades[0]` after sorting by depName
// (updates/generate.js generateBranchConfig) — NOT the highest of its upgrades — so every half of a
// mixed group must resolve the same value, or the branch's rank depends on which half moved.
const resolvedPriority = (dep) => {
  let value;
  for (const rule of packageRules) {
    if (ruleMatches(rule, dep) && Object.hasOwn(rule, 'prPriority')) value = rule.prPriority;
  }
  return value ?? 0;
};
const priorityDep = (depName, updateType) => ({
  manager: 'dockerfile',
  datasource: 'docker',
  depName,
  packageName: depName,
  packageFile: 'agents/movie-assistant/Dockerfile',
  updateType,
});

test('(2026-11-12) a docker MAJOR sorts with routine work, not with the base-image security stream', () => {
  const base = ruleFor('docker images').prPriority;
  for (const updateType of ['patch', 'minor']) {
    assert.equal(resolvedPriority(priorityDep('node', updateType)), base, `a node ${updateType} must keep the base-images priority`);
  }
  assert.equal(
    resolvedPriority(priorityDep('node', 'major')),
    0,
    'a docker major inherits the base-images priority and takes a weekly slot ahead of `docker digest\n' +
      '  pins` (the 2026-11-12 dashboard: node 24 -> 26). Reset it to 0 in a rule after `docker base images`.',
  );
  assert.equal(
    resolvedPriority(priorityDep('node', 'digest')),
    ruleFor('digest pins').prPriority,
    'the major reset must not reach digest refreshes',
  );
});

test('(2026-11-12) both halves of uv resolve the SAME priority: `ci tooling`\'s since feature 117', () => {
  const image = resolvedPriority(priorityDep('ghcr.io/astral-sh/uv', 'patch'));
  const release = resolvedPriority({
    manager: 'custom.regex',
    datasource: 'github-releases',
    depName: 'astral-sh/uv',
    packageName: 'astral-sh/uv',
    packageFile: '.forgejo/workflows/app-ci.yml',
    updateType: 'patch',
  });
  assert.equal(image, release, `uv's image half resolves ${image} and its release half ${release}: the branch's rank then depends on which half sorts first`);
  assert.equal(image, ruleFor('ci tooling').prPriority, 'uv rides `ci tooling` and must sort with it');
});

// ── 2026-10-09: stateful datastore majors (PR #698) ─────────────────────────────────────────────────
// `docker base images (major)` merged clickhouse 25.12 -> 26.6 and redis 7 -> 8 for the production
// Langfuse stack on a green CI that never starts that stack. Every database image now needs a tick on
// a MAJOR, exactly like opensearch and langfuse — and keeps its patch stream automatic.
const STATEFUL_DATASTORES = ['postgres', 'mongodb/mongodb-community-server', 'redis', 'clickhouse/clickhouse-server'];

test('(2026-10-09) every stateful datastore MAJOR requires dashboard approval; its PATCH does not', () => {
  for (const depName of STATEFUL_DATASTORES) {
    assert.equal(
      resolvedRuleValue(heldImage(depName, 'major'), 'dependencyDashboardApproval'),
      true,
      `a ${depName} MAJOR no longer requires dashboard approval — a database major is a data migration, and ` +
        'app-e2e does not exercise every stack it runs in (PR #698 merged clickhouse/redis majors on green).',
    );
    assert.equal(
      resolvedRuleValue(heldImage(depName, 'patch'), 'dependencyDashboardApproval'),
      undefined,
      `a ${depName} PATCH requires dashboard approval — the within-major patch stream is the security patch ` +
        'stream for the running image and must stay automatic.',
    );
  }
});

// UPDATED AT THE CAUSE — spec 081 US8a (item #819, PR #817). These tests asserted the `<9` HARD hold
// added 2026-10-23, when mongod 9.0.4 refused this host's kernel (Ubuntu 7.0.0-27, upstream 7.0.6;
// SERVER-121912) and 9.0's uid-1000 mongod could not open an 8.0 volume. Both premises are discharged:
// the host runs 7.0.0-38 (upstream 7.0.14) since 2026-10-24, which 9.0.4's Ubuntu exemption
// (SERVER-131779) admits, and PR #817 itself moves every mongo pin to 9.0 with the re-own wrapper. A
// `<9` left behind would block the 9.0 actually deployed and make Renovate propose a downgrade. As for
// opensearch (071), langfuse (072) and the observability postgres (US8b), a discharged hold and a deleted
// one look identical from the absence of `allowedVersions`, so what is asserted is the SUCCESSOR: no
// ceiling, the next major (10) still needs a dashboard tick, and the patch stream stays automatic.
test('(081 US8a, item #819) the mongo hold is DISCHARGED — replaced by approval, not by nothing', () => {
  for (const updateType of ['patch', 'minor', 'major']) {
    assert.equal(
      resolvedAllowedVersions(heldImage('mongodb/mongodb-community-server', updateType)),
      null,
      `mongodb ${updateType} still carries a version ceiling — PR #817 moved every mongo pin to 9.0, so a ` +
        '`<9` left behind blocks the version actually deployed and Renovate would propose a downgrade.',
    );
  }
  assert.equal(
    resolvedRuleValue(heldImage('mongodb/mongodb-community-server', 'major'), 'dependencyDashboardApproval'),
    true,
    'a mongodb MAJOR no longer requires dashboard approval — 8 -> 9 needed a data-owner migration and a host ' +
      'kernel change; the next major is a data migration too, never a Friday-window merge.',
  );
  assert.equal(
    resolvedRuleValue(heldImage('mongodb/mongodb-community-server', 'patch'), 'dependencyDashboardApproval'),
    undefined,
    'a mongodb PATCH requires dashboard approval — the within-major patch stream is the security patch ' +
      'stream for the running image and must stay automatic.',
  );
});

// UPDATED AT THE CAUSE — spec 081 US8b. This test asserted the `<17` HARD hold on the shared
// Langfuse/Unleash postgres. US8b moved both databases to 18 together (Unleash restored, Langfuse traces
// discarded per ADR-0002 §4) and lifted the hold in the same change. A hold deliberately discharged and
// a hold someone deleted look identical from the absence of `allowedVersions`, so — exactly as for
// opensearch (071) and langfuse (072) — what is asserted now is the SUCCESSOR: no ceiling (a `<17` left
// behind would block the 18 actually deployed) AND the next major still needs a dashboard tick.
// langfuse-postgres-shared-pin.guard is the second lock: it reds a 19 that arrives without its own spec.
test('(081 US8b) the shared observability postgres hold is DISCHARGED — replaced by approval, not by nothing', () => {
  for (const packageFile of [
    'infrastructure-as-code/docker/observability/compose.yaml',
    'infrastructure-as-code/docker/observability/compose.prod.yaml',
  ]) {
    for (const updateType of ['patch', 'minor', 'major']) {
      assert.equal(
        resolvedAllowedVersions({ ...heldImage('postgres', updateType), packageFile }),
        null,
        `${packageFile}: postgres ${updateType} still carries a version ceiling — spec 081 US8b moved the ` +
          'shared Langfuse/Unleash pin to 18, so a ceiling below 18 now blocks the version actually deployed.',
      );
    }
    assert.equal(
      resolvedRuleValue({ ...heldImage('postgres', 'major'), packageFile }, 'dependencyDashboardApproval'),
      true,
      `${packageFile}: a postgres MAJOR on the shared Langfuse/Unleash pin no longer requires dashboard ` +
        'approval. Moving it is a data migration of the Unleash store (dump/restore), never a Friday-window merge.',
    );
    assert.equal(
      resolvedRuleValue({ ...heldImage('postgres', 'patch'), packageFile }, 'dependencyDashboardApproval'),
      undefined,
      `${packageFile}: a postgres PATCH requires dashboard approval — the within-major patch stream is the ` +
        'security patch stream for the running image and must stay automatic.',
    );
  }
  // And it resolves exactly like the other postgres pins: the observability files are no longer special.
  for (const key of ['allowedVersions', 'dependencyDashboardApproval']) {
    assert.equal(
      resolvedRuleValue({ ...heldImage('postgres', 'major'), packageFile: 'infrastructure-as-code/docker/observability/compose.prod.yaml' }, key),
      resolvedRuleValue({ ...heldImage('postgres', 'major'), packageFile: 'infrastructure-as-code/docker/keycloak/compose.yaml' }, key),
      `the observability postgres and keycloak postgres resolve to DIFFERENT ${key} — a file-scoped rule survived.`,
    );
  }
});

// ── the OpenWiki generator's locked tree moves as ONE unit (item #704) ───────────────────────────────
//
// The generator's dependency tree is installed from tools/openwiki-generator/pnpm-lock.yaml (the
// wiki-maintain job, `--frozen-lockfile`), while the dev container's toolchain image still installs
// `npm install -g openwiki@<v> mermaid jsdom` globally. wiki-maintain.guard.test.mjs fails if the two
// openwiki versions differ, so a bump that moves one half and strands the other arrives RED. Same
// splitting mechanism as nx and Playwright: the generic npm rules match first, a customManager's
// manager is `custom.regex`, and the LAST matching groupName wins.

const GENERATOR_MEMBERS = [
  { label: 'toolchain.Dockerfile openwiki', manager: 'custom.regex', packageFile: '.devcontainer/toolchain.Dockerfile', depName: 'openwiki' },
  { label: 'generator manifest openwiki', manager: 'npm', packageFile: 'tools/openwiki-generator/package.json', depName: 'openwiki' },
  { label: 'generator manifest mermaid', manager: 'npm', packageFile: 'tools/openwiki-generator/package.json', depName: 'mermaid' },
  { label: 'generator manifest jsdom', manager: 'npm', packageFile: 'tools/openwiki-generator/package.json', depName: 'jsdom' },
];

for (const updateType of ['patch', 'minor', 'major']) {
  test(`the OpenWiki generator's pins are proposed in ONE group on the ${updateType} track`, () => {
    const groups = GENERATOR_MEMBERS.map((m) => ({ ...m, groupName: resolvedGroupName({ ...m, datasource: 'npm', updateType }) }));
    const shown = groups.map((g) => `    ${g.label.padEnd(32)} group=${JSON.stringify(g.groupName)}`).join('\n');
    // `openwiki generator major` on the major track; off it the reviewed `openwiki generator` (2026-12-26, PR #1355),
    // no longer `patch and minor`, whose other updates the generator's deliberate version pin held red.
    const expected = updateType === 'major' ? 'openwiki generator major' : 'openwiki generator';
    assert.deepEqual([...new Set(groups.map((g) => g.groupName))], [expected],
      `on the ${updateType} track the generator's pins do not share the ${JSON.stringify(expected)} group:\n${shown}\n` +
        '  A stranded half is a red bot PR (the dev-container parity guard) or, worse, a generator that\n' +
        '  moves without its Mermaid parser. Item #704.');
  });
}

test('the OpenWiki generator group does not swallow unrelated npm packages', () => {
  // The control: `mermaid`/`jsdom` are grouped by FILE, so the same names elsewhere stay where they were.
  for (const dep of [
    { manager: 'npm', packageFile: 'package.json', depName: 'yaml' },
    { manager: 'npm', packageFile: 'frontend/mcm-app/package.json', depName: 'mermaid' },
  ]) {
    // Off the major track every JS patch/minor shares `patch and minor` by design (feature 117); the control is major.
    assert.notEqual(resolvedGroupName({ ...dep, datasource: 'npm', updateType: 'major' }), 'openwiki generator major',
      `${dep.depName} in ${dep.packageFile} was pulled into the generator group`);
  }
});

test('the dev container half of the generator pin is extracted, and the manifest is not ignored', () => {
  const manager = (config.customManagers ?? []).find((m) => m.depNameTemplate === 'openwiki');
  assert.ok(manager, 'no customManager extracts the openwiki pin from .devcontainer/toolchain.Dockerfile');
  assert.equal(manager.datasourceTemplate, 'npm', 'one datasource, so both halves carry ONE depName');
  const dockerfile = readFileSync(resolve(REPO_ROOT, '.devcontainer/toolchain.Dockerfile'), 'utf8');
  const hits = manager.matchStrings.flatMap((s) => [...dockerfile.matchAll(new RegExp(s, 'g'))]);
  assert.equal(hits.length, 1, `the openwiki matchString must hit the Dockerfile's install exactly once (got ${hits.length})`);
  assert.ok(manager.managerFilePatterns.some((p) => new RegExp(p.slice(1, -1)).test('.devcontainer/toolchain.Dockerfile')),
    'the openwiki customManager no longer targets .devcontainer/toolchain.Dockerfile');
  for (const glob of config.ignorePaths ?? []) {
    const re = new RegExp(`^${glob.replace(/\*\*\//g, '(.*/)?').replace(/\*\*/g, '.*').replace(/\*/g, '[^/]*')}$`);
    assert.doesNotMatch('tools/openwiki-generator/package.json', re, `ignorePaths '${glob}' hides the generator manifest from Renovate`);
  }
});

// ── Feature 081 US1 (T005) — the CI-actions holds ─────────────────────────────────────────────────
//
// US1 moves the CI building blocks to their current majors, but two things in the same Renovate
// branch must NOT move with them, and both used to be held by nothing but a sentence in a spec:
//
//   java-jdk   `actions/setup-java`'s `java-version: '17'` is extracted by the github-actions manager as
//              its own dependency (`java-jdk`, datasource `java-version`) and rides the `ci actions`
//              group, so the major-ci-actions branch proposed 17 -> 25 alongside the action bumps. The
//              JDK is an ANDROID TOOLCHAIN decision — it must match what the Expo SDK's Gradle/AGP
//              template supports — so it is held at 17 until US4 re-decides it against SDK 57.
//
//   runner-unsupported action majors   Any action whose new major the M1 runner probe (T004,
//              research.md "Re-baseline deltas") measured NOT running on this forge is held below that
//              major, so the bot stops proposing a bump that cannot land. The table below is the
//              probe's measured result, not an assumption; each entry carries the error the probe read
//              and the rule's description must quote it.
//
// Resolved through the same last-rule-wins model as every other assertion in this file, so a later
// rule that silently re-widens the ceiling fails here.

const ciActionDep = (depName, updateType, datasource = 'github-tags') => ({
  manager: 'github-actions',
  datasource,
  depName,
  packageFile: '.forgejo/workflows/app-ci.yml',
  updateType,
});

// Feature 081 US4 (T027) DECIDED the JDK against SDK 57's Android template: it STAYS 17. SDK 57's
// `expo-template-bare-minimum@57.0.32` android/ tree is byte-identical to SDK 56's (Gradle 9.3.1), and
// `@react-native/gradle-plugin@0.86.3` — like 0.85.3 — builds with `kotlin { jvmToolchain(17) }` on AGP
// 8.12.0, so a JDK move buys nothing and costs a toolchain download. Re-check rule: lift when an SDK's
// React Native gradle plugin moves its jvmToolchain off 17.
//
// The ceiling is a REGEX, and that is load-bearing. github-actions extracts `java-version` with
// `semver-partial` versioning (renovate@44.166.0, manager/github-actions/known-actions/java-version-
// dynamic.js), and Renovate's allowedVersions filter tries the dep's OWN versioning before npm semver.
// semver-partial accepts '<18' as a valid "range" by COERCING it to 18.0, and its matches() is then
// `major === 18 && minor === 0` — so the US1 hold `allowedVersions: "<18"` admitted EXACTLY 18.0.x and
// nothing else: the 2026-10-17 dashboard (item #29) proposed `java-jdk 17 -> 18`. A hold that reads as
// "below 18" and means "only 18.0" is the inverse of itself; a regex is evaluated before any versioning.
const JAVA_JDK_HELD_CEILING = '/^17\\./';

// semver-partial's `matches(version, range)` as shipped in renovate@44.166.0 (versioning/semver-partial),
// reduced to the non-regex path the filter takes when `isValid(range)`; used to prove what a ceiling
// ACTUALLY admits rather than what its text looks like.
const semverPartialAdmits = (version, range) => {
  const v = /^(\d+)\.(\d+)\.(\d+)(?:-([^+]+))?/.exec(version);
  const coerced = /(\d+)(?:\.(\d+))?/.exec(range.trim().replace(/^v/i, ''));
  if (!v || !coerced || v[4]) return false;
  if (Number(v[1]) !== Number(coerced[1])) return false;
  if (/^\d+$/.test(range.trim())) return true;
  return Number(v[2]) === Number(coerced[2] ?? 0);
};
const javaJdkCeilingAdmits = (version, ceiling) => {
  const regex = /^\/(.*)\/$/.exec(ceiling);
  return regex ? new RegExp(regex[1]).test(version) : semverPartialAdmits(version, ceiling);
};

test('(081) java-jdk on setup-java is held at 17 on every track — the SDK-57 decision (US4)', () => {
  for (const updateType of ['patch', 'minor', 'major']) {
    assert.equal(
      resolvedAllowedVersions(ciActionDep('java-jdk', updateType, 'java-version')),
      JAVA_JDK_HELD_CEILING,
      `java-jdk ${updateType} is not held — the major-ci-actions branch would carry a JDK major that SDK 57's\n` +
        '  Android template does not ask for (RN 0.86 gradle plugin: jvmToolchain(17)).',
    );
  }
});

// 2026-12-25 (runs 11800, 11829): the java-version datasource reads api.adoptium.net, and renovate@45's Adoptium client
// turns every non-404 into an ExternalHostError, which aborts the WHOLE repository. A 403 during Adoptium's security
// incident cost that week's window run. The lookup is off; this fails if a later edit turns it back on silently.
test('java-jdk is not looked up: an Adoptium outage must not abort the repository', () => {
  const dep = ciActionDep('java-jdk', 'patch', 'java-version');
  const last = packageRules.filter((r) => r.enabled !== undefined && ruleMatches(r, dep)).at(-1);
  assert.equal(last?.enabled, false, 'java-jdk is enabled again — an api.adoptium.net error would abort every Renovate run (renovate.json, the java-jdk rule)');
  assert.match(JSON.stringify(last?.description ?? ''), /ExternalHostError/, 'the rule must say WHY it is off, so re-enabling it is a decision');
});

test('(081) the java-jdk ceiling ADMITS 17.x and nothing else, under the versioning Renovate really uses', () => {
  const ceiling = resolvedAllowedVersions(ciActionDep('java-jdk', 'major', 'java-version'));
  // Adoptium `semver` strings, the shape the java-version datasource returns.
  for (const version of ['17.0.12+7', '17.0.16+8']) {
    assert.ok(javaJdkCeilingAdmits(version, ceiling), `the java-jdk hold '${ceiling}' blocks ${version} — JDK 17 patches must still flow`);
  }
  for (const version of ['18.0.2+101', '18.0.0+36', '21.0.8+9', '25.0.1+8']) {
    assert.ok(
      !javaJdkCeilingAdmits(version, ceiling),
      `the java-jdk hold '${ceiling}' ADMITS ${version} under semver-partial versioning — '<18' is coerced to 18.0 and\n` +
        '  matches only 18.0.x, so the hold proposes the very major it was written to stop.',
    );
  }
});

// The probe's measured result (T004). `unsupportedFrom` is the first major the runner could not run;
// `measured` is the error text the probe read, which the hold's description must quote.
//
// Measured 2026-10-16, probe commit d6c27606 (run id 5411, on a throwaway branch deleted after the run):
// on BOTH runner labels (`ubuntu-latest` and `kvm`) checkout@v7 and setup-node@v7 ran and verified
// (node v24.19.0), upload-artifact@v3 (the control) succeeded, and upload-artifact@v7's step outcome
// was `failure`. The forge serves no job log, so the error TEXT was read by running the same v7 dist
// against this forge's server URL: `GHESNotSupportedError` — the fourth measurement (specs 023/042/048).
const RUNNER_UNSUPPORTED_ACTIONS = [
  { depName: 'actions/upload-artifact', unsupportedFrom: 4, measured: 'GHESNotSupportedError' },
  // Same error, same protocol: the quoted text names download-artifact@v4+. Missing until 2026-12-12, when
  // feature 114's coverage download let Renovate propose download-artifact v8 (PR #1239).
  { depName: 'actions/download-artifact', unsupportedFrom: 4, measured: 'GHESNotSupportedError' },
];

for (const { depName, unsupportedFrom, measured } of RUNNER_UNSUPPORTED_ACTIONS) {
  test(`(081) ${depName} is held below v${unsupportedFrom}, the major the runner probe measured unsupported`, () => {
    for (const updateType of ['patch', 'minor', 'major']) {
      assert.equal(
        resolvedAllowedVersions(ciActionDep(depName, updateType)),
        `<${unsupportedFrom}`,
        `${depName} ${updateType} is not held below v${unsupportedFrom} — the bot will keep proposing a major\n` +
          `  this forge's runner cannot execute (measured: ${measured}).`,
      );
    }
    const holding = packageRules.filter(
      (rule) => rule.allowedVersions !== undefined && ruleMatches(rule, ciActionDep(depName, 'major')),
    );
    const description = [].concat(holding.at(-1)?.description ?? []).join('\n');
    assert.ok(description.includes(measured), `the ${depName} hold's description does not quote the measured error '${measured}'`);
    assert.match(description, /LIFT/, `the ${depName} hold's description does not state its release condition (LIFT …)`);
  });
}

test('(081) the CI-action holds are ordered AFTER the `ci actions` group rule, so the hold wins', () => {
  // Feature 117 US3: the Actions group is `ci tooling` (patch and minor). A major is not routine, so the held major
  // is ungrouped; what must not happen is the hold stranding the action's within-ceiling patches out of the group.
  const groupIndex = packageRules.findIndex((rule) => rule.groupName === 'ci tooling' && (rule.matchManagers ?? []).includes('github-actions'));
  assert.ok(groupIndex >= 0, 'no `ci tooling` rule for github-actions');
  const deps = [
    ciActionDep('java-jdk', 'major', 'java-version'),
    ...RUNNER_UNSUPPORTED_ACTIONS.map(({ depName }) => ciActionDep(depName, 'major')),
  ];
  for (const dep of deps) {
    const holdIndex = packageRules.findLastIndex((rule) => rule.allowedVersions !== undefined && ruleMatches(rule, dep));
    assert.ok(holdIndex > groupIndex, `${dep.depName}'s hold (rule ${holdIndex}) is not after the ci actions group (rule ${groupIndex})`);
    assert.equal(resolvedGroupName({ ...dep, updateType: 'patch' }), 'ci tooling', `${dep.depName} left the ci tooling group — the hold must not strand it`);
  }
});

test('(081) the CI-action holds do NOT leak onto the actions US1 moves — the control', () => {
  const held = new Set(RUNNER_UNSUPPORTED_ACTIONS.map(({ depName }) => depName));
  for (const depName of [
    'actions/checkout',
    'actions/setup-node',
    'actions/setup-java',
    'android-actions/setup-android',
    'astral-sh/setup-uv',
    'dorny/paths-filter',
    'pnpm/action-setup',
    'actions/upload-artifact',
  ]) {
    if (held.has(depName)) continue;
    assert.equal(
      resolvedAllowedVersions(ciActionDep(depName, 'major')),
      null,
      `${depName} picked up a CI-action hold — a ceiling has widened past the action it was measured on.`,
    );
  }
  // java-jdk's datasource is `java-version`; a hold written by datasource alone must not catch node.
  assert.equal(resolvedAllowedVersions(ciActionDep('node', 'major', 'node-version')), null, 'the java-jdk hold leaked onto node');
});

// ── Feature 081 US5a (T035) — reject the override widenings; hold the SDK-pinned toolchain majors ──────
//
// Two different mechanisms, chosen for what each must ALLOW, not only what it must block:
//
//   pnpm-workspace.yaml override MAJORS → `enabled: false`. Renovate's npm manager reads a keyed
//     override's value (`'>=6.27.0 <7'`) as a direct range and "widens" its cap to the newest major
//     (research R2). That is never wanted, so it is disabled rather than gated. Its patch/minor track is
//     how a genuine FLOOR raise arrives and must stay open; check-override-consistency.mjs's cap rule is
//     the second line if a widening is ever proposed by another route.
//
//   @babel/core/@babel/runtime, typescript, async-storage MAJORS (jest/babel-jest/@types/jest were held
//     here too until SDK 58 lifted them, feature 087 — see the '(087) the jest 30 hold is LIFTED' test) →
//     `dependencyDashboardApproval`, each in its OWN group. Not `allowedVersions`: a ceiling's meaning
//     depends on the dep's versioning (US4 measured `'<18'` admitting ONLY 18.0 under semver-partial), and
//     an approval gate has no version semantics to get wrong. Their own group is load-bearing:
//     renovate@44.167.1 `workers/repository/updates/generate.js:240` sets a branch's approval to
//     `upgrades.some(u => u.dependencyDashboardApproval)`, so a held major left in `js majors (review
//     individually)` would gate EVERY js major behind a tick, and one tick would release them all.
//
// Asserted on the RESOLVED values (last matching rule wins), per dep, per manifest, per track.

const OVERRIDE_KEYS_WIDENED = [
  // The six keyed floors Renovate proposed widening on the 2026-10-18 dashboard (item #29).
  'undici@<6.27.0',
  'undici@>=7.0.0 <7.29.1',
  'js-yaml@>=3.0.0 <3.15.1',
  'js-yaml@>=4.0.0 <4.3.1',
  'fast-uri@<3.1.5',
  'nanoid@>=3.0.0 <3.3.18',
  // Proposed for the OpenWiki generator's workspace on 2026-12-12 (PR #1240: '<8' -> '<9').
  'cross-spawn@>=7.0.0 <7.1.0',
];
// Every workspace file that carries keyed security floors. The generator's standalone workspace (item #704)
// was missing from the rule until PR #1240 widened its cross-spawn floor.
const OVERRIDE_WORKSPACE_FILES = ['pnpm-workspace.yaml', 'tools/openwiki-generator/pnpm-workspace.yaml'];
const overrideDeps = (updateType) =>
  OVERRIDE_WORKSPACE_FILES.flatMap((packageFile) =>
    OVERRIDE_KEYS_WIDENED.map((depName) => ({ manager: 'npm', datasource: 'npm', packageFile, depName, updateType })),
  );

test('(081 US5a) a MAJOR on a pnpm-workspace.yaml override resolves DISABLED — the widenings stop for good', () => {
  for (const dep of overrideDeps('major')) {
    const { depName, packageFile } = dep;
    assert.equal(
      resolvedEnabled(dep),
      false,
      `a major of the override '${depName}' in ${packageFile} is still proposable. Renovate reads its value as a direct range and\n` +
        '  widens the cap to the newest major: no advisory is closer to closed, and a dependent in the vulnerable\n' +
        '  span is handed a major it never declared (research R2). Disable `major` on pnpm-workspace.yaml.',
    );
  }
});

test('(081 US5a) a FLOOR RAISE on a pnpm-workspace.yaml override (patch/minor) is still proposed, ungated', () => {
  for (const updateType of ['patch', 'minor']) {
    for (const dep of overrideDeps(updateType)) {
      const { depName } = dep;
      assert.equal(resolvedEnabled(dep), true, `${depName} ${updateType} is disabled — a security floor raise can no longer be proposed`);
      assert.notEqual(
        resolvedRuleValue(dep, 'dependencyDashboardApproval'),
        true,
        `${depName} ${updateType} requires a dashboard tick — the security stream must not wait for a human`,
      );
    }
  }
});

test('(081 US5a) the override-major disable does NOT leak onto majors in package.json manifests — the control', () => {
  for (const [depName, packageFile] of [
    ['express', 'frontend/mcm-app/package.json'],
    ['eslint', 'packages/design-system/package.json'],
    ['yaml', 'package.json'],
  ]) {
    assert.equal(
      resolvedEnabled({ manager: 'npm', datasource: 'npm', packageFile, depName, updateType: 'major' }),
      true,
      `${depName} major in ${packageFile} resolves disabled — the pnpm-workspace.yaml rule has widened past that file`,
    );
  }
});

// Each hold: its members, the manifests that declare them (REPO, 2026-10-18), the group it gets, and
// the re-check text its description must carry (FR-016) plus the measured fact that keeps it held.
const TOOLCHAIN_HOLDS = [
  {
    hold: 'babel 8',
    deps: ['@babel/core', '@babel/runtime'],
    files: ['frontend/mcm-app/package.json'],
    recheck: "re-read the SDK's test-preset and transpiler-preset companion metadata at each new SDK",
    measured: 'babel-preset-expo 58.0.24',
  },
  {
    hold: 'typescript 7',
    deps: ['typescript'],
    files: ['frontend/mcm-app/package.json', 'packages/design-system/package.json'],
    recheck: "re-read the lint parser's supported compiler range",
    measured: '@typescript-eslint/parser 8.71.2',
  },
  {
    hold: 'async-storage 3',
    deps: ['@react-native-async-storage/async-storage'],
    files: ['frontend/mcm-app/package.json'],
    recheck: "re-read the SDK's bundledNativeModules.json at each new SDK",
    measured: '2.2.0',
  },
];
const npmDep = (depName, packageFile, updateType) => ({ manager: 'npm', datasource: 'npm', packageFile, depName, updateType });
const JS_MAJORS = 'js majors (review individually)';

for (const { hold, deps, files, recheck, measured } of TOOLCHAIN_HOLDS) {
  test(`(081 US5a) the ${hold} hold: every member's MAJOR waits for a dashboard tick, in its own group`, () => {
    const groups = new Set();
    for (const depName of deps) {
      for (const packageFile of files) {
        const dep = npmDep(depName, packageFile, 'major');
        assert.equal(resolvedEnabled(dep), true, `${depName} major in ${packageFile} is DISABLED — a hold must stay visible on the dashboard, not vanish`);
        assert.equal(
          resolvedRuleValue(dep, 'dependencyDashboardApproval'),
          true,
          `${depName} major in ${packageFile} does not require dashboard approval — it is proposed weekly and cannot land (${hold} is blocked upstream)`,
        );
        assert.equal(
          resolvedAllowedVersions(dep),
          null,
          `${depName} major in ${packageFile} carries an allowedVersions ceiling. Hold by approval, not a ceiling: a ceiling's\n` +
            "  meaning depends on the versioning (US4: '<18' admitted ONLY 18.0 under semver-partial).",
        );
        const group = resolvedGroupName(dep);
        assert.notEqual(group, JS_MAJORS, `${depName} major still rides '${JS_MAJORS}' — its approval gate would gate every js major (generate.js:240)`);
        assert.ok(group, `${depName} major resolves to no group`);
        groups.add(group);
      }
    }
    assert.equal(groups.size, 1, `the ${hold} members resolve to ${groups.size} groups (${[...groups].join(', ')}) — they must move in ONE branch`);
  });

  test(`(081 US5a) the ${hold} hold leaves PATCH and MINOR flowing, ungated, in js patch/minor`, () => {
    for (const depName of deps) {
      for (const packageFile of files) {
        for (const updateType of ['patch', 'minor']) {
          const dep = npmDep(depName, packageFile, updateType);
          assert.equal(resolvedEnabled(dep), true, `${depName} ${updateType} is disabled`);
          assert.notEqual(
            resolvedRuleValue(dep, 'dependencyDashboardApproval'),
            true,
            `${depName} ${updateType} in ${packageFile} requires a tick — the within-major security stream must stay automatic`,
          );
          assert.equal(resolvedGroupName(dep), 'patch and minor', `${depName} ${updateType} left the routine group`);
        }
      }
    }
  });

  test(`(081 US5a) the ${hold} hold's description carries its measured reason and re-check rule (FR-016)`, () => {
    const dep = npmDep(deps[0], files[0], 'major');
    const holding = packageRules.filter((rule) => rule.dependencyDashboardApproval === true && ruleMatches(rule, dep));
    const description = [].concat(holding.at(-1)?.description ?? []).join('\n');
    assert.ok(description.includes(recheck), `the ${hold} hold does not carry FR-016's re-check rule: "${recheck}"`);
    assert.ok(description.includes(measured), `the ${hold} hold does not quote its measured blocker (${measured})`);
    assert.match(description, /LIFT/, `the ${hold} hold does not state its release condition (LIFT …)`);
    assert.match(description, /item #254/, `the ${hold} hold does not reference item #254`);
  });
}

test('(087) the jest 30 hold is LIFTED: jest, babel-jest and @types/jest majors ride js majors, ungated', () => {
  // jest-expo 58 (SDK 58, feature 087) depends on the jest 30 family, so the hold's own LIFT condition
  // is met (research R12). A held-jest group or an approval gate reappearing here would hold it again.
  for (const depName of ['jest', 'babel-jest', '@types/jest']) {
    for (const packageFile of ['frontend/mcm-app/package.json', 'packages/design-system/package.json']) {
      const dep = npmDep(depName, packageFile, 'major');
      assert.equal(resolvedGroupName(dep), JS_MAJORS, `${depName} major in ${packageFile} left '${JS_MAJORS}'`);
      assert.notEqual(resolvedRuleValue(dep, 'dependencyDashboardApproval'), true, `${depName} major in ${packageFile} is still gated`);
    }
  }
});

test('(081 US5a) the toolchain holds are separate groups — one tick releases one blocker, not all', () => {
  const groups = TOOLCHAIN_HOLDS.map(({ deps, files }) => resolvedGroupName(npmDep(deps[0], files[0], 'major')));
  assert.equal(new Set(groups).size, TOOLCHAIN_HOLDS.length, `the holds share groups: ${groups.join(' | ')}`);
});

test('(081 US5a) the holds do NOT leak: other js majors still ride js majors, with NO approval gate — the control', () => {
  // The majors US5b/5c, US6 and US7 land by hand. If any of them picked up an approval gate the js-majors
  // branch as a whole would wait for a tick (generate.js:240) and stop showing what is pending.
  for (const [depName, packageFile] of [
    ['eslint', 'frontend/mcm-app/package.json'],
    ['eslint', 'packages/design-system/package.json'],
    ['@testing-library/react-native', 'packages/design-system/package.json'],
    ['express', 'frontend/mcm-app/package.json'],
    ['@types/express', 'frontend/mcm-app/package.json'],
    ['ioredis', 'frontend/mcm-app/package.json'],
    ['openai', 'frontend/mcm-app/package.json'],
    ['@ai-sdk/openai', 'frontend/mcm-app/package.json'],
    ['@types/react', 'frontend/mcm-app/package.json'],
  ]) {
    const dep = npmDep(depName, packageFile, 'major');
    assert.equal(resolvedGroupName(dep), JS_MAJORS, `${depName} major in ${packageFile} left '${JS_MAJORS}'`);
    assert.notEqual(resolvedRuleValue(dep, 'dependencyDashboardApproval'), true, `${depName} major in ${packageFile} picked up an approval gate`);
    assert.equal(resolvedEnabled(dep), true, `${depName} major in ${packageFile} is disabled`);
  }
});

// Item #1187: the 3-day supply-chain cooldown covered what Renovate PROPOSES and what pnpm RESOLVES,
// but not what `uv lock` resolves. The 2026-12-04 Python lock refresh (PR #1182) locked 29 releases
// younger than 3 days, one of them ~3 h old. uv's `exclude-newer`, set as a relative duration in each
// project's [tool.uv], closes it for every `uv lock` (Renovate's lock refresh included, since
// renovate.yml runs the same pinned uv on PATH). uv records the span in uv.lock as `exclude-newer-span`.
// Every committed uv.lock is found from git, so a new uv project cannot be added without the setting.
const UV_COOLDOWN_MIN_DAYS = 3;

function spanDays(text) {
  const friendly = /^(\d+)\s*(day|days|week|weeks)$/.exec(text.trim());
  if (friendly) return Number(friendly[1]) * (friendly[2].startsWith('week') ? 7 : 1);
  const iso = /^P(?:(\d+)W)?(?:(\d+)D)?$/.exec(text.trim());
  if (iso && (iso[1] || iso[2])) return Number(iso[1] ?? 0) * 7 + Number(iso[2] ?? 0);
  return Number.NaN;
}

function tomlSection(source, header) {
  const lines = source.split('\n');
  const start = lines.findIndex((l) => l.trim() === `[${header}]`);
  if (start < 0) return null;
  const end = lines.findIndex((l, i) => i > start && /^\s*\[/.test(l));
  return lines.slice(start + 1, end < 0 ? undefined : end).join('\n');
}

const uvLocks = spawnSync('git', ['ls-files', '*uv.lock'], { cwd: REPO_ROOT, encoding: 'utf8' })
  .stdout.split('\n')
  .filter((f) => f.endsWith('uv.lock'));

test('(#1187) at least one uv project is found — the control that the discovery below is not empty', () => {
  assert.ok(uvLocks.length >= 4, `found only ${uvLocks.length} uv.lock files: ${uvLocks.join(', ')}`);
  assert.equal(spanDays('3 days'), 3);
  assert.equal(spanDays('P3D'), 3);
  assert.equal(spanDays('1 week'), 7);
  assert.ok(Number.isNaN(spanDays('2026-12-01T00:00:00Z')), 'an absolute date is not a rolling cooldown');
});

for (const lock of uvLocks) {
  const dir = dirname(lock);
  test(`(#1187) ${dir}: uv never locks a release younger than ${UV_COOLDOWN_MIN_DAYS} days`, () => {
    const pyproject = readFileSync(resolve(REPO_ROOT, dir, 'pyproject.toml'), 'utf8');
    const uvSection = tomlSection(pyproject, 'tool.uv');
    assert.ok(uvSection !== null, `${dir}/pyproject.toml has no [tool.uv] section`);
    const m = /^exclude-newer\s*=\s*"([^"]+)"/m.exec(uvSection);
    assert.ok(m, `${dir}/pyproject.toml [tool.uv] sets no exclude-newer — lock refreshes bypass the cooldown`);
    assert.ok(spanDays(m[1]) >= UV_COOLDOWN_MIN_DAYS, `${dir}: exclude-newer "${m[1]}" is not a relative duration of at least ${UV_COOLDOWN_MIN_DAYS} days`);

    const options = tomlSection(readFileSync(resolve(REPO_ROOT, lock), 'utf8'), 'options') ?? '';
    const span = /^exclude-newer-span\s*=\s*"([^"]+)"/m.exec(options);
    assert.ok(span, `${lock} records no exclude-newer-span — it was not regenerated after the setting changed`);
    assert.equal(spanDays(span[1]), spanDays(m[1]), `${lock} records ${span[1]} but pyproject says "${m[1]}"`);
  });
}

// ── Feature 117 US1 (research R1): a bot bump of a checksum-guarded tool carries its checksum ─────────
//
// Renovate's custom-regex managers move a `*_VERSION` alone. Since feature 117 the refresh that takes the
// matching sha256 (`node scripts/refresh-pinned-sha256.mjs --write`) runs INSIDE Renovate, as a
// postUpgradeTasks command, once per branch, committing only the installers. The installer-pin deps are
// DERIVED from customManagers (every manager over a scripts/ci-install-*.sh, the sast-scan pins and the
// toolchain image, plus the `# renovate:` annotations there), so a new pinned installer cannot be left out.

const REFRESH_COMMAND = 'node scripts/refresh-pinned-sha256.mjs --write';
const EXPECTED_POST_UPGRADE = { commands: [REFRESH_COMMAND], fileFilters: ['scripts/ci-install-*.sh'], executionMode: 'branch' };

const INSTALLER_PIN_FILES = [
  ...readdirSync(resolve(REPO_ROOT, 'scripts'))
    .filter((f) => /^ci-install-.+\.sh$/.test(f))
    .map((f) => `scripts/${f}`),
  'scripts/sast-scan.mjs',
  '.devcontainer/toolchain.Dockerfile',
];

const patternMatches = (pattern, file) =>
  pattern.startsWith('/') && pattern.lastIndexOf('/') > 0
    ? new RegExp(pattern.slice(1, pattern.lastIndexOf('/'))).test(file)
    : pattern === file;

function installerPinDeps() {
  const deps = new Map();
  for (const m of config.customManagers ?? []) {
    // Feature 121: the digest-record manager reads the toolchain image's FROM line, which carries no checksum.
    if (m.datasourceTemplate === 'custom.digest-record') continue;
    const files = INSTALLER_PIN_FILES.filter((f) => (m.managerFilePatterns ?? []).some((p) => patternMatches(p, f)));
    if (!files.length) continue;
    if (m.depNameTemplate) deps.set(m.depNameTemplate, m.datasourceTemplate);
    else {
      // The annotation manager (item #1128): depName comes from each `# renovate:` comment.
      for (const f of files) {
        for (const a of readFileSync(resolve(REPO_ROOT, f), 'utf8').matchAll(/^#\s*renovate:\s*datasource=(\S+)\s+depName=(\S+)/gm)) {
          deps.set(a[2], a[1]);
        }
      }
    }
  }
  return [...deps].map(([depName, datasource]) => ({ depName, datasource }));
}

/** The postUpgradeTasks a dep resolves to: the LAST matching rule that sets one wins. */
function resolvedPostUpgradeTasks(dep) {
  let tasks;
  for (const rule of packageRules) {
    if (rule.postUpgradeTasks === undefined) continue;
    const { postUpgradeTasks, ...matchers } = rule;
    if (ruleMatches(matchers, dep)) tasks = postUpgradeTasks;
  }
  return tasks;
}

test('(117 US1) the installer-pin dep set is derived and non-empty — the control for the postUpgradeTasks guard', () => {
  const names = installerPinDeps().map((d) => d.depName);
  for (const expected of ['aquasecurity/trivy', 'taiki-e/cargo-llvm-cov', 'cargo-audit', 'rust-lang/rustup', 'docker/compose', 'mobile-dev-inc/maestro', 'PowerShell/PowerShell', 'semgrep']) {
    assert.ok(names.includes(expected), `installer-pin dep ${expected} not derived from customManagers: ${names.join(', ')}`);
  }
});

test('(117 US1) postUpgradeTasks: every custom-regex installer pin runs the checksum refresh once per branch', () => {
  for (const { depName, datasource } of installerPinDeps()) {
    for (const updateType of ['patch', 'minor', 'major']) {
      const tasks = resolvedPostUpgradeTasks({ manager: 'custom.regex', depName, datasource, updateType });
      assert.ok(tasks, `no postUpgradeTasks on installer pin rule for ${depName} (${updateType})`);
      assert.deepEqual(tasks, EXPECTED_POST_UPGRADE, `${depName} (${updateType}): postUpgradeTasks must be exactly ${JSON.stringify(EXPECTED_POST_UPGRADE)}`);
    }
  }
});

test('(117 US1) allowed commands: the Run Renovate step allows the refresh command by one anchored regex, beside one other command', () => {
  const run = steps.find((s) => s?.name === 'Run Renovate');
  assert.ok(run, 'no Run Renovate step');
  const raw = run.env?.RENOVATE_ALLOWED_COMMANDS;
  assert.ok(raw, 'RENOVATE_ALLOWED_COMMANDS not set on the Run Renovate step');
  const list = JSON.parse(raw);
  // Two since feature 121: the second is the digest stamp's, asserted in matured-digest-config.guard.test.mjs.
  assert.ok(Array.isArray(list) && list.length === 2, `RENOVATE_ALLOWED_COMMANDS must hold exactly TWO regexes, got ${raw}`);
  const matching = list.filter((p) => new RegExp(p).test(REFRESH_COMMAND));
  assert.equal(matching.length, 1, `exactly one regex must allow '${REFRESH_COMMAND}', got ${raw}`);
  const [pattern] = matching;
  assert.match(pattern, /^\^.*\$$/, `the allowed-command regex must be anchored at both ends: ${pattern}`);
  const re = new RegExp(pattern);
  assert.ok(re.test(REFRESH_COMMAND), `${pattern} does not allow '${REFRESH_COMMAND}'`);
  for (const other of [`${REFRESH_COMMAND} --all`, `${REFRESH_COMMAND}; rm -rf /`, 'node scripts/other.mjs --write', `x ${REFRESH_COMMAND}`]) {
    assert.ok(!re.test(other), `${pattern} also allows '${other}'`);
  }
  assert.equal(run.env?.RENOVATE_ALLOW_SHELL, undefined, 'postUpgradeTasks must not run in a shell');
  assert.equal(run.env?.RENOVATE_ALLOW_COMMAND_TEMPLATING, undefined, 'the allowed command is a literal, never a template');
});

// ── Feature 117 US2 (research R3): the advisory check runs first in every Renovate run ─────────────────
//
// `advisory-check` scans main's dependencies before Renovate acts, twice daily and so always minutes
// before the Friday window. It never stops Renovate (`needs` + `if: !cancelled()`), and its status
// `dependency-advisories` is ADVISORY: it must never match a required-status glob, or a new advisory
// would block every unrelated PR.

const advisoryJob = workflow?.jobs?.['advisory-check'];

test('(117 US2) renovate.yml has an advisory-check job that runs the advisory check and publishes its digest', () => {
  assert.ok(advisoryJob, 'no advisory-check job in renovate.yml');
  const runs = (advisoryJob.steps ?? []).map((s) => String(s.run ?? ''));
  assert.ok(runs.some((r) => r.includes('node scripts/dependency-advisory-check.mjs')), 'advisory-check does not run scripts/dependency-advisory-check.mjs');
  assert.ok(runs.some((r) => r.includes('pnpm install --frozen-lockfile')), 'advisory-check must install the root deps (yaml, ajv) the scanners import');
  assert.ok(runs.some((r) => r.includes('scripts/ci-install-rust-audit.sh')), 'advisory-check must install the pinned cargo-audit');
  assert.ok((advisoryJob.steps ?? []).some((s) => String(s.uses ?? '').startsWith('astral-sh/setup-uv@')), 'advisory-check must set up uv for pip-audit');
  const last = (advisoryJob.steps ?? []).at(-1);
  assert.match(String(last?.run ?? ''), /ci-failure-digest\.mjs/, 'the failure digest must be the last step of advisory-check');
  assert.equal(String(last?.if ?? ''), 'always()', 'the digest step must run always()');
  const check = (advisoryJob.steps ?? []).find((s) => String(s.run ?? '').includes('dependency-advisory-check.mjs'));
  assert.equal(check?.env?.MCM_FORGE_ISSUE_TOKEN, '${{ secrets.DEP_AUTOMERGE_TOKEN }}', 'items are filed with DEP_AUTOMERGE_TOKEN, passed by env');
  // The run's own token posts the status, as every other status writer here does. CI_DIGEST_TOKEN cannot:
  // the first scheduled run (9280, 2026-12-13) died on `POST status dependency-advisories → 403` before triage.
  assert.equal(check?.env?.GITHUB_TOKEN, '${{ github.token }}', 'the status is posted with the run token (GITHUB_TOKEN), passed by env');
  assert.equal(check?.env?.CI_DIGEST_TOKEN, undefined, 'the check step must not carry CI_DIGEST_TOKEN: it is refused for statuses (403)');
  assert.ok(!String(check?.run).includes('--dry-run') || String(check?.run).includes('inputs.dryRun'), 'a scheduled run must post for real');
});

test('(117 US2) the renovate job needs advisory-check and still runs when it fails', () => {
  const job = workflow?.jobs?.renovate;
  const needs = [].concat(job?.needs ?? []);
  assert.ok(needs.includes('advisory-check'), 'renovate does not need advisory-check');
  // The catch-up gate (2026-12-25) is the ONE other condition: `mode` says run=false only in the Friday catch-up slot
  // when there is nothing to catch up (renovate-catch-up.test.mjs: every other run is run=true). Nothing about
  // advisory-check's outcome may appear here.
  assert.equal(
    String(job?.if ?? '').replace(/\s+/g, ''),
    "${{!cancelled()&&needs.mode.outputs.run=='true'}}",
    'renovate must run unless cancelled or skipped by the catch-up gate, so a red advisory check never stops it',
  );
});

test('(117 US2) advisory-check runs on both schedules and on dispatch (the workflow triggers, no job-level filter)', () => {
  const on = workflow?.on ?? {};
  assert.ok(Array.isArray(on.schedule) && on.schedule.length >= 2, 'renovate.yml lost a schedule');
  assert.ok('workflow_dispatch' in on, 'renovate.yml lost workflow_dispatch');
  // It filters on the catch-up gate alone, the same condition as the renovate job, never on an event: it runs on
  // every Renovate run that runs.
  assert.equal(String(advisoryJob?.if ?? '').replace(/\s+/g, ''), "${{needs.mode.outputs.run=='true'}}", 'advisory-check must not filter events: it runs on every Renovate run');
  assert.deepEqual([].concat(advisoryJob?.needs ?? []), ['mode']);
});

test('(117 US2) dependency-advisories matches no required-status glob, in the built-in list or the protection fixture', async () => {
  const { REQUIRED_CONTEXT_GLOBS } = await import('../ci-status.mjs');
  const fixture = JSON.parse(readFileSync(resolve(REPO_ROOT, 'scripts/__tests__/fixtures/ci/branch-protections.json'), 'utf8'));
  const globs = [...REQUIRED_CONTEXT_GLOBS, ...fixture.flatMap((p) => p.status_check_contexts ?? [])];
  const toRe = (g) => new RegExp(`^${g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
  for (const context of ['dependency-advisories', 'renovate / advisory-check (schedule)', 'renovate / advisory-check (workflow_dispatch)']) {
    const hit = globs.find((g) => toRe(g).test(context));
    assert.equal(hit, undefined, `${context} matches the required glob ${hit}: the advisory check would block unrelated work`);
  }
});

// ── Feature 117 US3 (T026): at most five routine PRs a week (SC-005; research R5) ───────────────────────────────
// Routine work arrives as `ci tooling`, `docker images`, `patch and minor` and `digest pins`, plus lock file
// maintenance, which is always last. `digest pins` is the one departure from R5's four: a digest sharing a branch with
// the same image's version update is dropped by Renovate (items #308, #350), so digests keep their own group. Held and approval-gated rules still win over a group, because they come later and the last match
// wins. No major update rides a routine group, and security updates are never held for one (FR-013).
const ROUTINE_GROUPS = ['ci tooling', 'docker images', 'patch and minor', 'digest pins'];
const routineDep = (manager, depName, datasource, updateType, extra = {}) =>
  ({ manager, depName, datasource, updateType, packageFile: extra.packageFile ?? 'package.json', ...extra });
const INSTALLER_PINS = [
  ['aquasecurity/trivy', 'github-releases'], ['PowerShell/PowerShell', 'github-releases'],
  ['mobile-dev-inc/maestro', 'github-releases'], ['docker/compose', 'github-releases'], ['semgrep', 'pypi'],
  ['pip-audit', 'pypi'], ['cargo-audit', 'crate'], ['rust-lang/rustup', 'github-tags'],
  ['taiki-e/cargo-llvm-cov', 'github-releases'], ['astral-sh/uv', 'github-releases'], ['renovate', 'npm'],
  ['rust', 'rust-version'],
];
const NON_MAJOR = ['patch', 'minor'];

test('routine group: CI tooling (actions, installer pins, uv, renovate, rust, pnpm) resolves to `ci tooling`', () => {
  const deps = [];
  for (const u of NON_MAJOR) deps.push(routineDep('github-actions', 'actions/checkout', 'github-tags', u, { packageFile: '.forgejo/workflows/app-ci.yml' }));
  for (const [name, ds] of INSTALLER_PINS) for (const u of NON_MAJOR) deps.push(routineDep('custom.regex', name, ds, u, { packageFile: 'scripts/x.sh' }));
  for (const u of NON_MAJOR) {
    deps.push(routineDep('dockerfile', 'ghcr.io/astral-sh/uv', 'docker', u, { packageFile: 'agents/movie-assistant/Dockerfile' }));
    deps.push(routineDep('rust-toolchain', 'rust', 'rust-version', u, { packageFile: 'backend/mc-service/rust-toolchain.toml' }));
    deps.push(routineDep('npm', 'pnpm', 'npm', u));
  }
  for (const d of deps) {
    assert.equal(resolvedGroupName(d), 'ci tooling', `${d.manager} ${d.depName} (${d.updateType}) resolved to ${JSON.stringify(resolvedGroupName(d))}, expected "ci tooling"`);
  }
});

test('routine group: docker non-major updates resolve to `docker images`, digests to `digest pins`', () => {
  for (const name of ['postgres', 'redis', 'python', 'node', 'rust']) {
    for (const u of NON_MAJOR) {
      const d = routineDep('dockerfile', name, 'docker', u, { packageFile: 'Dockerfile' });
      assert.equal(resolvedGroupName(d), 'docker images', `${name} (${u}) resolved to ${JSON.stringify(resolvedGroupName(d))}, expected "docker images"`);
    }
  }
  const digests = [
    routineDep('dockerfile', 'python', 'docker', 'digest', { packageFile: 'Dockerfile' }),
    routineDep('dockerfile', 'postgres', 'docker', 'pinDigest', { packageFile: 'Dockerfile' }),
    routineDep('dockerfile', 'ghcr.io/astral-sh/uv', 'docker', 'digest', { packageFile: 'agents/movie-assistant/Dockerfile' }),
    routineDep('github-actions', 'actions/checkout', 'github-tags', 'digest', { packageFile: '.forgejo/workflows/app-ci.yml' }),
  ];
  for (const d of digests) {
    assert.equal(resolvedGroupName(d), 'digest pins', `${d.depName} (${d.updateType}) resolved to ${JSON.stringify(resolvedGroupName(d))}, expected "digest pins"`);
    assert.notEqual(resolvedGroupName(d), resolvedGroupName({ ...d, updateType: 'minor' }), `${d.depName}: a digest shares the version update's branch (#308/#350)`);
  }
});

test('langfuse non-majors keep a reviewed group of their own, outside the routine groups (ADR-0002)', () => {
  // A Langfuse minor runs Postgres and ClickHouse migrations on the prod stack (ADR-0002), so it never rides
  // `docker images`, the group the automerge policy admits; both halves move together (they share a database),
  // and the rule resets prPriority (item #486) so it does not inherit `docker images`' 2.
  for (const u of NON_MAJOR) {
    const groups = ['langfuse/langfuse', 'langfuse/langfuse-worker'].map((n) => resolvedGroupName(routineDep('docker-compose', n, 'docker', u, { packageFile: 'infrastructure-as-code/observability/compose.prod.yaml' })));
    assert.deepEqual(groups, ['langfuse', 'langfuse'], `langfuse ${u} resolved to ${JSON.stringify(groups)}, expected its own "langfuse" group`);
  }
  const rule = packageRules.findLast((r) => r.groupName === 'langfuse');
  assert.equal(rule?.prPriority, 0, 'the langfuse rule must set prPriority 0 explicitly (#486)');
  const digest = resolvedGroupName(routineDep('docker-compose', 'langfuse/langfuse', 'docker', 'digest', { packageFile: 'infrastructure-as-code/observability/compose.prod.yaml' }));
  assert.equal(digest, 'digest pins', 'a digest refresh of the same tag carries no migration and stays in `digest pins`');
});

test('keycloak and unleash non-majors keep reviewed groups of their own, outside the routine groups', () => {
  // Each migrates its prod database on startup, on a minor as readily as a major, so neither rides `docker images`,
  // the group the automerge policy admits. One group per server: they share no deployment and no schema. Every
  // file pinning the image resolves alike, and each rule resets prPriority (item #486).
  const cases = [
    ['quay.io/keycloak/keycloak', 'keycloak', ['infrastructure-as-code/docker/keycloak/compose.prod.yaml', 'infrastructure-as-code/docker/dev-usage/compose.yaml']],
    ['unleashorg/unleash-server', 'unleash', ['infrastructure-as-code/docker/observability/compose.prod.yaml']],
  ];
  for (const [depName, group, files] of cases) {
    for (const u of NON_MAJOR) for (const packageFile of files) {
      assert.equal(resolvedGroupName(routineDep('docker-compose', depName, 'docker', u, { packageFile })), group, `${depName} ${u} in ${packageFile} must resolve to its own "${group}" group`);
    }
    assert.equal(packageRules.findLast((r) => r.groupName === group)?.prPriority, 0, `the ${group} rule must set prPriority 0 explicitly (#486)`);
    assert.equal(resolvedGroupName(routineDep('docker-compose', depName, 'docker', 'digest', { packageFile: files[0] })), 'digest pins', `a ${depName} digest refresh stays in \`digest pins\``);
  }
});

test('routine group: npm, cargo and pep621 patch and minor updates, lockstep sets included, resolve to `patch and minor`', () => {
  const deps = [];
  for (const u of NON_MAJOR) {
    deps.push(routineDep('npm', 'zod', 'npm', u));
    deps.push(routineDep('cargo', 'serde', 'crate', u, { packageFile: 'backend/mc-service/Cargo.toml', currentVersion: '1.0.200' }));
    deps.push(routineDep('pep621', 'fastapi', 'pypi', u, { packageFile: 'agents/movie-assistant/pyproject.toml' }));
    deps.push(routineDep('npm', 'nx', 'npm', u));
    deps.push(routineDep('custom.regex', 'nx', 'npm', u, { packageFile: 'nx.json' }));
    deps.push(routineDep('npm', '@nx/jest', 'npm', u));
    deps.push(routineDep('npm', '@playwright/test', 'npm', u, { packageFile: 'frontend/mcm-app/package.json' }));
    deps.push(routineDep('custom.regex', '@playwright/test', 'npm', u, { packageFile: '.forgejo/workflows/app-ci.yml' }));
    deps.push(routineDep('npm', 'tamagui', 'npm', u, { packageFile: 'frontend/mcm-app/package.json' }));
    deps.push(routineDep('npm', '@tamagui/core', 'npm', u, { packageFile: 'packages/design-system/package.json' }));
  }
  for (const d of deps) {
    assert.equal(resolvedGroupName(d), 'patch and minor', `${d.depName} resolved to ${JSON.stringify(resolvedGroupName(d))}, expected "patch and minor"`);
  }
});

test('the openwiki generator is a REVIEWED group outside the routine ones, so its version pin cannot hold `patch and minor` red', () => {
  // PR #1355 (2026-12-26): openwiki 0.9.0 -> 0.11.0 rode `patch and minor`; wiki-maintain.guard.test.mjs pins the
  // version until a person has reviewed a run, so the group was red and Playwright 1.66.1 waited with it.
  for (const u of NON_MAJOR) {
    for (const d of [
      routineDep('npm', 'openwiki', 'npm', u, { packageFile: 'tools/openwiki-generator/package.json' }),
      routineDep('npm', 'mermaid', 'npm', u, { packageFile: 'tools/openwiki-generator/package.json' }),
      routineDep('custom.regex', 'openwiki', 'npm', u, { packageFile: '.devcontainer/toolchain.Dockerfile' }),
    ]) {
      assert.equal(resolvedGroupName(d), 'openwiki generator', `${d.manager} ${d.depName} ${u} in ${d.packageFile}`);
    }
  }
  assert.ok(!ROUTINE_GROUPS.includes('openwiki generator'), '`openwiki generator` must not be a routine group');
  const policy = JSON.parse(readFileSync(resolve(REPO_ROOT, '.forgejo/dependency-automerge-policy.json'), 'utf8'));
  assert.ok(!policy.eligible.some((e) => e.branch === 'renovate/openwiki-generator' || (e.branchPattern && new RegExp(`^${e.branchPattern.replace(/\*/g, '.*')}$`).test('renovate/openwiki-generator'))),
    'the automerge policy must not admit renovate/openwiki-generator: the pin bump needs a reviewed run');
  // The control: mermaid outside the generator directory still rides `patch and minor`.
  assert.equal(resolvedGroupName(routineDep('npm', 'mermaid', 'npm', 'minor', { packageFile: 'frontend/mcm-app/package.json' })), 'patch and minor');
});

test('routine group: the group rules come before every approval or disabling rule, so those still win', () => {
  const lastGroup = Math.max(...packageRules.map((r, i) => (ROUTINE_GROUPS.includes(r.groupName) ? i : -1)));
  assert.ok(lastGroup >= 0, 'no routine group rule at all');
  packageRules.forEach((r, i) => {
    if (r.dependencyDashboardApproval === true || r.enabled === false) {
      assert.ok(i > lastGroup, `rule ${i} (${JSON.stringify(r.matchPackageNames ?? r.matchDatasources ?? r.matchManagers)}) holds a dep but comes before the last group rule (${lastGroup}), so a group could override it`);
    }
  });
});

test('routine group: no major update resolves into a routine group, and cargo 0.x minors stay approval-gated', () => {
  const majors = [
    routineDep('github-actions', 'actions/checkout', 'github-tags', 'major', { packageFile: '.forgejo/workflows/app-ci.yml' }),
    routineDep('dockerfile', 'postgres', 'docker', 'major', { packageFile: 'Dockerfile' }),
    routineDep('npm', 'zod', 'npm', 'major'),
    routineDep('npm', 'nx', 'npm', 'major'),
    routineDep('custom.regex', 'nx', 'npm', 'major', { packageFile: 'nx.json' }),
    routineDep('cargo', 'serde', 'crate', 'major', { packageFile: 'backend/mc-service/Cargo.toml', currentVersion: '1.0.0' }),
    routineDep('pep621', 'fastapi', 'pypi', 'major', { packageFile: 'agents/movie-assistant/pyproject.toml' }),
    routineDep('custom.regex', 'aquasecurity/trivy', 'github-releases', 'major', { packageFile: 'scripts/ci-install-trivy.sh' }),
    routineDep('npm', 'pnpm', 'npm', 'major'),
  ];
  for (const d of majors) {
    assert.ok(!ROUTINE_GROUPS.includes(resolvedGroupName(d)), `${d.manager} ${d.depName} major resolved into routine group ${resolvedGroupName(d)}`);
  }
  const zeroMinor = routineDep('cargo', 'tower-http', 'crate', 'minor', { packageFile: 'backend/mc-service/Cargo.toml', currentVersion: '0.6.2' });
  assert.equal(resolvedGroupName(zeroMinor), 'cargo 0.x breaking (review individually)');
  const approval = packageRules.filter((r) => ruleMatches(r, zeroMinor) && r.dependencyDashboardApproval !== undefined).at(-1);
  assert.equal(approval?.dependencyDashboardApproval, true, 'a cargo 0.x minor is no longer approval-gated');
});

test('routine group: automerge is false on every rule, and security updates are never held for a group', () => {
  packageRules.forEach((r, i) => assert.notEqual(r.automerge, true, `rule ${i} sets automerge: true`));
  for (const g of ROUTINE_GROUPS) {
    const rules = packageRules.filter((r) => r.groupName === g);
    assert.ok(rules.length > 0, `no rule names the "${g}" group`);
    for (const r of rules) assert.equal(r.automerge, false, `a "${g}" rule does not say automerge: false`);
  }
  const va = config.vulnerabilityAlerts ?? {};
  assert.ok(va.groupName === undefined || va.groupName === null, 'vulnerabilityAlerts names a group: security PRs would wait for it');
  assert.ok(va.schedule === undefined || (Array.isArray(va.schedule) && va.schedule.length === 0),
    'vulnerabilityAlerts has a schedule: security PRs would wait for the window');
  // Group names must stay off the old set, so nothing still routes to a superseded group. `openwiki generator` is
  // not on it since 2026-12-26: it came back as the REVIEWED group the test "the openwiki generator is a REVIEWED
  // group" pins (generator manifest + dev container install only), not as the routine group it was before feature 117.
  const superseded = ['docker base images', 'ci actions', 'cargo deps', 'python deps', 'js patch/minor', 'nx monorepo',
    'playwright pin', 'tamagui', 'pnpm pin', 'rust toolchain', 'uv pin', 'python toolchain', 'docker digest pins'];
  for (const r of packageRules) assert.ok(!superseded.includes(r.groupName), `superseded group "${r.groupName}" is still named`);
});
