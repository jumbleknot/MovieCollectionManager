// Every image this repository pins by TAG AND DIGEST, read in one place (feature 121, item #1313).
//
// The digest recorder, its `restamp` command, the coverage gate and the weekly digest all ask the same
// question ("which pins are there, and what is each one's stamp?"). One reader keeps their answers the
// same: a pin the gate sees and the recorder does not would pass CI and never be refreshed.
//
// A pin's STAMP is the 14-digit UTC time on a `# renovate-matured:` line DIRECTLY ABOVE it (research R2:
// a Dockerfile instruction cannot carry a trailing comment). Anything else is no stamp.
//
// Node built-ins only: the Renovate job has no node_modules.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export const EXCLUSIONS_PATH = '.forgejo/matured-digest-exclusions.json';

const DOCKERFILE = /^(?:Dockerfile(?:\..+)?|.+\.Dockerfile)$/;
// `compose` anywhere in the name: dev-ollama.compose.yaml carries a pin that `compose*.yaml` misses (item #412
// hit the same trap in Renovate's own docker-compose manager).
const COMPOSE = /^[^/]*compose[^/]*\.ya?ml$/;
// Vendored or generated trees, and text that only TALKS about images (docs, specs, test fixtures).
const SKIP_DIRS = new Set(['.git', 'node_modules', '.venv', 'target', 'dist', 'android', 'ios', '.nx', '__tests__']);
const SKIP_ROOTS = new Set(['docs', 'specs', 'openwiki']);

const REF = String.raw`(?<name>[^\s@"'=]+):(?<tag>\w[\w.-]*)@(?<digest>sha256:[0-9a-f]{64})`;
const DOCKERFILE_PIN = new RegExp(String.raw`^\s*(?:FROM\s+(?:--\S+\s+)*|COPY\s+(?:--\S+\s+)*--from=)${REF}(?:\s|$)`, 'i');
const COMPOSE_PIN = new RegExp(String.raw`^\s*(?:-\s+)?image:\s*["']?${REF}["']?(?:\s|$)`);
const STAMP_LINE = /^\s*# renovate-matured: (\d{14})\s*$/;

/** `node` → docker.io + library/node. A first component is a registry when it has a dot or a port, or is localhost. */
export function normaliseImage(name) {
  const [first, ...rest] = name.split('/');
  if (rest.length && (/[.:]/.test(first) || first === 'localhost')) return { registry: first, repository: rest.join('/') };
  return { registry: 'docker.io', repository: rest.length ? name : `library/${name}` };
}

/** Where the data branch keeps this image tag's record. */
export function recordPath({ registry, repository, tag }) {
  return `records/${registry}/${repository}/${tag}.json`;
}

/**
 * Every tag-and-digest pin in one file.
 * @returns {{path: string, line: number, registry: string, repository: string, tag: string, image: string, digest: string, stamp: string|null}[]}
 */
export function findPins(text, path) {
  const pattern = DOCKERFILE.test(path.split('/').pop()) ? DOCKERFILE_PIN : COMPOSE_PIN;
  const lines = text.split(/\r?\n/);
  const pins = [];
  lines.forEach((line, i) => {
    const m = pattern.exec(line);
    if (!m) return;
    const { name, tag, digest } = m.groups;
    const { registry, repository } = normaliseImage(name);
    pins.push({
      path, line: i + 1, registry, repository, tag, image: `${registry}/${repository}:${tag}`, digest,
      stamp: STAMP_LINE.exec(lines[i - 1] ?? '')?.[1] ?? null,
    });
  });
  return pins;
}

/** Every Dockerfile and compose file that can hold a pin, repository-relative and sorted. */
export function listPinFiles(root) {
  const out = [];
  const walk = (dir) => {
    for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
      const path = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !SKIP_ROOTS.has(path)) walk(path);
      } else if (e.isFile() && (DOCKERFILE.test(e.name) || COMPOSE.test(e.name))) out.push(path);
    }
  };
  walk('');
  return out.sort();
}

/** Every pin in the repository at `root`. */
export function readPins(root) {
  return listPinFiles(root).flatMap((path) => findPins(readFileSync(join(root, path), 'utf8'), path));
}

/** The images excluded from the record, as Map<image, reason>. The gate checks that each reason is real. */
export function readExclusions(root) {
  const { exclusions } = JSON.parse(readFileSync(join(root, EXCLUSIONS_PATH), 'utf8'));
  return new Map(exclusions.map((e) => [e.image, e.reason]));
}
