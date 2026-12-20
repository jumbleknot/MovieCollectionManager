// Lockfile diff — which packages a lock-file refresh actually moved (item #1304).
//
// WHY THIS EXISTS. A Renovate lock-file-maintenance PR refreshes every lockfile at once (7 files and ~5,800 lines in
// PR #1288) and its body lists none of the transitive moves. When it is red on its own change, the person who has to
// fix it starts by hunting through thousands of lines for the package that broke a gate: on 2026-12-19 that was
// expo-server (pnpm, `affected`) and then langchain-core (uv, `app-e2e`), found one at a time. This module turns two
// versions of a lockfile into the short list of name → version moves, so the controller can post it on the PR the
// first time it records the head as `failed`.
//
// Pure and offline: text in, rows out. Three formats, read line by line rather than through a YAML/TOML parser (the
// pnpm lock is several MB and only its package keys matter):
//   - pnpm-lock.yaml (v9): keys of every `packages:` section (`  'name@version':`); directs are the importers' keys.
//   - uv.lock and Cargo.lock: `[[package]]` blocks with `name = "…"` / `version = "…"`; directs are the dependencies of
//     the workspace's own packages (uv: `source = { editable|virtual … }`; cargo: a package with no `source`).

const PNPM_KEY = /^ {2}'?((?:@[^@\s'/]+\/)?[^@\s'(]+)@([^('\s:]+)/;

/** pnpm-lock.yaml → { versions: Map<name, Set<version>>, direct: Set<name> }. */
export function parsePnpmLock(text) {
  const versions = new Map();
  const direct = new Set();
  let section = null;
  for (const line of String(text ?? '').split('\n')) {
    if (/^\S/.test(line)) {
      section = line.replace(/:\s*$/, '');
      continue;
    }
    if (section === 'packages') {
      const m = PNPM_KEY.exec(line);
      if (m) add(versions, m[1], m[2]);
    } else if (section === 'importers') {
      const m = /^ {6}'?([^'\s:][^':]*)'?:\s*$/.exec(line);
      if (m) direct.add(m[1]);
    }
  }
  return { versions, direct };
}

/** uv.lock or Cargo.lock → { versions, direct }. */
export function parseTomlLock(text) {
  const versions = new Map();
  const direct = new Set();
  const blocks = String(text ?? '').split(/^\[\[package\]\]\s*$/m).slice(1);
  for (const block of blocks) {
    const body = block.split(/^\[/m)[0]; // the block's own keys, before its sub-tables
    const name = /^name = "([^"]+)"/m.exec(body)?.[1];
    const version = /^version = "([^"]+)"/m.exec(body)?.[1];
    if (!name || !version) continue;
    const source = /^source = (.*)$/m.exec(body)?.[1];
    const own = source === undefined || /editable|virtual/.test(source);
    if (own) {
      // The workspace's own package is not an update; what it names, dev and optional groups included, is direct.
      // uv writes `{ name = "x", marker = "…" }` (a marker is a quoted string too, so match `name = ` only);
      // cargo writes bare `"x"` or `"x 1.2.3"` lines.
      const rest = block.slice(block.indexOf('\n', block.search(/^version = /m)));
      const uv = /\{ name = "/.test(rest);
      const re = uv ? /\{ name = "([^"]+)"/g : /^\s+"([^"\s]+)(?: [^"]*)?",?\s*$/gm;
      for (const m of rest.matchAll(re)) direct.add(m[1]);
      continue;
    }
    add(versions, name, version);
  }
  return { versions, direct };
}

function add(map, name, version) {
  if (!map.has(name)) map.set(name, new Set());
  map.get(name).add(version);
}

/** The parser for a lockfile path, or null when it is not one this module reads. */
export function parserFor(path) {
  if (/(^|\/)pnpm-lock\.yaml$/.test(path)) return parsePnpmLock;
  if (/(^|\/)(uv|Cargo)\.lock$/.test(path)) return parseTomlLock;
  return null;
}

const nums = (v) => String(v).replace(/^v/, '').split(/[.+-]/).map((x) => Number.parseInt(x, 10));

/** major / minor / patch / other for one version move (a 0.x minor counts as major: it is semver-breaking). */
export function moveClass(from, to) {
  const a = nums(from);
  const b = nums(to);
  if (a.some(Number.isNaN) || b.some(Number.isNaN) || a.length < 2 || b.length < 2) return 'other';
  if (a[0] !== b[0]) return 'major';
  if (a[1] !== b[1]) return a[0] === 0 ? 'major' : 'minor';
  if ((a[2] ?? 0) !== (b[2] ?? 0)) return a[0] === 0 && a[1] === 0 ? 'major' : 'patch';
  return 'other';
}

const RANK = { major: 0, minor: 1, patch: 2, other: 3, added: 4, removed: 5 };

/**
 * Two parsed lockfiles → the moves, most likely culprit first: direct before transitive, then major, minor, patch,
 * other, added, removed, then by name. A name whose version set did not change is not a row.
 */
export function diffLocks(before, after) {
  const rows = [];
  const names = new Set([...before.versions.keys(), ...after.versions.keys()]);
  for (const name of names) {
    const a = [...(before.versions.get(name) ?? [])].sort(cmpVersion);
    const b = [...(after.versions.get(name) ?? [])].sort(cmpVersion);
    if (a.join() === b.join()) continue;
    let cls;
    // A set that only gained or lost a version is a duplicate appearing or going away, not a move of the package.
    if (a.every((v) => b.includes(v))) cls = 'added';
    else if (b.every((v) => a.includes(v))) cls = 'removed';
    else cls = moveClass(a.at(-1), b.at(-1));
    rows.push({ name, from: a, to: b, cls, direct: after.direct.has(name) || before.direct.has(name) });
  }
  return rows.sort((x, y) => (y.direct - x.direct) || (RANK[x.cls] - RANK[y.cls]) || x.name.localeCompare(y.name));
}

function cmpVersion(x, y) {
  const a = nums(x);
  const b = nums(y);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const d = (a[i] || 0) - (b[i] || 0);
    if (d) return d;
  }
  return String(x).localeCompare(String(y));
}

/** The idempotency marker of the report for one PR head. */
// Deliberately NOT the ledger's `dep-automerge: kind=` trailer shape, so no reader can mistake the report for a record.
export const reportMarker = (pr, head) => `<!-- dep-automerge-lockfile-diff pr=${pr} head=${head} -->`;

const cell = (vs) => (vs.length ? vs.map((v) => `\`${v}\``).join(', ') : '—');

/**
 * The PR comment. `files` is [{ path, rows }] or [{ path, error }]; at most `cap` rows per file, the rest counted.
 */
export function renderReport({ pr, head, contexts, files, cap = 25 }) {
  const out = [
    reportMarker(pr, head),
    `**Lockfile moves on \`${String(head).slice(0, 12)}\`**: this refresh is red on its own change (${contexts.length ? contexts.map((c) => `\`${c}\``).join(', ') : 'a required check'}). These are the packages whose resolved version changed, most likely culprit first in each file: direct dependencies, then majors (a 0.x minor counts as one), minors, patches, added, removed.`,
    '',
  ];
  for (const f of files) {
    if (f.error) {
      out.push(`**${f.path}**: not read (${f.error}).`, '');
      continue;
    }
    if (!f.rows.length) {
      out.push(`**${f.path}**: no package changed version.`, '');
      continue;
    }
    out.push(`**${f.path}** (${f.rows.length} moved)`, '', '| package | from | to | move |', '|---|---|---|---|');
    for (const r of f.rows.slice(0, cap)) out.push(`| ${r.direct ? `**${r.name}**` : r.name} | ${cell(r.from)} | ${cell(r.to)} | ${r.cls}${r.direct ? ', direct' : ''} |`);
    if (f.rows.length > cap) out.push(`| … ${f.rows.length - cap} more | | | |`);
    out.push('');
  }
  out.push('Bold names are direct dependencies. Posted once per head by the dependency automerge controller.');
  return out.join('\n');
}

/**
 * Post the report on a red lock-file-maintenance PR: the lockfiles it changes, read at its merge base and its head.
 * Called once per head, when the controller first records the head `failed`. Never throws: a report that cannot be
 * built or posted is logged, and the pass goes on (the `failed` record is the durable signal; this is triage help).
 * io: prFiles(n), readFileAt(path, ref) → text | null, postComment(n, body).
 */
export async function postLockfileReport({ io, dryRun = false, log = () => {} }, { p, contexts }) {
  try {
    const head = p.head.sha;
    const base = p.merge_base;
    if (!base) {
      log(`#${p.number}: no merge base, so no lockfile moves to report`);
      return false;
    }
    const paths = (await io.prFiles(p.number)).filter((f) => parserFor(f));
    if (!paths.length) return false;
    const files = [];
    for (const path of paths) {
      const parse = parserFor(path);
      try {
        const [before, after] = [await io.readFileAt(path, base), await io.readFileAt(path, head)];
        files.push({ path, rows: diffLocks(parse(before ?? ''), parse(after ?? '')) });
      } catch (err) {
        files.push({ path, error: String(err?.message ?? err).slice(0, 200) });
      }
    }
    const body = renderReport({ pr: p.number, head, contexts, files });
    const moved = files.reduce((n, f) => n + (f.rows?.length ?? 0), 0);
    if (dryRun) {
      log(`[dry-run] would post the lockfile moves on #${p.number}: ${moved} package(s) across ${files.length} lockfile(s)`);
      return false;
    }
    await io.postComment(p.number, body);
    log(`#${p.number}: posted the lockfile moves (${moved} package(s) across ${files.length} lockfile(s))`);
    return true;
  } catch (err) {
    log(`#${p.number}: lockfile moves not posted: ${err?.message ?? err}`);
    return false;
  }
}
