#!/usr/bin/env node
// Feature 114 (T028, research R4): raw V8 coverage from the BFF container (NODE_V8_COVERAGE, flushed
// by server.js on SIGUSR2) and, optionally, the browser (Playwright JS coverage) → LCOV over
// frontend/mcm-app/src, through the exported bundle's source maps.
//
//   node frontend/mcm-app/scripts/convert-v8-coverage.mjs --v8 <dir> --dist <dir> --out <lcov>
//        [--browser <dir>] [--container-dist /app/runtime/dist]
//
//   --v8              the NODE_V8_COVERAGE directory copied out of the container
//   --dist            the container's dist/ copied out with `docker cp` (built with EXPORT_SOURCE_MAPS=true)
//   --container-dist  where that dist lived in the container (the URLs V8 recorded); default /app/runtime/dist
//   --browser         a directory of Playwright coverage JSON files (arrays of {url, source, functions})
//
// Output keeps only the policy's measured files minus its exclusions (scripts/coverage-policy.json),
// with repository-relative SF paths, ready for coverage-run.mjs's manifest and the gate's union.
// A V8 directory with no coverage files exits 1 (`no V8 coverage in <dir>`): never an empty success.
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..', '..');
const PROJECT = 'mcm-app';
const PROJECT_ROOT = 'frontend/mcm-app';

const lib = (p) => pathToFileURL(join(REPO_ROOT, 'scripts', 'lib', 'coverage', p)).href;
const { filter, parse, serialize } = await import(lib('lcov.mjs'));
const { loadPolicy } = await import(lib('policy.mjs'));

function fail(message) {
  console.error(`convert-v8-coverage: ${message}`);
  process.exit(1);
}

/**
 * Map a source-map source to a repository-relative path, or null when it is not app source.
 * The builder exports from /app/standalone (a `pnpm deploy` of frontend/mcm-app), so sources arrive
 * as /app/standalone/src/…, src/…, or (Metro's project-relative form) ./src/….
 */
export function toRepoPath(source) {
  let s = String(source)
    .replace(/^webpack:\/\/|^file:\/\//, '')
    .replace(/\\/g, '/');
  if (s.includes('/node_modules/') || s.startsWith('node_modules/')) return null;
  for (const marker of [`${PROJECT_ROOT}/`, '/app/standalone/']) {
    const at = s.lastIndexOf(marker);
    if (at !== -1) {
      s = s.slice(at + marker.length);
      break;
    }
  }
  s = s.replace(/^(\.\/|\/)+/, '');
  return s.startsWith('src/') ? `${PROJECT_ROOT}/${s}` : null;
}

/**
 * A staged copy of dist/ whose maps carry `sourcesContent`. Metro's export maps name sources
 * workspace-absolute (`/src/bff-server/keycloak.ts`) without their text, and MCR needs the text to
 * count lines; the text comes from this checkout, which is the commit the image was built from.
 */
function stageDist(distDir) {
  const staged = mkdtempSync(join(tmpdir(), 'mcm-dist-staged-'));
  cpSync(distDir, staged, { recursive: true });
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.map')) {
        const map = JSON.parse(readFileSync(p, 'utf8'));
        if (!Array.isArray(map.sources)) continue;
        map.sourcesContent = map.sources.map((src, i) => {
          if (typeof map.sourcesContent?.[i] === 'string') return map.sourcesContent[i];
          const repoPath = toRepoPath(src);
          const abs = repoPath && join(REPO_ROOT, repoPath);
          return abs && existsSync(abs) ? readFileSync(abs, 'utf8') : null;
        });
        writeFileSync(p, JSON.stringify(map));
      }
    }
  };
  walk(staged);
  return staged;
}

/** Copy the raw V8 files, rewriting the container's dist URLs to the host copy MCR can read. */
function stageV8(v8Dir, distDir, containerDist) {
  const files = existsSync(v8Dir)
    ? readdirSync(v8Dir).filter((f) => /^coverage-.*\.json$/.test(f))
    : [];
  if (files.length === 0) fail(`no V8 coverage in ${v8Dir}`);
  const from = pathToFileURL(containerDist).href.replace(/\/?$/, '/');
  const to = pathToFileURL(resolve(distDir)).href.replace(/\/?$/, '/');
  const staged = mkdtempSync(join(tmpdir(), 'mcm-v8-staged-'));
  for (const f of files) {
    const raw = JSON.parse(readFileSync(join(v8Dir, f), 'utf8'));
    // Only the exported bundle is app code; node internals and node_modules are dropped here.
    raw.result = (raw.result ?? [])
      .filter((e) => typeof e.url === 'string' && e.url.startsWith(from))
      .map((e) => ({ ...e, url: to + e.url.slice(from.length) }));
    delete raw['source-map-cache'];
    writeFileSync(join(staged, f), JSON.stringify(raw));
  }
  return staged;
}

/**
 * Browser entries carry their own source; their maps live beside them in the host dist/client.
 * One file's entries at a time: every test's file repeats the whole bundle's source, so reading the
 * directory at once holds hundreds of copies in memory.
 */
function* browserFiles(browserDir) {
  if (!existsSync(browserDir)) {
    console.error(`convert-v8-coverage: no browser coverage at ${browserDir}; server half only`);
    return;
  }
  for (const f of readdirSync(browserDir).filter((n) => n.endsWith('.json'))) {
    const data = JSON.parse(readFileSync(join(browserDir, f), 'utf8'));
    yield (Array.isArray(data) ? data : (data.result ?? [])).filter(
      (e) =>
        typeof e?.url === 'string' && /^https?:\/\//.test(e.url) && typeof e.source === 'string',
    );
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      v8: { type: 'string' },
      dist: { type: 'string' },
      out: { type: 'string' },
      browser: { type: 'string' },
      'container-dist': { type: 'string', default: '/app/runtime/dist' },
    },
    strict: true,
  });
  for (const k of ['v8', 'dist', 'out']) if (!values[k]) fail(`--${k} is required`);

  const dist = stageDist(values.dist);
  const staged = stageV8(values.v8, dist, values['container-dist']);
  const clientDir = resolve(dist, 'client');
  const { default: MCR } = await import('monocart-coverage-reports');
  const work = mkdtempSync(join(tmpdir(), 'mcm-v8-mcr-'));
  try {
    const mcr = MCR({
      name: 'mcm-app container',
      outputDir: work,
      reports: [['lcovonly', { file: 'lcov.info' }]],
      logging: 'error',
      cleanCache: true,
      // Only mapped app sources survive; the bundle itself and node_modules sources are dropped.
      sourceFilter: (source) => toRepoPath(source) !== null,
      sourcePath: (source) => toRepoPath(source) ?? source,
      // A browser script's map is fetched by URL path from the host's dist/client, never the network.
      sourceMapResolver: async (url, defaultResolver) => {
        if (/^https?:\/\//.test(url)) {
          const local = join(clientDir, new URL(url).pathname);
          return existsSync(local) ? readFileSync(local, 'utf8') : null;
        }
        return defaultResolver(url);
      },
    });
    await mcr.addFromDir(staged);
    if (values.browser) {
      for (const entries of browserFiles(values.browser))
        if (entries.length) await mcr.add(entries);
    }
    await mcr.generate();

    const lcovPath = join(work, 'lcov.info');
    const text = existsSync(lcovPath) ? readFileSync(lcovPath, 'utf8') : '';
    if (!text.trim())
      fail(
        'the source maps mapped no app source (was the image built with EXPORT_SOURCE_MAPS=true?)',
      );
    const p = loadPolicy(join(REPO_ROOT, 'scripts', 'coverage-policy.json')).projects[PROJECT];
    // MCR wrote the sourcePath()-mapped, repository-relative names; filter() applies the policy.
    const report = filter(parse(text), {
      root: p.root,
      measured: p.measured,
      exclude: p.exclude ?? [],
    });
    if (report.size === 0) fail('no measured mcm-app file in the mapped coverage');
    mkdirSync(dirname(resolve(values.out)), { recursive: true });
    writeFileSync(values.out, serialize(report));
    console.log(`convert-v8-coverage: ${report.size} files → ${values.out}`);
  } finally {
    rmSync(work, { recursive: true, force: true });
    rmSync(staged, { recursive: true, force: true });
    rmSync(dist, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
