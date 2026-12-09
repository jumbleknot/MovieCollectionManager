#!/usr/bin/env node
// Feature 114 (research R12): the determinism probe for a coverage tier.
//
//   node scripts/coverage-diff.mjs <a.lcov> <b.lcov>
//
// Compares the EXECUTABLE-line and COVERED-line sets of two LCOV reports (hit counts are ignored: a loop may run a
// different number of times, but the same lines must run). Exit 0 when identical; 1 with the first 20 differences;
// 2 for a usage error or an unreadable report — never a comparison of empty sets. A tier whose two runs on one
// commit differ moves to informational by a recorded decision (FR-003, FR-004).
import { parseArgs } from 'node:util';
import { LcovError, readLcov } from './lib/coverage/lcov.mjs';
import { isMain } from './lib/is-main.mjs';

const LIMIT = 20;

export function compare(a, b) {
  const diffs = [];
  const files = [...new Set([...a.keys(), ...b.keys()])].sort();
  for (const f of files) {
    const la = a.get(f) ?? new Map();
    const lb = b.get(f) ?? new Map();
    const lines = [...new Set([...la.keys(), ...lb.keys()])].sort((x, y) => x - y);
    for (const ln of lines) {
      const inA = la.has(ln);
      const inB = lb.has(ln);
      if (inA !== inB) diffs.push(`${f}:${ln} executable in ${inA ? 'a' : 'b'} only`);
      else if ((la.get(ln) > 0) !== (lb.get(ln) > 0)) diffs.push(`${f}:${ln} covered in ${la.get(ln) > 0 ? 'a' : 'b'} only`);
    }
  }
  return diffs;
}

export function main(argv = process.argv.slice(2), out = console) {
  let positionals;
  try {
    ({ positionals } = parseArgs({ args: argv, options: {}, allowPositionals: true, strict: true }));
  } catch (e) {
    out.error(`coverage-diff: ${e.message}\nusage: node scripts/coverage-diff.mjs <a.lcov> <b.lcov>`);
    return 2;
  }
  if (positionals.length !== 2) {
    out.error('usage: node scripts/coverage-diff.mjs <a.lcov> <b.lcov>');
    return 2;
  }
  let a;
  let b;
  try {
    a = readLcov(positionals[0]);
    b = readLcov(positionals[1]);
  } catch (e) {
    if (!(e instanceof LcovError)) throw e;
    out.error(`coverage-diff: ${e.message}`);
    return 2;
  }
  const diffs = compare(a, b);
  if (diffs.length === 0) {
    out.log('DA sets identical');
    return 0;
  }
  out.log(`${diffs.length} difference(s):`);
  for (const d of diffs.slice(0, LIMIT)) out.log(`  ${d}`);
  if (diffs.length > LIMIT) out.log(`  … and ${diffs.length - LIMIT} more`);
  return 1;
}

if (isMain(import.meta.url)) process.exitCode = main();
