// Feature 114 (research R7): the lines a pull request adds or modifies, per file.
//
// `git diff --unified=0 --find-renames --diff-filter=AMR <merge-base> <head>`: only added, modified
// and renamed files; a pure rename has no hunks, so moved lines are not "changed"; a deletion adds
// no `+` line. The base is the MERGE-BASE, so changes main made after the branch point are not this
// PR's. JS/TS blank and comment-only lines are dropped here; for every language the LCOV then decides
// what is executable (a changed line no tier lists is not an executable line).
import { execFileSync } from 'node:child_process';

const JS_TS = /\.(?:[cm]?[jt]sx?)$/;

/** Is this added JS/TS line blank or comment-only? `state.inBlock` carries a block comment across lines. */
function commentOnly(text, state) {
  let t = text.trim();
  if (state.inBlock) {
    const close = t.indexOf('*/');
    if (close === -1) return true;
    state.inBlock = false;
    t = t.slice(close + 2).trim();
    if (t === '') return true;
  }
  if (t === '' || t.startsWith('//')) return true;
  if (t.startsWith('*')) return true; // ` * middle`, ` */`
  if (t.startsWith('/*')) {
    const close = t.indexOf('*/', 2);
    if (close === -1) {
      state.inBlock = true;
      return true;
    }
    return t.slice(close + 2).trim() === '';
  }
  return false;
}

/** Map<file, Set<line>> from unified diff text (`--unified=0`). */
export function parseDiff(text) {
  const out = new Map();
  let file = null;
  let line = 0;
  let state = { inBlock: false };
  for (const raw of text.split('\n')) {
    if (raw.startsWith('diff --git ')) {
      file = null;
      continue;
    }
    if (raw.startsWith('+++ ')) {
      const target = raw.slice(4).trim();
      file = target === '/dev/null' ? null : target.replace(/^b\//, '');
      state = { inBlock: false };
      continue;
    }
    if (raw.startsWith('--- ')) continue;
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (hunk) {
      line = Number(hunk[1]);
      state = { inBlock: false };
      continue;
    }
    if (!file) continue;
    if (raw.startsWith('+')) {
      const text = raw.slice(1);
      if (!(JS_TS.test(file) && commentOnly(text, state))) {
        if (!out.has(file)) out.set(file, new Set());
        out.get(file).add(line);
      }
      line += 1;
    }
    // `-` lines and `\ No newline` markers do not advance the new-file line number.
  }
  return out;
}

/** The changed lines between the merge-base of `base` and `head`, as Map<file, Set<line>>. */
export function changedLines({ base, head = 'HEAD', cwd = process.cwd() }) {
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const mergeBase = git('merge-base', base, head).trim();
  return parseDiff(git('diff', '--unified=0', '--find-renames', '--diff-filter=AMR', '--no-color', mergeBase, head));
}
