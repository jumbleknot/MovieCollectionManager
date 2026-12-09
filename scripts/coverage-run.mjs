#!/usr/bin/env node
// Feature 114 (research R3, data-model.md "Coverage result"): run one tier of one project with coverage, then
// leave behind what the coverage check reads.
//
//   node scripts/coverage-run.mjs --project <p> --tier <t> --tool <name> [--source in-process|container]
//                                 [--out-root <dir>] -- <test command…>
//
// 1. Runs the tier's own test command, unchanged and with inherited stdio (FR-005). A literal `{coverageDir}` in
//    its arguments becomes <out-root>/<p>/<t>, where the tool must write lcov.info; COVERAGE_RUN_DIR carries the
//    same path in the environment.
// 2. Rewrites that lcov.info: repository-relative paths, only the project's measured files minus its exclusions
//    (scripts/coverage-policy.json), and mc-service's inline test modules dropped (research R5).
// 3. Writes manifest.json: {project, tier, outcome, tool, source[, suites][, reason]}. There is deliberately no
//    commit sha: a remote-cache hit restores a valid result from an earlier commit with identical inputs, and
//    results reach the check only as artifacts of the same CI run.
//
// Exit code: the test command's own when it failed; 1 when it passed but left no usable LCOV (outcome `errored` —
// never a passing manifest without data, FR-027); 2 for a usage error. Called by Nx `coverage` configurations, so
// it lives under scripts/ and runs with node directly (constitution v2.12.0 exception).
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { LcovError, dropRustTestModules, filter, normalize, parse, serialize } from './lib/coverage/lcov.mjs';
import { PROJECTS, TIERS, loadPolicy } from './lib/coverage/policy.mjs';
import { isMain } from './lib/is-main.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RUN_TIERS = [...TIERS, 'integration-container'];
const USAGE =
  'usage: node scripts/coverage-run.mjs --project <p> --tier <t> --tool <name> [--source in-process|container] [--out-root <dir>] -- <command…>';

/** The last `--outputFile` among a Jest command's arguments (`--outputFile=x` or `--outputFile x`). */
export function jestReportPath(args) {
  let found = null;
  args.forEach((a, i) => {
    if (a.startsWith('--outputFile=')) found = a.slice('--outputFile='.length);
    else if (a === '--outputFile' && args[i + 1]) found = args[i + 1];
  });
  return found;
}

/**
 * The arguments with every `--outputFile` but the LAST removed (either spelling). The Nx coverage
 * configuration names one and a CI step appends its own; Jest reads two as an array and crashes after
 * the run (run 9290). The caller's, last, wins — and jestReportPath reads that same one.
 */
export function singleOutputFile(args) {
  let last = -1;
  args.forEach((a, i) => {
    if (a.startsWith('--outputFile=') || (a === '--outputFile' && i + 1 < args.length)) last = i;
  });
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (i !== last && a.startsWith('--outputFile=')) continue;
    if (i !== last && a === '--outputFile' && i + 1 < args.length) {
      i += 1;
      continue;
    }
    out.push(a);
  }
  return out;
}

/**
 * Run the tier's command with stdout inherited and stderr TEED: it still streams live to the log, and
 * its last few KiB are kept so a command that dies before writing its LCOV can say why in the manifest
 * (the PR comment is the only place a container tier's failure is readable).
 */
function runTee(cmd, args, env) {
  return new Promise((done) => {
    let tail = '';
    let child;
    try {
      child = spawn(cmd, args, { stdio: ['inherit', 'inherit', 'pipe'], env });
    } catch (error) {
      done({ status: null, error, stderrTail: '' });
      return;
    }
    child.stderr.on('data', (chunk) => {
      process.stderr.write(chunk);
      tail = (tail + chunk.toString('utf8')).slice(-4096);
    });
    child.on('error', (error) => done({ status: null, error, stderrTail: tail }));
    child.on('close', (code, signal) => done({ status: code ?? (signal ? 128 : null), stderrTail: tail }));
  });
}

export async function main(argv = process.argv.slice(2), { log = console, repoRoot = REPO_ROOT } = {}) {
  const sepAt = argv.indexOf('--');
  const own = sepAt === -1 ? argv : argv.slice(0, sepAt);
  const command = sepAt === -1 ? [] : argv.slice(sepAt + 1);
  let values;
  try {
    ({ values } = parseArgs({
      args: own,
      strict: true,
      options: {
        project: { type: 'string' },
        tier: { type: 'string' },
        tool: { type: 'string' },
        source: { type: 'string', default: 'in-process' },
        'out-root': { type: 'string', default: join(repoRoot, 'coverage') },
      },
    }));
  } catch (e) {
    log.error(`coverage-run: ${e.message}\n${USAGE}`);
    return 2;
  }
  const { project, tier, tool, source } = values;
  const problems = [];
  if (!PROJECTS.includes(project)) problems.push(`--project must be one of ${PROJECTS.join(', ')}`);
  if (!RUN_TIERS.includes(tier)) problems.push(`--tier must be one of ${RUN_TIERS.join(', ')}`);
  if (!tool) problems.push('--tool is required');
  if (!['in-process', 'container'].includes(source)) problems.push('--source must be in-process or container');
  if (command.length === 0) problems.push('no command after --');
  if (problems.length) {
    log.error(`coverage-run: ${problems.join('; ')}\n${USAGE}`);
    return 2;
  }

  const dir = resolve(values['out-root'], project, tier);
  rmSync(join(dir, 'lcov.info'), { force: true });
  rmSync(join(dir, 'manifest.json'), { force: true });
  mkdirSync(dir, { recursive: true });
  const args = singleOutputFile(command.slice(1).map((a) => a.replaceAll('{coverageDir}', dir)));
  const child = await runTee(command[0], args, { ...process.env, COVERAGE_RUN_DIR: dir });
  const exit = child.status ?? 1;

  const manifest = { project, tier, outcome: exit === 0 ? 'passed' : 'failed', tool, source };
  const fail = (reason) => {
    manifest.reason = reason;
    if (manifest.outcome === 'passed') manifest.outcome = 'errored';
    log.error(`coverage-run: ${project}/${tier}: ${reason}`);
  };
  if (child.error) fail(`command did not start: ${child.error.message}`);

  const report = jestReportPath(args);
  if (report && existsSync(report)) {
    try {
      const j = JSON.parse(readFileSync(report, 'utf8'));
      manifest.suites = { total: j.numTotalTestSuites, runtimeErrors: j.numRuntimeErrorTestSuites };
      if (j.numRuntimeErrorTestSuites > 0) fail(`${j.numRuntimeErrorTestSuites} suite(s) failed to load`);
    } catch (e) {
      fail(`unreadable Jest report ${report}: ${e.message}`);
    }
  }

  const lcovPath = join(dir, 'lcov.info');
  if (!existsSync(lcovPath)) {
    const last = child.stderrTail.split('\n').map((l) => l.trim()).filter(Boolean).at(-1);
    const why = exit !== 0 ? ` (exit ${exit}${last ? `: ${last.slice(0, 300)}` : ''})` : '';
    fail(`no LCOV at ${lcovPath} after the test command${why}`);
  } else {
    try {
      const pol = loadPolicy(join(repoRoot, 'scripts', 'coverage-policy.json'));
      const p = pol.projects[project];
      let r = normalize(parse(readFileSync(lcovPath, 'utf8')), { repoRoot, projectRoot: p.root });
      r = filter(r, { root: p.root, measured: p.measured, exclude: p.exclude });
      if (project === 'mc-service') r = dropRustTestModules(r, { repoRoot });
      if (r.size === 0) throw new LcovError(`no measured file of ${project} in the LCOV`);
      writeFileSync(lcovPath, serialize(r));
    } catch (e) {
      if (!(e instanceof LcovError) && e.name !== 'PolicyError') throw e;
      rmSync(lcovPath, { force: true });
      fail(e.message);
    }
  }

  writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  if (exit !== 0) return exit;
  return manifest.outcome === 'passed' ? 0 : 1;
}

if (isMain(import.meta.url)) process.exitCode = await main();
