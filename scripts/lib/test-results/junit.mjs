// pytest's JUnit XML (`--junitxml`), read for the fixed shape pytest writes (xunit2): <testcase classname name> with an
// optional <failure>, <error> or <skipped> child. A small, tested reader instead of an XML dependency (research R10).
// An error (a setup or collection failure) counts as failed; a skip and an xfail count as skipped.
import { caseRow } from './common.mjs';

export const name = 'junit';

const decode = (s) => String(s)
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&amp;/g, '&');
const attr = (tag, key) => {
  const m = new RegExp(`\\s${key}="([^"]*)"`).exec(tag);
  return m ? decode(m[1]) : '';
};

export function convert(text, { target, tier = null }) {
  const xml = String(text);
  if (!/<testsuites?\b/.test(xml)) throw new Error('not a JUnit report: no <testsuite> element');
  const rows = [];
  const re = /<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g;
  for (const m of xml.matchAll(re)) {
    const open = m[1];
    const body = m[3] ?? '';
    const outcome = /<(failure|error)\b/.test(body) ? 'fail' : /<skipped\b/.test(body) ? 'skip' : 'pass';
    const cls = attr(open, 'classname');
    const nm = attr(open, 'name');
    rows.push(caseRow({ target, file: attr(open, 'file'), name: cls ? `${cls} > ${nm}` : nm, outcome, tier }));
  }
  const declared = /<testsuite\b[^>]*\stests="(\d+)"/.exec(xml);
  if (declared && Number(declared[1]) !== rows.length && !/<testsuite\b[\s\S]*<testsuite\b/.test(xml)) {
    throw new Error(`JUnit report declares ${declared[1]} tests but ${rows.length} <testcase> elements were read`);
  }
  return rows;
}
