// Feature 117 (T048): the automerge ledger: one backlog item whose labels are the controller's state and whose
// comments are its record (research R8, contracts/automerge-ledger.md). Each automated act posts one comment: a
// sentence, then exactly one trailer line. Before acting, the controller reads every trailer, and an act whose
// idempotency key is already recorded is not repeated (FR-021, FR-036, AS 6.6). Node built-ins only.
// Feature 118 (FR-011): a comment is a record only when the automerge account posted it. A valid trailer from anyone
// else is an IGNORED record: returned for the pass log and the weekly report, never counted.

export const PAUSED = 'automerge/paused';
export const STOPPED = 'automerge/stopped';
/** Feature 118: on a bot PR carrying a commit not made by the dependency bot. Never rebuilt automatically; merges when green. */
export const NON_BOT_WORK = 'automerge/non-bot-work';
/** Item #1283: a `skipped` record's outcome when main's branch protection cannot be read (a state, not a label). */
export const PROTECTION_UNREADABLE = 'protection-unreadable';

/** Trailer fields, in contract order. */
// Item #1300: `base` (main's sha a main-advanced rebase was requested against) is last, so older trailers still parse.
// Item #1383: on `shared-failure` and `re-requested` it is main's sha when the record was written.
export const FIELDS = ['pr', 'branch', 'head', 'updates', 'cause', 'merge', 'outcome', 'run', 'base'];

/** Item #1300: the `cause` of a rebase requested because main moved on under a red PR (not a conflict). */
export const MAIN_ADVANCED = 'main-advanced';
/** Item #1300: a `skipped` record's outcome when a merge attempt is refused (once per PR head). */
export const MERGE_REFUSED = 'merge-refused';

/** Each kind's required fields (contracts/automerge-ledger.md, "Records"). */
export const KINDS = Object.freeze({
  merged: ['pr', 'branch', 'head', 'merge'],
  deploy: ['merge', 'outcome'], // run: when a cd-deploy run exists (none for not-needed, or a failure before any run)
  retried: ['pr', 'branch', 'head', 'updates', 'cause'],
  rebased: ['pr', 'branch', 'head', 'updates'],
  'shared-failure': ['cause'],
  're-requested': ['cause', 'branch', 'updates'],
  skipped: ['outcome'],
  // Item #1300: an eligible PR red on its current head for a reason its own change caused (no retry applies).
  failed: ['pr', 'branch', 'head', 'cause'],
});

/** At most this many rebases per (pr, updates); after that the conflict is reported and left to a person. */
export const REBASE_CAP = 3;
/** Item #1383: at most this many re-requests per (cause, branch, updates), each for a different main sha. */
export const RE_REQUEST_CAP = 3;

const TRAILER = /<[!]-- dep-automerge: kind=(\S+)((?: [a-z]+=\S+)*) -->/;
const clean = (v) => String(v).replace(/\s+/g, '_').replace(/-->/g, '');

/** One record: the sentence, a blank line, the trailer. Throws when a required field is missing. */
export function formatRecord(kind, fields, sentence) {
  const need = KINDS[kind];
  if (!need) throw new Error(`unknown ledger record kind ${kind}`);
  const missing = need.filter((f) => fields[f] === undefined || fields[f] === null || fields[f] === '' || fields[f] === '-');
  if (missing.length) throw new Error(`a ${kind} record requires ${missing.join(', ')}`);
  const parts = FIELDS.map((f) => `${f}=${fields[f] === undefined || fields[f] === null || fields[f] === '' ? '-' : clean(fields[f])}`);
  return `${String(sentence).trim()}\n\n<!-- dep-automerge: kind=${kind} ${parts.join(' ')} -->\n`;
}

/**
 * The ledger's records, oldest first, counted only from `author` (policy accounts.automerge). A comment without a
 * valid trailer is in neither list; a valid trailer from any other login is in `ignored`.
 * @returns {{records: object[], ignored: {source: 'ledger', kind: string, author: string|null, url: string|null, at: string|null}[]}}
 */
export function readRecords(comments, { author } = {}) {
  if (typeof author !== 'string' || !author) throw new Error('readRecords needs the author whose records count (policy accounts.automerge): nothing reads the ledger unfiltered');
  const out = [];
  const ignored = [];
  for (const c of comments ?? []) {
    const m = TRAILER.exec(c?.body ?? '');
    if (!m || !KINDS[m[1]]) continue;
    const login = c?.user?.login ?? null;
    if (login !== author) {
      ignored.push({ source: 'ledger', kind: m[1], author: login, url: c?.html_url ?? null, at: c?.created_at ?? null });
      continue;
    }
    const rec = { kind: m[1] };
    for (const f of FIELDS) rec[f] = null;
    for (const kv of m[2].trim().split(' ').filter(Boolean)) {
      const i = kv.indexOf('=');
      const k = kv.slice(0, i);
      const v = kv.slice(i + 1);
      if (FIELDS.includes(k)) rec[k] = v === '-' ? null : v;
    }
    out.push(rec);
  }
  return { records: out, ignored };
}

const KEYS = {
  merged: ['pr', 'head'],
  deploy: ['merge'],
  retried: ['pr', 'branch', 'updates', 'cause'],
  rebased: ['pr', 'head'],
  'shared-failure': ['cause'],
  're-requested': ['cause', 'branch', 'updates', 'base'],
  failed: ['pr', 'head'],
};

/** Is this act's idempotency key already recorded? (`skipped` is handled by state change, not by key.) */
export function hasKey(records, kind, fields) {
  const key = KEYS[kind];
  if (!key) throw new Error(`no idempotency key for ${kind}`);
  return records.some((r) => r.kind === kind && key.every((k) => String(r[k] ?? '') === String(fields[k] ?? '')));
}

/** Item #1300: was a main-advanced rebase of this PR already requested against this main sha? */
export function hasMainAdvancedRebase(records, pr, base) {
  return records.some((r) => r.kind === 'rebased' && r.cause === MAIN_ADVANCED && String(r.pr) === String(pr) && r.base === base);
}

/** Item #1300: was a refused merge of this PR head already recorded? */
export function hasMergeRefused(records, pr, head) {
  return records.some((r) => r.kind === 'skipped' && r.outcome === MERGE_REFUSED && String(r.pr) === String(pr) && r.head === head);
}

/** Item #1383: how many times one branch's update set was re-requested for one shared cause. */
export function reRequestCount(records, { cause, branch, updates }) {
  return records.filter((r) => r.kind === 're-requested' && r.cause === cause && r.branch === branch && r.updates === updates).length;
}

/** How many rebases were requested for one update set of one PR. */
export function rebaseCount(records, pr, updates) {
  return records.filter((r) => r.kind === 'rebased' && String(r.pr) === String(pr) && r.updates === updates).length;
}
