/**
 * No `@jest-environment node` here (feature 087, T043): see the same note in
 * `bff-server-adapter.test.ts`. Plain `jest-environment-node` fails every suite under Jest 30.4+ with
 * jest-expo's lazy globals; the preset's environment is Node-based and skips them.
 */
/**
 * Behind the TLS-terminating proxy, the public origin is CONFIGURED (item #1296; spec 087 FR-002 and
 * FR-003 as revised). Boots the REAL `server.js`; nothing is stubbed on this path.
 *
 * In production Cloudflare terminates TLS and `cloudflared` reaches the BFF over plain HTTP. A route
 * that built a callback on the request's origin sent Keycloak `redirect_uri=http://mcm.…`, which the
 * client does not register ("Invalid parameter: redirect_uri", measured 2026-10-25). Feature 087
 * carried the scheme across by handing `expo-server` an absolute URL; `expo-server` 58.1.2 rebuilds
 * the URL from the socket and drops that, which the earlier version of THIS test caught on the
 * 2026-12-18 lockfile refresh (PR #1288). The routes now build callbacks on `BFF_PUBLIC_ORIGIN`
 * (`src/bff-server/public-origin.ts`, whose own test pins the routes), and these tests pin the half
 * only `server.js` can hold: behind the proxy it will not start without a valid origin, so a deploy
 * that forgot it fails its health probe instead of serving sign-ins that cannot finish.
 *
 * Boots `server.js` beside `fixtures/real-adapter-build`, a minimal `dist/server` holding one API
 * route that returns `request.url`. `express` and `expo-server` resolve from this package's
 * `node_modules` via NODE_PATH.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const APP_ROOT = resolve(__dirname, '..', '..');
const FIXTURE_BUILD = join(__dirname, 'fixtures', 'real-adapter-build');
const ROUTE = '/bff-api/echo-url?start=1&tag=a';

interface Server {
  port: number;
  child: ChildProcess;
  dir: string;
}

async function boot(extraEnv: Record<string, string>): Promise<Server> {
  const dir = mkdtempSync(join(tmpdir(), 'mcm-bff-proxy-'));
  cpSync(join(APP_ROOT, 'server.js'), join(dir, 'server.js'));
  cpSync(join(APP_ROOT, 'web-security-headers.js'), join(dir, 'web-security-headers.js'));
  mkdirSync(join(dir, 'dist', 'client'), { recursive: true });
  cpSync(FIXTURE_BUILD, join(dir, 'dist', 'server'), { recursive: true });
  const port = 33000 + Math.floor(Math.random() * 2000);
  const child = spawn(process.execPath, [join(dir, 'server.js')], {
    cwd: dir,
    env: {
      PATH: process.env.PATH ?? '',
      NODE_PATH: join(APP_ROOT, 'node_modules'),
      NODE_ENV: 'production',
      PORT: String(port),
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout?.on('data', (c: Buffer) => (output += c.toString()));
  child.stderr?.on('data', (c: Buffer) => (output += c.toString()));
  const deadline = Date.now() + 15_000;
  while (!output.includes('MCM BFF listening')) {
    if (child.exitCode !== null)
      throw new Error(`server.js exited with ${child.exitCode}:\n${output}`);
    if (Date.now() > deadline) throw new Error(`server.js did not start within 15 s:\n${output}`);
    await new Promise((r) => setTimeout(r, 50));
  }
  return { port, child, dir };
}

function stop(server: Server | undefined): void {
  server?.child.kill('SIGTERM');
  if (server) rmSync(server.dir, { recursive: true, force: true });
}

/** Boot `server.js` expecting it to EXIT; resolves with its exit code and output. */
async function bootFails(
  extraEnv: Record<string, string>,
): Promise<{ code: number; output: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'mcm-bff-proxy-'));
  try {
    cpSync(join(APP_ROOT, 'server.js'), join(dir, 'server.js'));
    cpSync(join(APP_ROOT, 'web-security-headers.js'), join(dir, 'web-security-headers.js'));
    mkdirSync(join(dir, 'dist', 'client'), { recursive: true });
    cpSync(FIXTURE_BUILD, join(dir, 'dist', 'server'), { recursive: true });
    const child = spawn(process.execPath, [join(dir, 'server.js')], {
      cwd: dir,
      env: {
        PATH: process.env.PATH ?? '',
        NODE_PATH: join(APP_ROOT, 'node_modules'),
        NODE_ENV: 'production',
        PORT: String(35000 + Math.floor(Math.random() * 2000)),
        ...extraEnv,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout?.on('data', (c: Buffer) => (output += c.toString()));
    child.stderr?.on('data', (c: Buffer) => (output += c.toString()));
    const code = await new Promise<number>((res, rej) => {
      const timer = setTimeout(() => {
        child.kill('SIGTERM');
        rej(new Error(`server.js was expected to exit but kept running:\n${output}`));
      }, 15_000);
      child.on('exit', (c) => {
        clearTimeout(timer);
        res(c ?? -1);
      });
    });
    return { code, output };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The URL the route received, for a request carrying these headers. Anything but a 200 rejects. */
function urlSeen(server: Server, headers: Record<string, string>): Promise<string> {
  return new Promise((res, rej) => {
    const req = httpRequest(
      { host: '127.0.0.1', port: server.port, method: 'GET', path: ROUTE, headers },
      (r) => {
        let body = '';
        r.setEncoding('utf8');
        r.on('data', (c: string) => (body += c));
        r.on('end', () => {
          if (r.statusCode !== 200) {
            rej(new Error(`expected 200 from the fixture route, got ${r.statusCode}: ${body}`));
            return;
          }
          res((JSON.parse(body) as { url: string }).url);
        });
      },
    );
    req.on('error', rej);
    req.end();
  });
}

describe('behind the proxy (TRUSTED_PROXY=true, as production runs)', () => {
  it('refuses to start without BFF_PUBLIC_ORIGIN', async () => {
    const { code, output } = await bootFails({ TRUSTED_PROXY: 'true' });
    expect(code).not.toBe(0);
    expect(output).toContain('BFF_PUBLIC_ORIGIN');
    expect(output).not.toContain('MCM BFF listening');
  }, 20_000);

  it.each([
    'mcm.example.test',
    'https://mcm.example.test/app',
    'https://mcm.example.test/?x=1',
    'ftp://mcm.example.test',
  ])(
    'refuses to start with BFF_PUBLIC_ORIGIN=%s',
    async (value) => {
      const { code, output } = await bootFails({ TRUSTED_PROXY: 'true', BFF_PUBLIC_ORIGIN: value });
      expect(code).not.toBe(0);
      expect(output).toContain('BFF_PUBLIC_ORIGIN must be an http(s) origin');
    },
    20_000,
  );

  describe('with a valid BFF_PUBLIC_ORIGIN', () => {
    let server: Server;
    beforeAll(async () => {
      server = await boot({ TRUSTED_PROXY: 'true', BFF_PUBLIC_ORIGIN: 'https://mcm.example.test' });
    }, 20_000);
    afterAll(() => stop(server));

    it('starts and serves API routes', async () => {
      // What a route behind cloudflared is handed: the socket's http, whatever X-Forwarded-Proto
      // says. Nothing builds a callback on it; this pins only that the server is up and routing.
      await expect(
        urlSeen(server, { host: 'mcm.example.test', 'x-forwarded-proto': 'https' }),
      ).resolves.toMatch(/^https?:\/\/mcm\.example\.test\/bff-api\/echo-url\?start=1&tag=a$/);
    });
  });
});

describe('without a trusted proxy (TRUSTED_PROXY unset, dev and the E2E containers)', () => {
  let server: Server;
  beforeAll(async () => {
    server = await boot({});
  }, 20_000);
  afterAll(() => stop(server));

  it('starts without BFF_PUBLIC_ORIGIN, and a client-supplied X-Forwarded-Proto changes nothing', async () => {
    await expect(
      urlSeen(server, { host: 'mcm.example.test', 'x-forwarded-proto': 'https' }),
    ).resolves.toBe(`http://mcm.example.test${ROUTE}`);
  });

  it('still refuses an invalid BFF_PUBLIC_ORIGIN', async () => {
    const { code } = await bootFails({ BFF_PUBLIC_ORIGIN: 'mcm.example.test' });
    expect(code).not.toBe(0);
  }, 20_000);
});
