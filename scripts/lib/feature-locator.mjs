// The feature locator (feature 108; contracts/feature-merged.md "Locating the proposal" and "Full or partial").
//
// MCM differs from BELAY here: a feature's several pull requests (`108-x`, `108-x-outcomes`, `chore/108-y`) all map to
// ONE spec folder, found by the branch's LEADING FEATURE NUMBER, not by the branch's last segment. And the PR title's
// suffix decides whether a merge closes the proposal (`[Full Feature]`) or only reports a partial merge.
//
// No I/O of its own: `git(args) → stdout` and `call(path) → parsed JSON` are injected, so feature-merged.mjs,
// feature-outcomes.mjs and their tests share one implementation.
import { findProposalNumbers } from './proposal-marker.mjs';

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

/**
 * The run token first; the next token only when a call is refused with 401 or 403 (feature 108, A4). Feature 051
 * measured the run token unable to write issues, and BELAY 016 later measured it able, on the same forge; this order
 * works either way, and `used()` says which token each kind of call ended up using, so the first real close settles it
 * in its log. Any other failure is thrown at once: retrying a transport error with another token proves nothing.
 *
 * @param {(path: string, opts: object) => Promise<any>} request  `request(path, { method, body, token })`
 * @param {Array<[name: string, value: string|undefined]>} tokens  in order of preference
 */
export function tokenFallback(request, tokens) {
  const order = tokens.filter(([, v]) => typeof v === 'string' && v.trim() !== '');
  const used = { read: null, write: null, refused: [] };
  const call = async (path, opts = {}) => {
    if (!order.length) throw new Error(`no token: none of ${tokens.map(([n]) => n).join(', ')} is set`);
    const kind = !opts.method || opts.method === 'GET' ? 'read' : 'write';
    let last;
    for (const [name, token] of order) {
      try {
        const out = await request(path, { ...opts, token });
        used[kind] ??= name;
        return out;
      } catch (e) {
        last = e;
        if (e?.status !== 401 && e?.status !== 403) throw e;
        if (!used.refused.some((r) => r.name === name && r.kind === kind)) used.refused.push({ name, kind, status: e.status });
      }
    }
    throw last;
  };
  return { call, used: () => used };
}

/**
 * From a merge commit to the open proposal it is a merge of (contracts/feature-merged.md "Locating the proposal").
 * Returns `{ pr, number, folder, suffix }`, or `{ skip: <one log line> }` for every case where there is nothing to do.
 * The issue itself is checked by the caller (it decides what an open, closed or bot-managed issue means).
 */
export async function locateProposal({ call, git, repoPath, sha, who }) {
  const short = String(sha).slice(0, 7);
  const pr = await mergedPull({ call, git, repoPath, sha });
  if (!pr) return { skip: `${who}: ${short} is not a pull request merge; nothing to do` };
  const number = featureNumberOf(pr.branch);
  if (!number) return { skip: `${who}: pull request #${pr.number} (${pr.branch}) has no feature number in its branch, so it is not from a proposal; nothing to do` };
  const { folder, reason } = specFolderAt({ git, sha, number });
  if (!folder) return { skip: `${who}: pull request #${pr.number} (${pr.branch}) is not from a proposal: ${reason}; nothing to do` };
  let text = null;
  try { text = String(git(['show', `${sha}:${folder}spec.md`])); } catch { /* listed a moment ago; treated as absent */ }
  const nums = text === null ? [] : findProposalNumbers(text);
  if (nums.length === 0) return { skip: `${who}: pull request #${pr.number} (${pr.branch}) is not from a proposal (no Proposal #<n> on the Input line of ${folder}spec.md); nothing to do` };
  if (nums.length > 1) return { skip: `${who}: warning: ${folder}spec.md names more than one proposal (${nums.map((n) => `#${n}`).join(', ')}) on its Input line; nothing written` };
  return { pr, number: nums[0], folder, suffix: titleSuffix(pr.title) };
}
