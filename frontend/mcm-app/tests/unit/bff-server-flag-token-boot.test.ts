/**
 * Feature 123 (T008) — `server.js` runs the flag-token check once at start (FR-001, FR-006).
 *
 * The check lives in the Metro bundle (src/bff-server/flag-token-check.ts) and `server.js` cannot
 * import it, so after `listen` the server calls its own `GET /bff-api/health` once, over loopback,
 * the way the backup scheduler calls its tick. That first call logs the ERROR line for a bad token.
 * A failing answer is only a warning: the check must never stop the BFF serving.
 *
 * Booted like bff-server-adapter.test.ts: the REAL server.js in a temp directory, with a preload
 * (fixtures/expo-adapter-health-stub.cjs) standing in for the Expo handler and recording requests.
 * No `@jest-environment node`, for the reason given at the top of that suite.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const APP_ROOT = resolve(__dirname, '..', '..');
const STUB = join(__dirname, 'fixtures', 'expo-adapter-health-stub.cjs');

interface Booted {
  child: ChildProcess;
  dir: string;
  port: number;
  output: () => string;
}

const booted: Booted[] = [];

async function boot(healthStatus: number): Promise<Booted> {
  const dir = mkdtempSync(join(tmpdir(), 'mcm-bff-flag-token-'));
  cpSync(join(APP_ROOT, 'server.js'), join(dir, 'server.js'));
  cpSync(join(APP_ROOT, 'web-security-headers.js'), join(dir, 'web-security-headers.js'));
  mkdirSync(join(dir, 'dist', 'client'), { recursive: true });
  const port = 33000 + Math.floor(Math.random() * 2000);
  let output = '';
  const child = spawn(process.execPath, ['-r', STUB, join(dir, 'server.js')], {
    cwd: dir,
    env: {
      PATH: process.env.PATH ?? '',
      NODE_PATH: join(APP_ROOT, 'node_modules'),
      NODE_ENV: 'production',
      PORT: String(port),
      STUB_HEALTH_STATUS: String(healthStatus),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', (c: Buffer) => (output += c.toString()));
  child.stderr?.on('data', (c: Buffer) => (output += c.toString()));
  const b = { child, dir, port, output: () => output };
  booted.push(b);
  return b;
}

async function waitFor(b: Booted, text: string, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (b.child.exitCode !== null) throw new Error(`server.js exited:\n${b.output()}`);
    if (b.output().includes(text)) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`"${text}" not seen within ${ms} ms:\n${b.output()}`);
}

/** Raw node:http: jest-expo's `fetch` is Expo's, whose response carries no `status` here. */
function statusOf(port: number, path: string): Promise<number> {
  return new Promise((res, rej) => {
    const req = httpRequest({ host: '127.0.0.1', port, method: 'GET', path }, (r) => {
      r.resume();
      r.on('end', () => res(r.statusCode ?? 0));
    });
    req.on('error', rej);
    req.end();
  });
}

const healthRequests = (b: Booted) =>
  b
    .output()
    .split('\n')
    .filter((l) => l.startsWith('stub-request: GET /bff-api/health '));

afterAll(() => {
  for (const b of booted) {
    b.child.kill('SIGTERM');
    rmSync(b.dir, { recursive: true, force: true });
  }
});

describe('server.js — the start-up flag-token self-check', () => {
  it('calls GET /bff-api/health exactly once, over loopback, after listening', async () => {
    const b = await boot(200);
    await waitFor(b, 'MCM BFF listening');
    await waitFor(b, 'stub-request: GET /bff-api/health');
    await new Promise((r) => setTimeout(r, 500)); // a second call would have arrived by now
    expect(healthRequests(b)).toHaveLength(1);
    expect(healthRequests(b)[0]).toMatch(/from (::ffff:)?127\.0\.0\.1$/);
  }, 20_000);

  it('only warns when the self-check fails, and keeps serving', async () => {
    const b = await boot(500);
    await waitFor(b, 'MCM BFF: flag-token self-check');
    expect(b.output()).toMatch(/MCM BFF: flag-token self-check returned HTTP 500/);
    expect(await statusOf(b.port, '/collections')).toBe(200);
    expect(b.child.exitCode).toBeNull();
  }, 20_000);
});
