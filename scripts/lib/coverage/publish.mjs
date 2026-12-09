// Feature 114 (T055) — where the coverage verdict goes beyond the job log: the PR comment, the
// generic package the merge step reads back, and that read. contracts/coverage-check.md.
//
// Every function takes its forge calls injected (`call` for /api/v1, `raw` for /api/packages), so the
// tests script the forge and the CLI wires the real one. None of them decides the exit code: the
// caller turns any throw into one warning line (feature 042: reporting never masks the result).
import { redactForPublication } from '../../ci-digest-redact.mjs';
import { mergedPull } from '../feature-locator.mjs';

export const MARKER = '<!-- mcm-coverage -->';
export const UNCOVERED_CAP = 50;
export const VERDICT_FILE = 'coverage-verdict.json';
export const packageName = (repo) => `${repo}-coverage`;

const pct = (v) => (v === null || v === undefined ? '—' : `${v}%`);
const cell = (s) => String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ');

function floorText(floors) {
  if (!floors) return '—';
  if ('nonShell' in floors) return `${pct(floors.nonShell)} / shell ${pct(floors.shell)}`;
  return pct(floors.floor);
}

function gatedText(g) {
  if (g?.nonShell !== null && g?.nonShell !== undefined) return `${pct(g.nonShell)} / shell ${pct(g.shell)}`;
  return pct(g?.all);
}

function changedText(cl) {
  if (!cl) return '—';
  return ['nonShell', 'shell']
    .filter((k) => cl[k])
    .map((k) => `${k === 'shell' ? 'shell ' : ''}${cl[k].covered}/${cl[k].total} (bar ${cl[k].bar}%)`)
    .join('; ') || 'no executable lines';
}

/** The PR comment (FR-032, FR-041): markdown ending in MARKER, redacted for publication. */
export function commentBody(verdict, { cap = UNCOVERED_CAP, aspiration = 75 } = {}) {
  const out = [`### Coverage: **${verdict.result}**`, ''];
  if (verdict.policyErrors?.length) {
    out.push('**Policy**', ...verdict.policyErrors.map((p) => `- ${cell(p)}`), '');
  }
  out.push(
    `| Project | Judged | Gated | By tier | Floor | Changed lines | Verdict | Raise due | Aspiration |`,
    `|---|---|---|---|---|---|---|---|---|`,
  );
  for (const p of verdict.projects) {
    const tiers = Object.entries(p.gated?.byTier ?? {}).map(([t, v]) => `${t} ${pct(v)}`).join(', ') || '—';
    const v = p.failures?.length ? `fail (${p.failures.map((f) => f.gate).join(', ')})` : p.judged === 'not-affected' ? '—' : 'pass';
    const raise = p.raiseDue?.length ? 'raise due' : '';
    out.push(
      `| ${p.name} | ${p.judged} | ${gatedText(p.gated)} | ${tiers} | ${floorText(p.floors)} | ${changedText(p.changedLines)} | ${v} | ${raise} | ${aspiration}% |`,
    );
  }
  const failures = verdict.projects.flatMap((p) => p.failures ?? []);
  if (failures.length) out.push('', '**Failures**', ...failures.map((f) => `- ${cell(f.message)}`));

  const info = verdict.projects.flatMap((p) => (p.informational ?? []).map((i) => ({ project: p.name, ...i })));
  if (info.length) {
    out.push('', '**Informational (no gate, no target)**', '');
    for (const i of info) {
      if (i.state !== 'measured') {
        out.push(`- ${i.project} · ${i.tier}: not measured: ${cell(i.reason ?? 'no result')}`);
        continue;
      }
      const fig = Object.entries(i.figure ?? {}).map(([k, v]) => `${k} ${pct(v)}`).join(', ');
      const comb = Object.entries(i.combined ?? {}).map(([k, v]) => `${k} ${pct(v)}`).join(', ');
      const flaky = i.flaky ? ` (${i.flaky} flaky)` : '';
      out.push(`- ${i.project} · ${i.tier}: ${fig}; combined with gated: ${comb}${flaky}`);
    }
  }

  for (const p of verdict.projects) {
    const un = p.changedLines?.uncovered ?? [];
    if (!un.length) continue;
    out.push('', `<details><summary>${p.name}: ${un.length} uncovered changed line(s)</summary>`, '');
    for (const u of un.slice(0, cap)) out.push(`- \`${u.file}:${u.line}\``);
    if (un.length > cap) out.push(`- …and ${un.length - cap} more (the job log lists every line)`);
    out.push('', '</details>');
  }
  out.push('', MARKER);
  return redactForPublication(out.join('\n'));
}

/** Create the PR's coverage comment, or edit the one carrying MARKER. Returns 'created' | 'edited'. */
export async function upsertComment({ call, repoPath, pr, body }) {
  // Forgejo's issue-comments list ignores ?limit/?page and returns every comment each time, so a page
  // that repeats the previous one's first id ends the scan (a paginating forge still pages normally).
  let firstId;
  for (let page = 1; page <= 20; page++) {
    const batch = (await call(`${repoPath}/issues/${pr}/comments?limit=50&page=${page}`)) ?? [];
    if (page > 1 && batch[0]?.id === firstId) break;
    firstId = batch[0]?.id;
    const mine = batch.find((c) => String(c.body ?? '').includes(MARKER));
    if (mine) {
      await call(`${repoPath}/issues/comments/${mine.id}`, { method: 'PATCH', body: { body } });
      return 'edited';
    }
    if (batch.length < 50) break;
  }
  await call(`${repoPath}/issues/${pr}/comments`, { method: 'POST', body: { body } });
  return 'created';
}

const verdictPath = (owner, repo, sha) => `/${owner}/generic/${packageName(repo)}/${sha}/${VERDICT_FILE}`;

/** PUT the verdict as generic package <repo>-coverage/<sha>. A re-run of the same commit replaces it. */
export async function publishVerdict({ raw, owner, repo, sha, text }) {
  const path = verdictPath(owner, repo, sha);
  try {
    await raw(path, { method: 'PUT', body: text });
  } catch (e) {
    if (e?.status !== 409) throw e;
    await raw(path, { method: 'DELETE' });
    await raw(path, { method: 'PUT', body: text });
  }
  return path;
}

/**
 * On a push to main: the verdict the merged PR's head commit published. `{ text, pr, head }`, or
 * `{ skip: <reason> }` when there is none (the outcomes step then reports `not run`, never 0).
 */
export async function mergedVerdict({ call, raw, git, repoPath, owner, repo, sha }) {
  const pull = await mergedPull({ call, git, repoPath, sha });
  if (!pull) return { skip: `${sha.slice(0, 12)} is not a pull-request merge: no coverage verdict to fetch` };
  const pr = await call(`${repoPath}/pulls/${pull.number}`);
  const head = pr?.head?.sha;
  if (!head) return { skip: `PR #${pull.number} has no head commit in the forge's answer` };
  try {
    const text = await raw(verdictPath(owner, repo, head));
    if (!text) return { skip: `no coverage verdict published for ${head.slice(0, 12)} (PR #${pull.number})` };
    return { text: typeof text === 'string' ? text : JSON.stringify(text), pr: pull.number, head };
  } catch (e) {
    if (e?.status === 404) return { skip: `no coverage verdict published for ${head.slice(0, 12)} (PR #${pull.number})` };
    throw e;
  }
}

/** A requester for /api/packages: raw text bodies, `token` header, errors carry `.status`. */
export function rawRequester(packagesRoot, secrets) {
  const scrub = (s) => secrets.filter(Boolean).reduce((t, x) => t.split(x).join('***'), String(s));
  return async (path, { method = 'GET', body, token }) => {
    const res = await fetch(`${packagesRoot}${path}`, {
      method,
      headers: { Authorization: `token ${token}`, ...(body !== undefined ? { 'Content-Type': 'application/octet-stream' } : {}) },
      ...(body !== undefined ? { body } : {}),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      const e = new Error(scrub(`${method} ${path}: HTTP ${res.status}`));
      e.status = res.status;
      throw e;
    }
    return res.text();
  };
}
