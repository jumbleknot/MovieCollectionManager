// The feature locator (feature 108; contracts/feature-merged.md "Locating the proposal" and "Full or partial").
//
// Which spec folder a branch belongs to is BELAY pdlc 0.2.10's shared rule, `spec-for-branch.mjs` (feature 110): a
// folder named exactly like the branch's last segment, else the one folder with its feature number, so a feature's
// several pull requests (`108-x`, `108-x-outcomes`, `chore/108-y`) all map to ONE spec folder. The PR title's suffix
// decides whether a merge closes the proposal (`[Full Feature]`) or only reports a partial merge, matched in any case.
// MCM differs from BELAY in one rule, on purpose: a title with NO marker is partial, never a close (feature-merged.mjs).
//
// No I/O of its own: `git(args) → stdout` and `call(path) → parsed JSON` are injected, so feature-merged.mjs,
// feature-outcomes.mjs and their tests share one implementation.
import { findProposalNumbers } from './proposal-marker.mjs';
import { featureKey, specForBranch } from './spec-for-branch.mjs';

/**
 * The one `specs/<folder>/` with a spec.md at `sha` that belongs to `branch` (spec-for-branch.mjs):
 * `{ folder }`, or `{ reason }` (no feature number, no folder, two folders, unlistable).
 */
export function specFolderAt({ git, sha, branch }) {
  const key = featureKey(String(branch ?? '').split('/').pop());
  let listing;
  try { listing = git(['ls-tree', '-r', '--name-only', sha, '--', 'specs/']); } catch (e) {
    return { reason: `specs/ at ${String(sha).slice(0, 7)} could not be listed (${String(e?.message ?? e).split('\n')[0].slice(0, 160)})` };
  }
  const names = String(listing).split('\n').map((p) => /^specs\/([^/]+)\/spec\.md$/.exec(p.trim())).filter(Boolean).map((m) => m[1]);
  const found = specForBranch(branch, names);
  if (found.folder) return { folder: `specs/${found.folder}/` };
  if (found.ambiguous) return { reason: `more than one spec folder for feature ${key}: ${found.ambiguous.map((f) => `specs/${f}/`).join(', ')}` };
  if (!key) return { reason: 'the branch has no feature number' };
  return { reason: `no specs/${key}-*/spec.md at ${String(sha).slice(0, 7)}` };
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

/**
 * The PR title's trailing suffix: 'full' (`[Full Feature]`), 'partial' (`[Partial Feature]`) or 'none'. Any letter
 * case, trailing whitespace ignored, only at the end (as BELAY's, feature 110).
 */
export function titleSuffix(title) {
  const t = String(title ?? '').trimEnd().toLowerCase();
  if (t.endsWith('[full feature]')) return 'full';
  if (t.endsWith('[partial feature]')) return 'partial';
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
  const { folder, reason } = specFolderAt({ git, sha, branch: pr.branch });
  if (!folder && reason === 'the branch has no feature number') return { skip: `${who}: pull request #${pr.number} (${pr.branch}) has no feature number in its branch, so it is not from a proposal; nothing to do` };
  if (!folder) return { skip: `${who}: pull request #${pr.number} (${pr.branch}) is not from a proposal: ${reason}; nothing to do` };
  let text = null;
  try { text = String(git(['show', `${sha}:${folder}spec.md`])); } catch { /* listed a moment ago; treated as absent */ }
  const nums = text === null ? [] : findProposalNumbers(text);
  if (nums.length === 0) return { skip: `${who}: pull request #${pr.number} (${pr.branch}) is not from a proposal (no Proposal #<n> on the Input line of ${folder}spec.md); nothing to do` };
  if (nums.length > 1) return { skip: `${who}: warning: ${folder}spec.md names more than one proposal (${nums.map((n) => `#${n}`).join(', ')}) on its Input line; nothing written` };
  return { pr, number: nums[0], folder, suffix: titleSuffix(pr.title) };
}
