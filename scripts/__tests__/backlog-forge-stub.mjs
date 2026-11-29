// A stubbed forge for driving backlog.mjs's commands end to end, offline (feature 108; ported from BELAY's
// backlog.test.mjs `runCmd014`). Not a test file: the guardrails glob `*.test.mjs` does not run it.
//
// `runBacklog(argv, route)` runs `main(argv)` with `globalThis.fetch` answering through
// `route(method, path, url, body)` → `{ status?, data?, headers?, transport? }`, and returns
// `{ code, out, calls, writes }`. A thrown BacklogError is caught and its message appended to `out`, as the CLI
// prints it. MCM_FORGE_ISSUE_TOKEN is set to a fake value for the run and restored afterwards.
import { main as backlogMain } from '../backlog.mjs';

export async function runBacklog(argv, route, { env = {} } = {}) {
  const calls = [];
  const out = [];
  const realFetch = globalThis.fetch;
  const realLog = console.log;
  const keys = ['MCM_FORGE_ISSUE_TOKEN', 'MCM_FORGE_TOKEN', ...Object.keys(env)];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  process.env.MCM_FORGE_ISSUE_TOKEN = 'test-token';
  for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  console.log = (...a) => out.push(a.join(' '));
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(init.body) : undefined;
    const path = u.pathname.replace(/^.*\/api\/v1/, '');
    calls.push({ method, path, query: Object.fromEntries(u.searchParams), body });
    const a = await route(method, path, u, body);
    if (a?.transport) throw new Error('connect ECONNREFUSED');
    const status = a?.status ?? 200;
    return { ok: status < 300, status, headers: new Headers(a?.headers ?? {}), text: async () => JSON.stringify(a?.data ?? {}) };
  };
  try {
    const code = await backlogMain(argv).catch((e) => { out.push(e.message); return e.code ?? -1; });
    return { code, calls, out: out.join('\n'), writes: calls.filter((c) => c.method !== 'GET') };
  } finally {
    globalThis.fetch = realFetch;
    console.log = realLog;
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

/** An issue as the forge lists it. */
export const issue = (number, labels, extra = {}) => ({
  number, title: `item ${number}`, state: 'open', labels: labels.map((name) => ({ name })), ...extra,
});
