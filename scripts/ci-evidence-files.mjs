#!/usr/bin/env node
// Publish a failed run's Maestro and Playwright files, one by one, beside its failure bundle (item #531).
//
// The bundle carries at most three screenshots and no trace; the full artifacts exist only on the
// build host, behind a UI no agent can open. So each useful file goes to the evidence package under
// the version the bundle already uses (`<run>--<job>`), with `evidence-index.json` listing them.
// `ci-status.mjs evidence` reads them. The bundle's 30-day prune deletes whole versions, so it covers
// these too.
//
// SECURITY. The package is private and the credential is the one the bundle already uses, but this
// is still a publication surface:
//   * a raw Playwright trace holds cookies, request bodies and typed passwords, so it is NEVER
//     uploaded. `traceTimeline` builds a new file from an allow-list of fields instead;
//   * text goes through the fail-closed redactor, after every secret-named environment value is
//     removed by exact match (Maestro logs what it types);
//   * anything not recognised is listed as skipped, not uploaded.
//
// FR-009, as for the digest: this must never change a job's outcome. `publish` always exits 0.
//
// Authoritative tests: scripts/__tests__/ci-evidence-files.test.mjs.

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';

import { bundleVersion, forgeEndpoint, httpApi } from './ci-failure-digest.mjs';
import { redactExcerpt, redactForPublication } from './ci-digest-redact.mjs';
import { dieOnArgvError, partitionArgs, wantsHelp } from './lib/argv-contract.mjs';

export const INDEX_FILE = 'evidence-index.json';
export const MAX_FILES = 40;
export const MAX_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 25 * 1024 * 1024;
const MAX_TRACE_BYTES = 64 * 1024 * 1024;

/** Where app-e2e leaves each tool's output. */
export const SOURCES = [
  { name: 'playwright', dir: 'frontend/mcm-app/test-results' },
  { name: 'maestro', dir: 'maestro-debug/tests' },
];

// ── Trace → timeline ───────────────────────────────────────────────────────────────────────────

/** The entries of a zip buffer whose name matches, inflated. Reads the central directory. */
export function readZip(buf, wanted) {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  if (eocd < 0) throw new Error('not a zip file');
  const out = [];
  let at = buf.readUInt32LE(eocd + 16);
  for (let n = buf.readUInt16LE(eocd + 10); n > 0; n--) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error('corrupt zip directory');
    const method = buf.readUInt16LE(at + 10);
    const size = buf.readUInt32LE(at + 20);
    const nameLength = buf.readUInt16LE(at + 28);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.toString('utf8', at + 46, at + 46 + nameLength);
    at += 46 + nameLength + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
    if (!wanted.test(name)) continue;
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + size);
    out.push({ name, data: method === 0 ? raw : inflateRawSync(raw, { maxOutputLength: MAX_TRACE_BYTES }) });
  }
  return out;
}

const bareUrl = (url) => String(url).split(/[?#]/)[0];
// An API request's log, and any error quoting it, prints every header: cookies and tokens included.
// eslint-disable-next-line no-control-regex
const dropHeaders = (s) => String(s ?? '').replace(/\x1b\[[0-9;]*m/g, '').replace(/^\s*(?:-\s*)?[a-z][a-z0-9-]*: .*$/gm, '');
// Playwright spells the typed value out in step titles and call logs: fill("secret"), Fill "secret".
const dropTyped = (s) =>
  dropHeaders(s)
    .replace(/\b(fill|type|press|pressSequentially|setInputFiles)\((["'`])(?:\\.|(?!\2).)*\2/gi, '$1($2…$2')
    .replace(/\b(Fill|Type|Press)\s+(["'`])(?:\\.|(?!\2).)*\2/g, '$1 $2…$2')
    .replace(/(https?:\/\/[^\s"'?#]+)[?#][^\s"']*/g, '$1');

/** One trace record reduced to the fields that are safe and useful, or null to leave it out. */
export function timelineRecord(e) {
  if (e.type === 'before') {
    const { selector, url } = e.params ?? {};
    return {
      t: e.startTime, start: e.callId,
      action: e.class ? `${e.class}.${e.method}` : dropTyped(e.title ?? e.method),
      ...(selector ? { selector: dropTyped(selector) } : {}),
      ...(url ? { url: bareUrl(url) } : {}),
    };
  }
  if (e.type === 'after') {
    const error = e.error?.message ?? e.error?.error?.message;
    return { t: e.endTime, end: e.callId, ...(error ? { error: dropTyped(error) } : {}) };
  }
  if (e.type === 'log') {
    const log = dropTyped(e.message);
    return log.trim() ? { t: e.time, log } : null;
  }
  if (e.type === 'error') return { error: dropTyped(e.message) };
  if (e.type === 'console') return { t: e.time, console: e.messageType, text: dropTyped(e.text) };
  if (e.type === 'resource-snapshot') {
    const { request, response, time } = e.snapshot ?? {};
    return { t: e.snapshot?._monotonicTime, network: request?.method, url: bareUrl(request?.url), status: response?.status, ms: Math.round(time ?? 0) };
  }
  return null;
}

/** A trace.zip as redacted JSON lines: what happened, in order, and nothing that was typed or sent. */
export function traceTimeline(zip, env = process.env) {
  const out = [];
  for (const { name, data } of readZip(zip, /\.(trace|network)$/)) {
    for (const line of data.toString('utf8').split('\n')) {
      if (!line.trim()) continue;
      let record;
      try {
        record = timelineRecord(JSON.parse(line));
      } catch {
        continue;
      }
      if (!record) continue;
      const { text, withheld } = safeText(JSON.stringify({ from: name, ...record }), env);
      out.push(withheld ? '{"withheld":true}' : text);
    }
  }
  return out.join('\n');
}

// ── Text ───────────────────────────────────────────────────────────────────────────────────────

const SECRET_NAME = /PASSWORD|SECRET|TOKEN|_KEY$|_PAT$/i;

/** Text made safe to publish: known secret values out, typed input out, then the redactor. */
export function safeText(text, env = process.env) {
  let s = String(text);
  for (const [name, value] of Object.entries(env)) {
    if (SECRET_NAME.test(name) && value && value.length >= 8) s = s.split(value).join('<redacted>');
  }
  s = s
    .replace(/("inputTextCommand"\s*:\s*\{\s*"text"\s*:\s*)"(?:\\.|[^"\\])*"/g, '$1"…"')
    .replace(/\b(Input(?:ting)? text)\b.*/gi, '$1 …')
    .replace(/\b((?:set-)?cookie|authorization):\s.*/gi, '$1: <redacted>');
  return redactExcerpt(s);
}

// ── Selection ──────────────────────────────────────────────────────────────────────────────────

/** What to do with a file: how to publish it, or why not. Lower rank is published first. */
export function classify(path) {
  if (/(^|\/)trace\.zip$/.test(path)) return { kind: 'trace', rank: 0 };
  if (/\.png$/i.test(path)) return { kind: 'binary', rank: 1 };
  if (/\.(json|ya?ml|xml)$/i.test(path)) return { kind: 'text', rank: 2 };
  if (/\.(md|txt)$/i.test(path)) return { kind: 'text', rank: 0 };
  if (/\.log$/i.test(path)) return { kind: 'text', rank: 3 };
  return { skip: 'not a kind this publishes' };
}

/** Build the files to upload and the index describing them. Pure apart from reading `cwd`. */
export function collect({ cwd = process.cwd(), env = process.env } = {}) {
  const candidates = [];
  const skipped = [];
  for (const { name, dir } of SOURCES) {
    const root = join(cwd, dir);
    if (!existsSync(root)) continue;
    for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue; // a directory, or a link that could lead out of `root`
      const abs = join(entry.parentPath, entry.name);
      const path = `${name}/${abs.slice(root.length + 1)}`;
      const c = classify(path);
      if (c.skip) skipped.push({ path, reason: c.skip });
      // The non-blocking model tier writes under test-results/model: never ahead of the gate's.
      else candidates.push({ path, abs, ...c, rank: c.rank + (path.startsWith('playwright/model/') ? 10 : 0), mtime: statSync(abs).mtimeMs });
    }
  }
  candidates.sort((a, b) => a.rank - b.rank || b.mtime - a.mtime || (a.path < b.path ? -1 : 1));

  const files = [];
  let total = 0;
  for (const c of candidates) {
    const skip = (reason) => skipped.push({ path: c.path, reason });
    try {
      if (files.length >= MAX_FILES) { skip(`over the ${MAX_FILES}-file cap`); continue; }
      if (c.kind !== 'trace' && statSync(c.abs).size > MAX_FILE_BYTES) { skip(`over the ${MAX_FILE_BYTES}-byte file cap`); continue; }
      let path = c.path;
      let data = readFileSync(c.abs);
      if (c.kind === 'trace') {
        path = path.replace(/trace\.zip$/, 'trace-timeline.jsonl');
        data = Buffer.from(traceTimeline(data, env));
      } else if (c.kind === 'text') {
        const { text, withheld } = safeText(data.toString('utf8'), env);
        if (withheld) { skip('withheld: still matched a credential pattern after redaction'); continue; }
        data = Buffer.from(text);
      }
      if (data.length > MAX_FILE_BYTES) { skip(`over the ${MAX_FILE_BYTES}-byte file cap`); continue; }
      if (total + data.length > MAX_TOTAL_BYTES) { skip(`over the ${MAX_TOTAL_BYTES}-byte total cap`); continue; }
      total += data.length;
      const n = String(files.length + 1).padStart(2, '0');
      files.push({ path, upload: `evidence-${n}-${path.split('/').pop().replace(/[^A-Za-z0-9._-]/g, '_').slice(-80)}`, data });
    } catch (err) {
      skip(`unreadable: ${redactForPublication(String(err?.message ?? err))}`);
    }
  }
  const index = {
    files: files.map(({ path, upload, data }) => ({ path: safeText(path, env).text, upload, bytes: data.length })),
    skipped: skipped.map((s) => ({ ...s, path: safeText(s.path, env).text })),
  };
  return { files, index };
}

/** Upload everything, index LAST so a listed file always exists. */
export async function publish(api, version, { files, index }) {
  const failed = new Set();
  for (const f of files) {
    try {
      await api.uploadBundle(version, f.upload, f.data);
    } catch (err) {
      failed.add(f.upload);
      console.error(`[ci-evidence-files] ${f.upload} NOT uploaded — ${redactForPublication(String(err?.message ?? err))}`);
    }
  }
  const published = {
    files: index.files.filter((f) => !failed.has(f.upload)),
    skipped: [...index.skipped, ...index.files.filter((f) => failed.has(f.upload)).map((f) => ({ path: f.path, reason: 'upload failed' }))],
  };
  await api.uploadBundle(version, INDEX_FILE, Buffer.from(JSON.stringify(published, null, 2)));
  return published;
}

// ── Entry point ────────────────────────────────────────────────────────────────────────────────

export const USAGE = `ci-evidence-files.mjs — publish this job's Maestro and Playwright files (item #531).

  node scripts/ci-evidence-files.mjs publish   UPLOAD them beside the job's failure bundle (CI only)
  node scripts/ci-evidence-files.mjs --help    this text

Read them with: node scripts/ci-status.mjs evidence --run <id>`;

async function main(env = process.env) {
  if (!env.CI_DIGEST_TOKEN || !env.GITHUB_RUN_ID || !env.GITHUB_JOB) {
    console.log('[ci-evidence-files] not published: CI_DIGEST_TOKEN, GITHUB_RUN_ID or GITHUB_JOB is unset');
    return;
  }
  const found = collect({ env });
  if (found.files.length === 0) {
    console.log(`[ci-evidence-files] nothing to publish (${found.index.skipped.length} file(s) skipped)`);
    return;
  }
  const version = bundleVersion(env.GITHUB_RUN_ID, env.GITHUB_JOB);
  const api = httpApi({ ...forgeEndpoint(env), token: env.CI_DIGEST_TOKEN });
  const done = await publish(api, version, found);
  console.log(`[ci-evidence-files] ${done.files.length} file(s) published under ${version}, ${done.skipped.length} skipped`);
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  try {
    if (wantsHelp(args)) console.log(USAGE);
    else {
      const { positionals } = partitionArgs(args, { accepted: ['--help', '-h'], maxPositionals: 1, usage: USAGE });
      if (positionals[0] !== 'publish') {
        console.error(USAGE);
        process.exitCode = 2;
      } else {
        await main().catch((err) => console.error(`[ci-evidence-files] suppressed error: ${redactForPublication(String(err?.message ?? err))}`));
      }
    }
  } catch (err) {
    dieOnArgvError(err, { hard: false });
  }
}
