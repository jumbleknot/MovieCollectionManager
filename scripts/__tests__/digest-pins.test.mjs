// Feature 121 (item #1313) — the pin inventory every matured-digest tool reads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findPins, listPinFiles, normaliseImage, readPins, recordPath } from '../lib/digest-pins.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const A = `sha256:${'a'.repeat(64)}`;
const B = `sha256:${'b'.repeat(64)}`;

test('normaliseImage makes Docker Hub explicit', () => {
  assert.deepEqual(normaliseImage('node'), { registry: 'docker.io', repository: 'library/node' });
  assert.deepEqual(normaliseImage('rustfs/rustfs'), { registry: 'docker.io', repository: 'rustfs/rustfs' });
  assert.deepEqual(normaliseImage('ghcr.io/astral-sh/uv'), { registry: 'ghcr.io', repository: 'astral-sh/uv' });
  assert.deepEqual(normaliseImage('localhost:5000/x'), { registry: 'localhost:5000', repository: 'x' });
});

test('findPins reads FROM and COPY --from= in a Dockerfile, with line, image and record path', () => {
  const text = [
    '# renovate-matured: 20261219173903',
    `FROM node:26-bookworm@${A} AS build`,
    `COPY --from=ghcr.io/astral-sh/uv:0.14.0@${B} /uv /usr/local/bin/uv`,
    'COPY --from=build /x /x',
    `# FROM alpine:3@${A}`,
    `FROM --platform=linux/amd64 alpine:3.25@${B}`,
  ].join('\n');
  const pins = findPins(text, 'x/Dockerfile');
  assert.equal(pins.length, 3, 'a stage reference and a commented-out FROM are not pins');
  assert.deepEqual(pins[0], {
    path: 'x/Dockerfile', line: 2, registry: 'docker.io', repository: 'library/node', tag: '26-bookworm',
    image: 'docker.io/library/node:26-bookworm', digest: A, stamp: '20261219173903',
  });
  assert.equal(recordPath(pins[0]), 'records/docker.io/library/node/26-bookworm.json');
  assert.equal(pins[1].image, 'ghcr.io/astral-sh/uv:0.14.0');
  assert.equal(pins[1].line, 3);
  assert.equal(pins[1].stamp, null);
  assert.equal(pins[2].image, 'docker.io/library/alpine:3.25');
});

test('findPins reads image: in a compose file, quoted or not, with an indented stamp and CRLF', () => {
  const text = ['services:', '  a:', '    # renovate-matured: 20261219173903', `    image: postgres:18.7@${A}`, '  b:', `    image: "redis:8@${B}" # why`, '  c:', '    image: redis:8'].join('\r\n');
  const pins = findPins(text, 'compose.yaml');
  assert.deepEqual(pins.map((p) => [p.image, p.line, p.stamp]), [
    ['docker.io/library/postgres:18.7', 4, '20261219173903'],
    ['docker.io/library/redis:8', 6, null],
  ]);
});

test('a stamp that is not directly above, or not 14 digits, is no stamp', () => {
  const pin = `FROM node:26@${A}`;
  assert.equal(findPins(`# renovate-matured: 20261219173903\n\n${pin}`, 'Dockerfile')[0].stamp, null);
  assert.equal(findPins(`# renovate-matured: 2026121917390\n${pin}`, 'Dockerfile')[0].stamp, null);
  assert.equal(findPins(`# renovate-matured: 20261219173903 x\n${pin}`, 'Dockerfile')[0].stamp, null);
});

test('listPinFiles finds every Dockerfile and compose spelling, and skips fixtures, docs and vendored trees', () => {
  const root = mkdtempSync(join(tmpdir(), 'digest-pins-'));
  try {
    const files = ['a/Dockerfile', '.devcontainer/toolchain.Dockerfile', 'infrastructure-as-code/docker/x/compose.prod.yaml',
      'infrastructure-as-code/docker/dev-ollama.compose.yaml', 'compose.yaml', 'scripts/__tests__/Dockerfile',
      'node_modules/p/Dockerfile', 'docs/proposals/old.compose.yaml', 'scripts/ci-install-compose.sh'];
    for (const f of files) {
      mkdirSync(dirname(join(root, f)), { recursive: true });
      writeFileSync(join(root, f), '');
    }
    assert.deepEqual(listPinFiles(root), ['.devcontainer/toolchain.Dockerfile', 'a/Dockerfile', 'compose.yaml',
      'infrastructure-as-code/docker/dev-ollama.compose.yaml', 'infrastructure-as-code/docker/x/compose.prod.yaml']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the real tree has at least 40 pins, and the one compose file named *.compose.yaml is among them', () => {
  const pins = readPins(REPO_ROOT);
  assert.ok(pins.length >= 40, `found ${pins.length}`);
  assert.ok(pins.some((p) => p.path.endsWith('dev-ollama.compose.yaml')), 'compose*.yaml alone misses dev-ollama.compose.yaml');
  assert.ok(pins.some((p) => p.path === '.devcontainer/toolchain.Dockerfile'));
});
