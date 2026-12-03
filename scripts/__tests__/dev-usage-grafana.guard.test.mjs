// Guard (feature 105 US3, T055; extended by feature 113): the "Claude Code usage" Grafana dashboards.
// They read ONLY the usage views (usage_reader has no table rights, and views are the stable contract),
// each file is mounted singly beside otel-lgtm's own provisioning (a directory mount would hide the
// image's datasources), the datasource never becomes the default, and its password is a Komodo
// Variable, never a literal. Feature 113 adds the feature and session reports, their variables and the
// links between all three; every link is relative, so no host enters the repository.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OBS = resolve(ROOT, 'infrastructure-as-code', 'docker', 'observability');
const load = (f) => JSON.parse(readFileSync(resolve(OBS, 'grafana', 'dashboards', f), 'utf8'));
const dash = load('claude-code-usage.json');
const feature = load('claude-code-usage-feature.json');
const sessionDash = load('claude-code-usage-session.json');
const ALL = { main: dash, feature, session: sessionDash };

const panelSql = (d) => d.panels.flatMap((p) => (p.targets ?? []).map((t) => t.rawSql));
const varSql = (d) => (d.templating?.list ?? []).filter((v) => v.type === 'query').map((v) => (typeof v.query === 'string' ? v.query : v.query?.rawSql));
const panel = (d, re) => d.panels.find((p) => re.test(p.title.toLowerCase()));
const links = (d) => d.panels.flatMap((p) => (p.fieldConfig?.overrides ?? []).flatMap((o) => o.properties.filter((x) => x.id === 'links').flatMap((x) => x.value.map((l) => ({ panel: p.title, field: o.matcher.options, url: l.url })))));
const variable = (d, name) => d.templating?.list?.find((v) => v.name === name);

test('every panel and variable query of every dashboard reads only usage.v_* views', () => {
  for (const [name, d] of Object.entries(ALL)) {
    const sqls = [...panelSql(d), ...varSql(d)];
    assert.ok(sqls.length >= 6, name);
    for (const sql of sqls) {
      const refs = [...sql.matchAll(/\b(?:FROM|JOIN)\s+([a-z_][\w.]*)/gi)].map((m) => m[1]).filter((r) => r !== 'unnest');
      assert.ok(refs.length > 0, `${name}: ${sql}`);
      for (const r of refs) assert.match(r, /^usage\.v_[a-z_]+$/, `${name}: ${r} in: ${sql}`);
    }
  }
});

test('the panels cover activity, area, spec, feature, the features table, no-feature and unclassified shares', () => {
  const titles = dash.panels.map((p) => p.title.toLowerCase()).join(' | ');
  for (const w of ['by activity', 'by area', 'by spec', 'by feature', 'features and their outcomes', 'no feature', 'unclassified']) assert.ok(titles.includes(w), w);
});

test('otel-lgtm mounts the five files individually, read-only, and gets the reader password from a Variable', () => {
  const c = parse(readFileSync(resolve(OBS, 'compose.prod.yaml'), 'utf8')).services['otel-lgtm'];
  const mounts = c.volumes.filter((v) => typeof v === 'string' && v.startsWith('./grafana/'));
  assert.deepEqual(mounts.map((m) => m.split(':')[1]).sort(), [
    '/otel-lgtm/dev-usage-dashboards/claude-code-usage-feature.json',
    '/otel-lgtm/dev-usage-dashboards/claude-code-usage-session.json',
    '/otel-lgtm/dev-usage-dashboards/claude-code-usage.json',
    '/otel-lgtm/grafana/conf/provisioning/dashboards/dev-usage.yaml',
    '/otel-lgtm/grafana/conf/provisioning/datasources/zz-dev-usage.yaml',
  ]);
  assert.ok(mounts.every((m) => m.endsWith(':ro')));
  assert.match(c.environment.DEV_USAGE_READER_PASSWORD, /^\$\{DEV_USAGE_READER_PASSWORD:\?/);
  const toml = readFileSync(resolve(ROOT, 'infrastructure-as-code', 'komodo', 'stacks.toml'), 'utf8');
  const obs = toml.slice(toml.indexOf('name = "prod-observability"'));
  assert.match(obs.slice(0, obs.indexOf('[[stack]]', 10) === -1 ? undefined : obs.indexOf('[[stack]]', 10)), /^DEV_USAGE_READER_PASSWORD=\[\[DEV_USAGE_READER_PASSWORD\]\]$/m);
});

test('the datasource: usage_reader, never the default, password interpolated; every panel and variable uses it', () => {
  const ds = parse(readFileSync(resolve(OBS, 'grafana', 'datasources', 'zz-dev-usage.yaml'), 'utf8')).datasources[0];
  assert.equal(ds.user, 'usage_reader');
  assert.equal(ds.isDefault, false);
  assert.equal(ds.secureJsonData.password, '$DEV_USAGE_READER_PASSWORD');
  assert.equal(ds.uid, 'dev-usage-store');
  for (const [name, d] of Object.entries(ALL)) {
    for (const p of d.panels.filter((x) => x.targets?.length)) assert.equal(p.datasource.uid, 'dev-usage-store', `${name}: ${p.title}`);
    for (const v of (d.templating?.list ?? []).filter((x) => x.type === 'query')) assert.equal(v.datasource.uid, 'dev-usage-store', `${name}: variable ${v.name}`);
  }
});

// --- feature 113 ------------------------------------------------------------------------------------

test('113: every link is relative — no host in the repository', () => {
  for (const [name, d] of Object.entries(ALL)) for (const l of links(d)) assert.doesNotMatch(l.url, /:\/\//, `${name} · ${l.panel}: ${l.url}`);
});

test('113 US1: the main table links each feature to the feature report', () => {
  const t = panel(dash, /features and their outcomes/);
  assert.ok(links(dash).some((l) => l.panel === t.title && l.field === 'feature' && l.url.startsWith('/d/claude-code-usage-feature/') && l.url.includes('var-feature=${__value.raw}')));
});

test('113 US1: the feature report — uid, variables, whole-life (no time filter), and its panels', () => {
  assert.equal(feature.uid, 'claude-code-usage-feature');
  assert.equal(feature.timepicker?.hidden, true);
  assert.ok(variable(feature, 'feature'), 'feature variable');
  const s = variable(feature, 'session');
  assert.ok(s && s.includeAll === true && s.allValue === 'all', 'session variable with All = all');
  for (const sql of panelSql(feature)) assert.doesNotMatch(sql, /\$__timeFilter/);
  const titles = feature.panels.map((p) => p.title.toLowerCase()).join(' | ');
  for (const w of ['token types', 'weights', 'sessions', 'full usage', 'activities', 'outcomes']) assert.ok(titles.includes(w), w);
  assert.match(panel(feature, /weights/).targets[0].rawSql, /usage\.v_token_weights/);
  assert.match(JSON.stringify(panel(feature, /weights/)), /not a bill/i);
});

test('113 US1/US3: the feature report links each session to the session report, and to itself narrowed to it', () => {
  const sl = links(feature).filter((l) => /sessions/i.test(l.panel));
  assert.ok(sl.some((l) => l.url.startsWith('/d/claude-code-usage-session/') && l.url.includes('var-session=${__value.raw}')), 'to the session report');
  assert.ok(sl.some((l) => l.url.startsWith('/d/claude-code-usage-feature/') && /var-feature=\$\{feature(:percentencode)?\}/.test(l.url) && l.url.includes('var-session=${__value.raw}')), 'to this report, one session');
});

test('113 US2: the typical table reads v_feature_typical, only for all sessions', () => {
  const t = panel(feature, /compared with typical/);
  assert.ok(t, 'compared with typical panel');
  const sql = t.targets[0].rawSql;
  assert.match(sql, /usage\.v_feature_typical/);
  assert.match(sql, /'\$\{session\}' = 'all'/);
  assert.match(JSON.stringify(t), /too few to compare/);
});

test('113 US2: the main table has the ratio columns; Efficiency by kind reads v_kind_typical; nothing reads v_feature_efficiency', () => {
  const sql = panel(dash, /features and their outcomes/).targets[0].rawSql;
  assert.match(sql, /usage\.v_feature_ratios/);
  for (const c of ['weighted_per_task_done', 'weighted_per_commit', 'weighted_per_100_lines', 'rework_share', 'ci_diagnosis_share']) assert.match(sql, new RegExp(c), c);
  const eff = panel(dash, /efficiency by kind/);
  assert.match(eff.title.toLowerCase(), /typical, last 90 days/);
  assert.match(eff.targets[0].rawSql, /usage\.v_kind_typical/);
  for (const [name, d] of Object.entries(ALL)) for (const s of panelSql(d)) assert.doesNotMatch(s, /v_feature_efficiency/, name);
});

test('113 US3: the session report — uid, variable, whole-life, panels, and links back to feature reports', () => {
  assert.equal(sessionDash.uid, 'claude-code-usage-session');
  assert.equal(sessionDash.timepicker?.hidden, true);
  assert.ok(variable(sessionDash, 'session'));
  for (const sql of panelSql(sessionDash)) assert.doesNotMatch(sql, /\$__timeFilter/);
  const titles = sessionDash.panels.map((p) => p.title.toLowerCase()).join(' | ');
  for (const w of ['by feature', 'compared with typical', 'token types', 'activities', 'turns over time']) assert.ok(titles.includes(w), w);
  assert.match(panel(sessionDash, /compared with typical/).targets[0].rawSql, /usage\.v_session_typical/);
  assert.ok(links(sessionDash).some((l) => /by feature/i.test(l.panel) && l.url.startsWith('/d/claude-code-usage-feature/') && l.url.includes('var-feature=${__value.raw}') && l.url.includes('var-session=${session}')));
});
