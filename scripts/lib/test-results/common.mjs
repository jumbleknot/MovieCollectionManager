// Shared helpers for the outcome converters (feature 108; contracts/outcomes.md "Normalised rows").

export const OUTCOMES = new Set(['pass', 'fail', 'skip', 'todo']);

/** Remove ANSI colour and cursor codes, so a coloured log line reads as plain text. */
// eslint-disable-next-line no-control-regex
export const stripAnsi = (s) => String(s).replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '');

/** A per-case row. */
export const caseRow = ({ target, file = '', name, outcome, flaky = false, tier = null }) => {
  if (!OUTCOMES.has(outcome)) throw new Error(`internal: outcome ${JSON.stringify(outcome)}`);
  return { target, file, name, outcome, flaky: Boolean(flaky), tier };
};

/** A summary row, for a source that only carries totals. */
export const totalsRow = ({ target, tier = null, passed = 0, failed = 0, skipped = 0, todo = 0 }) => ({
  target, tier, totals: { passed, failed, skipped, todo },
});

const TOP_LEVELS = ['backend/', 'frontend/', 'agents/', 'mcp-servers/', 'infrastructure-as-code/', 'scripts/', 'security/'];

/**
 * A runner's absolute path as a repository path: relative to `root` when it is under it, else from the first
 * top-level folder of this repository it contains (a container's workspace differs from the runner's).
 */
export function repoPath(path, root = process.cwd()) {
  const p = String(path ?? '').split('\\').join('/');
  const r = String(root).split('\\').join('/').replace(/\/?$/, '/');
  if (p.startsWith(r)) return p.slice(r.length);
  for (const top of TOP_LEVELS) {
    const i = p.indexOf(`/${top}`);
    if (i !== -1) return p.slice(i + 1);
  }
  return p;
}
