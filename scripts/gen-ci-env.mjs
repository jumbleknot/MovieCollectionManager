#!/usr/bin/env node
/**
 * Feature 023 (T009) — write the CI environment files the dev stack needs, from CI secrets.
 *
 * `gen-dev-secrets.mjs` mints the per-stack `stacks/*.env` (the `${VAR:?}` interpolation source for
 * compose) — INCLUDING `KC_DB_PASSWORD` (feature 022: single source of truth; postgres + Keycloak
 * both interpolate it from `stacks/auth.env`; the CI DB volume is wiped each run so a freshly-minted
 * value is fine). This script writes the remaining files that are gitignored on a dev box and were
 * the original android-e2e "BLOCKED (ci-provisioning)" gap (research R5), filling their secret-bearing
 * keys from the environment (Forgejo Actions secrets) — never a committed literal:
 *
 *   1. frontend/mcm-app/.env.docker        (read by mcm-bff-service-nonsecure)  ← the BFF secrets
 *   2. mcp-servers/web-api-mcp/.env.local  (read by web-api-mcp via --env-file) ← optional TMDB key
 *
 * The non-secret values below are Docker-internal service DNS + dev timeouts (already committed in
 * the compose files + .env.docker.example) — not credentials and not public-host topology. Only the
 * secret-bearing keys come from the environment; an unset required secret ABORTS with no fallback
 * literal (constitution §Secrets Management; the no-inline-secret rule applies to scripts too).
 *
 * The BFF client secrets here and the imported realm agree BY CONSTRUCTION (feature 027 US5): the
 * committed ci-realm.json holds `${KEYCLOAK_CLIENT_SECRET}` / `${KEYCLOAK_SERVICE_CLIENT_SECRET}` /
 * `${AGENT_SUBJECT_TOKEN_CLIENT_SECRET}` placeholders that Keycloak resolves at import from the SAME
 * Forgejo secrets this script writes into .env.docker — no baked secret, no manual "must equal".
 *
 * Usage (CI step): KEYCLOAK_CLIENT_SECRET=… COOKIE_SECRET=… … node scripts/gen-ci-env.mjs
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Read a required secret from env; abort (no fallback literal) if unset. */
function reqSecret(name) {
  const v = process.env[name];
  if (v == null || v === '') {
    console.error(`[gen-ci-env] required secret ${name} is unset — refusing to write a fallback literal.`);
    process.exit(2);
  }
  return v;
}

const KEYCLOAK_CLIENT_SECRET = reqSecret('KEYCLOAK_CLIENT_SECRET');
const KEYCLOAK_SERVICE_CLIENT_SECRET = reqSecret('KEYCLOAK_SERVICE_CLIENT_SECRET');
const COOKIE_SECRET = reqSecret('COOKIE_SECRET');
const AGENT_SUBJECT_TOKEN_CLIENT_SECRET = reqSecret('AGENT_SUBJECT_TOKEN_CLIENT_SECRET');
const AGENT_CONFIG_ENC_KEY = reqSecret('AGENT_CONFIG_ENC_KEY');

// ── Feature 073 — backups ─────────────────────────────────────────────────────────────────────
//
// MINTED PER RUN rather than read from a Forgejo secret, and that is the right call rather than a
// shortcut: nothing in CI has to decrypt across runs. Every destination this job creates is
// created and torn down inside it, so a fresh key each time is strictly better than a long-lived
// shared one — there is no value to steal and no rotation to remember. (AGENT_CONFIG_ENC_KEY is a
// secret because the agent config it protects is seeded from real operator credentials; a backup
// destination in CI points at a throwaway container.)
//
// 32 bytes base64, because backup-credential-crypto rejects any other length — minting it as hex
// would give 64 chars that decode to 48 bytes and fail at first use, which is the same trap
// gen-dev-env.mjs documents for AGENT_CONFIG_ENC_KEY.
const BACKUP_CREDENTIAL_ENC_KEY =
  process.env.BACKUP_CREDENTIAL_ENC_KEY || randomBytes(32).toString('base64');

// The backup URL guard denies private space BY DEFAULT (the inverse of the Ollama guard), so the
// test destinations are unreachable until named here. These are the compose service names the BFF
// container resolves them by — NOT the loopback ports the host-side suites use.
const BACKUP_ALLOWED_DESTINATION_HOSTS = 'localhost,127.0.0.1,mcm-bff-backup-rustfs,mcm-bff-backup-webdav';
// Feature 073 (T058): the tick route is guarded by this secret and returns 404 — not 401 — to
// anything that does not carry it, so an ABSENT secret does not look like a misconfiguration.
// It looks like the route does not exist, and the scheduled-run E2E fails with a 404 that says
// nothing about why. Generated per run; nothing outside the stack needs to know it.
const BACKUP_TICK_SECRET = process.env.BACKUP_TICK_SECRET || randomBytes(32).toString('hex');

// ── Feature 122 — feature flags ───────────────────────────────────────────────────────────────
//
// The BFF asks the local Unleash (observability stack, on backend-network) with the CLIENT token
// gen-dev-secrets minted into stacks/observability.env, which runs before this script in every job.
// OPTIONAL: a job that does not bring Unleash up still gets a working BFF, because an unset token
// only means each flag answers its declared default. So no reqSecret here, and no fallback literal.
const OBSERVABILITY_ENV = resolve(REPO_ROOT, 'infrastructure-as-code/docker/stacks/observability.env');
function readEnvKey(path, key) {
  if (!existsSync(path)) return '';
  const m = new RegExp(`^${key}=(.*)$`, 'm').exec(readFileSync(path, 'utf8'));
  return m ? m[1].trim() : '';
}
const UNLEASH_API_TOKEN = process.env.UNLEASH_CLIENT_TOKEN || readEnvKey(OBSERVABILITY_ENV, 'UNLEASH_CLIENT_TOKEN');

// 1 — BFF .env.docker. Non-secret values are Docker-internal service DNS (matches the committed
//     .env.docker.example + compose); E2E raises the per-user cost/rate ceilings so a shared test
//     user is not locked out (CLAUDE.md / SC-011). Secrets are injected from env.
const envDocker = `# GENERATED by scripts/gen-ci-env.mjs for CI — DO NOT COMMIT (gitignored).
# Docker-internal hostnames; secret values injected from Forgejo Actions secrets.
KEYCLOAK_URL=http://keycloak-service:8080
KEYCLOAK_PUBLIC_URL=http://localhost:8099
KEYCLOAK_REALM=grumpyrobot
KEYCLOAK_CLIENT_ID=movie-collection-manager
KEYCLOAK_CLIENT_SECRET=${KEYCLOAK_CLIENT_SECRET}
# Feature 083 (#702): backup consent on its own client, so revoking a grant cannot end the member's
# session. CI imports ci-realm.json fresh every run, so the client always exists here; the secret is
# the login client's (the realm entry uses \${KEYCLOAK_CLIENT_SECRET}), so no new Actions secret.
BACKUP_CONSENT_CLIENT_ID=mcm-backup-consent

# BFF service account
KEYCLOAK_SERVICE_CLIENT_ID=mcm-bff-service
KEYCLOAK_SERVICE_CLIENT_SECRET=${KEYCLOAK_SERVICE_CLIENT_SECRET}

# Redis (internal Docker network)
REDIS_URL=redis://mcm-bff-cache-redis:6379

# Cookie signing secret
COOKIE_SECRET=${COOKIE_SECRET}

# Session config (milliseconds)
SESSION_IDLE_TIMEOUT_MS=1800000
SESSION_ABSOLUTE_TIMEOUT_MS=86400000
MAX_CONCURRENT_SESSIONS=10

# mc-service (internal Docker network)
MC_SERVICE_URL=http://mc-service:3001

# Agent Gateway (feature 012 — internal Docker network, --profile agents)
AGENT_GATEWAY_URL=http://movie-assistant-gateway:8000

# Agent subject-token client (feature 012 — RFC 8693 token exchange)
AGENT_SUBJECT_TOKEN_CLIENT_ID=agent-subject-token
AGENT_SUBJECT_TOKEN_CLIENT_SECRET=${AGENT_SUBJECT_TOKEN_CLIENT_SECRET}
AGENT_SUBJECT_TOKEN_AUDIENCE=agent-gateway

# E2E: raise cost/rate ceilings so a shared test user is not locked out across many agent turns.
AGENT_SESSION_COST_CEILING_USD=1000
AGENT_RATE_LIMIT_REQUESTS=10000

# Feature 018 — per-user agent config (BFF→Mongo AES-256-GCM store)
AGENT_CONFIG_ENC_KEY=${AGENT_CONFIG_ENC_KEY}
MONGO_URL=mongodb://mcm-bff-store-mongo:27017

# Feature 073 — per-user collection backups. The host-side jest suites also read this file (see
# tests/integration/setup/env.ts, which falls back to .env.docker in CI), so the encryption key
# has to be here for the in-process store suites as well as for the BFF container.
BACKUP_CREDENTIAL_ENC_KEY=${BACKUP_CREDENTIAL_ENC_KEY}
BACKUP_TICK_SECRET=${BACKUP_TICK_SECRET}
# CI drives the scheduling tick at a supplied instant rather than waiting for one to be due.
# Production never sets this; the tick route refuses a supplied ?now= without it.
BACKUP_TICK_ALLOW_TIME_OVERRIDE=1
BACKUP_ALLOWED_DESTINATION_HOSTS=${BACKUP_ALLOWED_DESTINATION_HOSTS}

# Feature 122 — feature flags (Unleash, observability stack). Empty token = declared defaults.
UNLEASH_URL=http://unleash-service:4242/api
UNLEASH_API_TOKEN=${UNLEASH_API_TOKEN}
`;
writeFileSync(resolve(REPO_ROOT, 'frontend/mcm-app/.env.docker'), envDocker, 'utf8');

// 2 — web-api-mcp/.env.local. agent-stack.mjs runs the container with `--env-file` this path, so it
// must exist. The TMDB key is normally supplied PER-REQUEST from the per-user agent config (feature
// 018), so a global key is optional (dev leaves it empty); pass TMDB_API_KEY to give the agent flows
// a working key. Outbound-only; never committed.
writeFileSync(
  resolve(REPO_ROOT, 'mcp-servers/web-api-mcp/.env.local'),
  `TMDB_API_KEY=${process.env.TMDB_API_KEY ?? ''}\nTMDB_BASE_URL=https://api.themoviedb.org/3\n`,
  'utf8',
);

console.log(
  '[gen-ci-env] wrote frontend/mcm-app/.env.docker + mcp-servers/web-api-mcp/.env.local ' +
    '(secrets from env). KC_DB_PASSWORD now comes from stacks/auth.env (gen-dev-secrets).',
);
