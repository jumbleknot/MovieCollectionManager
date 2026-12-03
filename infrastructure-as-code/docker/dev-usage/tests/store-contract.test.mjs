// Feature 105 — the store contract, against a REAL Postgres + PostgREST + Keycloak (no mocks;
// constitution "Test Type Integrity"). Run through `pnpm nx dev-usage-integration
// infrastructure-as-code`, which brings the stack up and passes its URLs and secrets in DEV_USAGE_IT_*.
// Without them every test SKIPS — unless MCM_REQUIRE_LIVE_STACK=1, which makes that a failure.
// (US1-AC1, US1-AC5; FR-008, FR-013, FR-014, SC-003; contracts/store-http.md)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { obtainAccessToken } from '../../../../scripts/lib/cc-usage/obtain-access-token.mjs';
import { sendBatches } from '../../../../scripts/lib/cc-usage/ship-records.mjs';
import { sessionTotals } from '../../../../scripts/lib/cc-usage/transcript-files.mjs';
import { FIXTURES, SESSION, envFor, hookEvent, runCli, tempConfigDir } from '../../../../scripts/__tests__/cc-usage-test-support.mjs';

const E = process.env;
const live = Boolean(E.DEV_USAGE_IT_INGEST_URL);
const requireLive = E.MCM_REQUIRE_LIVE_STACK === '1';
const opts = live ? {} : { skip: requireLive ? false : 'store stack not running (use `pnpm nx dev-usage-integration infrastructure-as-code`)' };
const it = (name, fn) => test(name, opts, async () => {
  if (!live) assert.fail('MCM_REQUIRE_LIVE_STACK=1 but the store stack is not running — run it through `pnpm nx dev-usage-integration infrastructure-as-code`');
  await fn();
});

const INGEST = E.DEV_USAGE_IT_INGEST_URL;
const COMPOSE = live ? JSON.parse(E.DEV_USAGE_IT_COMPOSE) : [];

function docker(args) {
  const r = spawnSync('docker', [...COMPOSE, ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, `docker ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}
const psql = (sql, role = null) => docker(['exec', '-T', 'dev-usage-postgres', 'psql', '-U', 'dev_usage', '-d', 'dev_usage', '-v', 'ON_ERROR_STOP=1', '-Atc', role ? `SET ROLE ${role}; ${sql}` : sql]);
const psqlFails = (sql, role) => spawnSync('docker', [...COMPOSE, 'exec', '-T', 'dev-usage-postgres', 'psql', '-U', 'dev_usage', '-d', 'dev_usage', '-v', 'ON_ERROR_STOP=1', '-Atc', `SET ROLE ${role}; ${sql}`], { encoding: 'utf8' });

let tokenDir;
async function token() {
  tokenDir ??= mkdtempSync(join(tmpdir(), 'dev-usage-it-'));
  return (await obtainAccessToken({ configDir: tokenDir, tokenUrl: E.DEV_USAGE_IT_TOKEN_URL, clientSecret: E.DEV_USAGE_IT_CLIENT_SECRET })).token;
}
const req = async (path, init = {}, tok) => fetch(`${INGEST}${path}`, {
  ...init,
  headers: { 'content-type': 'application/json', ...(tok === null ? {} : { authorization: `Bearer ${tok ?? await token()}` }), ...(init.headers ?? {}) },
});
const claims = (jwt) => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'));

async function kcAdmin() {
  const t = await fetch(`${E.DEV_USAGE_IT_KC_URL}/realms/master/protocol/openid-connect/token`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'password', client_id: 'admin-cli', username: 'admin', password: E.DEV_USAGE_IT_KC_ADMIN_PASSWORD }),
  }).then((r) => r.json());
  return { authorization: `Bearer ${t.access_token}`, 'content-type': 'application/json' };
}

const session = (id, extra = {}) => ({ session_id: id, project_dir: '-it', capture_status: 'partial', partial_reasons: [], compactions: 0, parser_version: 1, ...extra });
const call = (sid, n, extra = {}) => ({
  session_id: sid, message_id: `msg_${n}`, request_id: `req_${n}`, turn_seq: 1, agent_id: null, ts: '2026-11-20T10:00:00Z', model: 'm',
  input_tokens: n, output_tokens: 2 * n, cache_read_tokens: 3 * n, cache_write_5m_tokens: 4, cache_write_1h_tokens: 1, thinking_tokens: null, skill: null, ...extra,
});
const shipOpts = (sid) => ({ configDir: tokenDir, ingestUrl: INGEST, getToken: token, sessionId: sid, spoolOnFailure: false });

const snapshotCatalog = () => [
  // pg_dump 18 stamps a random \restrict / \unrestrict token on every dump; it is not schema.
  docker(['exec', '-T', 'dev-usage-postgres', 'pg_dump', '-U', 'dev_usage', '-d', 'dev_usage', '--schema-only', '-n', 'usage'])
    .split('\n').filter((l) => !/^\\(un)?restrict /.test(l)).join('\n'),
  psql("SELECT rolname, rolcanlogin, rolinherit FROM pg_roles WHERE rolname IN ('authenticator','usage_writer','usage_reader') ORDER BY 1"),
  psql("SELECT grantee, table_name, privilege_type FROM information_schema.role_table_grants WHERE table_schema = 'usage' ORDER BY 1, 2, 3"),
].join('\n----\n');

// The re-apply goes through a RESTART of the idling init, the same path a host reboot takes.
it('the schema applied a second time changes nothing', async () => {
  const before = snapshotCatalog();
  const id = docker(['ps', '-q', 'dev-usage-schema-init']).trim();
  assert.ok(id, 'dev-usage-schema-init is not running');
  const started = () => spawnSync('docker', ['inspect', '-f', '{{.State.StartedAt}}', id], { encoding: 'utf8' }).stdout.trim();
  const health = () => spawnSync('docker', ['inspect', '-f', '{{.State.Health.Status}}', id], { encoding: 'utf8' }).stdout.trim();
  const firstStart = started();
  docker(['restart', 'dev-usage-schema-init']);
  let ok = false;
  for (let i = 0; i < 60 && !ok; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    ok = started() !== firstStart && health() === 'healthy';
  }
  assert.ok(ok, `schema-init did not come back healthy after a restart (health: ${health()})`);
  assert.match(docker(['logs', '--since', firstStart, 'dev-usage-schema-init']), /applying 040-us1-views\.sql[\s\S]*schema applied/);
  assert.equal(snapshotCatalog(), before);
});

it('a Keycloak token for dev-usage-capture is accepted, and carries role usage_writer and aud dev-usage', async () => {
  const t = await token();
  const c = claims(t);
  assert.equal(c.role, 'usage_writer');
  assert.ok([c.aud].flat().includes('dev-usage'), `aud ${JSON.stringify(c.aud)}`);
  assert.equal(c.azp, 'dev-usage-capture');
  assert.equal((await req('/sessions?limit=1')).status, 200);
});

it('no token, and a token for another realm client, are refused', async () => {
  assert.equal((await req('/sessions?limit=1', {}, null)).status, 401);
  const other = await fetch(E.DEV_USAGE_IT_TOKEN_URL, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: 'agent-gateway', client_secret: E.DEV_USAGE_IT_OTHER_CLIENT_SECRET }),
  }).then((r) => r.json());
  assert.ok(other.access_token, 'the other client issued a token');
  assert.equal((await req('/sessions?limit=1', {}, other.access_token)).status, 401);
  assert.equal((await req('/sessions?limit=1', {}, 'not.a.jwt')).status, 401);
});

it('upserts on every natural key are idempotent', async () => {
  await token();
  const sid = randomUUID();
  const batches = {
    sessions: [session(sid)],
    turns: [{ session_id: sid, turn_seq: 1, origin: 'human', started_at: '2026-11-20T10:00:00Z', ended_at: '2026-11-20T10:01:00Z', idle_gap_s: 0, context_tokens_at_start: 9, areas: ['docs'], rereads: 0 }],
    model_calls: [call(sid, 1), call(sid, 2)],
    tool_use: [{ session_id: sid, turn_seq: 1, tool: 'Bash', command_family: 'git', calls: 2, result_bytes: 10, rtk_calls: 1, subagent_type: null }],
    skill_use: [{ session_id: sid, skill: 'speckit-plan', invocations: 1, first_turn: 1 }],
  };
  for (let i = 0; i < 2; i++) assert.deepEqual(await sendBatches(batches, shipOpts(sid)), { ok: true, spooled: false });
  for (const t of ['sessions', 'turns', 'model_calls', 'tool_use', 'skill_use']) {
    assert.equal(psql(`SELECT count(*) FROM usage.${t} WHERE session_id = '${sid}'`).trim(), t === 'model_calls' ? '2' : '1', t);
  }
  // A changed value on the same key updates in place.
  batches.tool_use[0].calls = 3;
  await sendBatches(batches, shipOpts(sid));
  assert.equal(psql(`SELECT calls FROM usage.tool_use WHERE session_id = '${sid}'`).trim(), '3');
});

it('DELETE and TRUNCATE are refused for usage_writer', async () => {
  const sid = randomUUID();
  await sendBatches({ sessions: [session(sid)] }, shipOpts(sid));
  const del = await req(`/sessions?session_id=eq.${sid}`, { method: 'DELETE' });
  assert.ok([401, 403].includes(del.status), `DELETE answered ${del.status}`);
  assert.equal(psql(`SELECT count(*) FROM usage.sessions WHERE session_id = '${sid}'`).trim(), '1');
  const tr = psqlFails('TRUNCATE usage.model_calls', 'usage_writer');
  assert.notEqual(tr.status, 0);
  assert.match(tr.stderr, /permission denied/);
  assert.match(psqlFails('CREATE TABLE usage.x (a int)', 'usage_writer').stderr, /permission denied/);
});

it('an undefined column and an unknown enum value are rejected with 400', async () => {
  const sid = randomUUID();
  const post = (table, rows) => req(`/${table}?on_conflict=session_id`, { method: 'POST', headers: { prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(rows) });
  assert.equal((await post('sessions', [{ ...session(sid), prompt: 'free text' }])).status, 400);
  assert.equal((await post('sessions', [session(sid, { capture_status: 'bogus' })])).status, 400);
  await sendBatches({ sessions: [session(sid)] }, shipOpts(sid));
  const turn = await req('/turns?on_conflict=session_id,turn_seq', { method: 'POST', headers: { prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify([{ session_id: sid, turn_seq: 1, origin: 'bogus' }]) });
  assert.equal(turn.status, 400);
});

it('v_session_totals equals the sums of the posted model calls', async () => {
  const sid = randomUUID();
  const calls = [call(sid, 1), call(sid, 2), call(sid, 3, { agent_id: 'x' })];
  await sendBatches({ sessions: [session(sid)], model_calls: calls }, shipOpts(sid));
  const [row] = await (await req(`/v_session_totals?session_id=eq.${sid}`)).json();
  const sum = (f) => calls.reduce((n, c) => n + f(c), 0);
  assert.equal(Number(row.input_tokens), sum((c) => c.input_tokens));
  assert.equal(Number(row.output_tokens), sum((c) => c.output_tokens));
  assert.equal(Number(row.cache_read_tokens), sum((c) => c.cache_read_tokens));
  assert.equal(Number(row.cache_write_5m_tokens) + Number(row.cache_write_1h_tokens), sum((c) => c.cache_write_5m_tokens + c.cache_write_1h_tokens));
  assert.equal(Number(row.subagent_tokens), 3 + 6 + 9 + 5);
  assert.equal(Number(row.model_calls), 3);
});

it('5 parallel hook processes over the fixtures leave the same rows and totals as one serial run (SC-003)', async () => {
  const NOW = String(Date.parse('2026-11-21T12:00:00.000Z'));
  const store = { ingestUrl: INGEST, tokenUrl: E.DEV_USAGE_IT_TOKEN_URL };
  const withSecret = (cfgDir, extra) => ({ ...envFor(cfgDir, store, extra), MCM_USAGE_CLIENT_SECRET: E.DEV_USAGE_IT_CLIENT_SECRET });
  const ids = Object.values(SESSION).map((s) => `'${s}'`).join(',');
  const counts = () => ['sessions', 'model_calls', 'turns', 'tool_use', 'skill_use']
    .map((t) => `${t}=${psql(`SELECT count(*) FROM usage.${t} WHERE session_id IN (${ids})`).trim()}`).join(' ');

  const par = tempConfigDir();
  try {
    const env = withSecret(par.dir, { CC_USAGE_NOW: NOW, CC_USAGE_SHIP_INTERVAL_S: '0' });
    const events = [['SessionStart', 'C'], ['Stop', 'A'], ['SessionStart', 'A'], ['Stop', 'B'], ['Stop', 'A']];
    const runs = await Promise.all(events.map(([e, k]) => runCli(['hook'], { env, stdin: hookEvent(e, k, par.dir) })));
    for (const r of runs) assert.deepEqual([r.code, r.stdout, r.stderr], [0, '', '']);
    await runCli(['hook'], { env: withSecret(par.dir, { CC_USAGE_NOW: String(Number(NOW) + 16 * 60_000) }), stdin: hookEvent('SessionStart', 'C', par.dir) });
  } finally {
    par.cleanup();
  }
  const parallel = counts();

  const ser = tempConfigDir();
  try {
    await runCli(['hook'], { env: withSecret(ser.dir, { CC_USAGE_NOW: NOW }), stdin: hookEvent('SessionStart', 'C', ser.dir) });
  } finally {
    ser.cleanup();
  }
  assert.equal(counts(), parallel, 'parallel row count != serial row count');
  assert.match(parallel, /sessions=4 model_calls=15 /);

  const expected = sessionTotals(FIXTURES);
  for (const [sid, t] of Object.entries(expected)) {
    const [row] = await (await req(`/v_session_totals?session_id=eq.${sid}`)).json();
    assert.deepEqual({
      input: Number(row.input_tokens), output: Number(row.output_tokens),
      cache_write: Number(row.cache_write_5m_tokens) + Number(row.cache_write_1h_tokens), cache_read: Number(row.cache_read_tokens),
    }, t, `store totals for ${sid.slice(0, 8)}`);
  }
});

// Last: it waits out a short-lived token (PostgREST allows ~30 s of clock skew on `exp`).
it('an expired token is refused', async () => {
  const h = await kcAdmin();
  const kc = E.DEV_USAGE_IT_KC_URL;
  const [client] = await fetch(`${kc}/admin/realms/grumpyrobot/clients?clientId=dev-usage-capture`, { headers: h }).then((r) => r.json());
  const set = (lifespan) => fetch(`${kc}/admin/realms/grumpyrobot/clients/${client.id}`, {
    method: 'PUT', headers: h, body: JSON.stringify({ ...client, attributes: { ...client.attributes, 'access.token.lifespan': String(lifespan) } }),
  });
  assert.equal((await set(1)).status, 204);
  let short;
  try {
    short = await fetch(E.DEV_USAGE_IT_TOKEN_URL, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: 'dev-usage-capture', client_secret: E.DEV_USAGE_IT_CLIENT_SECRET }),
    }).then((r) => r.json());
  } finally {
    await set(3600);
  }
  assert.ok(claims(short.access_token).exp - claims(short.access_token).iat <= 1);
  await new Promise((r) => setTimeout(r, 35_000));
  assert.equal((await req('/sessions?limit=1', {}, short.access_token)).status, 401);
});

test.after(() => { if (tokenDir) rmSync(tokenDir, { recursive: true, force: true }); });

// --- US2 read paths (T038): the queries `sessions`, `trend`, `compare`, `now` and `tag` send -------
it('US2: filtered, ordered, limited reads of v_session_totals and v_turn_totals return the seeded rows', async () => {
  await token();
  const branch = `it-us2-${randomUUID().slice(0, 8)}`;
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  for (const [i, sid] of ids.entries()) {
    const day = `2026-11-1${i + 1}`;
    const r = await sendBatches({
      sessions: [session(sid, { starting_branch: branch, started_at: `${day}T09:00:00Z` })],
      turns: [1, 2].map((turn_seq) => ({ session_id: sid, turn_seq, origin: 'human', started_at: `${day}T09:0${turn_seq}:00Z`, ended_at: `${day}T09:0${turn_seq}:30Z`, idle_gap_s: 0, context_tokens_at_start: 5, areas: turn_seq === 1 ? ['docs'] : (i === 0 ? ['scripts'] : []), rereads: 0 })),
      model_calls: [call(sid, 10 + i, { turn_seq: 1 }), call(sid, 20 + i, { turn_seq: 2, agent_id: 'sub' })],
    }, shipOpts(sid));
    assert.deepEqual(r, { ok: true, spooled: false });
  }
  const json = async (path) => { const r = await req(path); assert.equal(r.status, 200, `${path} → ${r.status}`); return r.json(); };

  const two = await json(`/v_session_totals?starting_branch=eq.${branch}&order=started_at.desc&limit=2`);
  assert.deepEqual(two.map((s) => s.session_id), [ids[2], ids[1]], 'ordered newest first, limited to 2');
  assert.equal(two[0].turns, 2);
  assert.equal(two[0].input_tokens, 12 + 22);
  assert.equal(two[0].subagent_tokens > 0, true);

  const scripts = await json(`/v_session_totals?starting_branch=eq.${branch}&areas=cs.%7Bscripts%7D`);
  assert.deepEqual(scripts.map((s) => s.session_id), [ids[0]], 'areas: the union of the turns\' areas, filterable');
  const since = await json(`/v_session_totals?starting_branch=eq.${branch}&started_at=gte.2026-11-12T00:00:00Z`);
  assert.equal(since.length, 2);

  const turns = await json(`/v_turn_totals?session_id=eq.${ids[0]}&order=turn_seq.asc`);
  assert.deepEqual(turns.map((t) => [t.turn_seq, t.areas, t.input_tokens]), [[1, ['docs'], 10], [2, ['scripts'], 20]]);
});

it('US2: PATCH sessions sets manual_tag; a column sessions does not have is refused', async () => {
  await token();
  const sid = randomUUID();
  await sendBatches({ sessions: [session(sid)] }, shipOpts(sid));
  const ok = await req(`/sessions?session_id=eq.${sid}`, { method: 'PATCH', body: JSON.stringify({ manual_tag: 'refactor-x' }) });
  assert.equal(ok.status, 204);
  assert.equal(psql(`SELECT manual_tag FROM usage.sessions WHERE session_id = '${sid}'`).trim(), 'refactor-x');
  const bad = await req(`/sessions?session_id=eq.${sid}`, { method: 'PATCH', body: JSON.stringify({ input_tokens: 1 }) });
  assert.equal(bad.status, 400, 'sessions has no token columns to change');
});

// --- US3 (T047): features, attribution views, conservation, weights --------------------------------
const TOKEN_COLS = ['input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_5m_tokens', 'cache_write_1h_tokens'];
const getJson = async (path) => { const r = await req(path); assert.equal(r.status, 200, `${path} → ${r.status} ${await r.clone().text()}`); return r.json(); };
const turn = (sid, seq, extra = {}) => ({ session_id: sid, turn_seq: seq, origin: 'human', started_at: '2026-11-18T10:00:00Z', ended_at: '2026-11-18T10:01:00Z', idle_gap_s: 0, context_tokens_at_start: 1, areas: [], rereads: 0, activity: 'implement', activity_rule: 'implement-edit', feature_id: null, attribution_rule: 'main', ...extra });
const feat = (id, extra = {}) => ({ feature_id: id, branch: id.split('@')[0], first_seen_at: '2026-11-18T09:00:00Z', kind: 'no-spec', pr_state: 'none', ...extra });

it('US3: feature totals are sums of attributed turns; no-feature holds main turns; features + no-feature = sessions', async () => {
  await token();
  const p = `it-us3-${randomUUID().slice(0, 6)}`;
  const F1 = `${p}-spec@2026-11-18`;
  const F2 = `${p}-nospec@2026-11-18`;
  const F3old = `${p}-reused@2026-11-01`;
  const F3new = `${p}-reused@2026-11-18`;
  const features = [
    feat(F1, { kind: 'spec', spec_dir: 'specs/999-it', spec_number: 999, tasks_total: 10, tasks_done: 4, pr_state: 'merged', pr_number: 1, merged_at: '2026-11-19T00:00:00Z', first_red_at: '2026-11-18T10:30:00Z' }),
    feat(F2),
    feat(F3old, { pr_state: 'merged', pr_number: 2, merged_at: '2026-11-02T00:00:00Z', first_seen_at: '2026-11-01T09:00:00Z' }),
    feat(F3new),
  ];
  const noFeatureBefore = (await getJson('/v_no_feature_totals'))[0] ?? {};
  // S1–S3 on F1; S4 split F1/F2; S5 main only; S6 on the reused name's new feature.
  const S = Array.from({ length: 6 }, () => randomUUID());
  let n = 1000;
  const plan = [
    [S[0], [[1, F1, 'worktree']]], [S[1], [[1, F1, 'worktree']]], [S[2], [[1, F1, 'inherited']]],
    [S[3], [[1, F1, 'worktree'], [2, F2, 'worktree']]], [S[4], [[1, null, 'main'], [2, null, 'main']]], [S[5], [[1, F3new, 'worktree']]],
  ];
  const expectFeature = {};
  let mainTokens = 0;
  for (const [sid, turns] of plan) {
    const calls = turns.map(([seq, fid]) => { n += 1; const c = call(sid, n, { turn_seq: seq, message_id: `msg_us3_${n}` }); const t = TOKEN_COLS.reduce((a, k) => a + c[k], 0); if (fid) expectFeature[fid] = (expectFeature[fid] ?? 0) + c.input_tokens; else mainTokens += t; return c; });
    const r = await sendBatches({
      sessions: [session(sid)],
      features,
      turns: turns.map(([seq, fid, rule]) => turn(sid, seq, { feature_id: fid, attribution_rule: rule })),
      model_calls: calls,
    }, shipOpts(sid));
    assert.deepEqual(r, { ok: true, spooled: false }, sid);
  }
  const ft = await getJson(`/v_feature_totals?branch=like.${p}*&order=feature_id`);
  const byId = Object.fromEntries(ft.map((f) => [f.feature_id, f]));
  assert.equal(byId[F1].input_tokens, expectFeature[F1]);
  assert.equal(byId[F1].sessions, 4, 'S1–S3 and the split S4');
  assert.equal(byId[F2].input_tokens, expectFeature[F2]);
  assert.equal(byId[F3new].input_tokens, expectFeature[F3new]);
  assert.equal(byId[F3old].input_tokens, 0, 'the merged feature of a reused name keeps its own (zero) totals');
  assert.equal(byId[F1].tasks_total, 10);

  const nf = (await getJson('/v_no_feature_totals'))[0];
  const delta = TOKEN_COLS.reduce((a, k) => a + Number(nf[k]) - Number(noFeatureBefore[k] ?? 0), 0);
  assert.equal(delta, mainTokens, 'the main-branch turns land in no-feature');

  // Conservation (SC-010) over the whole store, every token type.
  const all = await getJson('/v_feature_totals');
  const sessions = await getJson('/v_session_totals');
  for (const k of TOKEN_COLS) {
    const f = all.reduce((a, r) => a + Number(r[k]), 0) + Number(nf[k]);
    const s = sessions.reduce((a, r) => a + Number(r[k]), 0);
    assert.equal(f, s, `features + no-feature = sessions for ${k}`);
  }
});

it('US3: v_feature_efficiency gives per-task figures only where tasks_total is set, grouped by kind', async () => {
  const eff = await getJson('/v_feature_efficiency');
  const kinds = Object.fromEntries(eff.map((r) => [r.kind, r]));
  assert.ok(kinds.spec && kinds['no-spec'], JSON.stringify(eff));
  assert.equal(kinds['no-spec'].weighted_per_task_done, null);
  assert.ok(Number(kinds.spec.weighted_per_task_done) > 0);
  assert.ok('weighted_per_merged_pr' in kinds.spec && 'rework_share' in kinds.spec);
});

it('US3: v_weekly_trend has feature and spec dimensions; v_session_activity_mix marks the dominant activity', async () => {
  const rows = await getJson('/v_weekly_trend?spec_number=eq.999');
  assert.ok(rows.length > 0 && rows.every((r) => r.feature_id && r.week && r.activity), JSON.stringify(rows[0]));
  // A multi-area turn is split across its areas, so the trend sums back to the turns exactly.
  const trend = await getJson('/v_weekly_trend');
  const turns = await getJson('/v_turn_totals?started_at=not.is.null');
  const sum = (rs, k) => rs.reduce((a, r) => a + Number(r[k]), 0);
  for (const k of ['input_tokens', 'weighted_tokens']) assert.ok(Math.abs(sum(trend, k) - sum(turns, k)) < 1e-6, `${k}: trend ${sum(trend, k)} vs turns ${sum(turns, k)}`);
  assert.ok(Math.abs(sum(trend, 'turns') - turns.length) < 1e-6);
  const mix = await getJson('/v_session_activity_mix?limit=5');
  assert.ok(mix.length > 0 && mix.every((m) => 'dominant' in m && 'share' in m));
});

it('US3: token_weights upserts by as_of and the latest changes v_call_weighted', async () => {
  const sid = randomUUID();
  await sendBatches({ sessions: [session(sid)], model_calls: [call(sid, 7, { message_id: 'msg_w', input_tokens: 10, output_tokens: 1, cache_read_tokens: 0, cache_write_5m_tokens: 0, cache_write_1h_tokens: 0 })] }, shipOpts(sid));
  const put = (output) => req('/token_weights?on_conflict=as_of', { method: 'POST', headers: { prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify([{ as_of: '2100-01-01', input: 1, output, cache_read: 0.1, cache_write_5m: 1.25, cache_write_1h: 2, source: 'it' }]) });
  assert.equal((await put(5)).status, 201);
  const w1 = (await getJson(`/v_call_weighted?session_id=eq.${sid}`))[0].weighted_tokens;
  assert.equal(Number(w1), 10 + 5);
  assert.ok([200, 201].includes((await put(9)).status));
  const w2 = (await getJson(`/v_call_weighted?session_id=eq.${sid}`))[0].weighted_tokens;
  assert.equal(Number(w2), 10 + 9);
});

// Feature 113 (T007): every dashboard in the folder — panels AND variable queries — with the report
// variables substituted by a real feature and session (and `all`), each query under 2 s.
it('US3/113: every Grafana panel and variable query of every dashboard runs as usage_reader, under 2 s', async () => {
  const dir = new URL('../../observability/grafana/dashboards/', import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
  for (const want of ['claude-code-usage.json', 'claude-code-usage-feature.json']) assert.ok(files.includes(want), `${want} exists`);
  const [f] = await getJson('/v_feature_session_breakdown?limit=1');
  assert.ok(f, 'a feature with a session is seeded by the earlier tests');
  for (const file of files) {
    const dash = JSON.parse(readFileSync(new URL(file, dir), 'utf8'));
    const queries = [
      ...dash.panels.flatMap((p) => (p.targets ?? []).map((t) => [p.title, t.rawSql])),
      ...(dash.templating?.list ?? []).filter((v) => v.type === 'query').map((v) => [`variable ${v.name}`, typeof v.query === 'string' ? v.query : v.query?.rawSql]),
    ];
    for (const session of ['all', f.session_id]) {
      for (const [title, raw] of queries) {
        const sql = raw.replace(/\$__timeFilter\([^)]*\)/g, 'true')
          .replace(/\$\{feature(?::[a-z]+)?\}|\$feature\b/g, f.feature_id)
          .replace(/\$\{session(?::[a-z]+)?\}|\$session\b/g, session);
        const t0 = Date.now();
        const r = psqlFails(sql, 'usage_reader');
        assert.equal(r.status, 0, `${file} · ${title}: ${r.stderr}`);
        assert.ok(Date.now() - t0 < 2000, `${file} · ${title} took ${Date.now() - t0} ms`);
      }
    }
  }
});

// --- US4 (T059): the baseline and the findings table -----------------------------------------------
it('US4: v_baseline gives median, p90, p10 and n per activity over the trailing window', async () => {
  await token();
  const act = `it-act-${randomUUID().slice(0, 6)}`;
  const floors = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
  const recentIso = new Date(Date.now() - 2 * 86_400_000).toISOString();
  for (const [i, floor] of floors.entries()) {
    const sid = randomUUID();
    const r = await sendBatches({
      sessions: [session(sid, { started_at: recentIso })],
      turns: [turn(sid, 1, { started_at: recentIso, context_tokens_at_start: floor, activity: act, activity_rule: 'it' })],
      model_calls: [call(sid, 5000 + i, { message_id: `msg_us4_${act}_${i}`, turn_seq: 1 })],
    }, shipOpts(sid));
    assert.deepEqual(r, { ok: true, spooled: false });
  }
  // An old session outside the 28-day window does not count.
  const old = randomUUID();
  const oldIso = new Date(Date.now() - 60 * 86_400_000).toISOString();
  await sendBatches({ sessions: [session(old, { started_at: oldIso })], turns: [turn(old, 1, { started_at: oldIso, context_tokens_at_start: 999999, activity: act })], model_calls: [call(old, 5999, { message_id: `msg_us4_${act}_old` })] }, shipOpts(old));

  const metrics = await getJson(`/v_session_metrics?activity=eq.${act}`);
  assert.equal(metrics.length, 11, 'one metrics row per session, with its dominant activity');
  const rows = await getJson(`/v_baseline?activity=eq.${act}&metric=eq.floor_tokens`);
  assert.equal(rows.length, 1);
  const b = rows[0];
  assert.equal(Number(b.n), 10);
  assert.equal(Number(b.median), 55);
  assert.equal(Number(b.p90), 91);
  assert.equal(Number(b.p10), 19);
  assert.ok(Number(b.data_days) >= 59, 'data_days spans the whole store');
  const metricsSeen = new Set((await getJson(`/v_baseline?activity=eq.${act}`)).map((r) => r.metric));
  // rtk_share is undefined (NULL) without Bash calls, which these seeds do not make; the rest are defined.
  for (const m of ['weighted_tokens', 'floor_tokens', 'cache_read_ratio', 'idle_tax', 'context_growth', 'compactions', 'tool_output_bytes', 'reread_rate', 'subagent_share', 'premium_share', 'rework_share']) {
    assert.ok(metricsSeen.has(m), `v_baseline has ${m}`);
  }
});

it('US4: findings upsert by finding_id; PATCH can change status and accepted_at; DELETE is refused', async () => {
  const id = `it-rule:activity:x:${randomUUID().slice(0, 8)}`;
  const row = { finding_id: id, rule: 'it-rule', scope: 'activity:x', evidence: { metric: 'floor_tokens', recent_median: 3, sessions: [] }, sample_size: 12, suggestion: 'Could a shorter CLAUDE.md lower the floor?', watch_metric: 'floor_tokens', counter_metric: 'rework_share', status: 'open' };
  const post = (rows) => req('/findings?on_conflict=finding_id', { method: 'POST', headers: { prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(rows) });
  assert.equal((await post([row])).status, 201);
  assert.ok([200, 201].includes((await post([{ ...row, sample_size: 13 }])).status));
  assert.equal(psql(`SELECT count(*), max(sample_size) FROM usage.findings WHERE finding_id = '${id}'`).trim(), '1|13');
  const p = await req(`/findings?finding_id=eq.${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ status: 'accepted', accepted_at: '2026-12-01T00:00:00Z', baseline_value: 3 }) });
  assert.equal(p.status, 204);
  assert.equal(psql(`SELECT status, accepted_at IS NOT NULL FROM usage.findings WHERE finding_id = '${id}'`).trim(), 'accepted|t');
  const bad = await req(`/findings?finding_id=eq.${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ status: 'nonsense' }) });
  assert.equal(bad.status, 400, 'status is an enum');
  const del = await req(`/findings?finding_id=eq.${encodeURIComponent(id)}`, { method: 'DELETE' });
  assert.ok([401, 403].includes(del.status), `DELETE → ${del.status}`);
});

// --- 113: feature and session usage reports (specs/113-usage-reports) -------------------------------
// Isolated seeds (research R5): unique branch prefixes and activity names; features merged in 2031, so
// no other test's data falls inside a 90-day window. Calls carry input tokens only where an exact
// weighted figure is needed (input's weight is 1 in every weight row these tests see).
const onlyInput = (sid, n, input, extra = {}) => call(sid, n, { input_tokens: input, output_tokens: 0, cache_read_tokens: 0, cache_write_5m_tokens: 0, cache_write_1h_tokens: 0, ...extra });
const near = (a, b, msg) => assert.ok(Math.abs(Number(a) - Number(b)) < 1e-6, `${msg}: ${a} vs ${b}`);
const TOKEN_TYPES = ['input', 'output', 'cache_read', 'cache_write_5m', 'cache_write_1h'];
let n113 = 20000;
const nextN = () => { n113 += 1; return n113; };

it('113 foundational: v_token_weights is the latest weight row, and all 1 when there is none', async () => {
  const [w] = await getJson('/v_token_weights');
  const latest = psql('SELECT input, output, cache_read, cache_write_5m, cache_write_1h FROM usage.token_weights ORDER BY as_of DESC LIMIT 1').trim().split('|').map(Number);
  assert.deepEqual(TOKEN_TYPES.map((t) => Number(w[t])), latest);
  // The fallback, inside a rolled-back transaction (the shared store always holds a weight row).
  const empty = psql('BEGIN; DELETE FROM usage.token_weights; SELECT input, output, cache_read, cache_write_5m, cache_write_1h, source FROM usage.v_token_weights; ROLLBACK;').trim().split('\n').filter((l) => l.includes('|'));
  assert.equal(empty.length, 1);
  assert.deepEqual(empty[0].split('|'), ['1', '1', '1', '1', '1', 'unweighted (no weight row)']);
});

it('113 foundational: v_session_buckets splits a session by feature and sums to its totals', async () => {
  await token();
  const p = `it-113b-${randomUUID().slice(0, 6)}`;
  const A = `${p}-a@2026-11-18`;
  const B = `${p}-b@2026-11-18`;
  const S = randomUUID();
  const turns = [turn(S, 1, { feature_id: A, attribution_rule: 'worktree' }), turn(S, 2, { feature_id: A, attribution_rule: 'worktree' }),
    turn(S, 3, { feature_id: B, attribution_rule: 'worktree' }), turn(S, 4)];
  const calls = [1, 2, 3, 4, 99].map((seq) => call(S, nextN(), { turn_seq: seq, message_id: `msg_113b_${seq}_${p}` }));
  assert.deepEqual(await sendBatches({ sessions: [session(S)], features: [feat(A), feat(B)], turns, model_calls: calls }, shipOpts(S)), { ok: true, spooled: false });
  const rows = await getJson(`/v_session_buckets?session_id=eq.${S}`);
  const by = Object.fromEntries(rows.map((r) => [r.feature_id ?? 'none', r]));
  assert.deepEqual(Object.keys(by).sort(), [A, B, 'none'].sort());
  assert.deepEqual([by[A].turns, by[B].turns, by.none.turns].map(Number), [2, 1, 1], 'turns from usage.turns; the call with no turn adds tokens, not a turn');
  const [tot] = await getJson(`/v_session_totals?session_id=eq.${S}`);
  for (const k of [...TOKEN_COLS, 'weighted_tokens']) near(rows.reduce((a, r) => a + Number(r[k]), 0), tot[k], `buckets sum ${k}`);
  near(rows.reduce((a, r) => a + Number(r.share), 0), 1, 'shares');
  assert.equal(by.none.model_calls, 2, 'main turn + the call with no turn');
  for (const v of ['v_session_buckets', 'v_token_weights']) assert.equal(psqlFails(`SELECT 1 FROM usage.${v} LIMIT 1`, 'usage_reader').status, 0, v);
});

it('113 US1: feature token, session and activity breakdowns conserve to v_feature_totals and v_session_totals', async () => {
  await token();
  const p = `it-113f-${randomUUID().slice(0, 6)}`;
  const F = `${p}@2026-11-18`;
  const [S1, S2] = [randomUUID(), randomUUID()];
  const ship = async (sid, turns, calls) => assert.deepEqual(await sendBatches({ sessions: [session(sid, { started_at: '2026-11-18T10:00:00Z' })], features: [feat(F, { kind: 'spec' })], turns, model_calls: calls }, shipOpts(sid)), { ok: true, spooled: false });
  await ship(S1, [turn(S1, 1, { feature_id: F, attribution_rule: 'worktree', activity: 'implement' })], [call(S1, nextN(), { turn_seq: 1, message_id: `msg_113f_1_${p}` })]);
  await ship(S2, [turn(S2, 1, { feature_id: F, attribution_rule: 'worktree', activity: 'test' }), turn(S2, 2, { feature_id: F, attribution_rule: 'worktree', activity: 'implement' }), turn(S2, 3, { activity: 'implement' })],
    [1, 2, 3].map((seq) => call(S2, nextN(), { turn_seq: seq, message_id: `msg_113f_2_${seq}_${p}` })));
  const [ft] = await getJson(`/v_feature_totals?feature_id=eq.${encodeURIComponent(F)}`);

  const tok = await getJson(`/v_feature_token_breakdown?feature_id=eq.${encodeURIComponent(F)}&order=ord`);
  assert.deepEqual(tok.map((r) => r.token_type), TOKEN_TYPES);
  near(tok.reduce((a, r) => a + Number(r.weighted_tokens), 0), ft.weighted_tokens, 'token types → feature weighted');
  for (const r of tok) assert.equal(Number(r.raw_tokens), Number(ft[`${r.token_type}_tokens`]), r.token_type);

  const ses = await getJson(`/v_feature_session_breakdown?feature_id=eq.${encodeURIComponent(F)}`);
  assert.equal(ses.length, 2);
  near(ses.reduce((a, r) => a + Number(r.this_weighted), 0), ft.weighted_tokens, 'Σ this_weighted');
  assert.equal(ses.reduce((a, r) => a + Number(r.this_turns), 0), Number(ft.turns), 'Σ this_turns');
  const s2 = ses.find((r) => r.session_id === S2);
  const [t2] = await getJson(`/v_session_totals?session_id=eq.${S2}`);
  near(Number(s2.this_weighted) + Number(s2.other_weighted) + Number(s2.none_weighted), t2.weighted_tokens, 'S2 buckets');
  assert.equal(Number(s2.this_total_tokens) + Number(s2.other_total_tokens) + Number(s2.none_total_tokens), Number(t2.input_tokens) + Number(t2.output_tokens) + Number(t2.cache_read_tokens) + Number(t2.cache_write_5m_tokens) + Number(t2.cache_write_1h_tokens));
  assert.equal(Number(s2.none_turns), 1);

  const act = await getJson(`/v_feature_activity_breakdown?feature_id=eq.${encodeURIComponent(F)}`);
  const acts = Object.fromEntries(act.map((r) => [r.activity, r]));
  assert.ok(acts['ci-diagnosis'] || acts.unclassified, 'activities the feature never did are listed');
  assert.equal(Number((acts['ci-diagnosis'] ?? acts.unclassified).weighted_tokens), 0);
  near(act.reduce((a, r) => a + Number(r.share), 0), 1, 'activity shares');
  assert.equal(Number(acts.implement.turns) + Number(acts.test.turns), 3);

  // One session's part (FR-008).
  const stok = await getJson(`/v_feature_session_token_breakdown?feature_id=eq.${encodeURIComponent(F)}&session_id=eq.${S2}&order=ord`);
  assert.equal(stok.length, 5);
  near(stok.reduce((a, r) => a + Number(r.weighted_tokens), 0), s2.this_weighted, 'S2 part token types');
  const all = await getJson(`/v_feature_session_token_breakdown?feature_id=eq.${encodeURIComponent(F)}`);
  for (const t of TOKEN_TYPES) assert.equal(all.filter((r) => r.token_type === t).reduce((a, r) => a + Number(r.raw_tokens), 0), Number(ft[`${t}_tokens`]), `Σ sessions ${t}`);
  const sact = await getJson(`/v_feature_session_activity?feature_id=eq.${encodeURIComponent(F)}&session_id=eq.${S2}`);
  near(sact.reduce((a, r) => a + Number(r.weighted_tokens), 0), s2.this_weighted, 'S2 part activities');
  assert.equal(sact.reduce((a, r) => a + Number(r.turns), 0), Number(s2.this_turns));
});

it('113 US2: ratios, and typical values over merged same-kind features in the 90 days ending at the merge', async () => {
  await token();
  const p = `it-113t-${randomUUID().slice(0, 6)}`;
  const S = randomUUID();
  const G = (i) => `${p}-g${i}@2031-01-01`;
  // Every row carries the same keys: a bulk upsert takes its columns from the rows it is sent.
  const full = (id, extra) => feat(id, { kind: 'spec', pr_state: 'merged', merged_at: null, commits: 2, lines_added: 50, lines_removed: 50, tasks_total: 10, tasks_done: 5, ...extra });
  const features = [
    ...[1, 2, 3, 4, 5, 6].map((i) => full(G(i), { merged_at: `2031-03-0${i}T12:00:00Z`, ...(i === 1 ? { tasks_total: null, tasks_done: null } : {}) })),
    full(G(0), { merged_at: '2030-10-01T12:00:00Z', commits: 1 }),
    full(`${p}-u@2031-01-01`, { pr_state: 'open', commits: 0 }),
  ];
  const turns = []; const calls = [];
  const add = (fid, weighted, activity = 'implement') => { const seq = turns.length + 1; turns.push(turn(S, seq, { feature_id: fid, attribution_rule: 'worktree', activity })); calls.push(onlyInput(S, nextN(), weighted, { turn_seq: seq, message_id: `msg_113t_${seq}_${p}` })); };
  [1, 2, 3, 4, 5, 6].forEach((i) => add(G(i), i * 10));
  add(G(0), 1000);
  add(`${p}-u@2031-01-01`, 7, 'ci-diagnosis');
  assert.deepEqual(await sendBatches({ sessions: [session(S, { started_at: '2031-01-01T00:00:00Z' })], features, turns, model_calls: calls }, shipOpts(S)), { ok: true, spooled: false });

  const ratios = Object.fromEntries((await getJson(`/v_feature_ratios?feature_id=like.${p}*`)).map((r) => [r.feature_id, r]));
  assert.equal(ratios[G(1)].weighted_per_task_done, null, 'no task list → empty');
  near(ratios[G(2)].weighted_per_task_done, 4, '20 / 5 tasks');
  near(ratios[G(2)].weighted_per_commit, 10, '20 / 2 commits');
  near(ratios[G(2)].weighted_per_100_lines, 20, '20 per 100 lines');
  assert.equal(ratios[`${p}-u@2031-01-01`].weighted_per_commit, null, '0 commits → empty');
  near(ratios[G(2)].ci_diagnosis_share, 0, 'no ci-diagnosis work → 0');
  near(ratios[`${p}-u@2031-01-01`].ci_diagnosis_share, 1, 'all ci-diagnosis');
  near(ratios[G(2)].rework_share, 0, 'no red run → 0');

  const typ = async (fid, metric) => (await getJson(`/v_feature_typical?feature_id=eq.${encodeURIComponent(fid)}&metric=eq.${encodeURIComponent(metric)}`))[0];
  const w6 = await typ(G(6), 'weighted_tokens');
  assert.deepEqual([Number(w6.n), Number(w6.median), Number(w6.p10), Number(w6.p90), w6.enough, Number(w6.value)], [6, 35, 15, 55, true, 60]);
  assert.equal(Number((await typ(G(6), 'weighted_per_task_done')).n), 5, 'the feature without a task list is left out');
  const w2 = await typ(G(2), 'weighted_tokens');
  assert.deepEqual([Number(w2.n), w2.enough], [2, false]);
  const u = await typ(`${p}-u@2031-01-01`, 'weighted_tokens');
  assert.ok(u, 'an unmerged feature has typical values (window ending now)');
  assert.ok((await getJson(`/v_feature_typical?feature_id=eq.${encodeURIComponent(G(6))}&metric=like.activity:*`)).some((r) => r.metric === 'activity:ci-diagnosis' && Number(r.value) === 0), 'activity shares, 0 when absent');

  // SC-007: a later merge does not move an earlier feature's comparison.
  await sendBatches({ sessions: [session(S)], features: [full(G(7), { merged_at: '2031-03-10T12:00:00Z' })] }, shipOpts(S));
  const w2again = await typ(G(2), 'weighted_tokens');
  assert.deepEqual([w2again.n, w2again.median], [w2.n, w2.median]);

  // The kind view is the same function ending now (one definition, FR-030).
  const asReader = (sql) => { const r = psqlFails(sql, 'usage_reader'); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  assert.equal(asReader("SELECT metric, median, p10, p90, n FROM usage.v_kind_typical WHERE kind = 'spec' ORDER BY metric"),
    asReader("SELECT metric, median, p10, p90, n FROM usage.feature_typical_for('spec', now()) ORDER BY metric"));
});

it('113 US3: session breakdowns, turns, and typical values over same-activity sessions in the 28 days before', async () => {
  await token();
  const act = `it-113s-${randomUUID().slice(0, 6)}`;
  const ids = [];
  for (const [i, day] of ['01', '02', '03', '04', '05', '06'].entries()) {
    const sid = randomUUID(); ids.push(sid);
    const at = `2031-05-${day}T09:00:00Z`;
    await sendBatches({ sessions: [session(sid, { started_at: at })], turns: [turn(sid, 1, { started_at: at, context_tokens_at_start: (i + 1) * 10, activity: act, activity_rule: 'it' })],
      model_calls: [call(sid, nextN(), { turn_seq: 1, message_id: `msg_${act}_${i}` })] }, shipOpts(sid));
  }
  const old = randomUUID();
  await sendBatches({ sessions: [session(old, { started_at: '2031-03-01T09:00:00Z' })], turns: [turn(old, 1, { started_at: '2031-03-01T09:00:00Z', context_tokens_at_start: 99999, activity: act })],
    model_calls: [call(old, nextN(), { turn_seq: 1, message_id: `msg_${act}_old` })] }, shipOpts(old));

  const floor = async (sid) => (await getJson(`/v_session_typical?session_id=eq.${sid}&metric=eq.floor_tokens`))[0];
  const f6 = await floor(ids[5]);
  assert.deepEqual([Number(f6.n), Number(f6.median), f6.enough, Number(f6.value)], [6, 35, true, 60]);
  const f4 = await floor(ids[3]);
  assert.deepEqual([Number(f4.n), f4.enough], [4, false]);

  const sid = ids[0];
  const [tot] = await getJson(`/v_session_totals?session_id=eq.${sid}`);
  const tok = await getJson(`/v_session_token_breakdown?session_id=eq.${sid}&order=ord`);
  assert.equal(tok.length, 5);
  near(tok.reduce((a, r) => a + Number(r.weighted_tokens), 0), tot.weighted_tokens, 'session token types');
  const acts = await getJson(`/v_session_activity_breakdown?session_id=eq.${sid}`);
  near(acts.reduce((a, r) => a + Number(r.share), 0), 1, 'session activity shares');
  assert.ok(acts.some((r) => r.activity !== act && Number(r.weighted_tokens) === 0), 'absent activities are 0');
  const turns = await getJson(`/v_session_turns?session_id=eq.${sid}`);
  assert.deepEqual(turns.map((t) => [t.turn_seq, t.feature_id, t.activity]), [[1, null, act]]);
});
