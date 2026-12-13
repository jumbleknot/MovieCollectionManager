// Feature 117 (T054): is a red Renovate PR's failure NOT caused by its change? (research R7, data-model
// "Failure cause"). An ordered table of MEASURED signatures: a failing step pattern plus a log-tail pattern. A PR is
// not-caused-by-change only when every failing job's digest matches an entry. No match, no digest, or a digest that
// cannot be read is caused-by-change (FR-036): a wrong "not caused" retries a real failure; a wrong "caused" only
// leaves a PR for a person. The table grows only by PR, and only from a measured failure (T053 records the evidence).

/** The measured signatures, in order: the first match wins. */
export const SIGNATURES = Object.freeze([
  {
    id: 'advisory-source-unreachable',
    // The steps whose scanner retries through scripts/lib/scanner-retry.mjs (sast-scan.mjs, infra-image-scan.mjs, and
    // dependency-advisory-check.mjs, which runs sast-scan). scan-app-image.sh does not use it, so it is not listed.
    step: /^(?:sast-static-scan|infra-image-scan|advisory-check)$/,
    logTail: /TRANSPORT\/SERVICE ERROR — the advisory service could not be reached/,
    measured: 'item #449 (run 3328, osv.dev) and item #495 (the trivy DB): scanner-retry.mjs exhaustion message',
  },
]);

const DIGEST_MARKER = /<[!]--\s*ci-digest:job=([^\s>]+)\s*-->/;

/** Read one posted digest comment: `{ job, commit, step, text }`, or null when the body is not a digest. */
export function parseDigest(body) {
  const text = String(body ?? '');
  const m = DIGEST_MARKER.exec(text);
  if (!m) return null;
  const commit = /\|\s*\*\*Commit\*\*\s*\|\s*`([0-9a-f]{7,40})`/.exec(text)?.[1] ?? null;
  const rawStep = /\|\s*\*\*Failing step\*\*\s*\|\s*([^|\n]+?)\s*\|/.exec(text)?.[1] ?? '';
  const step = /^[a-z0-9][a-z0-9-]*$/.test(rawStep) ? rawStep : null;
  return { job: m[1], commit, step, text };
}

/**
 * The verdict for one PR head from its failing jobs' digests.
 * @returns {{verdict: 'not-caused-by-change', id: string} | {verdict: 'caused-by-change', id: null}}
 */
export function classify(digests) {
  const caused = { verdict: 'caused-by-change', id: null };
  if (!Array.isArray(digests) || digests.length === 0 || digests.some((d) => !d)) return caused;
  let id = null;
  for (const d of digests) {
    const hit = d.step ? SIGNATURES.find((s) => s.step.test(d.step) && s.logTail.test(d.text)) : null;
    if (!hit) return caused;
    id ??= hit.id;
  }
  return { verdict: 'not-caused-by-change', id };
}
