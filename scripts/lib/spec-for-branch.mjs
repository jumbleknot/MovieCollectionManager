// spec-for-branch.mjs: which folder under specs/ belongs to a branch (feature 020, research R1). Shared by
// close-on-merge (scripts/feature-merged.mjs) and the planning hook (scripts/feature-dir.mjs), and one of the files an
// adopting repository copies (docs/runbooks/pdlc.md, hand-off).
//
// The branch's last `/` segment is compared, as Spec Kit numbers it. A folder with exactly that name wins. Otherwise
// the folders named `<key>-…`, where <key> is the segment's leading `YYYYMMDD-HHMMSS` timestamp, else its leading
// number of three or more digits. One candidate is the answer; several are ambiguous and never guessed.

const TIMESTAMP = /^(\d{8}-\d{6})-/;
const NUMBER = /^(\d{3,})-/;

/** The feature key of a branch segment or folder name, or null. */
export function featureKey(name) {
  const s = String(name ?? '');
  return TIMESTAMP.exec(s)?.[1] ?? NUMBER.exec(s)?.[1] ?? null;
}

/**
 * @param {string} branch the branch name, prefixes allowed
 * @param {string[]} folders folder names under specs/ (names, not paths)
 * @returns {{folder: string} | {none: true} | {ambiguous: string[]}}
 */
export function specForBranch(branch, folders) {
  const segment = String(branch ?? '').split('/').pop();
  if (!segment) return { none: true };
  if (folders.includes(segment)) return { folder: segment };
  const key = featureKey(segment);
  if (!key) return { none: true };
  const hits = folders.filter((f) => featureKey(f) === key).sort();
  if (hits.length === 1) return { folder: hits[0] };
  return hits.length === 0 ? { none: true } : { ambiguous: hits };
}
