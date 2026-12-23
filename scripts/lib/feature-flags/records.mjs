// Feature-flag records (feature 122): load and validate feature-flags/*.yaml, and the UTC calendar
// date maths every governance rule uses. Data model: specs/122-governed-feature-flags/data-model.md §1.
//
// Dates are calendar days in UTC, never instants: a record's `removal` is a day, and "today" is the UTC
// day the gate runs on. All arithmetic goes through epoch-day integers so DST and local time zones
// cannot shift a boundary.

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import Ajv2020 from 'ajv/dist/2020.js';

export const RECORDS_DIR = 'feature-flags';
export const GRACE_DAYS = 7;
export const REMOVAL_LIMIT_DAYS = 30;
export const EXTENSION_LIMIT_DAYS = 30;
export const ABSOLUTE_LIMIT_DAYS = 60;
export const TEMPORARY_KINDS = new Set(['release', 'experiment']);

const DAY_MS = 86_400_000;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isCalendarDate(s) {
  if (typeof s !== 'string') return false;
  const m = DATE_RE.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

function toEpochDay(s) {
  if (!isCalendarDate(s)) throw new Error(`not a calendar date: ${s}`);
  const [y, mo, d] = s.split('-').map(Number);
  return Date.UTC(y, mo - 1, d) / DAY_MS;
}

function fromEpochDay(n) {
  return new Date(n * DAY_MS).toISOString().slice(0, 10);
}

export function addDays(date, days) {
  return fromEpochDay(toEpochDay(date) + days);
}

/** Calendar days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from, to) {
  return toEpochDay(to) - toEpochDay(from);
}

export function utcToday(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

let compiledValidator = null;
let schemaPathInUse = null;

function validatorFor(schemaPath) {
  if (compiledValidator && schemaPathInUse === schemaPath) return compiledValidator;
  const schema = JSON.parse(readFileSync(schemaPath, 'utf8'));
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  ajv.addFormat('date', { type: 'string', validate: isCalendarDate });
  compiledValidator = ajv.compile(schema);
  schemaPathInUse = schemaPath;
  return compiledValidator;
}

function describeAjvError(e) {
  const where = e.instancePath ? e.instancePath.replace(/^\//, '').replaceAll('/', '.') : '(record)';
  if (e.keyword === 'required') return `missing required field "${e.params.missingProperty}"${where === '(record)' ? '' : ` in ${where}`}`;
  if (e.keyword === 'additionalProperties') return `unknown field "${e.params.additionalProperty}"${where === '(record)' ? '' : ` in ${where}`}`;
  if (e.keyword === 'not') return `${where}: a field present that this kind forbids (a kill switch has no removal, extension or variants; a release has no variants)`;
  return `${where}: ${e.message}`;
}

const DEFAULT_SCHEMA = new URL('../../../feature-flags/schema.json', import.meta.url).pathname;

/**
 * Schema validation of one parsed record. Returns human-readable error strings, each naming the field.
 * Kind/category consistency and date limits are separate rules in the gate.
 */
export function validateRecord(record, schemaPath = DEFAULT_SCHEMA) {
  const validate = validatorFor(schemaPath);
  if (validate(record)) return [];
  const seen = new Set();
  const out = [];
  for (const e of validate.errors) {
    if (e.keyword === 'if') continue; // the failing `then` branch is reported on its own
    const msg = describeAjvError(e);
    if (!seen.has(msg)) {
      seen.add(msg);
      out.push(msg);
    }
  }
  return out;
}

export const FIXTURE_RECORDS_DIR = 'scripts/__tests__/fixtures/feature-flags';
const TEST_PREFIX = 'mcm.test.';

/**
 * Load every *.yaml record in `dir` (default feature-flags/) under `root`.
 * Returns { records: [{file, record}], errors: [{file, message}] }; `file` is repo-relative with forward slashes.
 * A parse failure is an error, never a crash.
 *
 * `fixtures: true` loads test-only records (research R13): every name MUST be in the reserved `mcm.test.*`
 * namespace, which the production schema refuses, so the rest of the record is validated as if it were not.
 */
export function loadRecords(root, { dir: relDir = RECORDS_DIR, fixtures = false } = {}) {
  const dir = join(root, relDir);
  const records = [];
  const errors = [];
  if (!existsSync(dir)) return { records, errors };
  const localSchema = join(root, RECORDS_DIR, 'schema.json');
  const schemaPath = existsSync(localSchema) ? localSchema : DEFAULT_SCHEMA;
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith('.yaml')) continue;
    const file = `${relDir}/${name}`;
    let record;
    try {
      record = parseYaml(readFileSync(join(dir, name), 'utf8'));
    } catch (err) {
      errors.push({ file, message: `invalid YAML: ${err.message.split('\n')[0]}` });
      continue;
    }
    if (record === null || typeof record !== 'object' || Array.isArray(record)) {
      errors.push({ file, message: 'invalid YAML: a record must be a mapping' });
      continue;
    }
    let subject = record;
    if (fixtures) {
      if (typeof record.name !== 'string' || !record.name.startsWith(TEST_PREFIX)) {
        errors.push({ file, message: `name: a fixture record must be in the reserved ${TEST_PREFIX}* namespace` });
      } else {
        subject = { ...record, name: `mcm.fixture.${record.name.slice(TEST_PREFIX.length)}` };
      }
    }
    for (const message of validateRecord(subject, schemaPath)) errors.push({ file, message });
    records.push({ file, record });
  }
  return { records, errors };
}

/**
 * Where a release or experiment flag stands against its removal date on `today`.
 * state: none | grace (1..GRACE_DAYS days past) | blocking (more than GRACE_DAYS past).
 */
export function overdueStatus(record, today) {
  if (!TEMPORARY_KINDS.has(record.kind) || !isCalendarDate(record.removal)) {
    return { state: 'none', daysOverdue: 0, blockingFrom: null };
  }
  const daysOverdue = daysBetween(record.removal, today);
  const blockingFrom = addDays(record.removal, GRACE_DAYS + 1);
  if (daysOverdue <= 0) return { state: 'none', daysOverdue: 0, blockingFrom };
  if (daysOverdue <= GRACE_DAYS) return { state: 'grace', daysOverdue, blockingFrom };
  return { state: 'blocking', daysOverdue, blockingFrom };
}
