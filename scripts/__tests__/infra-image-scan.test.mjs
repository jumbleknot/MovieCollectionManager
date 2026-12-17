// Unit tests for the pure logic of scripts/infra-image-scan.mjs (feature 035).
// Runs on any host (no Trivy needed) via `node --test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { enumerateImages, normalizeTrivy, buildProposedAllowlist, BUILT_IMAGE_NAMES, IN_TREE_IMAGE_NAMES } from '../infra-image-scan.mjs';
import { parse as parseYaml } from 'yaml';
import { readFileSync, globSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const SEV = { CRITICAL: 'Critical', HIGH: 'High', MEDIUM: 'Medium', LOW: 'Low', UNKNOWN: 'Low' };

test('enumerateImages excludes jumbleknot/* and built-image local tags', () => {
  const files = [{
    path: 'infrastructure-as-code/docker/bff/compose.prod.yaml',
    content: [
      '    image: "${REGISTRY_HOST}/jumbleknot/mcm-bff@${MCM_BFF_DIGEST}"',
      '    image: mcm-bff:latest',
      '    image: redis:8.6.2-alpine3.23',
    ].join('\n'),
  }];
  const refs = enumerateImages(files).map((i) => i.ref);
  assert.deepEqual(refs, ['redis:8.6.2-alpine3.23']);
});

test('enumerateImages excludes ${..}-interpolated refs', () => {
  const files = [{ path: 'a.yaml', content: '    image: ${REGISTRY_HOST}/jumbleknot/mc-service@${MC_SERVICE_DIGEST}\n    image: postgres:18.3-alpine3.23' }];
  const refs = enumerateImages(files).map((i) => i.ref);
  assert.deepEqual(refs, ['postgres:18.3-alpine3.23']);
});

test('enumerateImages dedups across files and records all locations', () => {
  const files = [
    { path: 'keycloak/compose.yaml', content: '    image: postgres:18.3-alpine3.23' },
    { path: 'agents/compose.prod.yaml', content: 'x\n    image: postgres:18.3-alpine3.23' },
  ];
  const imgs = enumerateImages(files);
  assert.equal(imgs.length, 1);
  assert.equal(imgs[0].ref, 'postgres:18.3-alpine3.23');
  assert.deepEqual(imgs[0].locations, [
    { path: 'keycloak/compose.yaml', line: 1 },
    { path: 'agents/compose.prod.yaml', line: 2 },
  ]);
});

test('enumerateImages flags floating (:latest / non-versioned) tags', () => {
  const files = [{ path: 'a.yaml', content: '    image: grafana/otel-lgtm:latest\n    image: quay.io/keycloak/keycloak:26.5.5' }];
  const imgs = enumerateImages(files);
  const otel = imgs.find((i) => i.ref.startsWith('grafana'));
  const kc = imgs.find((i) => i.ref.startsWith('quay'));
  assert.equal(otel.floatingTag, true);
  assert.equal(kc.floatingTag, false);
});

test('enumerateImages handles quotes and registry-prefixed refs', () => {
  const files = [{ path: 'a.yaml', content: "    image: 'quay.io/keycloak/keycloak:26.5.5'\n    image: \"mongodb/mongodb-community-server:8.0.8-ubi9\"" }];
  const refs = enumerateImages(files).map((i) => i.ref);
  assert.deepEqual(refs, ['mongodb/mongodb-community-server:8.0.8-ubi9', 'quay.io/keycloak/keycloak:26.5.5']);
});

// ---------------------------------------------------------------------------------------------
// The partition must be COMPLETE, not merely disjoint — feature 069 (item #420), and that feature's
// scanner-scope contract.
//
// The rule is "every image is scanned by WHOEVER BUILDS IT, and everything else is scanned here" —
// and the invariant is that each image is covered by EXACTLY ONE scanner. Disjointness ("nothing in
// both") was already asserted below. COMPLETENESS ("nothing in neither") was not, and the exclusion
// rule quietly violated it.
//
// The rule used to read `if (ref.includes('jumbleknot/')) continue;` with the comment "our built
// images (cd-deploy owns them)". The comment states the right property; the prefix test implements a
// different one — "anything named like ours" rather than "anything already scanned elsewhere". Those
// coincided only while every jumbleknot/* image happened to be a cd-deploy image, and feature 069
// broke that coincidence by adding an image built by a DIFFERENT workflow.
//
// The fixture is a HYPOTHETICAL image on purpose. It was feature 069's own object-store image while
// that was the live example — and then that image joined the exclusion set (it was scanned by its own
// builder), and these tests failed for a reason that had nothing to do with the property being tested. A fixture naming a
// real image stops testing the property the moment that image's classification changes; a
// hypothetical keeps asserting "a jumbleknot/ image nobody else scans must be enumerated here"
// forever, which is the actual invariant.
test('(069) a jumbleknot/ image NOT built by cd-deploy IS enumerated — completeness', () => {
  const files = [{
    path: 'observability/compose.yaml',
    content: '    image: jumbleknot/future-widget:1.2.3@sha256:'
      + '0000000000000000000000000000000000000000000000000000000000000000',
  }];
  const refs = enumerateImages(files).map((i) => i.ref);
  assert.equal(
    refs.length, 1,
    'a jumbleknot/-namespaced image that cd-deploy does NOT build was excluded from this scan.\n'
      + '  cd-deploy does not scan it either — so it would be published examined by NEITHER scanner,\n'
      + '  silently. Exclude by membership of BUILT_IMAGE_NAMES, not by the "jumbleknot/" prefix.',
  );
  assert.match(refs[0], /^jumbleknot\/future-widget:/);
});

// Feature 080 (item #560). The exclusion list is EXACTLY the images cd-deploy builds and scans
// (FR-009) — nothing else builds an image any more. Feature 069 added its from-source object store
// to this list because a separate workflow built and scanned it; feature 080 deleted that workflow
// and pulls RustFS upstream instead, so leaving the name here would exclude an image NOTHING scans.
test('(080) BUILT_IMAGE_NAMES is exactly the six images cd-deploy builds', () => {
  assert.deepEqual(
    [...BUILT_IMAGE_NAMES].sort(),
    ['agent-gateway', 'mc-service', 'mcm-bff', 'movie-mcp', 'spreadsheet-mcp', 'web-api-mcp'],
    'an image is excluded from this keyless sweep that cd-deploy does not build — it would be scanned by nobody',
  );
});

// Feature 119 (item #1262). mcm-postgres:<major> is built by compose from its in-tree directory (since feature 120
// US6: mcm-postgres:19 from infrastructure-as-code/docker/postgres-19)
// and scanned by the in-tree-image-scan job, which builds it first. This keyless sweep only PULLS, and a
// local tag cannot be pulled: enumerating it would either fail the sweep or, worse, scan whatever an
// unrelated registry serves under that name. So it is excluded by membership, beside BUILT_IMAGE_NAMES,
// and the one-scanner-per-image invariant holds: cd-deploy's six, the in-tree job's one, this sweep the rest.
test('(119) IN_TREE_IMAGE_NAMES is exactly mcm-postgres, and disjoint from BUILT_IMAGE_NAMES', () => {
  assert.deepEqual([...IN_TREE_IMAGE_NAMES], ['mcm-postgres'],
    'an image is excluded from this sweep that the in-tree-image-scan job does not build — it would be scanned by nobody');
  for (const n of IN_TREE_IMAGE_NAMES) {
    assert.ok(!BUILT_IMAGE_NAMES.includes(n), `${n} is in both exclusion lists — two scanners would claim it`);
  }
});

test('(119) the in-tree mcm-postgres:19 is NOT enumerated, but another bare local name still is', () => {
  const files = [{
    path: 'keycloak/compose.yaml',
    content: '    image: mcm-postgres:19\n    image: other-local:1',
  }];
  const refs = enumerateImages(files, {}).map((i) => i.ref);
  assert.deepEqual(refs, ['other-local:1'],
    'mcm-postgres:19 must be left to the in-tree-image-scan job (it cannot be pulled), and the exclusion '
      + 'must be by exact name, not "any bare local tag" — that would hide an image nobody scans.');
});

test('(119) the real compose tree enumerates no postgres image at all', () => {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const files = globSync('infrastructure-as-code/**/*.{yaml,yml}', { cwd: repoRoot }).map((p) => ({
    path: p, content: readFileSync(resolve(repoRoot, p), 'utf8'),
  }));
  const pg = enumerateImages(files, {}).filter((i) => /(^|\/)(mcm-)?postgres:/.test(i.ref));
  assert.deepEqual(pg.map((i) => i.ref), [],
    'a postgres image is enumerated by the pull sweep: either the official image came back into a compose '
      + 'file (it ships gosu, CVE-2025-68121) or the in-tree variant leaked into the pull scan');
});

test('(080) the sweep enumerates rustfs/rustfs from the real compose tree, digest-pinned', () => {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const files = globSync('infrastructure-as-code/**/*.{yaml,yml}', { cwd: repoRoot }).map((p) => ({
    path: p, content: readFileSync(resolve(repoRoot, p), 'utf8'),
  }));
  const rustfs = enumerateImages(files, {}).filter((i) => i.ref.startsWith('rustfs/rustfs:'));
  assert.equal(rustfs.length, 1, `expected ONE rustfs/rustfs ref (one digest everywhere), got ${JSON.stringify(rustfs.map((i) => i.ref))}`);
  assert.match(rustfs[0].ref, /@sha256:[0-9a-f]{64}$/);
  assert.equal(rustfs[0].floatingTag, false);
  assert.ok(rustfs[0].locations.length >= 6, `rustfs/rustfs found in only ${rustfs[0].locations.length} location(s)`);
});

// The registry host is INTERPOLATED in compose and must still be scanned — feature 069.
//
// Discovered while repointing the compose refs, and it nearly cost this feature its whole point.
// `check-topology-scrub.mjs` forbids the real forge host in committed files, so our own images must be
// referenced as `${REGISTRY_HOST}/jumbleknot/…`. But enumerateImages skips ANY ref containing `${` as
// "not concretely pullable" — so the image this feature exists to build would have been published and
// scanned by nothing, exactly the hole the completeness fix above was written to close.
//
// Both constraints are right. The resolution is that the host is only unknowable WITHOUT the variable:
// where REGISTRY_HOST is set (CI, where the scan actually pulls), the ref IS concretely pullable and
// must be enumerated. Where it is unset, the ref is skipped — and that skip must be LOUD, because a
// silently-reduced scan reporting success is this repository's most-repeated failure shape.
test('(069) ${REGISTRY_HOST} is resolved when set, so our own images are scanned', () => {
  const files = [{
    path: 'observability/compose.yaml',
    content: '    image: ${REGISTRY_HOST}/jumbleknot/future-widget:1.2.3@sha256:'
      + '0000000000000000000000000000000000000000000000000000000000000000',
  }];
  const imgs = enumerateImages(files, { REGISTRY_HOST: 'registry.example.test' });
  assert.equal(
    imgs.length, 1,
    'the interpolated registry host was not resolved, so our own image is invisible to this scan.\n'
      + '  compose cannot hold the literal host (topology-scrub), so if the scanner cannot resolve it,\n'
      + '  nothing scans the image at all.',
  );
  assert.equal(imgs[0].ref, 'registry.example.test/jumbleknot/future-widget:1.2.3@sha256:'
    + '0000000000000000000000000000000000000000000000000000000000000000');
  assert.equal(imgs[0].floatingTag, false, 'a version+digest ref must not be classified as floating');
});

test('(069) an UNRESOLVED registry host is reported, never silently skipped', () => {
  const files = [{
    path: 'observability/compose.yaml',
    content: '    image: ${REGISTRY_HOST}/jumbleknot/future-widget:1.2.3@sha256:'
      + '0000000000000000000000000000000000000000000000000000000000000000',
  }];
  // No REGISTRY_HOST: the ref genuinely cannot be pulled, so it is not enumerated — but the caller
  // must be told, so a local run cannot be mistaken for full coverage.
  const imgs = enumerateImages(files, {});
  assert.deepEqual(imgs, [], 'without the variable the ref is not pullable and must not be enumerated');
  assert.deepEqual(
    enumerateImages.unresolved, ['observability/compose.yaml:1'],
    'an image skipped for a MISSING variable must be reported. A scan that quietly covers less than\n'
      + '  the tree, and still says "passed", is the failure this repository keeps paying for.',
  );
});

test('(069) a cd-deploy image is NOT reported unresolved — the false-alarm control', () => {
  // cd-deploy's refs interpolate the host too, but would be excluded regardless: a second `${…}`
  // remains and the name is in BUILT_IMAGE_NAMES. Reporting them as "unscanned" would be a false
  // alarm, and a warning that cries wolf is one nobody reads — the same outcome as no warning at all,
  // reached differently. Only refs where the HOST is the single obstacle may be reported.
  const files = [{
    path: 'bff/compose.prod.yaml',
    content: '    image: "${REGISTRY_HOST:?set in bff/.env.prod}/jumbleknot/mcm-bff@${MCM_BFF_DIGEST}"',
  }];
  assert.deepEqual(enumerateImages(files, {}), []);
  assert.deepEqual(
    enumerateImages.unresolved, [],
    'a cd-deploy image was reported as unresolved. It is excluded for two other reasons anyway, so\n'
      + '  flagging it trains the reader to ignore this warning.',
  );
});

test('(069) the guarded ${VAR:?…} form resolves — a compose guard contains SPACES', () => {
  // The image-line parser captured `[^"'#\s]+`, which stopped at the first space and truncated
  // `${REGISTRY_HOST:?set in stacks/observability.env}` to `${REGISTRY_HOST:?set`. Harmless while
  // every interpolated ref was skipped outright; it silently defeated resolution the moment feature
  // 069 needed to resolve one, and presented as "the substitution does nothing" rather than a parse
  // error. Every REGISTRY_HOST reference in this repository carries such a guard.
  const files = [{
    path: 'observability/compose.yaml',
    content: '    image: ${REGISTRY_HOST:?set in stacks/observability.env}/jumbleknot/future-widget:1.2.3@sha256:'
      + '0000000000000000000000000000000000000000000000000000000000000000',
  }];
  const imgs = enumerateImages(files, { REGISTRY_HOST: 'registry.example.test' });
  assert.equal(imgs.length, 1, 'the guarded ${VAR:?…} form was not resolved — check the image-line parser');
  assert.match(imgs[0].ref, /^registry\.example\.test\/jumbleknot\/future-widget:1\.2\.3@sha256:/);
});

test('(069) a cd-deploy image with an interpolated DIGEST stays excluded — the control', () => {
  // Substituting the host must not drag cd-deploy's images in: the remaining ${…DIGEST} keeps them
  // out, and so does BUILT_IMAGE_NAMES. Two independent reasons, deliberately.
  const files = [{
    path: 'bff/compose.prod.yaml',
    content: '    image: ${REGISTRY_HOST}/jumbleknot/mcm-bff@${MCM_BFF_DIGEST}',
  }];
  assert.deepEqual(enumerateImages(files, { REGISTRY_HOST: 'registry.example.test' }), []);
});

test('(069) a genuine cd-deploy built image is still excluded — the control', () => {
  // Green before and after the rule change, deliberately. It catches over-correction into scanning
  // everything, which would satisfy completeness while breaking the disjointness test below.
  const files = [{
    path: 'bff/compose.yaml',
    content: '    image: jumbleknot/mc-service:latest\n    image: jumbleknot/mcm-bff:latest',
  }];
  assert.deepEqual(
    enumerateImages(files), [],
    'a cd-deploy built image leaked into this scan — it would then be scanned twice, by two gates with '
      + 'two different allowlists.',
  );
});

test('enumerated set is disjoint from the six cd-deploy built images (SC-002 / T018)', () => {
  const built = ['mcm-bff', 'mc-service', 'agent-gateway', 'movie-mcp', 'web-api-mcp', 'spreadsheet-mcp'];
  const files = [{ path: 'a.yaml', content: built.map((n) => `    image: ${n}:latest`).join('\n') + '\n    image: redis:7-alpine' }];
  const refs = enumerateImages(files).map((i) => i.ref);
  for (const b of built) assert.ok(!refs.some((r) => r.startsWith(b + ':')), `${b} must be excluded`);
  assert.deepEqual(refs, ['redis:7-alpine']);
});

test('normalizeTrivy blocks ONLY fixable Critical (matches cd-deploy); fixable High + unfixable + Medium are non-blocking', () => {
  const json = {
    Results: [{
      Vulnerabilities: [
        { VulnerabilityID: 'CVE-0', PkgName: 'z', InstalledVersion: '0.9', FixedVersion: '1.0', Severity: 'CRITICAL' },    // fixable Critical → blocking
        { VulnerabilityID: 'CVE-1', PkgName: 'a', InstalledVersion: '1.0', FixedVersion: '1.1', Severity: 'HIGH' },        // fixable High → NON-blocking (report-only)
        { VulnerabilityID: 'CVE-2', PkgName: 'b', InstalledVersion: '2.0', Severity: 'CRITICAL' },                          // unfixable Critical → non-blocking
        { VulnerabilityID: 'CVE-3', PkgName: 'c', InstalledVersion: '3.0', FixedVersion: '3.1', Severity: 'MEDIUM' },       // fixable Medium → non-blocking
      ],
    }],
  };
  const out = normalizeTrivy(json, 'redis:7-alpine', [{ path: 'a.yaml', line: 1 }], SEV);
  assert.equal(out.length, 4);
  assert.equal(out[0].blocking, true);  // fixable Critical
  assert.equal(out[0].fixAvailable, true);
  assert.equal(out[1].blocking, false); // fixable High — report-only
  assert.equal(out[1].fixAvailable, true);
  assert.equal(out[2].blocking, false); // unfixable Critical
  assert.equal(out[3].blocking, false); // Medium
  assert.equal(out[0].location[0], 'a.yaml:1');
});

test('normalizeTrivy throws on an unmapped severity (no silent default)', () => {
  const json = { Results: [{ Vulnerabilities: [{ VulnerabilityID: 'CVE-X', PkgName: 'p', Severity: 'BOGUS' }] }] };
  assert.throws(() => normalizeTrivy(json, 'img:1', [{ path: 'a', line: 1 }], SEV), /unmapped Trivy severity/);
});

test('normalizeTrivy tolerates an image with no vulnerabilities', () => {
  assert.deepEqual(normalizeTrivy({ Results: [] }, 'clean:1', [{ path: 'a', line: 1 }], SEV), []);
  assert.deepEqual(normalizeTrivy({}, 'clean:1', [{ path: 'a', line: 1 }], SEV), []);
});

test('buildProposedAllowlist emits only blocking findings as valid, gate-matchable entries', () => {
  const findings = [
    { image: 'quay.io/keycloak/keycloak:26.5.5', id: 'CVE-1', pkg: 'a', fixedVersion: '1.1', severity: 'High', blocking: true },
    { image: 'redis:7-alpine', id: 'CVE-2', pkg: 'b', fixedVersion: '', severity: 'Critical', blocking: false }, // unfixable → excluded
  ];
  const parsed = parseYaml(buildProposedAllowlist(findings));
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].id, 'CVE-1');
  assert.equal(parsed[0].addedBy, 'seed');
  assert.ok(parsed[0].justification.length > 0);
  // The proposed `image` is an escaped regex that matches the real ref.
  assert.ok(new RegExp(parsed[0].image).test('quay.io/keycloak/keycloak:26.5.5'));
});

// ---------------------------------------------------------------------------------------------
// THE BUG (2026-08-30, item #297). `docker:pinDigests` rewrote every ref to `tag@sha256:...`, and
// the tag parser was `ref.split(':').pop()` — which on a digest-pinned ref returns the DIGEST HEX,
// not the tag. `floatingTag` then reduced to "does this image's digest happen to start with a
// digit", a coin flip per image.
//
// Measured on main immediately after PR #289 landed: of the eight `latest`-tagged infra images,
// the four whose digests begin with a letter (mailpit c969…, otel-lgtm d6b2…, the object-store
// client a7fe…, opa:latest-debug f6aa…) were reported FLOATING, and the four beginning with a digit
// (opa:latest 39da…, the object-store server 14ce…, unleash 16f3…, curl 7c12…) were reported
// version-pinned.
// A `latest` image reported as pinned is the exact opposite of what this flag exists to say, and
// item #297's acceptance criterion is written against this output.

test('(fd) THE BUG: a digest-pinned :latest ref is still FLOATING — the digest is not the tag', () => {
  const files = [{ path: 'c.yaml', content: [
    '    image: axllent/mailpit:latest@sha256:c96991d9bef73594c246d89ca81411d4e916f03e76a7d2d72fa2ab5dd3c9ce24',
    '    image: openpolicyagent/opa:latest@sha256:39daf255ae7f25d81103f03a0c18308a50b7b5bb67907bed6166f70e24a970ff',
    '    image: unleashorg/unleash-server:latest@sha256:16f3ffb914880e7d0f23629a0c1b77aebea3aa619b0305f76eb50b3fb75998a9',
  ].join('\n') }];
  for (const img of enumerateImages(files)) {
    assert.equal(img.floatingTag, true, `${img.ref} is :latest but was reported as version-pinned`);
  }
});

test('(fd2) a digest-pinned VERSION ref is not floating — the fix must not flag everything', () => {
  const files = [{ path: 'c.yaml', content: [
    '    image: caddy:2.11.4-alpine@sha256:5f5c8640aae01df9654968d946d8f1a56c497f1dd5c5cda4cf95ab7c14d58648',
    '    image: hashicorp/vault:1.18@sha256:750bb37c1638fa194ab37053a81618c61bb0491ddec6fccac87c07a8e6cd8166',
  ].join('\n') }];
  for (const img of enumerateImages(files)) {
    assert.equal(img.floatingTag, false, `${img.ref} is version-pinned but was reported floating`);
  }
});

test('(fd3) a v-prefixed semver tag is a VERSION, not a floating tag', () => {
  // Directly load-bearing for item #297: mailpit publishes `v1.9.x`, so the migration this flag is
  // meant to verify would otherwise land and still be reported as floating.
  const files = [{ path: 'c.yaml', content: '    image: axllent/mailpit:v1.9.9@sha256:c96991d9bef7' }];
  assert.equal(enumerateImages(files)[0].floatingTag, false);
});

test('(fd4) a digest-only ref with no tag is floating, and a registry PORT is not a tag', () => {
  const files = [{ path: 'c.yaml', content: [
    '    image: example/digest-only@sha256:a7fe349ef4bd8521fb8497f55c6042871b2ae640607cf99d9bede5e9bdf11727',
    '    image: registry.example.com:5000/some/app',
  ].join('\n') }];
  const imgs = enumerateImages(files);
  assert.equal(imgs.find((i) => i.ref.startsWith('example/digest-only')).floatingTag, true, 'no tag == latest == floating');
  assert.equal(imgs.find((i) => i.ref.includes(':5000')).floatingTag, true, 'a registry port was parsed as the tag');
});

// ---------------------------------------------------------------------------------------------
// THE DECLARED-EXCEPTION COUNT — feature 063 / item #297, contract C5 / SC-006.
//
// After the eight floating references were version-pinned, two remained floating BY DESIGN: the
// object-store server and client images published `RELEASE.<iso-date>` tags, which `isFloatingTag`
// cannot order and therefore — correctly — refuses to call version-pinned. (Both left with feature
// 069; their from-source successor left with feature 080. The declared set is empty today.)
//
// THE TEMPTING FIX IS THE ONE THE SPEC FORBIDS. Widening `isFloatingTag` to recognise `RELEASE.*`
// would make the report read clean, and would couple a general-purpose classifier to one vendor's
// tag convention while teaching it to vouch for an ordering it does not have. The classifier's job
// is to be suspicious of tags it cannot order, and these genuinely are such tags (research R4).
//
// So the exceptions are DECLARED rather than hidden, and the declaration is machine-readable: the
// images carrying the date-tagged regex-versioning rule in renovate.json ARE the declared set. That
// makes this assertion two-directional without a second list to drift out of step:
//
//   MORE floating than declared  -> a reference regressed to a floating tag, or a new one arrived
//   FEWER (and 0 in particular)  -> the classifier was widened to quieten the output
//
// A count assertion alone would accept the wrong two images, so the SET is compared as well.

test('(063) the floating references are EXACTLY the declared exceptions — not fewer, not more', () => {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

  // The declaration: every image under a `regex:^RELEASE\.` versioning rule. Read from renovate.json
  // rather than restated here, so the declaration and the exception cannot disagree.
  const renovate = JSON.parse(readFileSync(resolve(repoRoot, 'renovate.json'), 'utf8'));
  // NARROWED to the DOCKER datasource — feature 069. This used to take every rule with date
  // versioning, which was the same set while the date-tagged images were pulled from a registry. It
  // was not after feature 069 built the object store from source: a date-versioning rule then also
  // existed for the github-releases datasource that tracked the SOURCE tag (deleted with feature 080). That rule describes what we compile, not
  // an image reference in the tree, and counting it here would demand a floating image that does not
  // and should not exist.
  //
  // The list this test needs is "image references whose tag the classifier cannot order" — which is
  // a statement about the docker datasource specifically.
  const declared = new Set(
    (renovate.packageRules ?? [])
      .filter((r) => typeof r.versioning === 'string' && r.versioning.startsWith('regex:^RELEASE'))
      .filter((r) => (r.matchDatasources ?? []).includes('docker'))
      .flatMap((r) => r.matchPackageNames ?? []),
  );

  // The reality: the same enumeration the scanner and the CI gate run, over the real infra tree.
  const files = globSync('infrastructure-as-code/**/*.{yaml,yml}', { cwd: repoRoot }).map((p) => ({
    path: p,
    content: readFileSync(resolve(repoRoot, p), 'utf8'),
  }));
  const floating = enumerateImages(files).filter((i) => i.floatingTag);
  // repository = the ref with `@<digest>` and any tag removed (the grammar isFloatingTag uses).
  const floatingRepos = new Set(floating.map((i) => {
    const withoutDigest = i.ref.split('@')[0];
    const lastColon = withoutDigest.lastIndexOf(':');
    return lastColon > withoutDigest.lastIndexOf('/') ? withoutDigest.slice(0, lastColon) : withoutDigest;
  }));

  // UPDATED AT THE CAUSE — feature 069 (item #420). This assertion used to require
  // `declared.size > 0`, on the reasoning that "a count of 0 means isFloatingTag was widened to hide
  // the exceptions". That reasoning was right while date-tagged images were in the tree. It is wrong
  // now: those images left the tree (feature 069, then feature 080 for their successor), and the
  // exception set is empty BECAUSE THE IMAGES LEFT — not because the classifier was weakened.
  //
  // Those two situations produce the same count and must not produce the same verdict, so the
  // anti-widening protection has to come from somewhere that does not depend on the count. It does,
  // and it already did: (fd1)-(fd4) above assert isFloatingTag's behaviour directly against fixtures
  // — `:latest` is floating, a version+digest ref is not, a v-prefixed semver is not, a digest-only
  // ref is. Widening the classifier fails those regardless of what the tree contains. Deleting this
  // `> 0` check therefore removes a redundant proxy, not the protection.
  //
  // What remains load-bearing is the SET EQUALITY below: declaration and reality must agree, whatever
  // they contain. That is the property, and it holds at zero.

  assert.deepEqual(
    [...floatingRepos].sort(),
    [...declared].sort(),
    'The floating references are not the declared exceptions.\n' +
      `  floating in infrastructure-as-code/**: ${JSON.stringify(floating.map((i) => i.ref))}\n` +
      `  declared in renovate.json:            ${JSON.stringify([...declared].sort())}\n` +
      '  MORE than declared means a reference is floating without a recorded reason (FR-001).\n' +
      '  FEWER means either a declaration outlived the image it described — delete it — or\n' +
      '  isFloatingTag was widened to hide an exception, which (fd1)-(fd4) above would also catch.',
  );

  // DERIVED from the declaration, never a literal. This read `assert.equal(floating.length, 2)` with
  // the two date-tagged images named in the message; every change to the exception set then required
  // editing a magic number, and a guard that must be hand-edited to track what it guards is one edit
  // away from being edited into uselessness. The count now cannot disagree with the set above.
  assert.equal(
    floating.length,
    declared.size,
    `floating count ${floating.length} does not match the ${declared.size} declared exception(s): ` +
      JSON.stringify(floating.map((i) => i.ref)),
  );
});

// ---------------------------------------------------------------------------------------------
// SUPPRESSIONS MUST BE DISCHARGEABLE BY AN UPGRADE — feature 063 / item #297, FR-007, US2.
//
// `check-infra-image-findings.mjs` matches an allowlist entry's `image` as an UNANCHORED regex
// against the full scanned reference. That one property decides whether a suppression can ever end:
//
//   `hashicorp/vault:1\.18`  still matches `hashicorp/vault:1.18@sha256:…` (a digest appended to the
//                            ref does not break the key) but STOPS matching `1.21`. When PR #289
//                            bumped vault, five Criticals surfaced — a dischargeable key doing its
//                            job, loudly, which is the behaviour wanted.
//   `example/server`         matches EVERY tag of that image that will ever exist. It cannot stop
//                            matching, so it suppresses the Critical it was written for and every
//                            future one in the same image, in silence and for ever.
//
// The second shape is the defect. A suppression keyed to a floating reference is not an accepted
// risk with a review date, it is a permanent hole that no upgrade can close.
//
// TWO DIRECTIONS ARE ASSERTED, because each alone is satisfiable by a broken key:
//   (1) the entry STILL MATCHES the reference in the compose files today — a re-key that matches
//       nothing suppresses nothing, and the gate reports it only as an `unmatched` line;
//   (2) the entry STOPS MATCHING a later version of the same image — which is what discharges it.

/** An entry may fail (2) only by SAYING SO. A declaration, not a way around the assertion. */
const NOT_KEYABLE = 'NOT VERSION-KEYABLE:';

test('(063) every allowlist entry for a formerly-floating image can be discharged by an upgrade', () => {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  // `?? []`: an allowlist of comments only parses to null — the empty state reached on 2026-12-14, when the
  // last entry (Unleash's cross-spawn) was discharged. The gate reads it the same way.
  const allowlist = parseYaml(readFileSync(resolve(repoRoot, 'security/infra-images/allowlist.yaml'), 'utf8')) ?? [];

  // The reference as the SCANNER reports it — read from the compose files, so this cannot drift.
  const files = globSync('infrastructure-as-code/**/*.{yaml,yml}', { cwd: repoRoot }).map((p) => ({
    path: p, content: readFileSync(resolve(repoRoot, p), 'utf8'),
  }));
  const refFor = (repository) => enumerateImages(files).map((i) => i.ref)
    .find((r) => r.startsWith(`${repository}:`) || r.startsWith(`${repository}@`));

  // A plausible NEXT version of each image, with a different digest — the upgrade that must
  // discharge the entry. Synthetic on purpose: what upstream publishes next is Renovate's network
  // step, and a test that guessed it would be asserting its own fixture rather than the key.
  // The date-tagged object-store images were removed from this map by feature 069 (item #420). They
  // were no longer referenced anywhere under infrastructure-as-code/** — upstream deleted the images
  // and feature 069 built its own from source — so this test's "is this list stale?" assertion
  // correctly began failing for them. Their four allowlist entries went in the same change rather than being re-keyed
  // to our image: whether the from-source build still carries those advisories is an empirical
  // question the first real sweep answers, and writing a suppression before observing the finding
  // could hide a fix. Research §R3 in fact predicts the newer Go toolchain clears CVE-2025-68121.
  //
  // WIDENED 2026-09-14 (items #406/#329) from otel-lgtm alone to every formerly-floating repository
  // still referenced. It had to be: the last entry keyed on a formerly-floating image — otel-lgtm's
  // CVE-2026-56854 — was deleted in that re-triage, which emptied this test's only target and made
  // its own `checked > 0` self-check fail. That is the guard working, not breaking, so it is fixed
  // AT THE CAUSE rather than deleted: the version-keying rule it enforces has not changed, and it
  // now enforces that rule for ALL SIX of feature 063's formerly-floating repositories the moment an
  // entry is written for any of them, instead of only for the one that happened to carry an entry.
  //
  // DERIVED FROM THE PIN, NOT HAND-WRITTEN — corrected 2026-09-25. This used to be a literal map of
  // "a plausible next version" per repository, and a base-image bump silently invalidated it: the
  // 2026-09-25 `docker base images` window moved unleash to **8.2.0**, which was the map's own "next"
  // value, and otel-lgtm to 0.33.1, leaving the map's 0.33.0 BEHIND the pin. Neither broke the build,
  // which is the problem — the fixture stopped meaning "a later version" while still reading like it.
  // Left alone, the first allowlist entry written for unleash would have failed direction (2) and
  // accused a correctly version-keyed entry of being unkeyable.
  //
  // Incrementing the last numeric component of the ACTUAL pin cannot drift, and is still synthetic in
  // the way the original comment cared about: it is not a guess at what upstream will publish (that
  // is Renovate's network step), only a reference that is definitely *not this one*. The digest is
  // replaced too — a key must stop matching on the version, never on the digest.
  const SYNTHETIC_DIGEST = `@sha256:${'1'.repeat(64)}`;
  const nextRefFor = (currentRef) => {
    const tag = currentRef.replace(/^[^:]+(?::(\d+))?:/, '').replace(/@sha256:[0-9a-f]+$/, '');
    const bumped = tag.replace(/(\d+)(?!.*\d)/, (n) => String(Number(n) + 1));
    assert.notEqual(bumped, tag, `could not derive a later version from ${JSON.stringify(currentRef)} — its tag carries no number, so this repository needs a declared exception rather than a synthetic bump`);
    return `${currentRef.split(':')[0]}:${bumped}${SYNTHETIC_DIGEST}`;
  };

  const REPOSITORIES = [
    'axllent/mailpit',
    'curlimages/curl',
    'grafana/otel-lgtm',
    'openpolicyagent/opa',
    'unleashorg/unleash-server',
  ];

  let checked = 0;
  for (const repository of REPOSITORIES) {
    const currentRef = refFor(repository);
    assert.ok(currentRef, `${repository} is not referenced in infrastructure-as-code/** any more — is this list stale?`);
    const nextRef = nextRefFor(currentRef);
    // The self-check the literal map could not have: the synthetic "later" ref must differ from the
    // pin, or direction (2) below is asserting nothing at all.
    assert.notEqual(nextRef, currentRef, `the synthetic next ref for ${repository} equals the pin`);

    for (const entry of allowlist) {
      // Only the entries written FOR this image. Keyed on the repository appearing in the entry's
      // own pattern, so an unrelated entry that happens to match nothing is not dragged in.
      if (!entry.image.includes(repository)) continue;
      checked += 1;
      const re = new RegExp(entry.image);

      assert.ok(
        re.test(currentRef),
        `allowlist key ${JSON.stringify(entry.image)} (${entry.id}) NO LONGER MATCHES ${currentRef}.\n` +
          '  It suppresses nothing, so the finding it was written for is now un-allowlisted and the\n' +
          '  gate blocks — while the gate reports the entry only as an UNMATCHED line, which is easy\n' +
          '  to read as tidy-up rather than as the cause.',
      );

      if (entry.justification.includes(NOT_KEYABLE)) continue; // declared, with its reason stated
      assert.ok(
        !re.test(nextRef),
        `allowlist key ${JSON.stringify(entry.image)} (${entry.id}) STILL MATCHES ${nextRef}.\n` +
          `  It is keyed to a floating reference, so no upgrade can ever discharge it: it suppresses\n` +
          '  the advisory it was written for AND every future one in the same image, silently and\n' +
          `  permanently (FR-007). Key it to the version, or record why it cannot be with a\n` +
          `  justification beginning "${NOT_KEYABLE}".`,
      );
    }
  }

  // ZERO ENTRIES IS A LEGITIMATE — indeed the desirable — STATE, and must not read as a stale test.
  // What this used to assert was `checked > 0`, which conflated two different things: "the
  // repository names above have gone stale" and "none of those repositories currently carries an
  // allowlist entry". Only the first is a fault, and the per-repository `currentRef` assertion in
  // the loop above already catches it against the live compose files. The second became true on
  // 2026-09-14 when the last such entry was deleted, and a suppression-free image is exactly what
  // this file is trying to reach — so failing on it would punish the good outcome and invite
  // someone to delete the guard to get green. What is still worth asserting is that the repository
  // list itself has not been emptied, which would silence every check above without a word.
  assert.ok(REPOSITORIES.length > 0, 'the REPOSITORIES list is empty, so every assertion above is vacuous.');
});

// ---------------------------------------------------------------------------------------------
// THE DIGEST-PIN COUNT — item #412, the sibling of the declared-exception count above.
//
// Feature 063 / item #297 established the rule: a third-party infra image is referenced by VERSION
// TAG **plus DIGEST**. The tag gives an update a TYPE; the digest gives reproducibility, and — the
// part that actually bites — it is what lets an allowlist entry be keyed to immutable content.
// item #406's two `langfuse/*:3` suppressions are keyed to a floating major and rely on a time-box
// instead, precisely because those refs were not digest-pinned.
//
// The test above asserts the TAG half. Nothing asserted the DIGEST half, and three references sat
// un-pinned for months while `docker:pinDigests` was in `extends` the whole time, reporting nothing
// — the §5 'absence reads as health' shape for the third time in this config (cf. items #308, #349).
//
// TWO INDEPENDENT CAUSES, both measured 2026-09-12 and both fixed in renovate.json:
//
//   1. `ollama/ollama:0.32.1` was NEVER EXTRACTED. Renovate's docker-compose manager ships
//      `managerFilePatterns: ["/(^|/)(?:docker-)?compose[^/]*\\.ya?ml$/"]` — the basename must START
//      with `compose` or `docker-compose`. `dev-ollama.compose.yaml` does not, so the file was
//      invisible to every manager. It appeared ZERO times in a debug run that mentioned the other
//      two forty-odd times each. Four `stacks/*.compose.yaml` files were invisible for the same
//      reason; they are pure `include:` aggregators with no image refs, so they cost nothing — yet.
//
//   2. `clickhouse/clickhouse-server:24.3` and `mongodb/mongodb-community-server:8.0.8-ubi9` were
//      extracted, produced a pinDigest update, and had it marked `pendingChecks` FOR EVER.
//      renovate@44 ages a digest-class update against `newestMatchingVersionTimestamp` — the
//      timestamp of the newest release matching the CURRENT value, from the version lookup — not
//      against the tag's own `tag_last_pushed`. Both tags fall outside the newest-1000-tag window
//      that `RENOVATE_DOCKER_MAX_PAGES=10` allows (mongodb has 125,788 tags; clickhouse 2,483, and
//      Docker Hub 403s from page 11 anyway, so the cap cannot simply be raised — item #349). No
//      timestamp + the default `timestamp-required` = `isPending: true`, permanently
//      (util/minimum-release-age.js), and `generateBranchConfig` then drops the pending upgrade from
//      a branch holding a ready one.
//
// Which is why this assertion is about the TREE, not about renovate.json: the two causes had nothing
// in common except their invisible result, and a third cause would be caught here whatever it is.

test('(412) every third-party infra image reference is digest-pinned — no undeclared exceptions', () => {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const files = globSync('infrastructure-as-code/**/*.{yaml,yml}', { cwd: repoRoot }).map((p) => ({
    path: p,
    content: readFileSync(resolve(repoRoot, p), 'utf8'),
  }));

  // REGISTRY_HOST is supplied so our own `${REGISTRY_HOST}/jumbleknot/*` refs RESOLVE and are then
  // excluded as built images, rather than being skipped as un-interpolated and counted by neither
  // side. Same reasoning as the scanner's own handling — feature 069.
  const images = enumerateImages(files, { ...process.env, REGISTRY_HOST: 'registry.invalid:5000' });
  const undigested = images.filter((i) => !i.ref.includes('@sha256:'));

  assert.deepEqual(
    undigested.map((i) => i.ref).sort(),
    [],
    'Third-party infra image reference(s) carry no digest (item #297 / item #412).\n' +
      undigested
        .map((i) => `  ${i.ref}\n${i.locations.map((l) => `      ${l.path}:${l.line}`).join('\n')}`)
        .join('\n') +
      '\n  Pin it as `<repo>:<tag>@sha256:<digest>`. If it genuinely cannot be pinned, that is a\n' +
      '  DECLARED exception: say why here and in renovate.json, the way the date-tagged object-store\n' +
      '  entries once were — never by deleting this assertion.',
  );
});

test('(412) every compose file carrying an image ref is VISIBLE to Renovate', () => {
  // Cause 1 above, asserted at the mechanism rather than at its symptom. The symptom — one
  // un-pinned ollama ref — is caught by the test above, but only AFTER someone pins it by hand.
  // This catches the file that nothing will ever propose an update for, which is the durable fault:
  // a manager that matches nothing fails silently and looks exactly like a manager with no work.
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const config = JSON.parse(readFileSync(resolve(repoRoot, 'renovate.json'), 'utf8'));

  // renovate@44's docker-compose default, restated so a config that declares NOTHING is still
  // measured against the real pattern rather than trivially passing.
  const DEFAULT = ['/(^|/)(?:docker-)?compose[^/]*\\.ya?ml$/'];
  const patterns = (config['docker-compose']?.managerFilePatterns ?? DEFAULT).map((p) => {
    const m = /^\/(.*)\/([a-z]*)$/.exec(p);
    assert.ok(m, `managerFilePatterns entry ${JSON.stringify(p)} is not the /regex/ form this guard models`);
    return new RegExp(m[1], m[2]);
  });

  const invisible = globSync('infrastructure-as-code/**/*.{yaml,yml}', { cwd: repoRoot })
    .filter((p) => /^\s*image:/m.test(readFileSync(resolve(repoRoot, p), 'utf8')))
    .filter((p) => !patterns.some((re) => re.test(p)));

  assert.deepEqual(
    invisible.sort(),
    [],
    'Compose file(s) declare an `image:` but match no docker-compose managerFilePattern, so ' +
      'Renovate never extracts them and will never propose a digest pin or a version bump:\n' +
      invisible.map((p) => `  ${p}`).join('\n') +
      '\n  Fix in renovate.json `docker-compose.managerFilePatterns` — NOT by renaming the file, ' +
      'which moves the trap rather than removing it.',
  );

  // THE OTHER DIRECTION, and the reason the pattern above is not simply `.*`. Widening what Renovate
  // SEES also widens what it REWRITES. `docs/proposals/**` holds historical proposal documents whose
  // compose snippets carry deliberately stale image refs — they record what was proposed at the time,
  // and a bot bumping them corrupts the record rather than maintaining anything. Measured: the
  // widened pattern newly matches exactly two files there. They are excluded via ignorePaths, and
  // that exclusion is half of this fix rather than an afterthought, so it is pinned here.
  assert.ok(
    (config.ignorePaths ?? []).includes('docs/proposals/**'),
    'renovate.json no longer ignores docs/proposals/**, so the widened docker-compose pattern lets ' +
      'Renovate propose bumps to historical proposal documents',
  );
});
