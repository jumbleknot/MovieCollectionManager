/**
 * BFF integration-test dependency preflight (feature 041, T004) — the jest arm of the shared
 * cross-language skip-escalation convention
 * (specs/041-integration-test-ci-enforcement/contracts/skip-escalation-convention.md).
 *
 * WHY: this suite drives the LIVE BFF over HTTP against real Keycloak + Redis + Mongo. When those
 * are absent the individual tests either error or are skipped, and a misconfigured CI run could
 * silently report green (the exact false-confidence PR #77 exposed for the agent suite). Jest has
 * no per-test skip-escalation hook, so a fail-fast `globalSetup` precondition is the equivalent
 * guarantee: when `MCM_REQUIRE_LIVE_STACK=1` (set by app-ci's app-e2e job, where the full stack IS
 * up) we probe every required dependency and THROW if any is unreachable — turning a silent
 * all-skip into a hard suite failure.
 *
 * Locally the flag is unset, so this is a no-op and the credential-less / partial-stack dev
 * experience is unchanged (a bare checkout stays green).
 *
 * LEGITIMATE SKIPS: only the env-gated OPTIONAL profiles the default gate never brings up
 * (observability: OPA/LangFuse/OTel; audit: OpenSearch). This suite does not depend on any of
 * them, so there is nothing to allowlist here — the four probed deps are ALL required. If a future
 * BFF integration test depends on an optional profile, gate that individual test on its own env
 * flag (do NOT weaken this preflight).
 *
 * Dependency-free by design (this feature adds no new deps — see setup/env.ts): raw node:http /
 * node:net probes only.
 */
const http = require('node:http');
const net = require('node:net');
const { readFileSync, existsSync } = require('node:fs');
const { join } = require('node:path');

const appRoot = join(__dirname, '..', '..', '..'); // tests/integration/setup → frontend/mcm-app
const PROBE_TIMEOUT_MS = 4000;

/** Mirror env.ts loading so a local `MCM_REQUIRE_LIVE_STACK=1` run resolves the same URLs. */
function loadEnvFile(relPath) {
  const file = join(appRoot, relPath);
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf-8').split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([^#=\s]+)\s*=\s*(.*)$/);
    if (!match) continue;
    const value = match[2].trim().replace(/^['"]|['"]$/g, '');
    if (process.env[match[1]] === undefined) process.env[match[1]] = value;
  }
}

function httpProbe(url, { expectStatus } = {}) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: PROBE_TIMEOUT_MS }, (res) => {
      res.resume(); // drain
      if (expectStatus && res.statusCode !== expectStatus) {
        resolve(`unexpected status ${res.statusCode} (wanted ${expectStatus})`);
      } else {
        resolve(null); // any response means the server is up
      }
    });
    req.on('timeout', () => {
      req.destroy();
      resolve(`timed out after ${PROBE_TIMEOUT_MS}ms`);
    });
    // Some socket errors carry an empty `message` but a populated `code` (e.g. ECONNREFUSED). This
    // reason string's only job is to name what's down, so never let it render blank.
    req.on('error', (err) => resolve(err.message || err.code || 'connection failed'));
  });
}

/** TCP connect + optional line exchange. `expectPrefix` checks the first reply (e.g. Redis +PONG). */
function tcpProbe(host, port, { send, expectPrefix } = {}) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port, timeout: PROBE_TIMEOUT_MS });
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };
    socket.on('connect', () => {
      if (!send) return done(null); // port open is enough
      socket.write(send);
    });
    socket.on('data', (buf) => {
      const reply = buf.toString('utf-8');
      if (expectPrefix && !reply.startsWith(expectPrefix))
        done(`unexpected reply: ${reply.slice(0, 40)}`);
      else done(null);
    });
    socket.on('timeout', () => done(`timed out after ${PROBE_TIMEOUT_MS}ms`));
    // `err.message` can be empty for a socket error while `err.code` (e.g. ECONNREFUSED) is set — this
    // reason's only job is to name what's down, so fall back to the code rather than render blank.
    socket.on('error', (err) => done(err.message || err.code || 'connection failed'));
  });
}

function parseRedis(url) {
  try {
    const u = new URL(url);
    return { host: u.hostname || 'localhost', port: Number(u.port || 6379) };
  } catch {
    return { host: 'localhost', port: 6379 };
  }
}

function parseMongo(url) {
  try {
    const u = new URL(url);
    return { host: u.hostname || 'localhost', port: Number(u.port || 27018) };
  } catch {
    return { host: 'localhost', port: 27018 };
  }
}

module.exports = async function preflight() {
  if (process.env.MCM_REQUIRE_LIVE_STACK !== '1') return; // local / credential-less: unchanged.

  loadEnvFile('.env.e2e.local');
  loadEnvFile('.env.local');

  const bffUrl = process.env.BFF_BASE_URL || 'http://localhost:8082';
  const keycloakUrl = process.env.KEYCLOAK_URL || 'http://localhost:8099';
  const realm = process.env.KEYCLOAK_REALM || 'grumpyrobot';
  const redis = parseRedis(
    process.env.REDIS_TEST_URL || process.env.REDIS_URL || 'redis://localhost:6379/1',
  );
  const mongo = parseMongo(process.env.MONGO_URL || 'mongodb://localhost:27018');

  const checks = [
    ['BFF', bffUrl, httpProbe(bffUrl)],
    [
      'Keycloak',
      `${keycloakUrl}/realms/${realm}/.well-known/openid-configuration`,
      httpProbe(`${keycloakUrl}/realms/${realm}/.well-known/openid-configuration`, {
        expectStatus: 200,
      }),
    ],
    [
      'Redis',
      `${redis.host}:${redis.port}`,
      tcpProbe(redis.host, redis.port, { send: 'PING\r\n', expectPrefix: '+PONG' }),
    ],
    ['BFF Mongo', `${mongo.host}:${mongo.port}`, tcpProbe(mongo.host, mongo.port)],
  ];

  // Feature 073 — the two REAL backup destinations, in their own compose file. Gated on their own
  // flag because they are not part of the default stack: the other thirty suites must not start
  // requiring two containers they never touch. The driver suites set it, so for THEM a target that
  // is down is a hard failure rather than a skip that reads as a pass.
  //
  // The WebDAV container is distroless and cannot self-probe, so this is the ONLY place its
  // liveness is asserted (see infrastructure-as-code/docker/backups/compose.yaml). An
  // unauthenticated request earning 401 is the proof: it means the server parsed its config,
  // is listening, and has auth configured — which a bare TCP connect would not establish.
  if (process.env.MCM_REQUIRE_BACKUP_TARGETS === '1') {
    const s3Url = process.env.BACKUP_TEST_S3_ENDPOINT || 'http://localhost:9100';
    const davUrl = process.env.BACKUP_TEST_WEBDAV_ENDPOINT || 'http://localhost:9102';
    checks.push(
      [
        'Backup S3 (RustFS)',
        `${s3Url}/health/ready`,
        httpProbe(`${s3Url}/health/ready`, { expectStatus: 200 }),
      ],
      ['Backup WebDAV', davUrl, httpProbe(davUrl, { expectStatus: 401 })],
    );
  }

  // Feature 122 — the real local Unleash, for the feature-flag adapter suite. Its own flag, like the backup
  // targets above: the observability profile is not part of the default stack, so only the jobs that start
  // Unleash set it, and for them an Unleash that is down is a hard failure rather than a skip.
  if (process.env.MCM_REQUIRE_UNLEASH === '1') {
    const unleashUrl = (process.env.UNLEASH_TEST_URL || 'http://localhost:4242').replace(/\/$/, '');
    checks.push([
      'Unleash',
      `${unleashUrl}/health`,
      httpProbe(`${unleashUrl}/health`, { expectStatus: 200 }),
    ]);
  }

  const results = await Promise.all(checks.map(([, , p]) => p));
  const down = checks
    .map(([name, target], i) => ({ name, target, error: results[i] }))
    .filter((c) => c.error !== null);

  if (down.length) {
    const detail = down.map((c) => `  • ${c.name} (${c.target}): ${c.error}`).join('\n');
    throw new Error(
      'MCM_REQUIRE_LIVE_STACK=1: the BFF integration suite requires a live stack, but these ' +
        `required dependencies were unreachable:\n${detail}\n\n` +
        'In CI a down dependency is a BROKEN HARNESS, not a pass — a silently-skipped suite reports ' +
        'green and gives false confidence. Bring up the auth + mcm stacks (or fix the step env). ' +
        'Locally, unset MCM_REQUIRE_LIVE_STACK to restore skip-clean behaviour.',
    );
  }
};
