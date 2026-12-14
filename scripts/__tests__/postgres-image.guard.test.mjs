// Feature 119 (item #1262): every PostgreSQL database runs mcm-postgres:18, our variant of the official image
// without the gosu binary. Contract: specs/119-postgres-su-exec/contracts/postgres-image.md.
//
// WHY THE VARIANT EXISTS. The official image drops from root to the database user through gosu, and every gosu
// release up to 1.20 (2026-10-25) is built with Go 1.24.6, which carries CVE-2025-68121 (Critical, fixable) and
// 25 fixable Highs. No upstream image fixes it (measured 2026-12-13, research R1). The variant deletes gosu and
// puts Alpine's su-exec in its place, so the official entrypoint runs unchanged.
//
// WHY THE REPLACEMENT IS NOT AT THE OLD PATH (research R3). Trivy drops a lower layer's result for a path only
// when a later layer DELETES the path. A symlink, a hardlink or even a shell wrapper written back to
// /usr/local/bin/gosu in the same layer replaces the whiteout with a new entry, and Trivy keeps reporting the
// deleted Go binary: measured, all three still showed the Critical. So gosu is deleted, and the replacement
// lives at /usr/local/sbin/gosu, which comes earlier on PATH. A tidy-up that "puts it back where it was"
// re-blocks the scan gate; this guard fails first.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, globSync } from 'node:fs';
import { resolve, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const IMAGE_DIR = 'infrastructure-as-code/docker/postgres';
const DOCKERFILE = `${IMAGE_DIR}/Dockerfile`;
const VARIANT = 'mcm-postgres:18';

const read = (rel) => readFileSync(resolve(REPO_ROOT, rel), 'utf8');
// Instructions, with line continuations joined and comments dropped, so a rule cannot hide in a comment.
const instructions = () =>
  read(DOCKERFILE)
    .replace(/\\\r?\n/g, ' ')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));

test('the variant has exactly one FROM: the official image on the 18 line, pinned by digest', () => {
  const froms = instructions().filter((l) => /^FROM\s/i.test(l));
  assert.equal(froms.length, 1, `${DOCKERFILE}: expected one FROM, found ${froms.length}`);
  assert.match(
    froms[0],
    /^FROM\s+postgres:18(\.\d+)?-alpine\d+\.\d+@sha256:[0-9a-f]{64}$/i,
    `${DOCKERFILE}: the base must be postgres:18.x-alpine<y> pinned by digest (got "${froms[0]}"). A 19 is a data ` +
      'migration of five production stores: a new spec, not a diff.',
  );
});

test('gosu is DELETED from /usr/local/bin and nothing is written back to that path', () => {
  const run = instructions().filter((l) => /^RUN\s/i.test(l)).join(' ');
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

test('the replacement is su-exec at /usr/local/sbin/gosu, and the build proves it resolves and drops to uid 70', () => {
  const run = instructions().filter((l) => /^RUN\s/i.test(l)).join(' ');
  assert.match(run, /\bln\s+-s\s+\/sbin\/su-exec\s+\/usr\/local\/sbin\/gosu\b/, `${DOCKERFILE}: no /usr/local/sbin/gosu -> /sbin/su-exec link`);
  assert.match(run, /command -v gosu\)?"?\s*=\s*\/usr\/local\/sbin\/gosu/, `${DOCKERFILE}: the build does not assert which gosu PATH resolves`);
  assert.match(run, /gosu postgres id -u\)?"?\s*=\s*70\b/, `${DOCKERFILE}: the build does not assert the drop to uid 70`);
});

test('su-exec comes from the dl-cdn mirror via --repositories-file, and the image keeps its own repositories file', () => {
  const run = instructions().filter((l) => /^RUN\s/i.test(l)).join(' ');
  assert.match(run, /apk add[^;&|]*--repositories-file[^;&|]*\bsu-exec\b/, `${DOCKERFILE}: su-exec is not installed with --repositories-file`);
  assert.match(run, /https:\/\/dl-cdn\.alpinelinux\.org\/alpine\//, `${DOCKERFILE}: the mirror must be dl-cdn (the dev container's egress allows only it)`);
  assert.doesNotMatch(run, /\/etc\/apk\/repositories/, `${DOCKERFILE}: /etc/apk/repositories must not be modified`);
});

test('the variant inherits the base: no USER, ENTRYPOINT, CMD, PGDATA or VOLUME override', () => {
  for (const l of instructions()) {
    assert.doesNotMatch(l, /^(USER|ENTRYPOINT|CMD|VOLUME)\s/i, `${DOCKERFILE}: "${l}" overrides what existing volumes rely on`);
    assert.doesNotMatch(l, /^ENV\s+.*\bPGDATA\b/i, `${DOCKERFILE}: "${l}" moves PGDATA away from the existing volumes`);
  }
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

test(`every ${VARIANT} service builds from ${IMAGE_DIR} with pull_policy: build`, () => {
  const users = [];
  for (const p of composeFiles()) {
    for (const [name, svc] of Object.entries(parseYaml(read(p)).services)) {
      if (svc?.image !== VARIANT) continue;
      users.push(`${p} › ${name}`);
      const context = typeof svc.build === 'string' ? svc.build : svc.build?.context;
      assert.ok(context, `${p} › ${name}: ${VARIANT} without a build (compose would try to pull it from Docker Hub)`);
      assert.equal(
        relative(REPO_ROOT, resolve(REPO_ROOT, dirname(p), context)).replaceAll('\\', '/'),
        IMAGE_DIR,
        `${p} › ${name}: build context ${context} does not resolve to ${IMAGE_DIR}`,
      );
      assert.equal(svc.pull_policy, 'build', `${p} › ${name}: pull_policy must be build (Komodo runs compose pull first)`);
    }
  }
  // The count-of-zero shape: a rename of the variant would make every check above pass vacuously.
  assert.ok(users.length >= 14, `expected at least 14 services on ${VARIANT}, found ${users.length}:\n  ${users.join('\n  ')}`);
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
