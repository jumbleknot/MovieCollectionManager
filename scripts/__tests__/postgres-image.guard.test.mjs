// Feature 119 (item #1262): every PostgreSQL database runs an mcm-postgres variant of the official image without
// the gosu binary. Contract: specs/119-postgres-su-exec/contracts/postgres-image.md.
// Feature 120 (proposal #1269): there is one variant per server major while the databases move from 18 to 19
// one stack at a time, and each variant's NAME states the major it is BUILT FROM. Contract:
// specs/120-postgres-19-upgrade/contracts/postgres-images.md.
//
// WHY THE VARIANT EXISTS. The official image drops from root to the database user through gosu, and every gosu
// release up to 1.20 (2026-10-25) is built with Go 1.24.6, which carries CVE-2025-68121 (Critical, fixable) and
// 25 fixable Highs. No upstream image fixes it (measured 2026-12-13 for 18, research R1; and 2026-12-16 for 19.0,
// feature 120 research R1). The variant deletes gosu and puts Alpine's su-exec in its place, so the official
// entrypoint runs unchanged.
//
// WHY THE REPLACEMENT IS NOT AT THE OLD PATH (research R3). Trivy drops a lower layer's result for a path only
// when a later layer DELETES the path. A symlink, a hardlink or even a shell wrapper written back to
// /usr/local/bin/gosu in the same layer replaces the whiteout with a new entry, and Trivy keeps reporting the
// deleted Go binary: measured, all three still showed the Critical. So gosu is deleted, and the replacement
// lives at /usr/local/sbin/gosu, which comes earlier on PATH. A tidy-up that "puts it back where it was"
// re-blocks the scan gate; this guard fails first.
//
// UPDATED AT THE CAUSE (feature 120). This guard used to assert that THE variant's base was on the 18 line ("a 19
// is a data migration of five production stores: a new spec, not a diff"). That spec is 120, and the premise it
// protected is kept, generalised: a Dockerfile's base major and its image's tag must agree, so moving `FROM` to 19
// under the 18 name (what ticking the Renovate dashboard row would have done) still fails here, and so does a
// rename without a base change.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, globSync, existsSync } from 'node:fs';
import { resolve, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

// The in-tree images: tag → build directory. A tag's major must equal its Dockerfile's base major.
// UPDATED AT THE CAUSE — feature 120 US6: every database moved to 19 (US2-US5, all done in production), so the
// 18 variant and its directory are retired. The next major is again a new directory and a new tag, added here.
const IMAGES = {
  'mcm-postgres:19': 'infrastructure-as-code/docker/postgres-19',
};
// Retired variants: their directories must stay gone, or a stray `build:` could bring an old server back.
const RETIRED_DIRS = ['infrastructure-as-code/docker/postgres'];
const majorOf = (tag) => tag.split(':')[1];

const read = (rel) => readFileSync(resolve(REPO_ROOT, rel), 'utf8');
// Instructions, with line continuations joined and comments dropped, so a rule cannot hide in a comment.
const instructions = (dockerfile) =>
  read(dockerfile)
    .replace(/\\\r?\n/g, ' ')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
const runOf = (dockerfile) => instructions(dockerfile).filter((l) => /^RUN\s/i.test(l)).join(' ');

for (const [tag, dir] of Object.entries(IMAGES)) {
  const DOCKERFILE = `${dir}/Dockerfile`;
  const major = majorOf(tag);

  test(`${tag}: exactly one FROM, the official image on the ${major} line, pinned by digest`, () => {
    const froms = instructions(DOCKERFILE).filter((l) => /^FROM\s/i.test(l));
    assert.equal(froms.length, 1, `${DOCKERFILE}: expected one FROM, found ${froms.length}`);
    assert.match(
      froms[0],
      new RegExp(`^FROM\\s+postgres:${major}(\\.\\d+)?-alpine\\d+\\.\\d+@sha256:[0-9a-f]{64}$`, 'i'),
      `${DOCKERFILE}: the base must be postgres:${major}.x-alpine<y> pinned by digest (got "${froms[0]}"). The image ` +
        `is named ${tag}: a base on another major runs a server the name does not state, and a data volume written ` +
        'by one major does not start on the next. A new major is a new directory and a new tag (feature 120).',
    );
  });

  test(`${tag}: gosu is DELETED from /usr/local/bin and nothing is written back to that path`, () => {
    const run = runOf(DOCKERFILE);
    assert.match(run, /\brm\b[^;&|]*\/usr\/local\/bin\/gosu\b/, `${DOCKERFILE}: /usr/local/bin/gosu is not removed`);
    // Anything that writes to the old path: a link target, a redirect, a copy or a move.
    const writesBack = /(\bln\b[^;&|]*|>\s*|\bcp\b[^;&|]*|\bmv\b[^;&|]*|\binstall\b[^;&|]*)\/usr\/local\/bin\/gosu\b/;
    assert.doesNotMatch(
      run,
      writesBack,
      `${DOCKERFILE}: something is written back to /usr/local/bin/gosu. Trivy then keeps reporting the deleted ` +
        'binary (research R3): put the replacement at /usr/local/sbin/gosu.',
    );
  });

  test(`${tag}: the replacement is su-exec at /usr/local/sbin/gosu, and the build proves it resolves and drops to uid 70`, () => {
    const run = runOf(DOCKERFILE);
    assert.match(run, /\bln\s+-s\s+\/sbin\/su-exec\s+\/usr\/local\/sbin\/gosu\b/, `${DOCKERFILE}: no /usr/local/sbin/gosu -> /sbin/su-exec link`);
    assert.match(run, /command -v gosu\)?"?\s*=\s*\/usr\/local\/sbin\/gosu/, `${DOCKERFILE}: the build does not assert which gosu PATH resolves`);
    assert.match(run, /gosu postgres id -u\)?"?\s*=\s*70\b/, `${DOCKERFILE}: the build does not assert the drop to uid 70`);
  });

  test(`${tag}: su-exec comes from the dl-cdn mirror via --repositories-file, and the image keeps its own repositories file`, () => {
    const run = runOf(DOCKERFILE);
    assert.match(run, /apk add[^;&|]*--repositories-file[^;&|]*\bsu-exec\b/, `${DOCKERFILE}: su-exec is not installed with --repositories-file`);
    assert.match(run, /https:\/\/dl-cdn\.alpinelinux\.org\/alpine\//, `${DOCKERFILE}: the mirror must be dl-cdn (the dev container's egress allows only it)`);
    assert.doesNotMatch(run, /\/etc\/apk\/repositories/, `${DOCKERFILE}: /etc/apk/repositories must not be modified`);
  });

  test(`${tag}: the variant inherits the base: no USER, ENTRYPOINT, CMD, PGDATA or VOLUME override`, () => {
    for (const l of instructions(DOCKERFILE)) {
      assert.doesNotMatch(l, /^(USER|ENTRYPOINT|CMD|VOLUME)\s/i, `${DOCKERFILE}: "${l}" overrides what existing volumes rely on`);
      assert.doesNotMatch(l, /^ENV\s+.*\bPGDATA\b/i, `${DOCKERFILE}: "${l}" moves PGDATA away from the existing volumes`);
    }
  });
}

test('(120 US6) the retired 18 variant is gone: its directory does not exist', () => {
  for (const dir of RETIRED_DIRS) {
    assert.ok(!existsSync(resolve(REPO_ROOT, dir)), `${dir} still exists: mcm-postgres:18 was retired by feature 120 US6 (every database runs 19)`);
  }
});

test('the Nx postgres-image target builds exactly the in-tree tags, each from its own directory', () => {
  const project = JSON.parse(read('infrastructure-as-code/project.json'));
  const command = String(project.targets?.['postgres-image']?.options?.command ?? '');
  const builds = [...command.matchAll(/docker build -t (\S+) (\S+)/g)].map(([, t, d]) => `${t} ${d.replace(/\/$/, '')}`);
  assert.deepEqual(
    builds.sort(),
    Object.entries(IMAGES).map(([t, d]) => `${t} ${d}`).sort(),
    `postgres-image must build every in-tree tag from its directory (got: ${command}). CI's in-tree scan builds ` +
      'through this target, so a tag it skips is scanned by nobody.',
  );
});

const composeFiles = () =>
  globSync('infrastructure-as-code/**/*.{yaml,yml}', { cwd: REPO_ROOT }).map((p) => p.replaceAll('\\', '/')).filter((p) => {
    const doc = parseYaml(read(p));
    return doc && typeof doc === 'object' && doc.services && typeof doc.services === 'object';
  });

test('no service under infrastructure-as-code/ runs the unmodified official postgres image', () => {
  const offenders = [];
  for (const p of composeFiles()) {
    for (const [name, svc] of Object.entries(parseYaml(read(p)).services)) {
      if (/^(docker\.io\/)?(library\/)?postgres[:@]/.test(String(svc?.image ?? ''))) offenders.push(`${p} › ${name}: ${svc.image}`);
    }
  }
  assert.deepEqual(offenders, [], `services still on the official image (they ship gosu):\n  ${offenders.join('\n  ')}`);
});

test('every mcm-postgres service names an in-tree tag and builds it from that tag\'s directory with pull_policy: build', () => {
  const users = [];
  for (const p of composeFiles()) {
    for (const [name, svc] of Object.entries(parseYaml(read(p)).services)) {
      const image = String(svc?.image ?? '');
      if (!/^mcm-postgres(:|$)/.test(image)) continue;
      users.push(`${p} › ${name}`);
      assert.ok(image in IMAGES, `${p} › ${name}: ${image} is not an in-tree tag (${Object.keys(IMAGES).join(', ')})`);
      const context = typeof svc.build === 'string' ? svc.build : svc.build?.context;
      assert.ok(context, `${p} › ${name}: ${image} without a build (compose would try to pull it from Docker Hub)`);
      assert.equal(
        relative(REPO_ROOT, resolve(REPO_ROOT, dirname(p), context)).replaceAll('\\', '/'),
        IMAGES[image],
        `${p} › ${name}: build context ${context} does not resolve to ${IMAGES[image]}, the directory ${image} is built from`,
      );
      assert.equal(svc.pull_policy, 'build', `${p} › ${name}: pull_policy must be build (Komodo runs compose pull first)`);
    }
  }
  // The count-of-zero shape: a rename of the variants would make every check above pass vacuously.
  assert.ok(users.length >= 14, `expected at least 14 services on an mcm-postgres tag, found ${users.length}:\n  ${users.join('\n  ')}`);
});

// FR-008: the vulnerability is FIXED, so its acceptance goes. Two entries suppressed CVE-2025-68121 on the
// official postgres images with no expiry. With no service on those images they would only be stale — but
// keeping one would also quietly re-accept the CVE the day someone points a service back at the official image.
test('no allowlist entry accepts CVE-2025-68121 on a postgres image', () => {
  // An allowlist of comments only parses to null, and an empty list is a legitimate state: every entry
  // discharged (2026-12-14, when the last one, Unleash's cross-spawn, went). A malformed file still throws here.
  const parsed = parseYaml(read('security/infra-images/allowlist.yaml'));
  const entries = parsed ?? [];
  assert.ok(Array.isArray(entries), 'the infra-image allowlist must be a YAML list (or empty)');
  const left = entries.filter((e) => /postgres/.test(String(e?.image)) && e?.id === 'CVE-2025-68121');
  assert.deepEqual(left.map((e) => e.image), [],
    'CVE-2025-68121 (gosu\'s Go stdlib) is still allowlisted for a postgres image; feature 119 removed gosu instead');
});

// Feature 120, US2-US5: the stacks already moved to 19, one PR per stack (contracts/stack-move.md). A moved
// stack runs ONLY the 19 tag, in its local AND its prod file, and its prod store mounts the NEW external volume.
// The 18 volume it replaces is the rollback: no file of the stack may name it, or a redeploy would hand 19 an 18
// data directory (19 refuses to start on one) or, worse, an emptied rollback. Add a stack here in its own PR.
const MOVED_STACKS = {
  'dev-usage': {
    files: ['infrastructure-as-code/docker/dev-usage/compose.yaml', 'infrastructure-as-code/docker/dev-usage/compose.prod.yaml'],
    prod: 'infrastructure-as-code/docker/dev-usage/compose.prod.yaml',
    stores: { 'dev-usage-postgres': { volume: 'dev-usage-postgres-v19-data', replaced: 'dev-usage-postgres-data' } },
    // The integration runner seeds its project volumes with the stack's own image, so it must name the same tag.
    alsoNames19: ['infrastructure-as-code/docker/dev-usage/tests/run-integration.mjs'],
  },
  // The checkpoint store's LOCAL volume is external too (the stack include: keeps its name), so the local file
  // must name the new volume as well, and CI, which creates and removes it by name on every app-e2e/dast run,
  // must handle the new name only.
  agents: {
    files: ['infrastructure-as-code/docker/agent-db/compose.yaml', 'infrastructure-as-code/docker/agents/compose.prod.yaml'],
    prod: 'infrastructure-as-code/docker/agents/compose.prod.yaml',
    local: 'infrastructure-as-code/docker/agent-db/compose.yaml',
    stores: {
      'movie-assistant-store-postgres': {
        volume: 'movie-assistant-store-postgres-v19-data',
        replaced: 'movie-assistant-store-postgres-data',
      },
    },
    volumeRefs: ['.forgejo/workflows/app-ci.yml'],
  },
  // The two observability stores move together (langfuse-postgres-shared-pin.guard keeps them on one image).
  // Their LOCAL volumes are compose-managed, not external, so only the prod file is held to `external`.
  observability: {
    files: [
      'infrastructure-as-code/docker/observability/compose.yaml',
      'infrastructure-as-code/docker/observability/compose.prod.yaml',
    ],
    prod: 'infrastructure-as-code/docker/observability/compose.prod.yaml',
    stores: {
      'unleash-postgres': {
        volume: 'observability-unleash-postgres-v19-data',
        replaced: 'observability-unleash-postgres-v18-data',
      },
      'langfuse-postgres': {
        volume: 'observability-langfuse-postgres-v19-data',
        replaced: 'observability-langfuse-postgres-v18-data',
      },
    },
  },
  // The identity provider's store, moved last (US5). Its local volume is external too (the stack include: keeps
  // its name). CI creates and removes it by name, and the two dev scripts tell a developer how to wipe or
  // re-create it, so each of them must name the new volume only.
  keycloak: {
    files: ['infrastructure-as-code/docker/keycloak/compose.yaml', 'infrastructure-as-code/docker/keycloak/compose.prod.yaml'],
    prod: 'infrastructure-as-code/docker/keycloak/compose.prod.yaml',
    local: 'infrastructure-as-code/docker/keycloak/compose.yaml',
    stores: {
      'keycloak-store-postgres': { volume: 'keycloak-store-postgres-v19-data', replaced: 'keycloak-store-postgres-data' },
    },
    volumeRefs: ['.forgejo/workflows/app-ci.yml', 'scripts/gen-dev-env.mjs', 'verify/verify-fresh-realm-seed.mjs'],
  },
};

for (const [stack, move] of Object.entries(MOVED_STACKS)) {
  test(`(120) ${stack}: every mcm-postgres service in its local and prod compose files is on mcm-postgres:19`, () => {
    const on18 = [];
    for (const p of move.files) {
      for (const [name, svc] of Object.entries(parseYaml(read(p)).services)) {
        const image = String(svc?.image ?? '');
        if (/^mcm-postgres(:|$)/.test(image) && image !== 'mcm-postgres:19') on18.push(`${p} › ${name}: ${image}`);
      }
    }
    assert.deepEqual(on18, [], `${stack} has moved to 19, yet:\n  ${on18.join('\n  ')}`);
    for (const p of move.alsoNames19 ?? []) {
      const text = read(p);
      assert.match(text, /mcm-postgres:19/, `${p} does not name mcm-postgres:19`);
      assert.doesNotMatch(text, /mcm-postgres:18/, `${p} still names mcm-postgres:18`);
    }
  });

  test(`(120) ${stack}: the prod store mounts its NEW external 19 volume, and the 18 volume (the rollback) is not referenced`, () => {
    for (const file of [move.prod, move.local].filter(Boolean)) {
      const doc = parseYaml(read(file));
      for (const [service, { volume }] of Object.entries(move.stores)) {
        const mounts = (doc.services[service]?.volumes ?? []).map(String).filter((m) => m.endsWith(':/var/lib/postgresql'));
        assert.equal(mounts.length, 1, `${file} › ${service}: expected one mount at /var/lib/postgresql, got ${mounts.length}`);
        const key = mounts[0].split(':')[0];
        const decl = doc.volumes?.[key];
        assert.equal(decl?.external, true, `${file}: volume ${key} must be external (a missing one then fails the deploy safely)`);
        assert.equal(decl?.name, volume, `${file} › ${service}: the data volume must be ${volume} (got ${decl?.name})`);
      }
    }
    for (const { volume, replaced } of Object.values(move.stores)) {
      for (const p of move.files) {
        assert.ok(!read(p).includes(replaced), `${p} still names ${replaced}, the 18 volume kept for rollback`);
      }
      // A replaced name is a prefix-free match only when followed by a non-name character, so the new
      // `…-v19-data` never counts as the old `…-data`.
      const oldName = new RegExp(`${replaced.replace(/[-]/g, '\\-')}(?![\\w-])`);
      for (const p of move.volumeRefs ?? []) {
        const text = read(p);
        assert.ok(text.includes(volume), `${p} never names ${volume}: the volume the stack now mounts is not created/removed there`);
        assert.doesNotMatch(text, oldName, `${p} still creates or removes ${replaced}, the 18 volume`);
      }
    }
  });
}
