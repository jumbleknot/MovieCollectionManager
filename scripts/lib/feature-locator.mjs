// The feature locator (feature 108; contracts/feature-merged.md "Locating the proposal" and "Full or partial").
//
// MCM differs from BELAY here: a feature's several pull requests (`108-x`, `108-x-outcomes`, `chore/108-y`) all map to
// ONE spec folder, found by the branch's LEADING FEATURE NUMBER, not by the branch's last segment. And the PR title's
// suffix decides whether a merge closes the proposal (`[Full Feature]`) or only reports a partial merge.
//
// No I/O of its own: `git(args) → stdout` and `call(path) → parsed JSON` are injected, so feature-merged.mjs,
// feature-outcomes.mjs and their tests share one implementation.

/**
 * The branch's leading three-digit feature number, after any `<type>/` prefix: `108-x` and `chore/108-x` → '108'.
 * `chore/1129-x` → null: an item number is four digits, and `^\d{3}-` needs the dash right after three.
 */
export function featureNumberOf(branch) {
  const last = String(branch ?? '').split('/').pop();
  const m = /^(\d{3})-/.exec(last);
  return m ? m[1] : null;
}

/** The one `specs/<number>-*\/` folder with a spec.md at `sha`: `{ folder }`, or `{ reason }` (none, two, unlistable). */
export function specFolderAt({ git, sha, number }) {
  let listing;
  try { listing = git(['ls-tree', '-r', '--name-only', sha, '--', 'specs/']); } catch (e) {
    return { reason: `specs/ at ${String(sha).slice(0, 7)} could not be listed (${String(e?.message ?? e).split('\n')[0].slice(0, 160)})` };
  }
  const want = new RegExp(`^specs/(${number}-[^/]+)/spec\\.md$`);
  const folders = String(listing).split('\n').map((p) => want.exec(p.trim())).filter(Boolean).map((m) => `specs/${m[1]}/`);
  if (folders.length === 1) return { folder: folders[0] };
  if (folders.length === 0) return { reason: `no specs/${number}-*/spec.md at ${String(sha).slice(0, 7)}` };
  return { reason: `more than one spec folder for feature ${number}: ${folders.join(', ')}` };
}

/**
 * The pull request merged as `sha`: `{ number, title, branch }`, or null when it was not a pull-request merge.
 * The forge's `/commits/{sha}/pull` first; on 404, the merge subject Forgejo writes:
 * `Merge pull request '<title>' (#<n>) from <branch> into <base>`.
 */
export async function mergedPull({ call, git, repoPath, sha }) {
  try {
    const pr = await call(`${repoPath}/commits/${sha}/pull`);
    // forge-pr.mjs deletes the branch at merge; then head.ref is `refs/pull/<n>/head` and the branch is only in
    // head.label (BELAY measured 2026-11-28). A fork's label is `owner:branch`.
    const ref = pr?.head?.ref ?? '';
    const branch = ref && !ref.startsWith('refs/') ? ref : String(pr?.head?.label ?? '').split(':').pop();
    if (pr?.number && branch) return { number: pr.number, title: String(pr.title ?? ''), branch };
  } catch (e) { if (e?.status !== 404) throw e; }
  let subject = '';
  try { subject = String(git(['log', '-1', '--format=%s', sha])).trim(); } catch { /* no history */ }
  const m = /^Merge pull request '(.*)' \(#(\d+)\) from (\S+) into \S+$/.exec(subject);
  return m ? { number: Number(m[2]), title: m[1], branch: m[3] } : null;
}

/** The PR title's trailing suffix: 'full' (`[Full Feature]`), 'partial' (`[Partial Feature]`) or 'none'. */
export function titleSuffix(title) {
  const t = String(title ?? '').trimEnd();
  if (t.endsWith('[Full Feature]')) return 'full';
  if (t.endsWith('[Partial Feature]')) return 'partial';
  return 'none';
}
