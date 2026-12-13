#!/usr/bin/env node
// Which Maestro mobile flows run where — the ONE place that decides it (item #254 follow-on).
//
// Two consumers read this, and they used to be one consumer:
//   * frontend/mcm-app/scripts/maestro-e2e.mjs  — the local `e2e:mobile` suite (Metro + emulator).
//   * scripts/ci-mobile-full-flows.sh          — the OPT-IN "full mobile suite" in app-ci's app-e2e
//                                                 job (label `mobile-e2e-full`, or a dispatch with
//                                                 `mobile_suite=full`), run after the agent flows.
// Keeping the selection here means the CI full mode cannot drift into a second, hand-maintained
// list: a new non-agent flow added to tests/e2e/mobile/ is picked up by BOTH, unless it is named in
// one of the exclusion tables below — each of which has to say why.
//
// CLI:  node scripts/mobile-flows.mjs ci-full          → one flow basename (no .yaml) per line, in run order.
//       node scripts/mobile-flows.mjs ci-non-blocking  → the subset of those that run but cannot fail the step.
//       node scripts/mobile-flows.mjs ci-agent         → `flow<TAB>tier` per line: the agent half, in run order.
import { existsSync, readdirSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const FLOWS_DIR = resolve(HERE, '..', 'frontend', 'mcm-app', 'tests', 'e2e', 'mobile');

// Flows that require Metro to be restarted with a non-default env config (a short absolute-timeout
// override), so they run in isolation via `pnpm nx e2e:mobile:session-timeout mcm-app`
// (scripts/maestro-session-timeout.mjs) — never in the batch suite, locally or in CI.
export const MANUAL_FLOWS = new Set(['session-timeout.yaml', 'session-timeout-absolute.yaml']);

// Agent flows drive the dock → /bff-api/agent/run. In CI they are owned by
// scripts/ci-mobile-agent-flows.sh (a curated, ordered, anthropic-provider subset), so the full mode
// never runs one — the agent half already ran, and an agent flow outside that curated list either
// needs a local Ollama provider or a per-run fixture the agent script does not mint.
export const isAgentFlow = (name) => /^(agent|assistant)-/.test(name.replace(/\.yaml$/, ''));

// The AGENT half (feature 117 US4): the flows scripts/ci-mobile-agent-flows.sh runs, in run order, each
// in exactly one tier. The tiers are the web suite's (openwiki/invariants/testing-tiers.md):
//   * `model-decision` — the flow asserts on content a live model or the movie database decides. It is
//     skipped on `pull_request`, runs on every main push and dispatch, and its failure is recorded and
//     published but never fails the step — a varying answer must not turn main red (FR-017).
//   * `gate`           — everything else. It fails the step, as every flow did before.
// Each row's reason names the assertion that decided it; a mobile flow mirrors a web spec, and its tier
// agrees with that spec's tag unless the reason says why not.
//
// ORDER IS LOAD-BEARING: gating asserts the no-dock state on a clean user → enable-anthropic seeds a
// runnable config → the dock flows → disable tears down → admin-settings-access LAST, after a Chrome SSO
// reset, as the seeded mc-admin. The setup and teardown rows are gate rows, so skipping the
// model-decision rows on a PR never leaves the order broken.
export const AGENT_TIERS = Object.freeze(['gate', 'model-decision']);
export const AGENT_FLOW_TIERS = Object.freeze([
  { flow: 'assistant-config-gating', tier: 'gate',
    why: 'config UI only: toggle off, save, assert the banner and that the dock is gone; no turn is sent' },
  { flow: 'assistant-config-enable-anthropic', tier: 'gate',
    why: 'config UI; its one turn waits for ANY assistant reply (assistant-msg-assistant), never its content (web: assistant-config @gate)' },
  { flow: 'assistant-keyboard', tier: 'gate',
    why: 'waits only on the user\'s OWN message (assistant-msg-user) above the keyboard; no model content' },
  { flow: 'agent-search', tier: 'model-decision',
    why: 'which copy and group the search returns for the seeded duplicates is the model\'s routing and the movie data (web: agent-search @model-decision)' },
  { flow: 'agent-card-navigate', tier: 'gate',
    why: 'both branches of the turn end on the same detail screen (movie-detail-title + Epsilon); the branch is optional (web: agent-card-navigate @gate)' },
  { flow: 'agent-disambiguation', tier: 'model-decision',
    why: 'render-movie-card after picking a disambiguation option is a model + TMDB answer; it failed on main in app-ci run 9004 (web: agent-disambiguation @model-decision)' },
  { flow: 'agent-navigate-movie', tier: 'model-decision',
    why: 'reaching the Epsilon detail screen needs the model to resolve and navigate to the movie (web: agent-navigate-movie @model-decision)' },
  { flow: 'agent-navigate-collection', tier: 'gate',
    why: 'PROVABLE ROUTE: the navigator cannot resolve "my E2E collection", so code we control offers the collection buttons (web: agent-navigate-collection @gate)' },
  { flow: 'agent-add-ownership', tier: 'model-decision',
    why: 'the ownership question and approval card follow the classifier\'s route and a TMDB lookup (web: agent-add-ownership @model-decision)' },
  { flow: 'assistant-config-disable', tier: 'gate',
    why: 'config UI teardown: toggle off, save, assert the dock is gone; no turn is sent' },
  { flow: 'admin-settings-access', tier: 'gate',
    why: 'a non-agent nav flow as the seeded mc-admin: the Admin entry and screen render; no model' },
]);

/** Why a tier table is invalid: a flow in neither tier or in both, or a flow file that does not exist. */
export function agentTierProblems(rows, dir = FLOWS_DIR) {
  const out = [];
  const seen = new Map();
  for (const { flow, tier } of rows) {
    if (!AGENT_TIERS.includes(tier)) out.push(`${flow}: in neither tier (tier ${JSON.stringify(tier ?? null)})`);
    if (seen.has(flow)) out.push(`${flow}: in both tiers or listed twice (${seen.get(flow)}, ${tier})`);
    else seen.set(flow, tier);
    if (!existsSync(resolve(dir, `${flow}.yaml`))) out.push(`${flow}: ${flow}.yaml does not exist in ${dir}`);
  }
  return out;
}

/** The agent half's `flow<TAB>tier` rows; throws rather than print an invalid table. */
export function ciAgentRows(rows = AGENT_FLOW_TIERS) {
  const problems = agentTierProblems(rows);
  if (problems.length) throw new Error(`invalid AGENT_FLOW_TIERS:\n  ${problems.join('\n  ')}`);
  return rows.map(({ flow, tier }) => `${flow}\t${tier}`);
}

// Non-agent flows the full mode deliberately does NOT run, each with its reason. A flow belongs here
// only for an ENVIRONMENTAL reason (it assumes Metro / a dev-only setup) or because CI already runs
// it elsewhere — a flow failing on a real app bug is reported, never parked here.
export const CI_FULL_EXCLUDED = new Map([
  ['admin-settings-access',
    'already run by scripts/ci-mobile-agent-flows.sh (LAST, after a Chrome SSO reset, as the seeded mc-admin)'],
]);

// Flows the full mode RUNS but does not FAIL on — each with a category and its evidence. They stay
// in the run (one attempt, no retry) so the table keeps reporting them, and so a fix shows up as a
// PASS that tells you to delete the entry; they are just not allowed to turn a native-layer PR red
// for a reason that PR did not cause. ENVIRONMENTAL = CI-only, not the app. KNOWN DEFECT = it fails
// on the app as it is — reported, never silently parked: fix the app or the flow, then remove it.
export const CI_FULL_NON_BLOCKING = new Map([
  ['movie-sort',
    'KNOWN DEFECT (app-ci run 5502, 2/2 attempts, pixel_6 1080x2400 — the same width as the local Pixel 7): ' +
    'with the DEFAULT visible columns (use-column-visibility.ts: owned + ripped on) the sort row holds ' +
    'Title/Year/Type/Owned/Ripped chips, and `sort-dir-toggle` sits past the right edge of the horizontal ' +
    'ScrollView in movie-sort-control.tsx, so the flow\'s assertVisible fails. The direction toggle is ' +
    'off-screen on a phone by default — fix the control (or make the flow scroll), then remove this entry.'],
]);

/** The local `e2e:mobile` suite: every non-helper, non-manual flow, sorted (absolute paths). */
export function localSuiteFlows(dir = FLOWS_DIR) {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.yaml') && !f.startsWith('_') && !MANUAL_FLOWS.has(f))
    .sort()
    .map((f) => resolve(dir, f));
}

/** The CI full-mode extras: the local suite minus agent flows minus CI_FULL_EXCLUDED (basenames). */
export function ciFullFlows(dir = FLOWS_DIR) {
  return localSuiteFlows(dir)
    .map((p) => basename(p, '.yaml'))
    .filter((name) => !isAgentFlow(name) && !CI_FULL_EXCLUDED.has(name));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  const commands = {
    'ci-full': () => ciFullFlows(),
    'ci-non-blocking': () => [...CI_FULL_NON_BLOCKING.keys()],
    'ci-agent': () => ciAgentRows(),
  };
  if (!commands[cmd] || rest.length > 0) {
    // Reject rather than guess (AGENTS.md: an argument a tool does not recognise must not be ignored).
    console.error('usage: node scripts/mobile-flows.mjs ci-full|ci-non-blocking|ci-agent');
    process.exit(2);
  }
  process.stdout.write(`${commands[cmd]().join('\n')}\n`);
}
