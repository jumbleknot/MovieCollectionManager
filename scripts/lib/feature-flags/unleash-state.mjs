// The Unleash production-state reader (feature 122, US3/US4; data-model.md §2; research R14, T003-c).
//
// Read-only: every call is a GET to the admin API with a Viewer's personal access token
// (`UNLEASH_HOUSEKEEPING_TOKEN`), which can read flags and events and cannot change one (measured on 8.4.0). MCM never
// stores the state: it is read at each housekeeping run and classified here.
//
//   on-for-everyone  the production environment is enabled and has an enabled strategy at 100% rollout with no
//                    constraints and no segments ("fully released"); for an experiment, that strategy serves at most
//                    one variant, since a live split is not a release of either
//   partial          enabled, but only for named users, a percentage, with constraints or segments, or a live split
//   off              the environment is disabled, absent, or has no enabled strategy
//   absent           Unleash has no flag of that name (every part uses the declared default)
//   unknown          set by the caller when Unleash cannot be read; never returned from here
//
// Imports: Node built-ins only.

export const PRODUCTION = 'production';
const PROJECT_FEATURES = '/api/admin/projects/default/features';

/** A strategy every user passes: the "standard" strategy, or a gradual rollout at 100%, unconstrained. */
function isUnconditional(s) {
  if ((s.constraints ?? []).length || (s.segments ?? []).length) return false;
  if (s.name === 'default') return true;
  if (s.name === 'flexibleRollout' || s.name === 'gradualRolloutRandom' || s.name === 'gradualRolloutUserId') {
    const rollout = s.parameters?.rollout ?? s.parameters?.percentage;
    return String(rollout) === '100';
  }
  return false; // userWithId, remoteAddress, applicationHostname and custom strategies target someone
}

const servedVariants = (s) => (s.variants ?? []).filter((v) => Number(v.weight ?? 0) > 0).length;

/** Classify one `GET …/features/<name>` response for the production environment. */
export function classifyFeature(feature, environment = PRODUCTION) {
  const env = (feature?.environments ?? []).find((e) => e.name === environment);
  if (!env || !env.enabled) return 'off';
  const live = (env.strategies ?? []).filter((s) => !s.disabled);
  if (!live.length) return 'off';
  return live.some((s) => isUnconditional(s) && servedVariants(s) <= 1) ? 'on-for-everyone' : 'partial';
}

async function get(base, token, path, fetchImpl, timeoutMs) {
  let res;
  try {
    res = await fetchImpl(`${base.replace(/\/$/, '')}${path}`, {
      method: 'GET',
      headers: { Authorization: token, Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new Error(`Unleash unreachable at ${base} (${e?.name ?? 'Error'}: ${e?.message ?? e})`);
  }
  if (!res.ok) throw new Error(`Unleash answered ${res.status} for GET ${path.split('?')[0]}`);
  return res.json();
}

/**
 * Every record's production state, plus the names of every flag Unleash has (for the report's mismatches).
 * Throws on any failure: the caller marks every state `unknown`, never guessing one.
 */
export async function readProductionStates({ base, token, names, fetchImpl = fetch, timeoutMs = 20_000 }) {
  const list = await get(base, token, PROJECT_FEATURES, fetchImpl, timeoutMs);
  const unleashNames = (list?.features ?? []).map((f) => f.name);
  const known = new Set(unleashNames);
  const states = new Map();
  for (const name of names) {
    if (!known.has(name)) {
      states.set(name, 'absent');
      continue;
    }
    const detail = await get(base, token, `${PROJECT_FEATURES}/${encodeURIComponent(name)}`, fetchImpl, timeoutMs);
    states.set(name, classifyFeature(detail));
  }
  return { states, unleashNames };
}

/** The event-log tail since `since` (a UTC date), newest first. Unleash 8.4 takes `from=IS:<date>`; a bare date is a 400. */
export async function readRecentEvents({ base, token, since, limit = 100, fetchImpl = fetch, timeoutMs = 20_000 }) {
  const q = new URLSearchParams({ from: `IS:${since}`, limit: String(limit) });
  const body = await get(base, token, `/api/admin/search/events?${q}`, fetchImpl, timeoutMs);
  const events = (body?.events ?? []).map((e) => ({
    type: e.type,
    featureName: e.featureName ?? null,
    environment: e.environment ?? null,
    createdBy: e.createdBy,
    createdAt: e.createdAt,
  }));
  return { events, truncated: Number(body?.total ?? events.length) > events.length };
}
