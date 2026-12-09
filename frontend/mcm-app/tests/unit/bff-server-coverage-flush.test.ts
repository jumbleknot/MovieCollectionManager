/**
 * Feature 114 (T025): `server.js` flushes V8 coverage on SIGUSR2, and only when coverage is on.
 *
 * The BFF container half of mcm-app's integration coverage (research R4) runs the dev BFF with
 * `NODE_V8_COVERAGE` set. V8 writes that directory only at a clean exit, and CI tears the stack
 * down by stopping the container, so `server.js` registers a SIGUSR2 handler calling
 * `v8.takeCoverage()`; the coverage step sends the signal before collecting. Production never sets
 * `NODE_V8_COVERAGE`, so there the handler must not exist at all (FR-005: the run is unchanged).
 *
 * Booted exactly as `bff-server-adapter.test.ts` boots it (see that file for the stub and the
 * environment note), plus a tiny preload that reports the SIGUSR2 listener count once `server.js`
 * has finished its synchronous top level.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const APP_ROOT = resolve(__dirname, '..', '..');
const STUB = join(__dirname, 'fixtures', 'expo-adapter-stub.cjs');

interface Server {
  child: ChildProcess;
  port: number;
  output: () => string;
}

let dir: string;
const servers: Server[] = [];

function get(port: number, path: string): Promise<number> {
  return new Promise((res, rej) => {
    const req = httpRequest({ host: '127.0.0.1', port, method: 'GET', path }, (r) => {
      r.resume();
      r.on('end', () => res(r.statusCode ?? 0));
    });
    req.on('error', rej);
    req.end();
  });
}

async function until(what: string, check: () => boolean, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(what);
}

async function boot(extraEnv: Record<string, string>): Promise<Server> {
  const port = 33000 + Math.floor(Math.random() * 2000);
  let output = '';
  const child = spawn(
    process.execPath,
    ['-r', STUB, '-r', join(dir, 'report-listeners.cjs'), join(dir, 'server.js')],
    {
      cwd: dir,
      env: {
        PATH: process.env.PATH ?? '',
        NODE_PATH: join(APP_ROOT, 'node_modules'),
        NODE_ENV: 'production',
        PORT: String(port),
        BFF_SOURCE: 'coverage-flush-test',
        EXPO_PUBLIC_KEYCLOAK_URL: 'http://keycloak.test:8099',
        ...extraEnv,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  child.stdout?.on('data', (c: Buffer) => (output += c.toString()));
  child.stderr?.on('data', (c: Buffer) => (output += c.toString()));
  const server = { child, port, output: () => output };
  servers.push(server);
  await until(`server.js did not start:\n${output}`, () => output.includes('MCM BFF listening'));
  return server;
}

const listeners = (s: Server): number =>
  Number(/SIGUSR2-listeners=(\d+)/.exec(s.output())?.[1] ?? NaN);

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'mcm-bff-coverage-'));
  cpSync(join(APP_ROOT, 'server.js'), join(dir, 'server.js'));
  cpSync(join(APP_ROOT, 'web-security-headers.js'), join(dir, 'web-security-headers.js'));
  mkdirSync(join(dir, 'dist', 'client'), { recursive: true });
  // setImmediate runs after the main module's synchronous top level, where handlers are registered.
  writeFileSync(
    join(dir, 'report-listeners.cjs'),
    "setImmediate(() => console.log('SIGUSR2-listeners=' + process.listenerCount('SIGUSR2')));\n",
  );
});

afterAll(() => {
  for (const s of servers) s.child.kill('SIGKILL');
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('server.js — V8 coverage flush (feature 114)', () => {
  it('with NODE_V8_COVERAGE, SIGUSR2 writes a coverage file and the server keeps serving', async () => {
    const v8dir = join(dir, 'v8');
    mkdirSync(v8dir);
    const s = await boot({ NODE_V8_COVERAGE: v8dir });
    expect(await get(s.port, '/bff-api/health')).toBeGreaterThan(0);

    s.child.kill('SIGUSR2');
    await until('no coverage file written after SIGUSR2', () =>
      readdirSync(v8dir).some((f) => /^coverage-.*\.json$/.test(f)),
    ).catch((e: Error) => {
      throw new Error(`${e.message}\n${s.output()}`);
    });

    expect(s.child.exitCode).toBeNull();
    expect(await get(s.port, '/bff-api/health')).toBeGreaterThan(0);
    expect(listeners(s)).toBe(1);
  }, 30_000);

  it('without NODE_V8_COVERAGE, no SIGUSR2 handler is registered (production is unchanged)', async () => {
    const s = await boot({});
    await until('the listener report never printed', () => /SIGUSR2-listeners=/.test(s.output()));
    expect(listeners(s)).toBe(0);
  }, 30_000);
});
