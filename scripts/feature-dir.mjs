#!/usr/bin/env node
// feature-dir.mjs: which spec folder is this branch's? (feature 108; contracts/backlog-cli.md "The feature-dir hook";
// research R4). Run by the mandatory before_plan hook (.claude/skills/speckit-mcm-feature-dir/) and, with --print, by
// the stage hook (.claude/skills/speckit-mcm-spec-stage/).
//
// WHY. Spec Kit finds the feature folder ONLY from SPECIFY_FEATURE_DIRECTORY or .specify/feature.json; it has no branch
// fallback. MCM tracked feature.json until feature 108, so every branch cut from main carried main's pointer to the
// PREVIOUS feature: a spec published from Claude Desktop would have been planned as the wrong feature. The file is now
// untracked (Spec Kit's own intent), and this resolver puts the branch ahead of it.
//
// ORDER (MCM differs from BELAY's feature-dir.mjs, which trusts feature.json first):
//   1. SPECIFY_FEATURE_DIRECTORY set: use it.
//   2. The branch names its folder by BELAY's shared rule (scripts/lib/spec-for-branch.mjs; feature 110): a specs/
//      folder with a spec.md named exactly like the branch's last segment, else the one with its feature number
//      (`108-x`, `chore/108-x`); .specify/feature.json is (re)written in Spec Kit's compact format when missing or
//      different. Two folders with that number and no exact name: refused, since neither can be assumed.
//   3. .specify/feature.json naming a folder whose spec.md exists: use it.
//   4. Otherwise refused, writing nothing.
// It never edits a tracked file and never runs Spec Kit's scripts.
//
// Usage: node scripts/feature-dir.mjs [--print]
//   --print  print only the resolved folder (for a caller to capture) and write nothing
// Exit codes: 0 resolved · 2 cannot tell which spec, or bad arguments
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMain } from './lib/is-main.mjs';
import { featureKey, specForBranch } from './lib/spec-for-branch.mjs';

const SPEC_DIR = /^specs\/[A-Za-z0-9._-]+$/;
const USAGE = 'Usage: node scripts/feature-dir.mjs [--print]';

export class FeatureDirError extends Error {}

const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

/** The folder names under root's specs/ that hold a spec.md. */
function specFolders(root) {
  let names = [];
  try { names = readdirSync(join(root, 'specs')); } catch { return []; }
  return names.filter((n) => existsSync(join(root, 'specs', n, 'spec.md')));
}

function readFeatureJson(path) {
  try { return String(JSON.parse(readFileSync(path, 'utf8')).feature_directory ?? '').replace(/\/$/, ''); } catch { return null; }
}

/** { featureDir, source: 'env'|'branch'|'feature.json', wrote }, or a FeatureDirError. `write: false` never writes. */
export function resolveFeatureDir({ cwd = process.cwd(), env = process.env, write = true } = {}) {
  if (env.SPECIFY_FEATURE_DIRECTORY) return { featureDir: env.SPECIFY_FEATURE_DIRECTORY.replace(/\/$/, ''), source: 'env', wrote: false };
  let root;
  try { root = git(cwd, ['rev-parse', '--show-toplevel']); } catch { throw new FeatureDirError('not inside a git repository'); }
  const fj = join(root, '.specify', 'feature.json');
  const current = existsSync(fj) ? readFeatureJson(fj) : null;

  let branch = '';
  try { branch = git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']); } catch { /* no branch */ }
  const onBranch = branch && branch !== 'HEAD';
  const number = onBranch ? featureKey(branch.split('/').pop()) : null;
  const found = onBranch ? specForBranch(branch, specFolders(root)) : { none: true };
  if (found.ambiguous) {
    throw new FeatureDirError(`cannot tell which spec to plan: branch ${branch} is feature ${number}, and more than one folder has that number (${found.ambiguous.map((f) => `specs/${f}`).join(', ')}). Set SPECIFY_FEATURE_DIRECTORY=<one of them>`);
  }
  if (found.folder) {
    const dir = `specs/${found.folder}`;
    if (current === dir || !write) return { featureDir: dir, source: 'branch', wrote: false };
    if (!existsSync(join(root, '.specify'))) throw new FeatureDirError('this repository has no .specify folder');
    writeFileSync(fj, JSON.stringify({ feature_directory: dir }));
    return { featureDir: dir, source: 'branch', wrote: true };
  }
  if (current && SPEC_DIR.test(current) && existsSync(join(root, current, 'spec.md'))) {
    return { featureDir: current, source: 'feature.json', wrote: false };
  }
  const why = !branch || branch === 'HEAD' ? 'HEAD is not on a branch'
    : !number ? `branch ${branch} has no leading feature number`
      : `no specs/${number}-*/spec.md exists on branch ${branch}`;
  throw new FeatureDirError(`cannot tell which spec to plan: ${why}, and no .specify/feature.json names an existing spec. Check out the feature branch, or set SPECIFY_FEATURE_DIRECTORY=specs/<NNN-slug>`);
}

export async function main(argv, { cwd = process.cwd(), env = process.env, log = console.log, error = console.error } = {}) {
  const print = argv.length === 1 && argv[0] === '--print';
  if (argv.length && !print) { error(USAGE); return 2; }
  try {
    const r = resolveFeatureDir({ cwd, env, write: !print });
    if (print) { log(r.featureDir); return 0; }
    const from = r.source === 'branch'
      ? `from branch ${git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])}${r.wrote ? '; wrote .specify/feature.json' : ''}`
      : r.source === 'env' ? 'from SPECIFY_FEATURE_DIRECTORY' : 'from .specify/feature.json';
    log(`feature directory: ${r.featureDir} (${from})`);
    return 0;
  } catch (e) {
    if (!(e instanceof FeatureDirError)) throw e;
    error(`feature-dir: ${e.message}; nothing was written`);
    return 2;
  }
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
