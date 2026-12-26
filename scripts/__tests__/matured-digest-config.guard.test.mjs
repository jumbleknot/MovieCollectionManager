// Feature 121 (item #1313) — the wiring of the matured-digest mechanism, pinned.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { eligibility, readPolicyFile } from '../lib/automerge-policy.mjs';
import { readExclusions, readPins, recordPath } from '../lib/digest-pins.mjs';
import { resolvedGroupName, ruleMatches } from '../lib/renovate-package-rules.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => readFileSync(resolve(REPO_ROOT, p), 'utf8');

// ── Part 1: the recorder step (FR-006, FR-007) ───────────────────────────────────────────────────

test('renovate.yml records digests before Renovate, as the bot, and can never stop the run', () => {
  const steps = parse(read('.forgejo/workflows/renovate.yml')).jobs.renovate.steps;
  const at = steps.findIndex((s) => /digest-recorder\.mjs record/.test(s.run ?? ''));
  assert.notEqual(at, -1, 'no recorder step');
  const step = steps[at];
  assert.ok(at < steps.findIndex((s) => s.id === 'run'), 'the recorder must run BEFORE Renovate, which reads the record');
  assert.ok(at > steps.findIndex((s) => /renovate-verdict\.mjs preflight/.test(s.run ?? '')), 'the preflight proves the token is the bot\'s first');
  assert.equal(step['continue-on-error'], true, 'a recorder failure must not stop Renovate');
  assert.match(step.run, /scripts\/ci-log-step\.sh renovate-record-digests /);
  assert.equal(step.env.RENOVATE_TOKEN, '${{ secrets.RENOVATE_TOKEN }}');
  assert.deepEqual((JSON.stringify(step).match(/secrets\.\w+/g)), ['secrets.RENOVATE_TOKEN'], 'no other credential');
});

test('a dry-run dispatch records nothing', () => {
  const step = parse(read('.forgejo/workflows/renovate.yml')).jobs.renovate.steps.find((s) => /digest-recorder\.mjs record/.test(s.run ?? ''));
  assert.ok(step, 'no recorder step');
  assert.match(step.env.RECORD_DRY_RUN, /inputs\.dryRun\) && '--dry-run' \|\| ''/);
  assert.match(step.run, /digest-recorder\.mjs record \$RECORD_DRY_RUN$/);
});

// ── Part 2: Renovate serves the record (contracts/renovate-config.md) ────────────────────────────

const config = JSON.parse(read('renovate.json'));
const DATASOURCE = 'custom.digest-record';
const manager = () => {
  const found = config.customManagers.filter((m) => m.datasourceTemplate === DATASOURCE);
  assert.equal(found.length, 1, `no customManagers entry for ${DATASOURCE}`);
  return found[0];
};
const run = () => parse(read('.forgejo/workflows/renovate.yml')).jobs.renovate.steps.find((s) => s.id === 'run');
/** The value a dependency resolves to: the LAST matching rule that sets the key wins. */
const resolved = (dep, key) => config.packageRules.reduce((v, r) => (ruleMatches(r, dep) && Object.hasOwn(r, key) ? r[key] : v), undefined);
const served = { manager: 'custom.regex', datasource: DATASOURCE, depName: 'node:26-bookworm', updateType: 'patch', packageFile: 'Dockerfile' };
const RESTAMP = 'node scripts/digest-recorder.mjs restamp --write';

/** The Handlebars subset the record templates use: {{{x}}}, {{#if x}}…{{else}}…{{/if}}, {{#unless x}}…{{/unless}}. */
function render(template, ctx) {
  let out = template;
  for (let prev = null; prev !== out;) {
    prev = out;
    out = out.replace(/\{\{#(if|unless) (\w+)\}\}((?:(?!\{\{[#/](?:if|unless)\b).)*?)\{\{\/\1\}\}/s, (_, kind, key, body) => {
      const [yes, no = ''] = body.split('{{else}}');
      return Boolean(ctx[key]) === (kind === 'if') ? yes : no;
    });
  }
  return out.replace(/\{\{\{(\w+)\}\}\}/g, (_, key) => ctx[key] ?? '');
}

test('one manager extracts the stamp and the digest; it names no URL, and renovate.yml holds the whole datasource, read at a verified commit', () => {
  const m = manager();
  assert.equal(m.customType, 'regex');
  assert.equal(m.matchStrings.length, 1);
  // Item #1336: a URL here could only name the branch, so a commit the recorder never checked would be read.
  assert.equal(m.registryUrlTemplate, undefined, 'the URL lives in renovate.yml, where it can carry the verified ref');
  // Renovate merges customDatasources ONE level deep (mergeChildConfig: {...global, ...repo}), so a repository
  // `digest-record` entry replaces the workflow's whole, URL included. Measured on 45.39.0, 2026-12-26: with
  // renovate.json's `{"format":"json"}` every record lookup answered no-result and no digest pin was proposed.
  assert.ok(!Object.hasOwn(config.customDatasources ?? {}, 'digest-record'),
    'renovate.json must not define customDatasources.digest-record: it would replace renovate.yml\'s entry, URL and all');
  const recorder = parse(read('.forgejo/workflows/renovate.yml')).jobs.renovate.steps.find((s) => /digest-recorder\.mjs record/.test(s.run ?? ''));
  assert.equal(recorder.id, 'digest-record', 'the URL reads steps.digest-record.outputs.ref');
  const entry = JSON.parse(run().env.RENOVATE_CUSTOM_DATASOURCES)['digest-record'];
  assert.equal(entry.format, 'json', 'the workflow carries the whole entry, format included');
  // What Renovate does with the two halves: the repository's keys win per datasource NAME, not per field.
  const merged = { ...JSON.parse(run().env.RENOVATE_CUSTOM_DATASOURCES), ...(config.customDatasources ?? {}) };
  assert.ok(merged['digest-record']?.defaultRegistryUrlTemplate, 'after the merge Renovate would have no record URL');
  const url = entry.defaultRegistryUrlTemplate;
  assert.equal(
    url,
    "${{ github.server_url }}/api/v1/repos/${{ github.repository }}/raw/records/{{{replace ':' '/' packageName}}}.json?ref=${{ steps.digest-record.outputs.ref || 'unverified' }}",
    'the forge comes from the run, never a literal; the ref is the verified commit, or one that does not exist',
  );
});

test('item #1336: for every pin, the URL\'s path (packageName with : as /) is the file the recorder writes', () => {
  const m = manager();
  const re = new RegExp(m.matchStrings[0], 'g');
  const files = [...new Set(readPins(REPO_ROOT).map((p) => p.path))];
  let checked = 0;
  for (const path of files) {
    const text = read(path);
    for (const hit of text.matchAll(re)) {
      const packageName = render(m.packageNameTemplate, hit.groups);
      const pin = readPins(REPO_ROOT).find((p) => p.path === path && p.digest === hit.groups.currentDigest && p.tag === hit.groups.tag);
      assert.ok(pin, `${path}: ${hit[0].split('\n').pop()} is extracted but not a pin`);
      assert.equal(`records/${packageName.replaceAll(':', '/')}.json`, recordPath(pin), `${path}: ${pin.image}`);
      checked++;
    }
  }
  assert.ok(checked >= 50, `only ${checked} pins checked`);
});

test('Renovate\'s default replacement moves the stamp and the digest together, and re-extracts to them', () => {
  const m = manager();
  assert.equal(m.autoReplaceStringTemplate, undefined, 'the default replace edits both values in place and keeps the rest of the line');
  const [a, b] = ['a', 'b'].map((c) => `sha256:${c.repeat(64)}`);
  for (const line of [`FROM node:26-bookworm@${a} AS build`, `COPY --from=ghcr.io/astral-sh/uv:0.14.0@${a} /uv /uv`, `    image: "quay.io/keycloak/keycloak:26.8.3@${a}" # why`]) {
    const text = `${line.match(/^\s*/)[0]}# renovate-matured: 20261201000000\n${line}`;
    const re = new RegExp(m.matchStrings[0]);
    const hit = re.exec(text);
    assert.ok(hit, line);
    const next = text.replace(hit[0], hit[0].replace(hit.groups.currentValue, '20261220010203').replace(hit.groups.currentDigest, b));
    const again = re.exec(next);
    assert.deepEqual([again.groups.currentValue, again.groups.currentDigest], ['20261220010203', b]);
    assert.equal(next, text.replace('20261201000000', '20261220010203').replace(a, b), 'nothing else on either line changes');
  }
});

test('stamps order by time and are never a major, so every refresh lands on renovate/digest-pins', () => {
  // With a major part, Renovate (separateMajorMinor) would branch to renovate/major-digest-pins, which the
  // automerge policy does not know, and a held tag would get a branch per day.
  const re = new RegExp(manager().versioningTemplate.replace(/^regex:/, ''));
  const g = re.exec('20261219173903').groups;
  assert.deepEqual({ ...g }, { patch: '20261219173903' });
  assert.ok(Number.isSafeInteger(Number(g.patch)));
  assert.equal(re.exec('2026121917390'), null);
});

test('a record-served refresh takes the `digest pins` path under the 3-day cooling-off', () => {
  for (const updateType of ['patch', 'minor', 'major']) {
    const dep = { ...served, updateType };
    assert.equal(resolvedGroupName(config.packageRules, dep), 'digest pins');
    assert.equal(resolved(dep, 'automerge'), false);
    assert.equal(resolved(dep, 'prPriority'), 2);
  }
  assert.equal(resolved(served, 'minimumReleaseAge'), '3 days');
  assert.equal(resolved(served, 'internalChecksFilter'), 'strict');
});

test('the PR shows the digests, so the existing automerge policy judges it as the digest refresh it is', () => {
  const defs = resolved(served, 'prBodyDefinitions');
  assert.equal(defs.Update, 'digest');
  const change = defs.Change.replace('{{{currentDigestShort}}}', '1111111').replace('{{{newDigestShort}}}', 'abcdef0');
  const policy = readPolicyFile();
  const pr = (branch, row) => ({
    user: { login: policy.accounts.dependencyBot }, head: { ref: branch },
    body: `| Package | Update | Change |\n|---|---|---|\n${row}\n\nThis PR has been generated by [Renovate Bot](x).`,
  });
  const good = eligibility(pr('renovate/digest-pins', `| quay.io/keycloak/keycloak:26.8.3 | ${defs.Update} | ${change} |`), ['a/Dockerfile', 'infrastructure-as-code/docker/keycloak/compose.yaml'], policy);
  assert.equal(good.eligible, true, JSON.stringify(good));
  assert.equal(good.entry.id, 'digest-pins');
});

test('the docker managers no longer refresh a served digest, and restamp a pin whose tag they move', () => {
  for (const m of ['dockerfile', 'docker-compose']) {
    const dep = (updateType) => ({ manager: m, datasource: 'docker', depName: 'postgres', updateType, packageFile: 'x' });
    assert.equal(resolved(dep('digest'), 'enabled'), false, `${m}: two managers must not refresh one digest`);
    for (const t of ['patch', 'minor', 'major', 'pinDigest']) {
      assert.notEqual(resolved(dep(t), 'enabled'), false, `${m} ${t} stays on`);
      const tasks = resolved(dep(t), 'postUpgradeTasks');
      assert.deepEqual(tasks?.commands, [RESTAMP], `${m} ${t}`);
      assert.equal(tasks.executionMode, 'branch');
      assert.deepEqual(tasks.fileFilters, ['**/Dockerfile', '**/Dockerfile.*', '**/*.Dockerfile', '**/*compose*.yaml', '**/*compose*.yml']);
    }
  }
  assert.notEqual(resolved({ manager: 'github-actions', datasource: 'github-tags', depName: 'actions/checkout', updateType: 'digest', packageFile: 'x' }, 'enabled'), false, 'other digests keep refreshing');
});

test('renovate.yml allows exactly the two repository commands, and gives the record read the bot\'s token on the forge only', () => {
  const env = run().env;
  const allowed = JSON.parse(env.RENOVATE_ALLOWED_COMMANDS).map((p) => new RegExp(p));
  assert.equal(allowed.length, 2);
  const ok = (cmd) => allowed.some((re) => re.test(cmd));
  assert.ok(ok(RESTAMP) && ok('node scripts/refresh-pinned-sha256.mjs --write'));
  for (const cmd of [`${RESTAMP} x`, `${RESTAMP}; id`, `x ${RESTAMP}`, 'node scripts/digest-recorder.mjs record', 'node scripts/digest-recorderXmjs restamp --write']) assert.ok(!ok(cmd), cmd);
  // Renovate gives the platform token to requests of its own host type only; the custom datasource is another.
  assert.deepEqual(JSON.parse(env.RENOVATE_HOST_RULES), [
    { hostType: 'custom', matchHost: '${{ github.server_url }}/api/v1/repos/jumbleknot/mcm/raw/', token: '${{ secrets.RENOVATE_TOKEN }}' },
  ]);
});

test('(FR-009) served pins must not be timestamp-optional; the item #412 rule stays for what the record does not serve', () => {
  assert.notEqual(resolved(served, 'minimumReleaseAgeBehaviour'), 'timestamp-optional');
  for (const image of ['ghcr.io/astral-sh/uv', 'quay.io/keycloak/keycloak', 'node']) {
    const digest = { manager: 'docker-compose', datasource: 'docker', depName: image, updateType: 'digest', packageFile: 'x' };
    assert.notEqual(resolved(digest, 'minimumReleaseAgeBehaviour'), 'timestamp-optional', `${image}: served pins must not be timestamp-optional`);
    assert.equal(resolved({ ...digest, updateType: 'pinDigest' }, 'minimumReleaseAgeBehaviour'), 'timestamp-optional', `${image}: a first pin adopts nothing new, so it never waits`);
    assert.equal(resolved({ ...digest, manager: 'github-actions' }, 'minimumReleaseAgeBehaviour'), 'timestamp-optional', `${image}: outside the inventory`);
  }
});

test('every pin that is not excluded is extracted by the manager, in a file the manager reads', () => {
  const m = manager();
  const excluded = readExclusions(REPO_ROOT);
  const pins = readPins(REPO_ROOT).filter((p) => !excluded.has(p.image));
  const patterns = m.managerFilePatterns.map((p) => new RegExp(p.slice(1, -1)));
  for (const path of new Set(pins.map((p) => p.path))) {
    assert.ok(patterns.some((re) => re.test(path)), `${path} is not in managerFilePatterns`);
    const hits = [...read(path).matchAll(new RegExp(m.matchStrings[0], 'g'))].map((h) => [h.groups.currentValue, h.groups.currentDigest]);
    assert.deepEqual(hits, pins.filter((p) => p.path === path).map((p) => [p.stamp, p.digest]), path);
  }
});
