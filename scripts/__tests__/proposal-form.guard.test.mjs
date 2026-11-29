// The proposal form (feature 108; FR-001, FR-002, US1-AC1, US4-AC4). BELAY's pdlc server files proposals through this
// form's sections and its check_setup compares the target's copy with its master, so the form must stay BYTE-IDENTICAL
// to the master copied into fixtures/pdlc-contract/ (SOURCE.md says how to keep in step). The backlog item form is
// untouched: proposals sit beside it, they do not replace it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const FORM = join(ROOT, '.forgejo', 'issue_template', 'proposal.yaml');
const MASTER = join(ROOT, 'scripts', '__tests__', 'fixtures', 'pdlc-contract', 'proposal.yaml');

test('.forgejo/issue_template/proposal.yaml is byte-identical to the master copy', () => {
  // assert.ok on a Buffer comparison, not deepEqual on strings: a failure must not print both forms.
  assert.ok(readFileSync(FORM).equals(readFileSync(MASTER)), 'proposal.yaml differs from fixtures/pdlc-contract/proposal.yaml — copy it with cp, never retype it');
});

test('the backlog item form is still there, under its own name', () => {
  assert.ok(existsSync(join(ROOT, '.forgejo', 'issue_template', 'backlog-item.yaml')));
});
