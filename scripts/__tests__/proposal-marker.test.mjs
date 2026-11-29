// The proposal a spec came from (feature 108, data-model.md "Spec link"): the distinct `Proposal #<n>` numbers on the
// spec's **Input** line only. None → not from a proposal; one → that proposal; two or more → ambiguous (the stage hook
// stops and asks; CI writes nothing). A number anywhere else in the spec is not its source.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findProposalNumbers } from '../lib/proposal-marker.mjs';

const spec = (input, rest = '') => `# Feature Specification: x\n\n**Feature Branch**: \`108-x\`\n\n**Input**: ${input}\n\n${rest}\n`;

test('no Proposal # on the Input line → no proposal', () => {
  assert.deepEqual(findProposalNumbers(spec('User description: "do a thing"')), []);
});

test('one Proposal # on the Input line → that number', () => {
  assert.deepEqual(findProposalNumbers(spec('Proposal #1142: Better intake, and its body')), [1142]);
});

test('two different numbers → both, in order (ambiguous)', () => {
  assert.deepEqual(findProposalNumbers(spec('Proposal #12: a, and Proposal #7: b')), [12, 7]);
});

test('the same number repeated counts once', () => {
  assert.deepEqual(findProposalNumbers(spec('Proposal #12: a (see Proposal #12)')), [12]);
});

test('a Proposal # outside the Input line is ignored', () => {
  const text = spec('User description: "no proposal here"', '## Notes\n\nSupersedes Proposal #99.\n');
  assert.deepEqual(findProposalNumbers(text), []);
});

test('no Input line at all, or no text → no proposal', () => {
  assert.deepEqual(findProposalNumbers('# Feature\n\nProposal #5 mentioned in prose.\n'), []);
  assert.deepEqual(findProposalNumbers(undefined), []);
});
