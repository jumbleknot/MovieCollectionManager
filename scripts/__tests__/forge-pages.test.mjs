// Item #1384: the forge ignores `page` and `limit` on GET /issues/{n}/comments and answers every comment each time
// (measured 2027-01-01 on item #1253: pages 1 and 2 were the same 55 comments). A loop that stops only on a short
// page then added the whole list once per page: 6 merges were reported as 120. The fakes here behave the same way.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { readAllPages } from '../lib/forge-pages.mjs';
import * as ledger from '../lib/automerge-ledger.mjs';
import { makeControllerIo } from '../dependency-automerge.mjs';
import { allComments } from '../backlog.mjs';
import { readLedgerComments, automergeSection } from '../renovate-health.mjs';

const AUTHOR = 'mcm-automerge';
const AT = '2027-01-01T09:06:02Z';
const rec = (id, kind, fields) => ({ id, user: { login: AUTHOR }, created_at: AT, body: ledger.formatRecord(kind, fields, `record ${id}`) });
/** 64 ledger comments: 6 merges, one rebase, the rest skips. */
const LEDGER = Array.from({ length: 64 }, (_, i) => {
  if (i < 6) return rec(i + 1, 'merged', { pr: 1370 + i, branch: `renovate/b${i}`, head: String(i).repeat(40), merge: 'f'.repeat(40) });
  if (i === 6) return rec(7, 'rebased', { pr: 9, branch: 'renovate/x', head: 'a'.repeat(40), updates: 'aaaaaaaaaaaa' });
  return rec(i + 1, 'skipped', { outcome: 'paused' });
});

test('readAllPages: a forge that ignores page gives each row once, and the second page ends the read', async () => {
  let calls = 0;
  const rows = await readAllPages(async () => { calls += 1; return LEDGER; });
  assert.equal(rows.length, 64);
  assert.equal(calls, 2);
});

test('readAllPages: a forge that pages is read to the end, in order; a row repeated across a page edge counts once', async () => {
  const all = Array.from({ length: 120 }, (_, i) => ({ id: i + 1 }));
  const shifted = { 1: all.slice(0, 50), 2: all.slice(49, 99), 3: all.slice(99) };
  const rows = await readAllPages(async (page) => shifted[page] ?? []);
  assert.deepEqual(rows.map((r) => r.id), all.map((r) => r.id));
});

test('readAllPages: rows without an id are keyed by sha or filename; no answer is an empty list', async () => {
  const files = Array.from({ length: 60 }, (_, i) => ({ filename: `f${i}` }));
  assert.equal((await readAllPages(async () => files)).length, 60);
  const commits = Array.from({ length: 60 }, (_, i) => ({ sha: `s${i}` }));
  assert.equal((await readAllPages(async () => commits)).length, 60);
  assert.deepEqual(await readAllPages(async () => null), []);
});

test('the controller reads each ledger record once, so one rebase counts as one against the cap of 3', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify(LEDGER), { status: 200, headers: { 'content-type': 'application/json' } });
  try {
    const io = makeControllerIo({ read: 't', issue: 't', write: () => 't' }, { log: () => {} });
    const { records } = ledger.readRecords(await io.listComments(1253), { author: AUTHOR });
    assert.equal(records.length, 64);
    assert.equal(ledger.rebaseCount(records, 9, 'aaaaaaaaaaaa'), 1);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('the weekly digest reports the ledger\'s 6 merges as 6', async () => {
  const comments = await readLedgerComments(async () => LEDGER, '/repos/o/r', 1253, '2026-12-25T00:00:00Z');
  const text = automergeSection({ issue: { number: 1253, state: 'open', labels: [] }, comments, now: new Date('2027-01-01T12:00:00Z'), author: AUTHOR }).join('\n');
  assert.match(text, /Automatic merges this week[^\n]*\b6\b/);
  assert.doesNotMatch(text, /\b120\b/);
});

test('backlog reads each comment once', async () => {
  assert.equal((await allComments({ R: '/repos/o/r', call: async () => ({ data: LEDGER }) }, 1253)).length, 64);
});
