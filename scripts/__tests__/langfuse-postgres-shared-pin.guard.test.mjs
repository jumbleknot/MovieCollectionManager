// Feature 072 / item #433 — the tripwire that keeps the Langfuse major out of Unleash's data.
//
// THE TRAP THIS EXISTS FOR. Langfuse 4's own reference compose declares
// `postgres:${POSTGRES_VERSION:-17}`, and following upstream is the obvious move. It is the wrong one here,
// and wrong in a way that is invisible in the diff: `langfuse-postgres` and `unleash-postgres` reference the
// IDENTICAL pinned digest, so a single find-and-replace on the Postgres image moves BOTH — and Unleash's
// store is NOT covered by ADR-0002 §4, which ratifies disposability for the Langfuse trace store and the
// OpenSearch audit store and nothing else.
//
// So the failure mode is: a reviewer approves "bump Postgres for Langfuse 4", and a third stateful service
// with real nobody-agreed-to-lose-it data is migrated at the same time, silently.
//
// `${POSTGRES_VERSION:-17}` upstream is a DEFAULT, not a floor — feature 072's spec.md FR-005. Moving the
// pin was to be a separate feature scoped to include Unleash; spec 081 US8b is that feature, and it moved
// both databases 16 -> 18 together (the second test below was updated at its cause, not deleted).
//
// Asserted on BOTH files: prod is the one that matters and dev is the one that gets edited first.
//
// UPDATED AT THE CAUSE — feature 119 (item #1262). Both services now build mcm-postgres:18 from
// infrastructure-as-code/docker/postgres (the official image without gosu), so the "pin" is no longer an
// `image:` digest: it is the `build` both services share and the digest-pinned `FROM` in that Dockerfile.
// The premises are unchanged — ONE shared image, on the 18 line, immutable — and are asserted on that.
//
// UPDATED AT THE CAUSE — feature 120 (proposal #1269, US4). Both services move to mcm-postgres:19, built from
// infrastructure-as-code/docker/postgres-19, together and on NEW `-v19-data` volumes (Unleash restored by
// dump, the Langfuse dump restored too). The line test now pins 19 and the volume test the -v19 marker; the
// 18 volumes join the 16 ones as names the stack must never mount again (they are the rollback).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const FILES = [
  'infrastructure-as-code/docker/observability/compose.yaml',
  'infrastructure-as-code/docker/observability/compose.prod.yaml',
];
const load = (rel) => parseYaml(readFileSync(resolve(REPO_ROOT, rel), 'utf8'));
const contextOf = (svc) => (typeof svc?.build === 'string' ? svc.build : svc?.build?.context);
// The Dockerfile a service builds, as a repository-relative path, or null when it builds nothing.
const dockerfileOf = (rel, svc) => {
  const context = contextOf(svc);
  if (!context) return null;
  const file = typeof svc.build === 'object' && svc.build.dockerfile ? svc.build.dockerfile : 'Dockerfile';
  return relative(REPO_ROOT, resolve(REPO_ROOT, dirname(rel), context, file)).replaceAll('\\', '/');
};
const fromOf = (dockerfile) =>
  readFileSync(resolve(REPO_ROOT, dockerfile), 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => /^FROM\s/i.test(l))
    ?.replace(/^FROM\s+/i, '') ?? '';

test('langfuse-postgres and unleash-postgres share ONE image and ONE build, in both compose files', () => {
  for (const rel of FILES) {
    const svc = load(rel)?.services ?? {};
    const lf = svc['langfuse-postgres'];
    const un = svc['unleash-postgres'];

    // If either service is gone the assertion below would pass vacuously — the count-of-zero shape.
    assert.ok(lf?.image, `${rel}: langfuse-postgres has no image (renamed? then re-derive this guard)`);
    assert.ok(un?.image, `${rel}: unleash-postgres has no image (renamed? then re-derive this guard)`);
    // Feature 119: both build the in-tree variant. Without these two asserts, two services that both lost
    // their `build` would compare equal (undefined === undefined) and pass the Dockerfile check below.
    assert.ok(lf.build, `${rel}: langfuse-postgres has no build — it must build the in-tree variant, infrastructure-as-code/docker/postgres-19 (features 119, 120)`);
    assert.ok(un.build, `${rel}: unleash-postgres has no build — it must build the in-tree variant, infrastructure-as-code/docker/postgres-19 (features 119, 120)`);

    const split =
      `  They share one pin by construction. If Langfuse needs a different Postgres, that is a ` +
      'deliberate SPLIT of one dependency into two — decide it, do not let it arrive as a diff.';
    assert.equal(
      lf.image,
      un.image,
      `${rel}: langfuse-postgres and unleash-postgres no longer reference the same image.\n` +
        `  langfuse-postgres: ${lf.image}\n  unleash-postgres:  ${un.image}\n${split}`,
    );
    assert.equal(
      dockerfileOf(rel, lf),
      dockerfileOf(rel, un),
      `${rel}: langfuse-postgres and unleash-postgres no longer build the same Dockerfile.\n${split}`,
    );
  }
});

// UPDATED AT THE CAUSE — spec 081 US8b (T060). The premise this test protected was "the shared pin
// stays on 16, because moving it migrates Unleash as a side effect". Spec 081 is the separate feature
// FR-005 asked for: it is scoped to include Unleash (OQ-3 — Unleash flag state is preserved by
// dump/restore, Langfuse traces are discarded per ADR-0002 §4) and it moves BOTH databases to 18 in
// ONE change. So the premise is now "both consumers sit on the 18 line, together". The pairing test
// above still fails on a split; this one now fails on a regression to 16 (a revert that strands
// Unleash's restored-on-18 data dir behind an image that cannot read it) and on an unreviewed move off
// 18 (19 is again a data migration of a store ADR-0002 does not cover — a new spec, not a diff).
//
// UPDATED AT THE CAUSE AGAIN — feature 120 US4. The premise is now "both consumers sit on the 19 line,
// together": a regression to 18 strands the restored-on-19 data dirs behind an image that cannot read them.
test('that shared Postgres pin is on the 19 line — both databases moved together (feature 120 US4)', () => {
  for (const rel of FILES) {
    const svc = load(rel)?.services ?? {};
    for (const name of ['langfuse-postgres', 'unleash-postgres']) {
      // Feature 119: the pin lives in the FROM of the Dockerfile the service builds. A service that stopped
      // building and went back to a plain `image:` is judged on that image, so a revert is still caught.
      const dockerfile = dockerfileOf(rel, svc[name]);
      const image = dockerfile ? fromOf(dockerfile) : String(svc[name]?.image ?? '');
      const where = dockerfile ? `${dockerfile} (built by ${name})` : name;
      const [ref, digest] = image.split('@');
      const tag = ref.split(':').pop();
      assert.match(
        tag,
        /^19(\b|[.-])/,
        `${rel}: ${where} is on postgres '${tag}', not the 19 line.\n` +
          '  Feature 120 US4 moved BOTH observability databases to 19 together, restoring Unleash\'s flag state ' +
          'onto 19 (ADR-0002 §4 covers only the Langfuse traces). An 18 here cannot read the 19 data directory; ' +
          'a 20 is another data migration of a store nothing has agreed to lose — a new spec, not a diff.',
      );
      assert.match(
        digest ?? '',
        /^sha256:[0-9a-f]{64}$/,
        `${rel}: ${where} is not digest-pinned ('${image}') — the shared pin is a DIGEST, not a floating tag.`,
      );
    }
  }
});

// The 18 image moved PGDATA to the version-specific `/var/lib/postgresql/18/docker` and declares its
// VOLUME at `/var/lib/postgresql`. MEASURED 2026-10-20 on 18-alpine@sha256:77f58511: a mount left on the
// pre-18 `/var/lib/postgresql/data` path makes the entrypoint exit 1 — even when that volume is EMPTY
// ("there appears to be PostgreSQL data in: /var/lib/postgresql/data (unused mount/volume)") — and leaves
// an anonymous volume behind. keycloak and agent-db already mount the parent for exactly this reason.
// The pin and the mount are one change; asserted together.
test('both observability postgres services mount the 18 layout (/var/lib/postgresql), not the pre-18 /data path', () => {
  for (const rel of FILES) {
    const svc = load(rel)?.services ?? {};
    for (const name of ['langfuse-postgres', 'unleash-postgres']) {
      const mounts = (svc[name]?.volumes ?? []).map((v) => (typeof v === 'string' ? v.split(':')[1] : v?.target));
      assert.ok(
        mounts.includes('/var/lib/postgresql'),
        `${rel}: ${name} does not mount a volume at /var/lib/postgresql (mounts: ${JSON.stringify(mounts)}).\n` +
          '  postgres 18 keeps its cluster under /var/lib/postgresql/18/docker; without the parent mounted the ' +
          'cluster is not on the named volume.',
      );
      assert.ok(
        !mounts.includes('/var/lib/postgresql/data'),
        `${rel}: ${name} still mounts the pre-18 /var/lib/postgresql/data path — the postgres 18 entrypoint exits 1 on it.`,
      );
    }
  }
});

// The 18 cluster must NOT be pointed at the volume that held the 16 one. MEASURED 2026-10-20 (spec 081
// US8b rehearsal, on a copy of a 16 volume): postgres:18 REFUSES to start over a 16 data dir in BOTH
// layouts — mounted at the 18 parent ("there appears to be PostgreSQL data in: /var/lib/postgresql")
// and at the old /data path — exit 1, which `restart: unless-stopped` turns into a crash loop. In prod a
// merge IS a deploy (Komodo), so reusing the volume name would take Unleash and Langfuse down the moment
// this file lands. A NEW external volume instead fails the deploy up front ("external volume ... not
// found") with the 16 containers still running, until the operator pre-creates it and restores the
// Unleash dump into it. The 16 volumes stay untouched as the rollback (the agent-audit-opensearch-v3-data
// precedent, feature 071).
//
// Feature 120 US4: the same holds one major later (19 refuses an 18 data dir, measured in US1's rehearsal), so
// each service now has two volumes it must never mount: the 16 one and the 18 one, both rollbacks.
const OLD_VOLUMES = {
  'langfuse-postgres': ['observability-langfuse-postgres-data', 'observability-langfuse-postgres-v18-data'],
  'unleash-postgres': ['observability-unleash-postgres-data', 'observability-unleash-postgres-v18-data'],
};
test('the 19 clusters live on NEW volumes — never a volume that holds the 16 or 18 data (rollbacks kept intact)', () => {
  for (const rel of FILES) {
    const doc = load(rel) ?? {};
    for (const [name, olds] of Object.entries(OLD_VOLUMES)) {
      const mount = (doc.services?.[name]?.volumes ?? [])
        .map((v) => (typeof v === 'string' ? v.split(':') : [v?.source, v?.target]))
        .find(([, target]) => target === '/var/lib/postgresql');
      assert.ok(mount, `${rel}: ${name} has no /var/lib/postgresql mount (see the layout test)`);
      const key = mount[0];
      const resolved = doc.volumes?.[key]?.name ?? key;
      assert.ok(
        !olds.includes(resolved),
        `${rel}: ${name} mounts '${resolved}', a volume holding an older (16 or 18) cluster.\n` +
          '  postgres refuses to start on an older major\'s data dir (exit 1 -> crash loop; a merge is a prod ' +
          'deploy), and that volume is a rollback. Give 19 its own volume and restore the dump into it.',
      );
      assert.match(resolved, /-v19-data$/, `${rel}: ${name} volume '${resolved}' does not carry the -v19 marker`);
    }
  }
});
