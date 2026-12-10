// Item #579 — a mobile agent flow must not gate on WHICH route the model chose for a turn.
//
// `selection-options` / `disambiguation-options` render only when the turn was routed to a node that
// offers a choice, and that routing is the model's. The web suite can retire such an assertion to
// `@model-decision`; the mobile suite has no tiers, so the rule here is:
//
//   * a wait on one of those ids is `optional: true` and follows `_await-turn.yaml` in the same
//     launch segment — the turn itself must be answered, the branch need not be taken; OR
//   * the comment directly above the wait contains `PROVABLE ROUTE:` and says why code we control,
//     not the model, decides it.
//
// Line-based rather than a YAML parse, so it needs no dependency and can read the comments.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const FLOWS = join(REPO_ROOT, 'frontend/mcm-app/tests/e2e/mobile');
const BRANCH_ID = /^\s*id:\s*["']?(selection-options|disambiguation-options)["']?\s*$/;
const WAITS = new Set(['extendedWaitUntil', 'assertVisible', 'scrollUntilVisible']);

/** Violations in one flow's text, as `line N: why`. */
function violations(text) {
  const lines = text.split(/\r?\n/);
  const isComment = (l) => /^\s*#/.test(l);
  const out = [];
  let awaited = false;
  lines.forEach((line, i) => {
    if (isComment(line)) return;
    if (/^\s*- launchApp\b/.test(line)) awaited = false;
    if (line.includes('_await-turn.yaml')) awaited = true;
    if (!BRANCH_ID.test(line)) return;

    // The command this id belongs to: the nearest `- name:` above it, at a smaller indent.
    const indent = line.search(/\S/);
    let start = i;
    while (start >= 0 && !(/^\s*- /.test(lines[start]) && lines[start].search(/\S/) < indent)) start--;
    const name = lines[start]?.match(/^\s*- (\w+)/)?.[1];
    if (!WAITS.has(name)) return; // a `when:` condition, an assertNotVisible, …

    const dash = lines[start].search(/\S/);
    let end = start + 1;
    while (end < lines.length && (lines[end].trim() === '' || lines[end].search(/\S/) > dash)) end++;
    const block = lines.slice(start, end).filter((l) => !isComment(l)).join('\n');
    if (/\bnotVisible:/.test(block)) return;

    if (/\boptional:\s*true\b/.test(block)) {
      if (!awaited) out.push(`line ${i + 1}: an optional wait with no _await-turn.yaml before it`);
      return;
    }
    let c = start - 1;
    const comment = [];
    while (c >= 0 && isComment(lines[c])) comment.push(lines[c--]);
    if (!comment.some((l) => l.includes('PROVABLE ROUTE:'))) {
      out.push(`line ${i + 1}: a required wait on a route the model chooses`);
    }
  });
  return out;
}

test('no mobile flow gates on the route the model chose', () => {
  const found = readdirSync(FLOWS)
    .filter((f) => f.endsWith('.yaml'))
    .flatMap((f) => violations(readFileSync(join(FLOWS, f), 'utf8')).map((v) => `${f} ${v}`));
  assert.deepEqual(found, [], 'see the header of this guard for the two accepted forms');
});

// The guard itself, proven on planted flows.
const wait = (id, extra = '') =>
  `- extendedWaitUntil:\n    visible:\n      id: "${id}"\n    timeout: 1000\n${extra}`;
const AWAIT = '- runFlow: "_await-turn.yaml"\n';

test('a required wait is refused, with or without _await-turn', () => {
  for (const id of ['selection-options', 'disambiguation-options']) {
    assert.equal(violations(wait(id)).length, 1);
    assert.equal(violations(AWAIT + wait(id)).length, 1);
  }
  assert.equal(violations('- assertVisible:\n    id: "selection-options"\n').length, 1);
});

test('an optional wait needs _await-turn in the SAME launch segment', () => {
  const optional = wait('selection-options', '    optional: true\n');
  assert.deepEqual(violations(AWAIT + optional), []);
  assert.equal(violations(optional).length, 1);
  assert.equal(violations(`${AWAIT}- launchApp:\n    clearState: true\n${optional}`).length, 1);
  assert.equal(violations(`# ${AWAIT}${optional}`).length, 1, 'a commented-out helper does not count');
});

test('a justification must be directly above the wait', () => {
  assert.deepEqual(violations(`# PROVABLE ROUTE: one exact match.\n${wait('selection-options')}`), []);
  assert.equal(violations(`# PROVABLE ROUTE: x\n- tapOn:\n    id: "y"\n${wait('selection-options')}`).length, 1);
});

test('conditions and negative waits are not gates', () => {
  assert.deepEqual(
    violations('- runFlow:\n    when:\n      visible:\n        id: "selection-options"\n    file: "x.yaml"\n'),
    [],
  );
  assert.deepEqual(violations('- assertNotVisible:\n    id: "selection-options"\n'), []);
  assert.deepEqual(violations('- extendedWaitUntil:\n    notVisible:\n      id: "selection-options"\n'), []);
});
