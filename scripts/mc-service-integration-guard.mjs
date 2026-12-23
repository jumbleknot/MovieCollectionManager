#!/usr/bin/env node
/**
 * mc-service integration test runner + no-false-green guard (feature 041, T005).
 *
 * This is the command behind `pnpm nx test:integration mc-service`. It runs the Rust integration
 * test BINARIES (each `backend/mc-service/tests/*.rs` compiles to one binary) and enforces the
 * cross-language skip-escalation convention for the cargo runner
 * (specs/041-integration-test-ci-enforcement/contracts/skip-escalation-convention.md):
 *
 *   Rust has no "skip" primitive — a missing dependency already panics via `.expect()`/`.unwrap()`
 *   in the test body, so a down Mongo/Keycloak FAILS the run (never skips). The remaining
 *   false-green vectors are (a) an UNDOCUMENTED `#[ignore]` silently disabling a test and (b) a
 *   wholesale-disabled suite that executes zero tests yet still exits 0. This guard closes both:
 *
 *     1. FORBID BARE `#[ignore]` (no reason string) anywhere under backend/mc-service/tests/. A
 *        documented `#[ignore = "reason"]` is allowed — the suite legitimately ignores ~24
 *        full-stack HTTP tests ("requires Keycloak JWKS timing; verified in E2E") and a few
 *        process-global-conflict / wrong-layer tests. Silencing a test without a documented reason
 *        is what this bans. (Deviates from the planning contract's blanket ban — reconciled in
 *        specs/041-…/contracts/skip-escalation-convention.md, because documented ignores pre-exist.)
 *     2. Run each integration binary and require it EXECUTED at least one test (passed+failed > 0),
 *        and that every discovered binary produced a `test result:` line → an all-ignored /
 *        zero-executed run (e.g. someone `#[ignore]`s a whole binary) is treated as FAILURE, not green.
 *
 * Passthrough: extra args after `--` (e.g. `pnpm nx test:integration mc-service -- --test-threads 4`)
 * are forwarded to cargo AFTER the libtest `--` separator; when passthrough test-filter args are
 * present we DELEGATE to cargo semantics and skip the executed-count assertion (a single-test dev
 * run legitimately executes a subset) but STILL forbid `#[ignore]`.
 *
 * `--coverage` (feature 114) runs the same binaries under cargo-llvm-cov and writes one LCOV; see plan().
 *
 * `--selftest` runs the parser against canned libtest output and exits 0 (used by the guardrails
 * self-check convention).
 */
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const MANIFEST = 'backend/mc-service/Cargo.toml';
// The integration tests live under tests/integration/ (a subdir layout — the binary entry points
// are declared as [[test]] targets in Cargo.toml, submodules compile into them).
const TESTS_DIR = 'backend/mc-service/tests/integration';

/** Recursively collect every *.rs file under a directory. */
function rsFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) out.push(...rsFiles(p));
    else if (entry.endsWith('.rs')) out.push(p);
  }
  return out;
}

/** The integration test BINARY names, read from the Cargo.toml [[test]] target declarations. */
function integrationBinaries() {
  const toml = readFileSync(MANIFEST, 'utf-8');
  const names = [];
  // Each [[test]] block whose path points into tests/integration/ is one integration binary.
  const re = /\[\[test\]\][^[]*?name\s*=\s*"([^"]+)"[^[]*?path\s*=\s*"([^"]+)"/g;
  let m;
  while ((m = re.exec(toml)) !== null) {
    if (m[2].replace(/\\/g, '/').includes('tests/integration/')) names.push(m[1]);
  }
  return names.sort();
}

/**
 * Fail on a BARE `#[ignore]` (no `= "reason"`) — an undocumented silence. A documented
 * `#[ignore = "reason"]` is allowed (see the module header). Only real attribute lines are
 * inspected; `///` doc-comments that merely mention `#[ignore]` are skipped.
 */
export function findBareIgnores(text) {
  const hits = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    const trimmed = line.trim();
    if (trimmed.startsWith('//')) return; // doc/line comment, not an attribute
    // A bare ignore attribute: `#[ignore]` / `#[ ignore ]` but NOT `#[ignore = "..."]`.
    if (/^#\s*\[\s*ignore\s*\]/.test(trimmed)) hits.push(i + 1);
  });
  return hits;
}

function assertNoBareIgnore() {
  const offenders = [];
  for (const file of rsFiles(TESTS_DIR)) {
    const lines = findBareIgnores(readFileSync(file, 'utf-8'));
    if (lines.length) offenders.push(`${file}:${lines.join(',')}`);
  }
  if (offenders.length) {
    console.error(
      `\n[mc-service-integration-guard] FAIL: a BARE #[ignore] silences a test with no reason. ` +
        `Give it a documented reason (#[ignore = "why; where it IS covered"]) or remove it:\n  - ` +
        offenders.join('\n  - ') +
        '\n',
    );
    process.exit(1);
  }
}

/**
 * Parse libtest summary lines. Each test binary prints exactly one:
 *   `test result: ok. 12 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; ...`
 * Returns [{ passed, failed, ignored }] in order.
 */
export function parseResults(stdout) {
  const results = [];
  const re = /test result:\s+\w+\.\s+(\d+)\s+passed;\s+(\d+)\s+failed;\s+(\d+)\s+ignored/g;
  let m;
  while ((m = re.exec(stdout)) !== null) {
    results.push({ passed: Number(m[1]), failed: Number(m[2]), ignored: Number(m[3]) });
  }
  return results;
}

function selftest() {
  const sample = [
    'running 3 tests',
    'test a ... ok',
    'test result: ok. 3 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.4s',
    '',
    'running 1 test',
    'test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.1s',
  ].join('\n');
  const parsed = parseResults(sample);
  const executed = parsed.reduce((n, r) => n + r.passed + r.failed, 0);
  const allZero = parseResults('test result: ok. 0 passed; 0 failed; 3 ignored; 0 measured; 0 filtered out;');
  // Bare-ignore detection: only a real `#[ignore]` attribute line (not a doc comment) is flagged.
  const bare = findBareIgnores('#[ignore]\n#[ignore = "ok"]\n/// mentions #[ignore]\n#[tokio::test]');
  const ok =
    parsed.length === 2 &&
    executed === 4 &&
    allZero.length === 1 &&
    allZero[0].passed + allZero[0].failed === 0 &&
    bare.length === 1 &&
    bare[0] === 1;
  if (!ok) {
    console.error('[mc-service-integration-guard] selftest FAILED', { parsed, executed, allZero, bare });
    process.exit(1);
  }
  console.log('[mc-service-integration-guard] selftest OK');
  process.exit(0);
}

/**
 * Feature 114: the cargo commands this run executes, decided purely from argv so a test can record
 * them without invoking cargo. `--coverage` is the guard's OWN flag (never forwarded): the binaries
 * run under `cargo llvm-cov --no-report` and one `cargo llvm-cov report --lcov` follows, written
 * where coverage-run.mjs asked (COVERAGE_RUN_DIR). Without it the command is byte-identical to the
 * pre-114 guard (FR-005). Either way the binaries run in ONE invocation with the ONE thread pin below.
 */
export function plan(argv, { binaries, env = process.env }) {
  const coverage = argv.includes('--coverage');
  // Passthrough args (a `-- <extra>` from Nx). Their presence means a targeted dev run → delegate.
  const passthrough = argv.filter((a) => a !== '--coverage');
  const targeted = passthrough.length > 0;

  const cargoArgs = coverage
    ? ['llvm-cov', '--no-report', '--remap-path-prefix', '--manifest-path', MANIFEST]
    : ['test', '--manifest-path', MANIFEST];
  // Run the integration binaries explicitly so the parsed `test result:` lines are integration-only
  // (`--tests` would also run the crate's inline unit tests, which have their own `test:unit` target).
  for (const b of binaries) cargoArgs.push('--test', b);
  // SERIAL, DELIBERATELY — and this is the measured reason, which until 2026-09-16 did not exist.
  //
  // The pin arrived in the initial commit (b4c54708, 2026-05-23) with no rationale in any commit,
  // comment or runbook, and was carried forward unexamined. Item #462 then showed what an unexplained
  // setting costs: `logging_middleware_emits_structured_json` failed ~2 runs in 3 under parallelism
  // and stayed green in CI for months, because this line means CI never runs these binaries that way.
  //
  // MEASURED 2026-09-15/16, AFTER item #462 was fixed, from a CLEAN MongoDB (no leaked test
  // databases): the integration binaries at DEFAULT parallelism failed **2 runs in 29**. Serial over
  // the same period is 180/180 and stable. Both failures were in `movies::large_collection_test` —
  // the heaviest file, ~100 movies per test — in one of two shapes:
  //
  //   large_collection_test.rs:25  create_indexes … "index creation failed"
  //   large_collection_test.rs:133 create <movie> failed: MovieNotFound
  //
  // The second is a read-your-own-writes miss: `MongoMovieRepository::create` inserts and then reads
  // the document back by `_id`, and that read found nothing. On a single-node replica set with
  // w:majority and reads on the primary that should be impossible, which is why it is worth a real
  // investigation rather than a thread-count workaround. Tracked as backlog item #468.
  //
  // A leaked-database theory was TESTED AND REJECTED: 91 stale `mc_test_*` databases were dropped and
  // the failure rate did not change. The leak runs the other way — a panicking test never reaches
  // `cleanup_db`, so failures create debris rather than debris creating failures.
  //
  // SO DO NOT FLIP THIS TO PARALLEL to make the suite faster. At ~7% per run it would make a REQUIRED
  // gate flaky, which is the one thing worse than a slow one. Re-measure before changing it, and fix
  // the contention first.
  //
  // This is now the ONLY place the thread count is decided: `nx test mc-service` delegates here via
  // its `dependsOn` rather than running cargo itself, so the two tiers cannot disagree again.
  // `scripts/__tests__/mc-service-lint-all-targets.guard.test.mjs` pins both properties.
  cargoArgs.push('--', '--test-threads=1', ...passthrough);

  const commands = [{ cmd: 'cargo', args: cargoArgs, parse: true }];
  if (coverage) {
    const dir = env.COVERAGE_RUN_DIR || 'coverage/mc-service/integration';
    commands.push({
      cmd: 'cargo',
      args: [
        'llvm-cov',
        'report',
        '--manifest-path',
        MANIFEST,
        '--lcov',
        '--output-path',
        `${dir}/lcov.info`,
        // Feature 122: the generated flag registry is data, excluded like scripts/coverage-policy.json says.
        '--ignore-filename-regex',
        '(/tests/|/adapters/feature_flags/registry[.]rs$)',
        // Workspace-relative paths: in the rust container the repository is mounted at /work.
        '--remap-path-prefix',
      ],
      parse: false,
    });
  }
  return { coverage, targeted, commands };
}

/** The no-false-green rule: every binary printed a result line and each EXECUTED ≥1 test. */
export function verdict(captured, binaryCount) {
  const results = parseResults(captured);
  const executed = results.reduce((n, r) => n + r.passed + r.failed, 0);
  const anyZeroBinary = results.some((r) => r.passed + r.failed === 0);
  return { ok: !(results.length < binaryCount || executed === 0 || anyZeroBinary), results, executed };
}

/** Run one command, echoing its output; resolves {code, captured}. */
function exec({ cmd, args }) {
  console.log(`[mc-service-integration-guard] ${cmd} ${args.join(' ')}`);
  return new Promise((resolvePromise) => {
    const child = spawn(cmd, args, { shell: false });
    let captured = '';
    child.stdout.on('data', (d) => {
      const s = d.toString();
      captured += s;
      process.stdout.write(s);
    });
    child.stderr.on('data', (d) => process.stderr.write(d));
    child.on('error', (err) => {
      console.error(`[mc-service-integration-guard] failed to spawn ${cmd}: ` + err.message);
      resolvePromise({ code: 1, captured });
    });
    child.on('close', (code) => resolvePromise({ code: code ?? 1, captured }));
  });
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--selftest')) return selftest();

  // A bare/undocumented `#[ignore]` is forbidden regardless of how the suite is invoked.
  assertNoBareIgnore();

  const binaries = integrationBinaries();
  if (binaries.length === 0) {
    console.error('[mc-service-integration-guard] FAIL: no integration test binaries under ' + TESTS_DIR);
    process.exit(1);
  }

  const { targeted, commands } = plan(argv, { binaries });
  for (const command of commands) {
    const { code, captured } = await exec(command);
    if (code !== 0) process.exit(code); // tests failed / panicked (e.g. Mongo down) — already red.
    // A targeted single-test/dev run legitimately executes a subset — no count assertion.
    if (!command.parse || targeted) continue;

    const { ok, results, executed } = verdict(captured, binaries.length);
    if (!ok) {
      console.error(
        `\n[mc-service-integration-guard] FAIL (no-false-green): expected ${binaries.length} ` +
          `integration binaries to each EXECUTE ≥1 test, but saw ${results.length} result line(s) ` +
          `totalling ${executed} executed test(s). A zero-executed / all-ignored run is treated as ` +
          `FAILURE, not green (MCM_REQUIRE_LIVE_STACK semantics for the cargo runner).\n`,
      );
      process.exit(1);
    }
    console.log(
      `[mc-service-integration-guard] OK: ${results.length} integration binaries executed ${executed} tests.`,
    );
  }
  process.exit(0);
}

// Run only as a CLI: the test imports plan()/verdict() without spawning cargo.
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
