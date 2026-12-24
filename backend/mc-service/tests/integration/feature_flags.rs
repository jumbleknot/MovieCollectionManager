//! T018 — mc-service's Unleash adapter against the REAL local Unleash (feature 122, US1).
//!
//! No mocking: each test creates its own `mcm.test.*` flag through the admin API and deletes it
//! afterwards (research R13). Covered:
//!   - off for everyone (US1-AC1);
//!   - on for one `userId` only (US1-AC2, FR-006);
//!   - a change seen within 60 s at the production refresh interval, with no restart (US1-AC3, AC7, FR-004);
//!   - an unreachable Unleash: start does not wait for it, and the first check is the declared
//!     default in under 200 ms (US1-AC5, FR-010, FR-011);
//!   - a flag with a record that Unleash does not know: its declared default (spec edge case);
//!   - a flag-guarded route answers the RFC 9457 `feature-unavailable` 503 while off (US1-AC8, FR-005);
//!   - T049, an experiment: a variant strategy for one `userId` gives that user the chosen variant
//!     (US5-AC1, FR-008), and a 50/50 split over 1,000 ids lands within 45–55%, sticky per id
//!     (US5-AC2, FR-007, SC-004).
//!
//! Needs Unleash 8 at http://localhost:4242 (`--profile observability`) and UNLEASH_ADMIN_TOKEN +
//! UNLEASH_CLIENT_TOKEN, from backend/mc-service/.env.local (`node scripts/gen-dev-env.mjs`) or the
//! environment (sourced from `infrastructure-as-code/docker/stacks/observability.env`). A missing
//! token or server FAILS the run (the Rust convention: never a silent skip).

#[path = "../support/feature_flags_registry.rs"]
mod registry;

use std::panic::AssertUnwindSafe;
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::{body::Body, extract::State, http::Request, routing::get, Router};
use futures::FutureExt;
use http_body_util::BodyExt;
use mc_service::adapters::feature_flags::{UnleashFlags, UnleashSettings};
use mc_service::api::feature_unavailable::feature_unavailable;
use mc_service::application::feature_flags::{
    is_on, variant, FeatureFlags, FlagAnswer, FlagContext, FlagDefinition, FlagKind,
};
use serde_json::{json, Value};
use tower::ServiceExt;

const UNLEASH: &str = "http://localhost:4242";
const PROJECT: &str = "default";
const ENVIRONMENT: &str = "development";

/// A record-only flag whose declared default is ON, so "the default" cannot be mistaken for "off".
const DEFAULT_ON: FlagDefinition = FlagDefinition {
    name: "mcm.test.mc-default-on",
    kind: FlagKind::KillSwitch,
    default: "on",
    variants: &[],
};

fn token(var: &str) -> String {
    // Locally `node scripts/gen-dev-env.mjs` syncs both tokens into .env.local (cargo runs this
    // from the crate directory, Nx from the repository root); CI passes them in the environment.
    let _ = dotenvy::from_filename(".env.local");
    let _ = dotenvy::from_filename("backend/mc-service/.env.local");
    std::env::var(var).ok().filter(|v| !v.is_empty()).unwrap_or_else(|| {
        panic!(
            "{var} is not set: run `node scripts/gen-dev-env.mjs` (writes backend/mc-service/.env.local) \
             or source infrastructure-as-code/docker/stacks/observability.env"
        )
    })
}

fn release(name: &'static str) -> FlagDefinition {
    FlagDefinition {
        name,
        kind: FlagKind::Release,
        default: "off",
        variants: &[],
    }
}

/// A fixture experiment whose two variants follow data-model.md `FlagRecord.variants`.
fn experiment(name: &'static str) -> FlagDefinition {
    FlagDefinition {
        name,
        kind: FlagKind::Experiment,
        default: "control",
        variants: &["control", "compact"],
    }
}

fn user(id: &str) -> FlagContext {
    FlagContext::for_user(id)
}

// ── admin API (setup and teardown) ───────────────────────────────────────────────────────────

struct Admin {
    http: reqwest::Client,
    token: String,
}

impl Admin {
    fn new() -> Self {
        Self {
            http: reqwest::Client::new(),
            token: token("UNLEASH_ADMIN_TOKEN"),
        }
    }

    fn features(&self) -> String {
        format!("{UNLEASH}/api/admin/projects/{PROJECT}/features")
    }

    async fn send(&self, req: reqwest::RequestBuilder, what: &str) {
        let resp = req
            .header("Authorization", &self.token)
            .send()
            .await
            .unwrap_or_else(|e| panic!("{what}: Unleash at {UNLEASH} unreachable: {e}"));
        let status = resp.status();
        assert!(
            status.is_success(),
            "{what}: {status} {}",
            resp.text().await.unwrap_or_default()
        );
    }

    /// Best-effort removal: archive, then delete the archived flag.
    async fn remove(&self, name: &str) {
        let _ = self
            .http
            .delete(format!("{}/{name}", self.features()))
            .header("Authorization", &self.token)
            .send()
            .await;
        let _ = self
            .http
            .delete(format!("{UNLEASH}/api/admin/archive/{name}"))
            .header("Authorization", &self.token)
            .send()
            .await;
    }

    async fn create(&self, name: &str, kind: &str) {
        self.remove(name).await; // a crashed earlier run may have left it behind
        let req = self
            .http
            .post(self.features())
            .json(&json!({ "name": name, "type": kind }));
        self.send(req, "create flag").await;
    }

    /// One strategy serving `variants` (weights out of 1000), optionally for one `userId` only.
    async fn variant_strategy(&self, name: &str, variants: &[(&str, u32)], user_id: Option<&str>) {
        let url = format!(
            "{}/{name}/environments/{ENVIRONMENT}/strategies",
            self.features()
        );
        let constraints = match user_id {
            Some(id) => json!([{ "contextName": "userId", "operator": "IN", "values": [id] }]),
            None => json!([]),
        };
        let variants: Vec<Value> = variants
            .iter()
            .map(|(v, w)| {
                json!({ "name": v, "weight": w, "weightType": "variable", "stickiness": "default" })
            })
            .collect();
        let strategy = json!({
            "name": "flexibleRollout",
            "parameters": { "rollout": "100", "stickiness": "default", "groupId": name },
            "constraints": constraints,
            "variants": variants,
        });
        self.send(self.http.post(url).json(&strategy), "add variant strategy")
            .await;
        self.set(name, true).await;
    }

    async fn set(&self, name: &str, on: bool) {
        let action = if on { "on" } else { "off" };
        let url = format!(
            "{}/{name}/environments/{ENVIRONMENT}/{action}",
            self.features()
        );
        self.send(self.http.post(url), "toggle").await;
    }

    async fn on_for_user_only(&self, name: &str, user_id: &str) {
        let url = format!(
            "{}/{name}/environments/{ENVIRONMENT}/strategies",
            self.features()
        );
        let strategy = json!({
            "name": "flexibleRollout",
            "parameters": { "rollout": "100", "stickiness": "default", "groupId": name },
            "constraints": [{ "contextName": "userId", "operator": "IN", "values": [user_id] }],
        });
        self.send(self.http.post(url).json(&strategy), "add strategy")
            .await;
        self.set(name, true).await;
    }
}

/// Runs `body` with a fresh release flag in Unleash, and deletes it afterwards even on failure.
async fn with_flag<Fut>(name: &str, body: impl FnOnce() -> Fut)
where
    Fut: std::future::Future<Output = ()>,
{
    with_kind(name, "release", body).await;
}

/// Runs `body` with a fresh flag of `kind`, and deletes the flag afterwards even on failure.
async fn with_kind<Fut>(name: &str, kind: &str, body: impl FnOnce() -> Fut)
where
    Fut: std::future::Future<Output = ()>,
{
    let admin = Admin::new();
    admin.create(name, kind).await;
    let outcome = AssertUnwindSafe(body()).catch_unwind().await;
    admin.remove(name).await;
    if let Err(panic) = outcome {
        std::panic::resume_unwind(panic);
    }
}

fn adapter(interval_ms: u64) -> Arc<UnleashFlags> {
    UnleashFlags::start(UnleashSettings {
        url: format!("{UNLEASH}/api"),
        api_token: Some(token("UNLEASH_CLIENT_TOKEN")),
        app_name: "mc-service-it".into(),
        interval_ms,
    })
    .expect("the Unleash adapter starts")
}

/// Polls `check` until it holds, for at most `limit`.
async fn eventually(limit: Duration, what: &str, check: impl Fn() -> bool) {
    let deadline = Instant::now() + limit;
    while Instant::now() < deadline {
        if check() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    panic!("{what}: not within {limit:?}");
}

// ── tests ────────────────────────────────────────────────────────────────────────────────────

#[tokio::test(flavor = "multi_thread")]
async fn a_flag_off_is_off_for_everyone() {
    let flag = release("mcm.test.mc-off");
    with_flag(flag.name, || async {
        let flags = adapter(1000);
        eventually(Duration::from_secs(30), "the flag is known", || {
            flags.answer(flag.name, &FlagContext::default()).is_some()
        })
        .await;
        assert!(!is_on(flags.as_ref(), &flag, &user("u-1")));
        assert!(!is_on(flags.as_ref(), &flag, &FlagContext::default()));
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_flag_on_for_one_user_is_off_for_everyone_else() {
    let flag = release("mcm.test.mc-one-user");
    with_flag(flag.name, || async {
        Admin::new().on_for_user_only(flag.name, "u-1").await;
        let flags = adapter(1000);
        eventually(Duration::from_secs(30), "on for u-1", || {
            is_on(flags.as_ref(), &flag, &user("u-1"))
        })
        .await;
        assert!(!is_on(flags.as_ref(), &flag, &user("u-2")));
        assert!(!is_on(flags.as_ref(), &flag, &FlagContext::default()));
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_change_is_seen_within_60s_at_the_production_interval() {
    let flag = release("mcm.test.mc-change");
    with_flag(flag.name, || async {
        let admin = Admin::new();
        let flags = adapter(UnleashSettings::REFRESH_INTERVAL_MS);
        let limit = Duration::from_secs(60);
        eventually(limit, "known and off", || {
            flags.answer(flag.name, &FlagContext::default()).is_some()
                && !is_on(flags.as_ref(), &flag, &user("u-1"))
        })
        .await;
        admin.set(flag.name, true).await;
        eventually(limit, "switched on", || {
            is_on(flags.as_ref(), &flag, &user("u-1"))
        })
        .await;
        admin.set(flag.name, false).await;
        eventually(limit, "switched off again", || {
            !is_on(flags.as_ref(), &flag, &user("u-1"))
        })
        .await;
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_unreachable_unleash_never_waits_and_gives_declared_defaults() {
    let started = Instant::now();
    let flags = UnleashFlags::start(UnleashSettings {
        // A black-holed address: a connect there hangs for seconds, so any wait on it shows.
        url: "http://10.255.255.1:4242/api".into(),
        api_token: Some("unused".into()),
        app_name: "mc-service-it".into(),
        interval_ms: UnleashSettings::REFRESH_INTERVAL_MS,
    })
    .expect("start never fails on an unreachable server");
    let start_took = started.elapsed();
    let asked = Instant::now();
    let on = is_on(flags.as_ref(), &DEFAULT_ON, &user("u-1"));
    let layout = variant(flags.as_ref(), &registry::FLAG_TEST_LAYOUT, &user("u-1"));
    let first_check_took = asked.elapsed();
    assert!(on, "a default-on flag with no answer is on");
    assert_eq!(layout, "control");
    assert!(
        first_check_took < Duration::from_millis(200),
        "the first checks took {first_check_took:?}"
    );
    // Building the HTTP client is CPU work (about 220 ms measured under a parallel debug run); a
    // wait on the black-holed server would be seconds. The fetch itself is spawned, never awaited.
    assert!(
        start_took < Duration::from_secs(1),
        "start took {start_took:?}: did it wait for Unleash?"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_flag_unleash_does_not_know_gives_its_declared_default() {
    // Something Unleash knows, so the adapter's state is fetched before the unknown flags are asked.
    let known = release("mcm.test.mc-known");
    with_flag(known.name, || async {
        let flags = adapter(1000);
        eventually(Duration::from_secs(30), "state fetched", || {
            flags.answer(known.name, &FlagContext::default()).is_some()
        })
        .await;
        assert_eq!(flags.answer(DEFAULT_ON.name, &user("u-1")), None);
        assert!(is_on(flags.as_ref(), &DEFAULT_ON, &user("u-1")));
        assert!(!is_on(
            flags.as_ref(),
            &registry::FLAG_TEST_SAMPLE,
            &user("u-1")
        ));
        assert_eq!(
            variant(flags.as_ref(), &registry::FLAG_TEST_LAYOUT, &user("u-1")),
            "control"
        );
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_guarded_route_answers_feature_unavailable_while_off() {
    let flag = release("mcm.test.mc-route");
    with_flag(flag.name, || async {
        let flags: Arc<dyn FeatureFlags> = adapter(1000);
        let app = Router::new()
            .route(
                "/guarded",
                get(|State(flags): State<Arc<dyn FeatureFlags>>| async move {
                    let flag = release("mcm.test.mc-route");
                    let ctx = FlagContext::for_user("u-1");
                    if is_on(flags.as_ref(), &flag, &ctx) {
                        axum::response::IntoResponse::into_response("ok")
                    } else {
                        feature_unavailable(&flag, ctx.user_id.as_deref())
                    }
                }),
            )
            .with_state(Arc::clone(&flags));
        let call = |app: Router| async move {
            app.oneshot(Request::get("/guarded").body(Body::empty()).unwrap())
                .await
                .unwrap()
        };

        let off = call(app.clone()).await;
        assert_eq!(off.status(), 503);
        assert_eq!(
            off.headers()["content-type"],
            "application/problem+json",
            "an RFC 9457 problem"
        );
        let body: Value =
            serde_json::from_slice(&off.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(body["type"]
            .as_str()
            .unwrap()
            .ends_with("/errors/feature-unavailable"));
        assert_eq!(body["status"], 503);
        assert_eq!(body["detail"], "This feature is temporarily unavailable.");
        assert!(
            !body.to_string().contains(flag.name),
            "no flag name in the body: {body}"
        );

        Admin::new().set(flag.name, true).await;
        eventually(Duration::from_secs(30), "on", || {
            is_on(flags.as_ref(), &flag, &user("u-1"))
        })
        .await;
        assert_eq!(call(app).await.status(), 200);
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_variant_strategy_for_one_user_gives_that_user_the_chosen_variant() {
    let flag = experiment("mcm.test.mc-experiment-po");
    with_kind(flag.name, "experiment", || async {
        Admin::new()
            .variant_strategy(flag.name, &[("compact", 1000)], Some("po-1"))
            .await;
        let flags = adapter(1000);
        eventually(Duration::from_secs(30), "compact for po-1", || {
            variant(flags.as_ref(), &flag, &user("po-1")) == "compact"
        })
        .await;
        assert_eq!(
            variant(flags.as_ref(), &flag, &user("someone-else")),
            "control"
        );
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_fifty_fifty_split_is_within_tolerance_and_sticky() {
    let flag = experiment("mcm.test.mc-experiment-split");
    with_kind(flag.name, "experiment", || async {
        Admin::new()
            .variant_strategy(flag.name, &[("control", 500), ("compact", 500)], None)
            .await;
        let flags = adapter(1000);
        // "Known" is not enough: the client can see the flag before its strategy's variants.
        eventually(Duration::from_secs(30), "a variant is served", || {
            matches!(
                flags.answer(flag.name, &user("id-0")),
                Some(FlagAnswer::Variant(_))
            )
        })
        .await;
        let ids: Vec<String> = (0..1000).map(|i| format!("synthetic-{i}")).collect();
        let first: Vec<String> = ids
            .iter()
            .map(|id| variant(flags.as_ref(), &flag, &user(id)))
            .collect();
        let compact = first.iter().filter(|v| v.as_str() == "compact").count();
        assert!(
            (450..=550).contains(&compact),
            "compact for {compact} of 1000 ids, outside 45-55%"
        );
        let again: Vec<String> = ids
            .iter()
            .map(|id| variant(flags.as_ref(), &flag, &user(id)))
            .collect();
        assert_eq!(again, first, "a variant changed on repeat");
    })
    .await;
}
