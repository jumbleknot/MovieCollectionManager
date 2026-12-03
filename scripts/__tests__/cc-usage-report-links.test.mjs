// Feature 113 US4 (T017): report links from the usage CLI (specs/113-usage-reports/contracts/cli.md).
// The base URL here is an example name: no real host is ever committed (research R8).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doctorLines } from '../lib/cc-usage/capture.mjs';
import { grafanaBase, renderReports, reportLinks } from '../lib/cc-usage/report-links.mjs';
import { SESSION, envFor, runCli, startFakeStore, tempConfigDir } from './cc-usage-test-support.mjs';

const BASE = 'http://grafana.example.test:3000/';
const SID = SESSION.A;
const F1 = '113-usage-reports@2026-12-03';
const F2 = 'chore-x@2026-12-03';

test('grafanaBase trims a trailing slash and is null when unset or blank', () => {
  assert.equal(grafanaBase({ MCM_USAGE_GRAFANA_URL: BASE }), 'http://grafana.example.test:3000');
  assert.equal(grafanaBase({}), null);
  assert.equal(grafanaBase({ MCM_USAGE_GRAFANA_URL: '  ' }), null);
});

test('a session on two features: the session link, then one feature link each, largest share first', () => {
  const r = reportLinks({
    base: grafanaBase({ MCM_USAGE_GRAFANA_URL: BASE }),
    sessionId: SID,
    buckets: [
      { feature_id: F2, share: 0.2 }, { feature_id: null, share: 0.1 }, { feature_id: F1, share: 0.7 },
    ],
  });
  assert.equal(r.configured, true);
  assert.equal(r.session_url, `http://grafana.example.test:3000/d/claude-code-usage-session/session?var-session=${SID}`);
  assert.deepEqual(r.features.map((f) => f.feature_id), [F1, F2]);
  assert.equal(r.features[0].url, `http://grafana.example.test:3000/d/claude-code-usage-feature/feature?var-feature=113-usage-reports%402026-12-03&var-session=${SID}`);
  assert.equal(r.features[0].share, 0.7);
  assert.match(r.note, /as of the last sync/);
});

test('a session with no feature work gets the session link only', () => {
  const r = reportLinks({ base: 'http://g', sessionId: SID, buckets: [{ feature_id: null, share: 1 }] });
  assert.deepEqual(r.features, []);
  assert.ok(r.session_url);
});

test('store unreachable or not yet synced: the session link, and a note that feature links come after a sync', () => {
  const r = reportLinks({ base: 'http://g', sessionId: SID, buckets: null });
  assert.deepEqual(r.features, []);
  assert.ok(r.session_url);
  assert.match(r.note, /feature links appear once this session has synced/);
});

test('no Grafana address: not configured, one line naming the setting and the runbook', () => {
  const r = reportLinks({ base: null, sessionId: SID, buckets: [] });
  assert.deepEqual(r, { configured: false });
  const out = renderReports(r);
  assert.equal(out.split('\n').length, 1);
  assert.match(out, /MCM_USAGE_GRAFANA_URL/);
  assert.match(out, /docs\/runbooks\/dev-usage\.md/);
});

test('renderReports prints the links as they are', () => {
  const out = renderReports(reportLinks({ base: 'http://grafana.example.test:3000', sessionId: SID, buckets: [{ feature_id: F1, share: 0.5 }] }));
  assert.match(out, /^reports$/m);
  assert.match(out, /session\s+http:\/\/grafana\.example\.test:3000\/d\/claude-code-usage-session\//);
  assert.match(out, new RegExp(`feature\\s+${F1.replace(/[.@]/g, '\\$&')}\\s+50%\\s+http://grafana\\.example\\.test:3000/d/claude-code-usage-feature/`));
});

async function withStore(views, fn) {
  const store = await startFakeStore({ views });
  const cfg = tempConfigDir();
  try {
    await fn(store, cfg.dir);
  } finally {
    cfg.cleanup();
    await store.close();
  }
}

test('now prints the reports block from the store buckets, unredacted, and --json carries it', () => withStore({
  v_session_buckets: [{ session_id: SID, feature_id: F1, share: 0.9 }, { session_id: SID, feature_id: null, share: 0.1 }],
}, async (store, dir) => {
  const env = envFor(dir, store, { MCM_USAGE_GRAFANA_URL: BASE });
  const r = await runCli(['now', '--session', SID], { env });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^reports$/m);
  assert.match(r.stdout, /grafana\.example\.test:3000\/d\/claude-code-usage-session\/session\?var-session=/);
  assert.match(r.stdout, /var-feature=113-usage-reports%402026-12-03&var-session=/);
  assert.ok(store.requests.some((q) => q.path === '/v_session_buckets' && q.query.includes(`session_id=eq.${SID}`)), 'buckets read for this session');
  const j = JSON.parse((await runCli(['now', '--session', SID, '--json'], { env })).stdout);
  assert.equal(j.reports.configured, true);
  assert.equal(j.reports.features.length, 1);
}));

test('now without the setting says it is not configured; the rest of the output is unchanged', () => withStore({}, async (store, dir) => {
  const r = await runCli(['now', '--session', SID], { env: envFor(dir, store, { MCM_USAGE_GRAFANA_URL: undefined }) });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /reports: Grafana address not configured/);
  assert.match(r.stdout, /^session 11111111/m);
}));

test('sessions --json adds session_report_url per row', () => withStore({
  v_session_totals: [{ session_id: SID, started_at: '2026-12-03T02:00:00Z', turns: 1, input_tokens: 1 }],
}, async (store, dir) => {
  const r = await runCli(['sessions', '--since', '7d', '--json'], { env: envFor(dir, store, { MCM_USAGE_GRAFANA_URL: BASE }) });
  assert.equal(r.code, 0, r.stderr);
  const rows = JSON.parse(r.stdout);
  assert.equal(rows[0].session_report_url, `http://grafana.example.test:3000/d/claude-code-usage-session/session?var-session=${SID}`);
}));

test('doctor says whether the Grafana address is set, never its value', () => {
  const set = doctorLines({ MCM_USAGE_GRAFANA_URL: BASE }).join('\n');
  assert.match(set, /^grafana url: set$/m);
  assert.doesNotMatch(set, /example\.test/);
  assert.match(doctorLines({}).join('\n'), /^grafana url: not set$/m);
});
