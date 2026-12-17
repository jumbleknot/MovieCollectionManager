// Guard (feature 119, item #1262): an image BUILT IN THE TREE is scanned by the job that builds it, and the
// required `infra-image-scan` context cannot pass while that scan failed, was cancelled, or never ran.
//
// The scanner partition (feature 069's invariant: every image is scanned by EXACTLY ONE scanner):
//   third-party `image:` refs  → the pull sweep, `infra-image-scan` (ubuntu-latest, no Docker daemon)
//   cd-deploy's six images     → cd-deploy (BUILT_IMAGE_NAMES)
//   mcm-postgres               → `in-tree-image-scan` (kvm, which has Docker)  (IN_TREE_IMAGE_NAMES)
// The sweep cannot scan mcm-postgres: it only pulls, and the image exists only where it is built. So if the
// in-tree job disappears, or the required job stops depending on it, the variant is scanned by nobody and
// the context still says success. These assertions are what stop that.
// Contract: specs/119-postgres-su-exec/contracts/in-tree-image-scan.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { IN_TREE_IMAGE_NAMES } from '../infra-image-scan.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const WF = '.forgejo/workflows/infra-image-scan.yml';
const doc = parseYaml(readFileSync(resolve(ROOT, WF), 'utf8'));
const jobs = doc?.jobs ?? {};
const runs = (job) => (job?.steps ?? []).map((s) => String(s?.run ?? '')).join('\n');
const asList = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);

test('the in-tree-image-scan job exists on the Docker-capable host runner and follows the change filter', () => {
  const j = jobs['in-tree-image-scan'];
  assert.ok(j, `${WF}: no in-tree-image-scan job — mcm-postgres would be scanned by nobody`);
  assert.equal(String(j['runs-on']), 'kvm', 'the in-tree scan must run where Docker is (kvm); ubuntu-latest has no daemon');
  assert.deepEqual(asList(j.needs), ['changes'], 'in-tree-image-scan must need exactly [changes]');
  assert.match(String(j.if ?? ''), /needs\.changes\.outputs\.infra == 'true'/, 'the job must run when infra paths changed');
  assert.match(String(j.if ?? ''), /github\.event_name != 'pull_request'/, 'the job must run on every push/schedule/dispatch, like the sweep');
  assert.match(String(j.env?.DOCKER_HOST ?? ''), /^unix:\/\/\/run\/user\/1001\/docker\.sock$/, 'the job must reach the ci user\'s rootless daemon');
});

// Feature 120: one tag per PostgreSQL major while the databases move 18 → 19 one stack at a time
// (specs/120-postgres-19-upgrade/contracts/postgres-images.md). UPDATED AT THE CAUSE: this test used to name
// mcm-postgres:18 alone; every tag the Nx target builds must now be scanned and gated. The scanner takes ONE
// --image and REWRITES findings.json on each run, so each scan must be gated before the next one overwrites it.
// UPDATED AT THE CAUSE AGAIN — feature 120 US6 retired mcm-postgres:18 (every database runs 19), so the job scans
// and removes 19 alone, and a scan or removal of any tag outside this list is a leftover that fails.
const IN_TREE_TAGS = ['mcm-postgres:19'];

test('it builds every in-tree image through Nx, scans and gates each tag in turn, and removes them all', () => {
  const r = runs(jobs['in-tree-image-scan']);
  assert.deepEqual([...IN_TREE_IMAGE_NAMES], ['mcm-postgres'], 'a new in-tree image needs its own build and scan here');
  assert.match(r, /pnpm nx postgres-image infrastructure-as-code/, 'build through the Nx target (constitution: Nx is the task runner)');
  assert.match(r, /node scripts\/check-infra-image-findings\.mjs --selftest/, 'prove the gate before trusting it');
  const steps = jobs['in-tree-image-scan'].steps;
  const gate = /node scripts\/check-infra-image-findings\.mjs(?!\s+--)/;
  const scanAt = IN_TREE_TAGS.map((tag) => {
    const i = steps.findIndex((s) => String(s?.run ?? '').includes(`node scripts/infra-image-scan.mjs --image ${tag}`));
    assert.ok(i >= 0, `${tag} is built but never scanned with the shared scanner (same Trivy pin, severity map, allowlist)`);
    return i;
  });
  scanAt.forEach((i, n) => {
    const later = scanAt.filter((j) => j > i);
    const until = later.length ? Math.min(...later) : steps.length;
    const gated = steps.slice(i + 1, until).some((s) => gate.test(String(s?.run ?? '')));
    assert.ok(gated, `${IN_TREE_TAGS[n]}: no gate between its scan and the next scan — the next run rewrites findings.json, so this tag would never be judged`);
  });
  const named = steps.flatMap((s) => [...String(s?.run ?? '').matchAll(/mcm-postgres:\d+/g)].map((m) => m[0]));
  assert.deepEqual([...new Set(named)].filter((t) => !IN_TREE_TAGS.includes(t)), [],
    'the job still builds, scans, gates or removes a retired in-tree tag (feature 120 US6 retired mcm-postgres:18)');
  for (const tag of IN_TREE_TAGS) {
    const removes = new RegExp(`docker (image )?rm[i]? [^\\n]*${tag}(\\s|$)`);
    const rm = steps.findIndex((s) => removes.test(String(s?.run ?? '')));
    assert.ok(rm >= 0, `${tag} is not removed: the shared daemon would accumulate copies`);
    assert.match(String(steps[rm].if ?? ''), /always\(\)/, `${tag}: the image removal must run even when a scan failed`);
  }
});

test('the required infra-image-scan job depends on the in-tree scan and fails closed on anything but success', () => {
  const j = jobs['infra-image-scan'];
  assert.ok(j, 'the required infra-image-scan job is gone — branch protection requires its context');
  assert.deepEqual(asList(j.needs).sort(), ['changes', 'in-tree-image-scan'], 'the required job must need [changes, in-tree-image-scan]');
  assert.match(String(j.if ?? ''), /always\(\)/, 'the required job must run (and post its context) even when a needed job failed or was skipped');
  const first = j.steps?.[0];
  const body = `${String(first?.run ?? '')}\n${JSON.stringify(first?.env ?? {})}`;
  assert.match(body, /needs\.in-tree-image-scan\.result/, 'the first step must read the in-tree job\'s result');
  assert.match(body, /needs\.changes\.result/, 'the first step must fail closed when the change filter itself failed — always() would otherwise post success on a PR whose filter crashed');
  assert.match(String(first?.run ?? ''), /success/, 'only success passes outright');
  assert.match(String(first?.run ?? ''), /skipped/, 'skipped is acceptable only while RUN_SCAN is false');
  assert.match(String(first?.run ?? ''), /RUN_SCAN/, 'the skipped case must be tied to RUN_SCAN');
  assert.match(String(first?.run ?? ''), /exit 1/, 'any other result must fail the required context');
});
