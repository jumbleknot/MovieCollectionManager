// Item #531 — a failed run's Playwright/Maestro files, published safely and readable.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

import {
  INDEX_FILE, MAX_FILES, MAX_FILE_BYTES, classify, collect, publish, safeText, traceTimeline,
} from '../ci-evidence-files.mjs';
import { parseTargetArgs } from '../ci-status.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** A minimal zip, deflated, as Playwright writes: sizes only in the central directory. */
function zip(entries) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const n = Buffer.from(name);
    const data = deflateRawSync(Buffer.from(text));
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(8, 10);
    c.writeUInt32LE(data.length, 20);
    c.writeUInt16LE(n.length, 28);
    c.writeUInt32LE(offset, 42);
    locals.push(local, n, data);
    central.push(c, n);
    offset += 30 + n.length + data.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}
const jsonl = (...rows) => rows.map((r) => JSON.stringify(r)).join('\n');

const SECRET = 'hunter2-typed-value';
const TRACE = zip({
  'test.trace': jsonl(
    { type: 'before', callId: 't@1', startTime: 1, title: `Fill "${SECRET}" getByTestId('pw')`, params: {} },
    { type: 'stdout', text: SECRET },
  ),
  '0-trace.trace': jsonl(
    // An API request's log prints its headers, one per line — measured on a real 1.65 trace.
    { type: 'log', callId: 'c9', time: 3, message: `  cookie: KEYCLOAK_IDENTITY=${SECRET}` },
    { type: 'after', callId: 'c9', endTime: 3, error: { message: `apiRequestContext.get: failed\nCall log:\n\u001b[2m  - → GET http://localhost/x\u001b[22m\n\u001b[2m    - x-tick-secret: ${SECRET}\u001b[22m` } },
    { type: 'context-options', options: { storageState: SECRET } },
    { type: 'before', callId: 'c1', startTime: 2, class: 'Frame', method: 'fill', params: { selector: '[data-testid="pw"]', value: SECRET } },
    { type: 'log', callId: 'c1', time: 3, message: `fill("${SECRET}")` },
    { type: 'after', callId: 'c1', endTime: 4, error: { message: 'Timeout 5000ms exceeded.' }, result: { cookie: SECRET } },
    { type: 'before', callId: 'c2', startTime: 5, class: 'Frame', method: 'goto', params: { url: `http://localhost/home?code=${SECRET}` } },
    { type: 'frame-snapshot', snapshot: { html: ['INPUT', { value: SECRET }] } },
    { type: 'console', time: 6, messageType: 'error', text: 'Agent not found' },
  ),
  '0-trace.network': jsonl({
    type: 'resource-snapshot',
    snapshot: {
      _monotonicTime: 7, time: 12.4,
      request: { method: 'POST', url: `http://localhost/bff-api/agent/run?t=${SECRET}#${SECRET}`, headers: [{ name: 'Cookie', value: SECRET }], postData: { text: SECRET } },
      response: { status: 503, headers: [{ name: 'Set-Cookie', value: SECRET }], content: { text: SECRET } },
    },
  }),
});

test('a trace becomes a timeline that keeps what happened and drops what was typed or sent', () => {
  const out = traceTimeline(TRACE, {});
  assert.ok(!out.includes(SECRET), `the typed value survived:\n${out}`);
  const rows = out.split('\n').map((l) => JSON.parse(l));
  const has = (o) => assert.ok(rows.some((r) => Object.entries(o).every(([k, v]) => r[k] === v)), `missing ${JSON.stringify(o)} in\n${out}`);
  has({ action: 'Frame.fill', selector: '[data-testid="pw"]' });
  has({ error: 'Timeout 5000ms exceeded.' });
  has({ action: 'Frame.goto', url: 'http://localhost/home' });
  has({ console: 'error', text: 'Agent not found' });
  has({ network: 'POST', url: 'http://localhost/bff-api/agent/run', status: 503 });
});

test('text loses known secret values and typed input, and is withheld if a credential remains', () => {
  const env = { E2E_TEST_PASSWORD: 'correct-horse-battery', E2E_TEST_USER: 'someone-visible' };
  assert.ok(!safeText('Call log:\n  - Set-Cookie: KEYCLOAK_IDENTITY=abc; Path=/', {}).text.includes('abc'));
  const maestro = '{"inputTextCommand":{"text":"a \\"quoted\\" secret"}} tapped someone-visible';
  const { text } = safeText(`pw is correct-horse-battery\n${maestro}\n12:00 Input text s3cr3t thing`, env);
  for (const leak of ['correct-horse', 'quoted', 's3cr3t']) assert.ok(!text.includes(leak), text);
  assert.ok(text.includes('tapped someone-visible'), 'ordinary content is kept');
  assert.equal(safeText('Mcm-dev-' + 'planted' + '!', {}).withheld, true);
});

test('only known kinds are published, and a raw trace is never one', () => {
  assert.equal(classify('playwright/a/trace.zip').kind, 'trace');
  for (const p of ['playwright/a/video.webm', 'playwright/x.zip', 'maestro/app.apk', 'playwright/state.har', 'playwright/report.html']) {
    assert.ok(classify(p).skip, p);
  }
});

function withTree(build, check) {
  const cwd = mkdtempSync(join(tmpdir(), 'evidence-'));
  const put = (path, data) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), data);
  };
  try {
    build(put, cwd);
    return check(collect({ cwd, env: {} }), cwd);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
const PW = 'frontend/mcm-app/test-results';

test('collect publishes both tools, the gate before the model tier, and says what it left out', () => {
  withTree(
    (put, cwd) => {
      put(`${PW}/spec-a/trace.zip`, TRACE);
      put(`${PW}/spec-a/test-failed-1.png`, 'png');
      put(`${PW}/spec-a/broken/trace.zip`, 'not a zip');
      put(`${PW}/model/spec-b/test-failed-1.png`, 'png');
      put(`${PW}/spec-a/huge.png`, Buffer.alloc(MAX_FILE_BYTES + 1));
      put('maestro-debug/tests/run1/commands-(agent-search).json', '{}');
      put('outside.txt', 'x');
      symlinkSync(join(cwd, 'outside.txt'), join(cwd, PW, 'link.txt'));
    },
    ({ files, index }) => {
      assert.deepEqual(files.map((f) => f.path).sort(), [
        'maestro/run1/commands-(agent-search).json',
        'playwright/model/spec-b/test-failed-1.png',
        'playwright/spec-a/test-failed-1.png',
        'playwright/spec-a/trace-timeline.jsonl',
      ]);
      assert.equal(files.at(-1).path, 'playwright/model/spec-b/test-failed-1.png');
      assert.ok(files.every((f) => !f.data.includes(SECRET)));
      assert.equal(new Set(files.map((f) => f.upload)).size, files.length);
      assert.ok(files.every((f) => /^evidence-[A-Za-z0-9._-]+$/.test(f.upload)));
      assert.deepEqual(index.skipped.map((s) => s.path).sort(), ['playwright/spec-a/broken/trace.zip', 'playwright/spec-a/huge.png']);
    },
  );
});

test('collect is bounded, and a job with no output publishes nothing', () => {
  withTree(
    (put) => { for (let i = 0; i < MAX_FILES + 5; i++) put(`${PW}/s${i}/a.png`, 'x'); },
    ({ files, index }) => { assert.equal(files.length, MAX_FILES); assert.equal(index.skipped.length, 5); },
  );
  withTree(() => {}, ({ files }) => assert.equal(files.length, 0));
});

test('publish uploads the index last, and lists only what reached the registry', async () => {
  const sent = [];
  const api = { uploadBundle: async (_v, name) => { if (name === 'evidence-01-a.png') throw new Error('413'); sent.push(name); } };
  const found = {
    files: [{ upload: 'evidence-01-a.png', data: Buffer.from('a') }, { upload: 'evidence-02-b.png', data: Buffer.from('b') }],
    index: { files: [{ path: 'a.png', upload: 'evidence-01-a.png' }, { path: 'b.png', upload: 'evidence-02-b.png' }], skipped: [] },
  };
  const done = await publish(api, '1--app-e2e', found);
  assert.deepEqual(sent, ['evidence-02-b.png', INDEX_FILE]);
  assert.deepEqual(done.files.map((f) => f.path), ['b.png']);
  assert.deepEqual(done.skipped, [{ path: 'a.png', reason: 'upload failed' }]);
});

test('the publisher never fails the job, and refuses an argument it does not know', async () => {
  const run = (args) => new Promise((done) => {
    const p = spawn(process.execPath, [join(REPO_ROOT, 'scripts/ci-evidence-files.mjs'), ...args], {
      env: { PATH: process.env.PATH, CI_DIGEST_TOKEN: 'x', GITHUB_RUN_ID: '1', GITHUB_JOB: 'app-e2e', GITHUB_SERVER_URL: 'http://127.0.0.1:1', GITHUB_REPOSITORY: 'o/r' },
      cwd, stdio: 'ignore',
    });
    p.on('close', done);
  });
  const cwd = mkdtempSync(join(tmpdir(), 'evidence-cli-'));
  try {
    mkdirSync(join(cwd, PW), { recursive: true });
    writeFileSync(join(cwd, PW, 'a.png'), 'x');
    assert.equal(await run(['publish']), 0, 'an unreachable forge');
    for (const bad of [[], ['publsh'], ['publish', '--dry-run'], ['publish', 'x']]) assert.equal(await run(bad), 2, bad.join(' '));
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('ci-status evidence lists a run’s files and downloads exactly the one asked for', async () => {
  const index = {
    files: [
      { path: 'playwright/s/test-failed-1.png', upload: 'evidence-01-test-failed-1.png', bytes: 3 },
      { path: '../../escape', upload: 'evidence-02-x', bytes: 1 },
      { path: 'y', upload: '../../other/secret', bytes: 1 },
    ],
    skipped: [{ path: 'playwright/s/video.webm', reason: 'no' }],
  };
  const asked = [];
  const server = createServer((req, res) => {
    asked.push(req.url);
    if (req.url.endsWith(INDEX_FILE) && req.url.includes('/7--app-e2e/')) return res.end(JSON.stringify(index));
    if (req.url.includes('evidence-0')) return res.end('PNG');
    res.statusCode = 404;
    return res.end();
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const cache = mkdtempSync(join(tmpdir(), 'evidence-cache-'));
  process.env.CI_STATUS_CACHE_DIR = cache;
  const { cmdEvidence } = await import('../ci-status.mjs?evidence');
  const conn = { base: `http://127.0.0.1:${server.address().port}/api/v1`, owner: 'o', repo: 'mcm', token: 't' };
  const lines = [];
  const log = console.log;
  console.log = (l) => lines.push(l);
  try {
    await cmdEvidence({ run: '7' }, conn);
    assert.match(lines.join('\n'), /1 .*playwright\/s\/test-failed-1\.png/);
    assert.match(lines.join('\n'), /video\.webm — no/);
    assert.equal(asked.length, 1, 'listing fetches the index alone');
    lines.length = 0;
    await cmdEvidence({ run: '7', file: '1' }, conn);
    assert.equal(lines[0], join(cache, '7--app-e2e/playwright/s/test-failed-1.png'));
    await assert.rejects(cmdEvidence({ run: '7', file: '2' }, conn), /traversal/);
    await assert.rejects(cmdEvidence({ run: '7', file: '3' }, conn), /refusing evidence name/);
    for (const file of ['0', '4', 'x', '1x']) await assert.rejects(cmdEvidence({ run: '7', file }, conn), /--file takes/);
    await assert.rejects(cmdEvidence({}, conn), /--run/);
    assert.equal(await cmdEvidence({ run: '8' }, conn), 0);
  } finally {
    console.log = log;
    server.close();
    rmSync(cache, { recursive: true, force: true });
  }
  assert.equal(parseTargetArgs(['evidence', '--run', '7', '--file', '2']).target.file, '2');
});
