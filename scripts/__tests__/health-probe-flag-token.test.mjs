// Feature 123 (T010) — the post-deploy probe reports the BFF's flag-token check (FR-003a, SC-003).
//
// On 2026-12-24 production ran with a development-scoped Unleash token and nothing in the deploy
// said so. After its issuer and app checks pass, `scripts/cd/health-probe.sh` now reads the public
// `GET /bff-api/health` and prints one line about `flagToken`: a `::warning::` for `misconfigured`
// or an unreadable answer. It NEVER changes the exit code — a failed probe rolls the deploy back to
// an image without the check, which would hide the problem (spec FR-003).
//
// Deterministic, offline: a fake `curl` and a no-op `sleep` come first on PATH.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const PROBE = resolve(import.meta.dirname, '..', 'cd', 'health-probe.sh');
const ANCHOR = 'docs/runbooks/feature-flags.md#the-parts-client-token-must-be-a-production-token';

const FAKE_CURL = `#!/usr/bin/env bash
url=""; wants_code=0; fail_on_http=0
for a in "$@"; do
  case "$a" in http*) url="$a";; -w) wants_code=1;; -*f*) case "$a" in --*) ;; *) fail_on_http=1;; esac;; esac
done
case "$url" in
  */.well-known/openid-configuration)
    [ "\${FAKE_ISSUER_OK:-1}" = 1 ] || exit 7
    printf '{"issuer":"https://auth.example.test/realms/grumpyrobot"}' ;;
  */bff-api/health)
    code="\${FAKE_HEALTH_CODE:-200}"
    if [ "$code" != 200 ] && [ "$fail_on_http" = 1 ]; then exit 22; fi
    printf '%s' "\${FAKE_HEALTH_BODY:-}" ;;
  *)
    [ "$wants_code" = 1 ] && printf '%s' "\${FAKE_APP_CODE:-200}" ;;
esac
`;

function runProbe(env) {
  const dir = mkdtempSync(join(tmpdir(), 'health-probe-'));
  try {
    writeFileSync(join(dir, 'curl'), FAKE_CURL);
    writeFileSync(join(dir, 'sleep'), '#!/usr/bin/env bash\nexit 0\n');
    chmodSync(join(dir, 'curl'), 0o755);
    chmodSync(join(dir, 'sleep'), 0o755);
    const r = spawnSync('bash', [PROBE], {
      env: { PATH: `${dir}:${process.env.PATH}`, BASE_DOMAIN: 'example.test', ...env },
      encoding: 'utf8',
    });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('ok: prints "probe: flag token ok" and exits 0', () => {
  const r = runProbe({ FAKE_HEALTH_BODY: '{"status":"ok","flagToken":"ok"}' });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^probe: flag token ok$/m);
  assert.doesNotMatch(r.out, /::warning::/);
});

test('not-checked: says so and exits 0', () => {
  const r = runProbe({ FAKE_HEALTH_BODY: '{"status":"ok","flagToken":"not-checked"}' });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^probe: flag token not checked$/m);
});

test('misconfigured: one warning naming the runbook, and still exits 0', () => {
  const r = runProbe({ FAKE_HEALTH_BODY: '{"status":"ok","flagToken":"misconfigured"}' });
  assert.equal(r.code, 0, r.out);
  const warnings = r.out
    .split('\n')
    .filter((l) => l.startsWith('::warning::flag token misconfigured'));
  assert.equal(warnings.length, 1, r.out);
  assert.ok(warnings[0].includes(ANCHOR), warnings[0]);
});

test('an unreachable route (404) warns "unavailable" and exits 0', () => {
  const r = runProbe({ FAKE_HEALTH_CODE: '404' });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^::warning::flag token status unavailable \(.+\)$/m);
});

test('a non-JSON answer warns "unavailable" and exits 0', () => {
  const r = runProbe({ FAKE_HEALTH_BODY: '<html>maintenance</html>' });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^::warning::flag token status unavailable \(.+\)$/m);
});

test('a failing issuer still fails the probe (existing behaviour kept)', () => {
  const r = runProbe({ FAKE_ISSUER_OK: '0', FAKE_HEALTH_BODY: '{"status":"ok","flagToken":"ok"}' });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /::error::post-deploy probe failed/);
  assert.doesNotMatch(r.out, /flag token/);
});
