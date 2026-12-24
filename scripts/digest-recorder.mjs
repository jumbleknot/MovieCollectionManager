#!/usr/bin/env node
// Record every pinned base image's digests, so Renovate can propose one that has aged (feature 121, item #1313).
//
// WHY THIS EXISTS. Renovate knows only a tag's CURRENT digest and ages a refresh from that digest's push
// time. A tag rebuilt more often than the 3-day cooling-off restarts the clock every time, so its pin is
// never refreshed and a base-image security fix never arrives. Registries do not list a tag's past
// digests, so somebody has to write them down as they appear. That is this script.
//
// WHAT IT DOES, as a step of renovate.yml before Renovate itself. For every image this repository pins by
// tag and digest it asks the registry for the tag's current INDEX digest, appends an unseen digest to that
// tag's file on the data branch `renovate-digest-record`, and rebuilds the file's `releases`, the list
// Renovate reads, from the history entries the registry still serves (FR-004).
//
// APPEND-ONLY (FR-001). A `history` entry is never changed or removed. TRUST (FR-006): only the dependency
// bot writes the branch. Branch protection enforces that; as a second layer this script refuses to build on
// a branch whose recent commits are not all the bot's, and a person then has to look.
//
// AGE (FR-002). An entry's `version` is a stamp, YYYYMMDDHHMMSS in UTC, of the LATER of the registry's push
// time and the moment this script first saw the digest, so a digest is never aged further than either proves.
//
// A failure here never stops Renovate (FR-007): the workflow step is `continue-on-error`. One unreadable
// image is reported and the others are recorded; the next run, at most 12 h later, tries again. Every run
// that can write also logs itself in `records/_runs.json`, which the weekly health digest reads. A run that
// could not write (the forge, the branch check) logs nothing, and the digest sees the hole it leaves.
//
// THE STAMP. A pin carries its digest's `version` on a `# renovate-matured:` line above it, because Renovate
// needs an orderable current value and a digest is not one. `restamp` writes that line, and Renovate runs it
// itself when it moves an image to a new tag (postUpgradeTasks in renovate.json).
//
// Node built-ins only: the Renovate job has no node_modules.
// Usage, environment and exit codes: USAGE below. Contract: specs/121-matured-base-digests/contracts/.
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { botGit, dependencyBot } from './devcontainer-digest-pr.mjs';
import { ArgvError, dieOnArgvError, partitionArgs, wantsHelp } from './lib/argv-contract.mjs';
import { findPins, listPinFiles, readExclusions, readPins, recordPath } from './lib/digest-pins.mjs';
import { isMain } from './lib/is-main.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const RECORD_BRANCH = 'renovate-digest-record';
export const RUNS_PATH = 'records/_runs.json';
const RUNS_KEPT = 30; // two weeks of a 12-hourly schedule
export const ACCEPTED_FLAGS = ['--dry-run', '--write', '--help', '-h'];
export const USAGE = `Usage: node scripts/digest-recorder.mjs record [--dry-run]
       node scripts/digest-recorder.mjs restamp [--write] [<file>…]

  record            Append each pinned tag's current digest to its record on the data branch
                    ${RECORD_BRANCH}, in one commit. Needs RENOVATE_TOKEN (the dependency bot's),
                    GITHUB_SERVER_URL and GITHUB_REPOSITORY.
  record --dry-run  Resolve and print the same, write nothing. Without RENOVATE_TOKEN it compares
                    with an empty record.
  restamp           Show which \`# renovate-matured:\` lines do not match their pin's digest. The stamp is
                    the record's version (read with git from origin's ${RECORD_BRANCH}), else the image's
                    build time. With files, only those files.
  restamp --write   Write them. Run it after changing an image pin by hand.
  --help, -h        This text.

record prints one line per image: recorded|unchanged|error <image> <digest> <stamp>.
Exit: 0 done or nothing to do; 1 an image or a write failed, or restamp without --write found a
difference; 2 usage error.`;

const DIGEST = /^sha256:[0-9a-f]{64}$/;
const STAMP = /^\d{14}$/;
const TIMEOUT_MS = 20_000;
const CONCURRENCY = 4;
const INDEX_ACCEPT = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  // Last resort for a single-platform tag, which has no index: the digest a pin then holds is the manifest's.
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.v2+json',
].join(', ');

// ── The record model (pure) ──────────────────────────────────────────────────────────────────────

/** An instant as ISO-8601 UTC, truncated to the second a stamp can hold. */
const isoSeconds = (date) => `${date.toISOString().slice(0, 19)}Z`;
export const stampOf = (iso) => iso.slice(0, 19).replace(/\D/g, '');
export const isoOf = (stamp) => stamp.replace(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/, '$1-$2-$3T$4:$5:$6Z');

/**
 * This tag's record after one observation. Pure apart from `isServed`; the input record is not mutated.
 *
 * @param {object|null} previous the record file as it stands
 * @param {{image: string, pins: {digest: string, stamp: string|null}[], current: {digest: string, pushedAt: string|null}, isServed: (digest: string) => Promise<boolean>, now: Date}} seen
 */
export async function updateRecord(previous, { image, pins, current, isServed, now }) {
  const history = [...(previous?.history ?? [])];
  const known = new Set(history.map((e) => e.digest));
  const firstSeenAt = isoSeconds(now);
  const append = (digest, reference, pushedAt, source) => {
    if (known.has(digest)) return;
    known.add(digest);
    history.push({ version: stampOf(reference), digest, releaseTimestamp: reference, pushedAt, firstSeenAt, source });
  };
  // A stamped pin first, with the stamp the file carries: Renovate compares the two byte for byte, and a
  // different version for the same digest would make it propose a change of stamp alone (research R2).
  for (const pin of pins) if (pin.stamp) append(pin.digest, isoOf(pin.stamp), null, 'config-created');

  const pushed = current.pushedAt ? new Date(current.pushedAt) : null;
  if (pushed && Number.isNaN(pushed.getTime())) throw new Error(`unreadable push time ${JSON.stringify(current.pushedAt)}`);
  append(current.digest, isoSeconds(pushed && pushed > now ? pushed : now), current.pushedAt, 'registry');

  const releases = [];
  for (const entry of history) if (await isServed(entry.digest)) releases.push(entry);
  return { image, history, releases };
}

const isDate = (v) => typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v) && !Number.isNaN(Date.parse(v));
const ENTRY_RULES = {
  version: (v) => typeof v === 'string' && STAMP.test(v),
  digest: (v) => typeof v === 'string' && DIGEST.test(v),
  releaseTimestamp: isDate,
  pushedAt: (v) => v === undefined || v === null || isDate(v),
  firstSeenAt: isDate,
  source: (v) => v === 'registry' || v === 'config-created',
};

/** Problems with a record file against contracts/digest-record.schema.json and data-model.md; empty = valid. */
export function validateRecord(rec) {
  if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return ['not an object'];
  const problems = [];
  if (typeof rec.image !== 'string' || !/^[^\s@]+:[^\s@]+$/.test(rec.image)) problems.push('image is not registry/repository:tag');
  for (const key of Object.keys(rec)) if (!['image', 'history', 'releases'].includes(key)) problems.push(`unexpected ${key}`);
  for (const list of ['history', 'releases']) {
    if (!Array.isArray(rec[list])) {
      problems.push(`${list} is not a list`);
      continue;
    }
    rec[list].forEach((e, i) => {
      for (const [key, ok] of Object.entries(ENTRY_RULES)) if (!ok(e?.[key])) problems.push(`${list}[${i}].${key} is invalid`);
      for (const key of Object.keys(e ?? {})) if (!(key in ENTRY_RULES)) problems.push(`${list}[${i}]: unexpected ${key}`);
      if (isDate(e?.releaseTimestamp) && stampOf(new Date(e.releaseTimestamp).toISOString()) !== e.version) problems.push(`${list}[${i}]: version and releaseTimestamp disagree`);
    });
    if (new Set(rec[list].map((e) => e?.digest)).size !== rec[list].length) problems.push(`${list} repeats a digest`);
  }
  if (!problems.length) {
    const inHistory = new Set(rec.history.map((e) => JSON.stringify(e)));
    if (rec.releases.some((e) => !inHistory.has(JSON.stringify(e)))) problems.push('releases holds an entry that is not in history');
  }
  return problems;
}

// ── The registries ───────────────────────────────────────────────────────────────────────────────

/** Anonymous reads of any v2 registry, plus Docker Hub's tag API, the only source of a push time. */
export function registryClient({ fetchImpl = fetch } = {}) {
  const tokens = new Map();
  const get = (url, init = {}) => fetchImpl(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });

  async function anonymousToken(challenge, what) {
    const field = (name) => new RegExp(`${name}="([^"]+)"`).exec(challenge ?? '')?.[1];
    const realm = field('realm');
    if (!realm) throw new Error(`${what} → 401 with no bearer challenge`);
    const url = new URL(realm);
    for (const name of ['service', 'scope']) if (field(name)) url.searchParams.set(name, field(name));
    const res = await get(url.href);
    if (!res.ok) throw new Error(`${url.host} token → ${res.status}`);
    const body = await res.json();
    return body.token ?? body.access_token;
  }

  async function ask({ registry, repository }, kind, reference, method) {
    const host = registry === 'docker.io' ? 'registry-1.docker.io' : registry;
    const url = `https://${host}/v2/${repository}/${kind}/${reference}`;
    const what = `${host} ${kind}/${reference.slice(0, 19)}`;
    const key = `${host}/${repository}`;
    const send = () => get(url, { method, headers: { Accept: INDEX_ACCEPT, ...(tokens.has(key) ? { Authorization: `Bearer ${tokens.get(key)}` } : {}) } });
    let res = await send();
    if (res.status === 401) {
      tokens.set(key, await anonymousToken(res.headers.get('www-authenticate'), what));
      res = await send();
    }
    return { res, what };
  }
  // HEAD, not GET: it carries the digest header, and Docker Hub does not count it as a pull.
  const headManifest = (pin, reference) => ask(pin, 'manifests', reference, 'HEAD');
  async function getJson(pin, kind, reference) {
    const { res, what } = await ask(pin, kind, reference, 'GET');
    if (!res.ok) throw new Error(`${what} → ${res.status}`);
    return res.json();
  }

  return {
    /** The tag's current index digest, and when it was pushed if the registry says. */
    async resolveTag(pin) {
      let digest;
      let pushedAt = null;
      if (pin.registry === 'docker.io') {
        const [namespace, ...repo] = pin.repository.split('/');
        const res = await get(`https://hub.docker.com/v2/namespaces/${namespace}/repositories/${repo.join('/')}/tags/${pin.tag}`);
        if (!res.ok) throw new Error(`hub.docker.com tags/${pin.tag} → ${res.status}`);
        ({ digest, tag_last_pushed: pushedAt = null } = await res.json());
      } else {
        const { res, what } = await headManifest(pin, pin.tag);
        if (!res.ok) throw new Error(`${what} → ${res.status}`);
        digest = res.headers.get('docker-content-digest');
      }
      if (!DIGEST.test(digest ?? '')) throw new Error(`the registry returned no index digest (${JSON.stringify(digest ?? null)})`);
      return { digest, pushedAt };
    },
    /** Does the registry still serve this digest? Only a 404 says no; any other failure is an error. */
    async isServed(pin, digest) {
      const { res, what } = await headManifest(pin, digest);
      if (res.status === 404) return false;
      if (!res.ok) throw new Error(`${what} → ${res.status}`);
      return true;
    },
    /** When the pinned image was built: index → its linux/amd64 manifest → the config blob's `created`. */
    async createdAt(pin) {
      let manifest = await getJson(pin, 'manifests', pin.digest);
      if (manifest.manifests) {
        const amd64 = manifest.manifests.find((m) => m.platform?.os === 'linux' && m.platform?.architecture === 'amd64');
        if (!amd64) throw new Error('the index has no linux/amd64 image');
        manifest = await getJson(pin, 'manifests', amd64.digest);
      }
      const { created } = await getJson(pin, 'blobs', manifest.config?.digest ?? '');
      if (!isDate(created)) throw new Error(`the image config has no build time (${JSON.stringify(created ?? null)})`);
      return created;
    },
  };
}

// ── The data branch ──────────────────────────────────────────────────────────────────────────────

const SEED_README = `# Digest record (generated)

Written only by the dependency bot (\`scripts/digest-recorder.mjs\` on \`main\`, feature 121, item #1313).
One file per pinned image tag: \`history\` is append-only, \`releases\` is what Renovate reads.
Do not edit or merge this branch. How it works: \`docs/runbooks/renovate.md\` on \`main\`.
`;

/** The data branch through the forge API. The token travels in a header, never in argv or a message. */
export function forgeClient({ server, repository, token, bot, fetchImpl = fetch }) {
  const root = server.replace(/\/+$/, '');
  const call = async (method, path, payload) => {
    const res = await fetchImpl(`${root}/api/v1${path}`, {
      method,
      headers: { Authorization: `token ${token}`, 'Content-Type': 'application/json' },
      body: payload ? JSON.stringify(payload) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (method === 'GET' && res.status === 404) return null;
    if (!res.ok) throw new Error(`forge ${method} ${path.replace(/\?.*/, '')} → ${res.status}`);
    return res.json();
  };
  const repo = `/repos/${repository}`;
  return {
    /** The branch's head sha, or null when the branch does not exist yet. */
    head: async () => (await call('GET', `${repo}/branches/${RECORD_BRANCH}`))?.commit?.id ?? null,
    /** Author logins of the newest commits; null for an author the forge knows no account for. */
    recentAuthors: async (head) =>
      ((await call('GET', `${repo}/commits?sha=${head}&limit=50&stat=false&files=false&verification=false`)) ?? []).map((c) => c?.author?.login ?? null),
    async readFile(path, head) {
      const file = await call('GET', `${repo}/contents/${path}?ref=${head}`);
      return file && { text: Buffer.from(file.content, 'base64').toString('utf8'), sha: file.sha };
    },
    /**
     * All files in one commit. This forge's endpoint takes no expected branch head, so the base is pinned
     * per file: an update names the blob it was computed from, a create fails if the path now exists.
     * Either way a concurrent write is refused (409/422) and reported, never merged over.
     */
    commit: ({ message, files }) =>
      call('POST', `${repo}/contents`, {
        branch: RECORD_BRANCH,
        message,
        files: files.map(({ path, text, sha }) => ({
          operation: sha ? 'update' : 'create', path, content: Buffer.from(text).toString('base64'), ...(sha ? { sha } : {}),
        })),
      }),
    /**
     * Create the branch with a history of its own. The API can only branch FROM a branch, which would give
     * the record all of main's files and commits, so the root commit is pushed with git. Never forced: if
     * the branch exists after all, the push is refused.
     */
    async seed() {
      const user = await call('GET', '/user');
      if (user?.login !== bot || !user.email) throw new Error(`the token is not ${bot}'s, or the account has no email`);
      const cwd = mkdtempSync(join(tmpdir(), 'digest-record-'));
      try {
        const git = botGit({ cwd, server: root, user: bot, token });
        git('init', '--quiet', `--initial-branch=${RECORD_BRANCH}`);
        writeFileSync(join(cwd, 'README.md'), SEED_README);
        git('add', 'README.md');
        git('-c', `user.name=${bot}`, '-c', `user.email=${user.email}`, 'commit', '--quiet', '-m', 'chore(deps): start the digest record (item #1313)');
        git('push', '--quiet', `${root}/${repository}.git`, `HEAD:refs/heads/${RECORD_BRANCH}`);
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    },
  };
}

// ── One run ──────────────────────────────────────────────────────────────────────────────────────

/** Item #1336: the verified commit, as the step output `ref` that renovate.yml puts in the record's URL. */
export function writeRefOutput(ref, env = process.env) {
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `ref=${ref}\n`);
}

async function pool(items, work) {
  const queue = [...items];
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item);
  }));
}

/** The run log with `entry` first. Text that is not a run log starts a new one: it is a report, not the record. */
function appendRun(text, entry) {
  let runs = [];
  try {
    const old = JSON.parse(text).runs;
    if (Array.isArray(old)) runs = old;
  } catch {
    // No log yet, or not JSON.
  }
  return { runs: [entry, ...runs].slice(0, RUNS_KEPT) };
}

/**
 * Record every pinned tag. Resolves to the exit code; every outside effect is injected.
 * `forge` is null for a dry run with no token, which then compares with an empty record.
 */
export async function record({ pins, forge, registry, bot, now = new Date(), dryRun = false, log = console.log, setRef = writeRefOutput }) {
  const warn = (what, err) => log(`::warning::digest-recorder: ${what}: ${err.message}`);
  const serveRef = (ref) => {
    if (ref) {
      setRef(ref);
      log(`digest-recorder: Renovate reads ${RECORD_BRANCH} at ${ref}`);
    } else {
      log(`digest-recorder: no verified commit${broken.length ? ` (${broken.join(', ')} not valid)` : ''} — Renovate reads no record this run`);
    }
  };
  let broken = [];
  let head = null;
  try {
    head = forge ? await forge.head() : null;
    if (forge && head === null && !dryRun) {
      await forge.seed();
      log(`created ${RECORD_BRANCH}`);
      head = await forge.head();
      if (head === null) throw new Error('the branch is missing after it was created');
    }
    if (head !== null) {
      const authors = await forge.recentAuthors(head);
      const foreign = authors.filter((a) => a !== bot);
      if (!authors.length || foreign.length) {
        throw new Error(`recent commits are not all ${bot}'s (${[...new Set(foreign)].join(', ') || 'none listed'}); nothing recorded until a person has checked the branch`);
      }
    }
  } catch (err) {
    warn(RECORD_BRANCH, err);
    log(`digest-recorder: no verified commit — Renovate reads no record this run`);
    return 1;
  }

  const byImage = Map.groupBy(pins, (p) => p.image);
  const files = [];
  const errors = [];
  // Item #1336: a stored file that is not JSON or breaks the contract is on the branch Renovate reads. Then no
  // commit is served at all, the one this run writes included, because it still holds that file.
  broken = [];
  await pool([...byImage.keys()].sort(), async (image) => {
    const group = byImage.get(image);
    const path = recordPath(group[0]);
    try {
      const stored = head === null ? null : await forge.readFile(path, head);
      let previous = null;
      if (stored) {
        try {
          previous = JSON.parse(stored.text);
        } catch {
          broken.push(path);
          throw new Error(`${path} is not valid JSON`);
        }
        const invalid = validateRecord(previous);
        if (invalid.length) {
          broken.push(path);
          throw new Error(`${path} breaks the record contract: ${invalid[0]}`);
        }
      }
      const current = await registry.resolveTag(group[0]);
      const next = await updateRecord(previous, { image, pins: group, current, isServed: (digest) => registry.isServed(group[0], digest), now });
      const invalid = validateRecord(next);
      if (invalid.length) throw new Error(`refusing to write an invalid record: ${invalid[0]}`);
      const changed = JSON.stringify(next) !== JSON.stringify(previous);
      if (changed) files.push({ path, text: `${JSON.stringify(next, null, 2)}\n`, sha: stored?.sha ?? null });
      const { version } = next.history.find((e) => e.digest === current.digest);
      log(`${changed ? 'recorded' : 'unchanged'} ${image} ${current.digest.slice(0, 19)} ${version}`);
    } catch (err) {
      errors.push({ image, reason: err.message.slice(0, 200) });
      log(`error ${image} - -`);
      warn(image, err);
    }
  });

  const changed = files.length;
  let logged = true;
  if (!dryRun) {
    errors.sort((a, b) => (a.image < b.image ? -1 : 1));
    const outcome = !errors.length ? 'ok' : errors.length < byImage.size ? 'partial' : 'failed';
    try {
      const stored = await forge.readFile(RUNS_PATH, head);
      const next = appendRun(stored?.text, { at: isoSeconds(now), outcome, recorded: changed, errors });
      files.push({ path: RUNS_PATH, text: `${JSON.stringify(next, null, 2)}\n`, sha: stored?.sha ?? null });
    } catch (err) {
      logged = false;
      warn(RUNS_PATH, err);
    }
  }
  // Item #1336: the commit Renovate reads is the one checked here (renovate.yml passes it as `ref`), never the
  // branch by name, so a commit pushed after this check, or one this check refused, is not read.
  let served = head;
  if (files.length && !dryRun) {
    files.sort((a, b) => (a.path < b.path ? -1 : 1));
    try {
      const res = await forge.commit({ message: `chore(deps): record ${changed} image digest change(s) (item #1313)`, files });
      served = res?.commit?.sha ?? null;
      if (!served) warn(RECORD_BRANCH, new Error('the forge did not name the commit it wrote'));
    } catch (err) {
      warn(`writing ${files.length} file(s) to ${RECORD_BRANCH}`, err);
      // The head was verified and every file read from it is valid: Renovate still reads that.
      serveRef(broken.length ? null : head);
      return 1;
    }
  }
  serveRef(broken.length ? null : served);
  log(`digest-recorder: ${byImage.size} image(s), ${changed} changed, ${errors.length} failed${dryRun ? ' (dry run: nothing written)' : ''}`);
  return errors.length || !logged ? 1 : 0;
}

// ── The stamps in the repository's own files ─────────────────────────────────────────────────────

/** `text` with every pin's stamp line set to `stampFor(pin)`; null leaves that pin alone. Only stamp lines change. */
export function restampText(text, path, stampFor) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  // Bottom up, so an inserted line does not move the pins still to be done.
  for (const pin of findPins(text, path).reverse()) {
    const stamp = stampFor(pin);
    if (stamp === null) continue;
    const at = pin.line - 1;
    const line = `${/^\s*/.exec(lines[at])[0]}# renovate-matured: ${stamp}`;
    const hasLine = /^\s*# renovate-matured:/.test(lines[at - 1] ?? '');
    lines.splice(hasLine ? at - 1 : at, hasLine ? 1 : 0, line);
  }
  return lines.join(eol);
}

/**
 * Reads the data branch's files through git, with whatever credential origin already has: a developer's own, or Renovate's
 * clone, whose post-upgrade commands are given no token. Resolves to a file's text, or null when the branch has
 * no such file. Throws when the branch cannot be fetched.
 */
export function gitBranchReader(root) {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  const ref = `refs/remotes/origin/${RECORD_BRANCH}`;
  let paths = null;
  return async (path) => {
    if (!paths) {
      try {
        git('fetch', '--quiet', 'origin', `+refs/heads/${RECORD_BRANCH}:${ref}`);
      } catch {
        throw new Error(`cannot fetch ${RECORD_BRANCH} from origin`);
      }
      paths = new Set(git('ls-tree', '-r', '--name-only', ref).split('\n'));
    }
    return paths.has(path) ? git('show', `${ref}:${path}`) : null;
  };
}

/** One image's record from the data branch, checked against its contract, or null when it has none. */
export function gitRecordReader(root, read = gitBranchReader(root)) {
  return async (path) => {
    const text = await read(path);
    if (text === null) return null;
    const rec = JSON.parse(text);
    const broken = validateRecord(rec);
    if (broken.length) throw new Error(`${path} breaks the record contract: ${broken[0]}`);
    return rec;
  };
}

/** Make every pin's stamp match its digest. Resolves to the exit code; every outside effect is injected. */
export async function restamp({ root, files = [], write = false, excluded, readRecord, createdAt, now = new Date(), log = console.log }) {
  const known = listPinFiles(root);
  const unknown = files.filter((f) => !known.includes(f));
  if (unknown.length) {
    log(`::warning::digest-recorder: not a Dockerfile or compose file of this repository: ${unknown.join(', ')}`);
    return 1;
  }
  const texts = new Map((files.length ? files : known).map((path) => [path, readFileSync(join(root, path), 'utf8')]));
  const pins = [...texts].flatMap(([path, text]) => findPins(text, path)).filter((p) => !excluded.has(p.image));
  const key = (p) => `${p.image}@${p.digest}`;
  const stamps = new Map();
  let failed = 0;
  try {
    if (pins.length) await readRecord(recordPath(pins[0]));
  } catch (err) {
    log(`::warning::digest-recorder: ${err.message}; nothing restamped`);
    return 1;
  }
  await pool([...new Map(pins.map((p) => [key(p), p])).values()], async (p) => {
    try {
      const recorded = (await readRecord(recordPath(p)))?.history.find((e) => e.digest === p.digest);
      if (recorded) {
        stamps.set(key(p), recorded.version);
        return;
      }
      const built = new Date(await createdAt(p));
      stamps.set(key(p), stampOf(isoSeconds(built < now ? built : now)));
    } catch (err) {
      failed++;
      log(`::warning::digest-recorder: ${p.image} ${p.digest.slice(0, 19)}: ${err.message}`);
    }
  });
  let changed = 0;
  for (const [path, text] of texts) {
    const next = restampText(text, path, (p) => {
      const stamp = stamps.get(key(p)) ?? null;
      if (stamp !== null && stamp !== p.stamp) {
        changed++;
        log(`${path}:${p.line} ${p.image} ${p.stamp ?? '(no stamp)'} → ${stamp}`);
      }
      return stamp;
    });
    if (write && next !== text) writeFileSync(join(root, path), next);
  }
  log(`digest-recorder: ${pins.length} pin(s), ${changed} stamp(s) ${write ? 'written' : 'to change'}, ${failed} image(s) failed`);
  return failed || (changed && !write) ? 1 : 0;
}

// ── The command line ─────────────────────────────────────────────────────────────────────────────

/** Rejects anything it does not know, a bare invocation included: this script writes to the forge. */
export function resolveCommand(argv) {
  if (wantsHelp(argv)) return { command: 'help' };
  const { flags, positionals: [command, ...files] } = partitionArgs(argv, { accepted: ACCEPTED_FLAGS, maxPositionals: Infinity, usage: USAGE });
  const only = (flag) => {
    const other = [...flags].find((f) => f !== flag);
    if (other) throw new ArgvError(`${command} does not take ${other}\n\n${USAGE}`);
    return flags.has(flag);
  };
  if (command === 'record' && !files.length) return { command, dryRun: only('--dry-run') };
  if (command === 'restamp') return { command, write: only('--write'), files };
  throw new ArgvError(`${argv.join(' ') || 'no command'}: expected \`record\` or \`restamp\`\n\n${USAGE}`);
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  let cmd;
  try {
    cmd = resolveCommand(argv);
  } catch (err) {
    dieOnArgvError(err, { hard: false });
    return 2;
  }
  if (cmd.command === 'help') {
    console.log(USAGE);
    return 0;
  }
  const excluded = readExclusions(REPO_ROOT);
  if (cmd.command === 'restamp') {
    return restamp({
      root: REPO_ROOT, files: cmd.files, write: cmd.write, excluded,
      readRecord: gitRecordReader(REPO_ROOT), createdAt: registryClient().createdAt,
    });
  }
  const { RENOVATE_TOKEN: token, GITHUB_SERVER_URL: server, GITHUB_REPOSITORY: repository } = env;
  if (!cmd.dryRun && !(token && server && repository)) {
    console.error('::warning::digest-recorder: RENOVATE_TOKEN, GITHUB_SERVER_URL and GITHUB_REPOSITORY must all be set');
    return 1;
  }
  const bot = dependencyBot(REPO_ROOT);
  return record({
    pins: readPins(REPO_ROOT).filter((p) => !excluded.has(p.image)),
    forge: token && server && repository ? forgeClient({ server, repository, token, bot }) : null,
    registry: registryClient(),
    bot,
    dryRun: cmd.dryRun,
  });
}

if (isMain(import.meta.url)) process.exitCode = await main();
