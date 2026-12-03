// Feature 113 US4: links to the feature and session reports (specs/113-usage-reports/contracts/cli.md).
//
// The links are printed as they are, host included: the developer's decision is that a host in the
// chat is fine and only the repository must never hold one (research R8). Every other line of the CLI
// keeps feature 105's redaction. The base comes from MCM_USAGE_GRAFANA_URL, never from the repository.

export const SESSION_UID = 'claude-code-usage-session';
export const FEATURE_UID = 'claude-code-usage-feature';

const NOTE_SYNCED = 'reports show the store as of the last sync (up to 15 minutes behind)';
const NOTE_UNSYNCED = 'feature links appear once this session has synced';

/** Grafana's base URL without a trailing slash, or null when unset. */
export function grafanaBase(env = process.env) {
  const v = String(env.MCM_USAGE_GRAFANA_URL ?? '').trim();
  return v ? v.replace(/\/+$/, '') : null;
}

export const sessionReportUrl = (base, sessionId) =>
  `${base}/d/${SESSION_UID}/session?var-session=${encodeURIComponent(sessionId)}`;

export const featureReportUrl = (base, featureId, sessionId) =>
  `${base}/d/${FEATURE_UID}/feature?var-feature=${encodeURIComponent(featureId)}${sessionId ? `&var-session=${encodeURIComponent(sessionId)}` : ''}`;

/**
 * @param {{ base: string|null, sessionId: string, buckets: {feature_id: string|null, share: number|string}[]|null }} p
 *   buckets: the session's rows of v_session_buckets, or null when the store could not answer.
 */
export function reportLinks({ base, sessionId, buckets }) {
  if (!base) return { configured: false };
  const features = (buckets ?? [])
    .filter((b) => b.feature_id)
    .map((b) => ({ feature_id: b.feature_id, share: Number(b.share ?? 0), url: featureReportUrl(base, b.feature_id, sessionId) }))
    .sort((a, b) => b.share - a.share);
  return {
    configured: true,
    session_url: sessionReportUrl(base, sessionId),
    features,
    note: buckets === null ? NOTE_UNSYNCED : NOTE_SYNCED,
  };
}

/** The `reports` block of `now`, or the one "not configured" line. */
export function renderReports(links) {
  if (!links.configured) return 'reports: Grafana address not configured (MCM_USAGE_GRAFANA_URL; docs/runbooks/dev-usage.md)';
  const lines = ['reports', `  session   ${links.session_url}`];
  for (const f of links.features) lines.push(`  feature   ${f.feature_id}  ${Math.round(f.share * 100)}%  ${f.url}`);
  lines.push(`  ${links.note}`);
  return lines.join('\n');
}
