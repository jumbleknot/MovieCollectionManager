#!/usr/bin/env node
// Open, or update, the ONE pull request that bumps the reviewed dev-container digest (item #1311).
//
// WHY THIS EXISTS. Since item #1308 the image every developer pins is the digest committed in
// .devcontainer/devcontainer-image.digest, and registry retention protects it. Bumping it was a
// manual chore: resolve the new index digest from the registry (devcontainer-sandbox.md §7d; the run
// summary cannot be read back on this forge, item #268) and open a PR. When nobody did, the pin went
// stale and developers kept syncing to an image without the week's toolchain and security updates.
//
// WHAT IT DOES. After a `devcontainer-image` run on `main` pushes `mcm-devcontainer:<sha>`:
//   1. resolves the INDEX digest the way §7d does (`/v2/<ns>/mcm-devcontainer/manifests/<sha>`, read
//      from `docker-content-digest`), never from the packages API, whose newest row is the provenance
//      attestation;
//   2. builds one commit on top of the CURRENT origin/main that changes only the digest file (its last
//      line, plus the "Built from main @" provenance comment);
//   3. force-pushes it to the bot branch `devcontainer-image-pin` as the restricted dependency-bot
//      account (`mcm-renovate`: Write on this repository, NOT on main's push allowlist), so the PR
//      head is a real branch, never AGit;
//   4. opens the PR, or rewrites the open one's title and body. A rerun or a later build therefore
//      updates the same PR instead of opening a second.
//
// NEVER AUTOMERGED. Merging it changes every developer's toolchain, so a person merges it. The
// dependency automerge controller only ever considers `renovate/` branches carrying Renovate's
// marker (scripts/dependency-automerge.mjs), and this branch is neither.
//
// Force-push is deliberate: the branch is bot-owned and holds exactly one generated commit, rebuilt
// from the newest main every time, so it can never fall behind or conflict. Do not push to it by hand.
//
// Usage (in the workflow, after the push step):
//   node scripts/devcontainer-digest-pr.mjs
// Env: GITHUB_REF, GITHUB_SHA, GITHUB_REPOSITORY, GITHUB_SERVER_URL (set by the runner); NS,
// REGISTRY_USER, REGISTRY_TOKEN (the registry read); PIN_PR_TOKEN (the bot's repository token).
// Exit: 0 proposed, already proposed, or nothing to propose; 1 a step failed; 2 usage error.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dieOnArgvError, partitionArgs, wantsHelp } from './lib/argv-contract.mjs';
import { isMain } from './lib/is-main.mjs';

const USAGE = `Usage: node scripts/devcontainer-digest-pr.mjs

After a devcontainer-image run on main, opens or updates the one PR that sets the last line of
.devcontainer/devcontainer-image.digest to the index digest of mcm-devcontainer:<GITHUB_SHA>.
Does nothing on any other ref. Reads GITHUB_REF, GITHUB_SHA, GITHUB_REPOSITORY, GITHUB_SERVER_URL,
NS, REGISTRY_USER, REGISTRY_TOKEN and PIN_PR_TOKEN from the environment.`;

export const DIGEST_PATH = '.devcontainer/devcontainer-image.digest';
export const PIN_BRANCH = 'devcontainer-image-pin';
export const BASE_BRANCH = 'main';
const PACKAGE = 'mcm-devcontainer';
const POLICY_PATH = '.forgejo/dependency-automerge-policy.json';
const DIGEST = /^sha256:[0-9a-f]{64}$/;
// Same Accept as §7d: the tag returns the index under every header, this one just names it.
const MANIFEST_ACCEPT = 'application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json';

/** Only a run on main proposes a pin: a branch build is never one (items #1308, #1312). */
export function shouldPropose(ref) {
  return ref === `refs/heads/${BASE_BRANCH}`;
}

/**
 * The digest file with its one digest line replaced and the "Built from main @" comment updated.
 * Refuses a file that does not hold exactly one `sha256:<64 hex>` line (comments aside), the same
 * shape registry-retention and sync-devcontainer-pin.sh read.
 * @returns {{text: string, previous: string}}
 */
export function rewriteDigestFile(text, { digest, sha, date }) {
  if (!DIGEST.test(digest)) throw new Error(`not an index digest: ${JSON.stringify(digest)}`);
  const lines = text.split('\n');
  const digestLines = lines.map((l, i) => [l.trim(), i]).filter(([l]) => l && !l.startsWith('#'));
  if (digestLines.length !== 1 || !DIGEST.test(digestLines[0][0])) {
    throw new Error(`${DIGEST_PATH}: expected exactly one line \`sha256:<64 hex>\` (comments aside), found ${digestLines.length}`);
  }
  const [previous, at] = digestLines[0];
  lines[at] = digest;
  const built = `# Built from main @ ${sha.slice(0, 8)} (devcontainer-image, ${date}).`;
  const provenance = lines.findIndex((l) => /^# Built from main @ /.test(l));
  if (provenance >= 0) lines[provenance] = built;
  else lines.splice(at, 0, built);
  return { text: lines.join('\n'), previous };
}

export function prTitle(digest) {
  return `chore(devcontainer): pin the dev-container image to ${digest.slice(0, 19)}… (item #1311)`;
}

export function prBody({ digest, previous, sha, server, repository }) {
  return [
    `The \`devcontainer-image\` run on \`main\` @ \`${sha.slice(0, 8)}\` published \`${PACKAGE}:${sha}\`. This sets the`,
    `reviewed pin in \`${DIGEST_PATH}\` to its index digest:`,
    '',
    `- from: \`${previous}\``,
    `- to:   \`${digest}\``,
    '',
    `Resolved from the registry (\`/v2/<ns>/${PACKAGE}/manifests/${sha}\`, devcontainer-sandbox.md §7d), never from the`,
    'packages API.',
    '',
    '**A person merges this.** Merging changes every developer\'s toolchain: each one then runs',
    '`bash .devcontainer/sync-devcontainer-pin.sh` and rebuilds. Before merging you can check the image carries what',
    'you expect with §7d\'s build-history walk.',
    '',
    `This PR is generated by \`scripts/devcontainer-digest-pr.mjs\` and rewritten by every later \`main\` build, which`,
    `force-pushes \`${PIN_BRANCH}\` from the newest \`main\`. Do not push to the branch by hand.`,
    '',
    `Commit: ${server}/${repository}/commit/${sha}`,
  ].join('\n');
}

/** The index digest of `<ns>/mcm-devcontainer:<tag>`, from the registry's `docker-content-digest`. */
export async function resolveIndexDigest({ server, ns, tag, user, token, fetchImpl = fetch }) {
  const url = `${server.replace(/\/+$/, '')}/v2/${ns}/${PACKAGE}/manifests/${encodeURIComponent(tag)}`;
  const res = await fetchImpl(url, {
    headers: { Authorization: `Basic ${Buffer.from(`${user}:${token}`).toString('base64')}`, Accept: MANIFEST_ACCEPT },
  });
  if (!res.ok) throw new Error(`registry GET /v2/${ns}/${PACKAGE}/manifests/<sha> → ${res.status}`);
  const digest = res.headers.get('docker-content-digest') ?? '';
  if (!DIGEST.test(digest)) throw new Error(`the registry returned no index digest for ${PACKAGE}:${tag} (docker-content-digest ${JSON.stringify(digest)})`);
  return digest;
}

/** A Forgejo client for the pulls endpoints. The token comes from the caller, never from argv. */
export function forgeClient({ server, repository, token, fetchImpl = fetch }) {
  const base = `${server.replace(/\/+$/, '')}/api/v1/repos/${repository}`;
  const call = async (method, suffix, payload) => {
    const res = await fetchImpl(`${base}${suffix}`, {
      method,
      headers: { Authorization: `token ${token}`, 'Content-Type': 'application/json' },
      body: payload ? JSON.stringify(payload) : undefined,
    });
    if (!res.ok) throw new Error(`forge ${method} ${suffix.replace(/\?.*/, '')} → ${res.status}`);
    return res.json();
  };
  return {
    async openPullFor(head) {
      for (let page = 1; page <= 20; page++) {
        const batch = await call('GET', `/pulls?state=open&limit=50&page=${page}`);
        const hit = batch.find((p) => p?.head?.ref === head && p?.base?.ref === BASE_BRANCH);
        if (hit) return hit;
        if (batch.length < 50) return null;
      }
      throw new Error('more than 20 pages of open pull requests — refusing to guess');
    },
    createPull: ({ head, title, body }) => call('POST', '/pulls', { head, base: BASE_BRANCH, title, body }),
    updatePull: (number, { title, body }) => call('PATCH', `/pulls/${number}`, { title, body }),
  };
}

/**
 * git as the bot. The credential travels in GIT_CONFIG_* environment variables, never in argv (a
 * process listing on the shared runner would show it) and never in .git/config. The empty first
 * value resets the job-token header actions/checkout persisted for the same URL, so the push is the
 * bot's, not the run's.
 */
export function botGit({ cwd, server, user, token, run = spawnSync }) {
  const key = `http.${server.replace(/\/+$/, '')}/.extraheader`;
  const env = {
    ...process.env,
    GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: key,
    GIT_CONFIG_VALUE_0: '',
    GIT_CONFIG_KEY_1: key,
    GIT_CONFIG_VALUE_1: `AUTHORIZATION: basic ${Buffer.from(`${user}:${token}`).toString('base64')}`,
  };
  return (...args) => {
    const r = run('git', args, { cwd, env, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${(r.stderr || r.stdout || '').trim().split('\n').pop()}`);
    return (r.stdout ?? '').trim();
  };
}

/**
 * The whole flow, with every outside effect injected so the tests need no forge, registry or remote.
 * @returns {Promise<{outcome: 'skipped'|'current'|'unchanged'|'created'|'updated', number?: number, digest?: string}>}
 */
export async function propose({ ref, sha, server, repository, date, resolveDigest, git, forge, cwd, log = console.log }) {
  if (!shouldPropose(ref)) {
    log(`devcontainer-digest-pr: ${ref || '(no ref)'} is not ${BASE_BRANCH} — a branch build is never the reviewed pin; nothing to propose`);
    return { outcome: 'skipped' };
  }
  const digest = await resolveDigest(sha);
  log(`devcontainer-digest-pr: ${PACKAGE}:${sha.slice(0, 8)} resolves to ${digest}`);

  git('fetch', '--quiet', 'origin', `+refs/heads/${BASE_BRANCH}:refs/remotes/origin/${BASE_BRANCH}`);
  git('checkout', '--quiet', '-B', PIN_BRANCH, `refs/remotes/origin/${BASE_BRANCH}`);
  const file = join(cwd, DIGEST_PATH);
  const { text, previous } = rewriteDigestFile(readFileSync(file, 'utf8'), { digest, sha, date });
  const open = await forge.openPullFor(PIN_BRANCH);

  if (previous === digest) {
    log(`devcontainer-digest-pr: ${BASE_BRANCH} already pins ${digest}; nothing to propose${open ? ` (PR #${open.number} is stale — close it)` : ''}`);
    return { outcome: 'current', digest };
  }
  const title = prTitle(digest);
  const body = prBody({ digest, previous, sha, server, repository });
  if (open && String(open.body ?? '').includes(`to:   \`${digest}\``)) {
    log(`devcontainer-digest-pr: PR #${open.number} already proposes ${digest}`);
    return { outcome: 'unchanged', number: open.number, digest };
  }

  writeFileSync(file, text);
  git('-c', 'user.name=devcontainer-image', '-c', 'user.email=devcontainer-image@users.noreply.local',
    'commit', '--quiet', '-m', `${title}\n\nBuilt from main @ ${sha}.`, '--', DIGEST_PATH);
  git('push', '--quiet', '--force', 'origin', `HEAD:refs/heads/${PIN_BRANCH}`);

  if (open) {
    await forge.updatePull(open.number, { title, body });
    log(`devcontainer-digest-pr: updated PR #${open.number} to ${digest}`);
    return { outcome: 'updated', number: open.number, digest };
  }
  const pr = await forge.createPull({ head: PIN_BRANCH, title, body });
  log(`devcontainer-digest-pr: opened PR #${pr.number} for ${digest}`);
  return { outcome: 'created', number: pr.number, digest };
}

/** The bot account (policy accounts.dependencyBot) whose token PIN_PR_TOKEN is. */
export function dependencyBot(cwd) {
  const login = JSON.parse(readFileSync(join(cwd, POLICY_PATH), 'utf8'))?.accounts?.dependencyBot;
  if (typeof login !== 'string' || !login) throw new Error(`${POLICY_PATH} names no accounts.dependencyBot`);
  return login;
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  if (wantsHelp(argv)) {
    console.log(USAGE);
    return 0;
  }
  try {
    partitionArgs(argv, { accepted: [], usage: USAGE });
  } catch (err) {
    dieOnArgvError(err, { hard: false });
    return 2;
  }
  if (!shouldPropose(env.GITHUB_REF)) {
    await propose({ ref: env.GITHUB_REF });
    return 0;
  }
  const missing = ['GITHUB_SHA', 'GITHUB_REPOSITORY', 'GITHUB_SERVER_URL', 'NS', 'REGISTRY_USER', 'REGISTRY_TOKEN', 'PIN_PR_TOKEN']
    .filter((k) => !env[k]);
  if (missing.length) {
    console.error(`::error::devcontainer-digest-pr: ${missing.join(', ')} not set`);
    return 1;
  }
  const server = env.GITHUB_SERVER_URL;
  const cwd = env.GITHUB_WORKSPACE || process.cwd();
  try {
    await propose({
      ref: env.GITHUB_REF,
      sha: env.GITHUB_SHA,
      server,
      repository: env.GITHUB_REPOSITORY,
      date: new Date().toISOString().slice(0, 10),
      cwd,
      resolveDigest: (tag) => resolveIndexDigest({ server, ns: env.NS, tag, user: env.REGISTRY_USER, token: env.REGISTRY_TOKEN }),
      git: botGit({ cwd, server, user: dependencyBot(cwd), token: env.PIN_PR_TOKEN }),
      forge: forgeClient({ server, repository: env.GITHUB_REPOSITORY, token: env.PIN_PR_TOKEN }),
    });
    return 0;
  } catch (err) {
    console.error(`::error::devcontainer-digest-pr: ${err.message}`);
    return 1;
  }
}

if (isMain(import.meta.url)) process.exitCode = await main();
