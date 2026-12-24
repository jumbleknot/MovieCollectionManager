// The weekly feature flag report (feature 122, US4; data-model.md §6; FR-031, FR-032).
//
// Rendered by scripts/feature-flag-housekeeping.mjs into the body of the one pinned issue titled
// `Feature flag report`, on Mondays and on `--report`. Pure: every input is passed in.
import { addDays, daysBetween, GRACE_DAYS, overdueStatus, TEMPORARY_KINDS } from './records.mjs';

export const REPORT_TITLE = 'Feature flag report';

const cell = (s) => String(s).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
const flagOf = (title) => /^\[flag:([^\]]+)\]/.exec(String(title ?? ''))?.[1] ?? null;

function itemFor(name, issues) {
  const mine = (issues ?? []).filter((i) => flagOf(i.title) === name);
  const label = (t) => (/Decide:/.test(t) ? 'decision issue' : /Remove released flag/.test(t) ? 'cleanup item' : /Remove unreleased feature/.test(t) ? 'removal item' : 'item');
  return mine.length ? mine.map((i) => `${label(i.title)} #${i.number}`).join(', ') : '—';
}

function overdueCell(r, today) {
  if (!TEMPORARY_KINDS.has(r.kind)) return 'no';
  const st = overdueStatus(r, today);
  if (st.state === 'grace') return `grace until ${addDays(r.removal, GRACE_DAYS)}`;
  if (st.state === 'blocking') return 'BLOCKING';
  return 'no';
}

const when = (iso) => `${String(iso).slice(0, 10)} ${String(iso).slice(11, 16)} UTC`;

/**
 * @param {{records: object[], states: Map<string,string>, issues: object[], events: object[]|null,
 *          eventsTruncated?: boolean, unleashNames: string[]|null, unleashError?: string, today: string}} input
 */
export function renderReport({ records, states, issues, events, eventsTruncated = false, unleashNames, unleashError, today }) {
  const out = [`Updated ${today} by \`feature-flag-housekeeping\` from the records in \`feature-flags/\` and production`
    + ' Unleash. Rewritten every Monday; do not edit, it is overwritten.', ''];
  if (unleashError) out.push(`> **Unleash could not be read** (${cell(unleashError)}): every production state is \`unknown\`.`, '');

  if (!records.length) {
    out.push('No feature flags exist.', '');
  } else {
    out.push('| Flag | Kind | Age (days) | Removal | Extension | Production | Overdue | Item |', '|---|---|---|---|---|---|---|---|');
    for (const r of [...records].sort((a, b) => a.name.localeCompare(b.name))) {
      const ext = r.extension ? `${r.extension.from}: ${cell(r.extension.reason)}` : '—';
      out.push(`| \`${r.name}\` | ${r.kind} | ${daysBetween(r.created, today)} | ${r.removal ?? '—'} | ${ext} | ${states.get(r.name) ?? 'unknown'} | ${overdueCell(r, today)} | ${itemFor(r.name, issues)} |`);
    }
    out.push('');
  }

  if (unleashNames) {
    const recorded = new Set(records.map((r) => r.name));
    const lines = [
      ...records.filter((r) => states.get(r.name) === 'absent').map((r) => `- \`${r.name}\`: a record, but no flag in Unleash (every part uses its declared default)`),
      ...unleashNames.filter((n) => !recorded.has(n)).sort().map((n) => `- \`${n}\`: a flag in Unleash with no record (archive it, or add its record)`),
    ];
    out.push('## Mismatches', '', ...(lines.length ? lines : ['None.']), '');
  }

  out.push('## Changes in the last 7 days', '');
  // Production and project-level changes only (a flag created or archived has no environment): `development` is not
  // read by any production part.
  const shown = (events ?? []).filter((e) => !e.environment || e.environment === 'production');
  if (events === null || events === undefined) out.push('The event log could not be read.');
  else if (!shown.length) out.push('No changes in the last 7 days.');
  else {
    for (const e of shown) out.push(`- ${when(e.createdAt)} · \`${e.type}\` · ${e.featureName ? `\`${e.featureName}\`` : '—'}${e.environment ? ` (${e.environment})` : ''} · ${cell(e.createdBy)}`);
    if (eventsTruncated) out.push('', 'There were more changes than shown: see **Admin → Event log** in Unleash.');
  }
  return `${out.join('\n')}\n`;
}
