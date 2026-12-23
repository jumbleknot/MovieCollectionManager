//! The Unleash adapter behind the `FeatureFlags` port (feature 122, research R2).
//!
//! One client per process, started with the router: a poll task spawned on Tokio refreshes the
//! flag state every 15 s and evaluation is in process (`unleash-yggdrasil`), so no request waits
//! for Unleash. Until the first fetch, and for a flag Unleash does not know, the adapter has NO
//! answer and the port returns the declared default (FR-010).
//!
//! The SDK logs through the `log` crate; the JSON `tracing` subscriber that `main` installs with
//! `init()` bridges those records (tracing-log), at their own levels. The SDK never logs the token:
//! it travels only as the `Authorization` header (constitution: Third-Party Log Integration).

pub mod registry;

use std::sync::Arc;

use unleash_api_client::client::{Client, ClientBuilder, FeatureKey};
use unleash_api_client::context::Context;

use crate::application::feature_flags::{FeatureFlags, FlagAnswer, FlagContext, NoFlagService};
use crate::config::Config;

/// Flags are looked up by name (the generated constants), never through a typed enum; this
/// uninhabited key only satisfies the SDK's generic parameter.
#[derive(Debug, Clone, Copy)]
pub enum ByName {}

impl FeatureKey for ByName {
    fn name(self) -> &'static str {
        match self {}
    }
}

/// How to reach Unleash.
#[derive(Debug, Clone)]
pub struct UnleashSettings {
    /// The client API base, `UNLEASH_URL`, e.g. `http://unleash-service:4242/api`.
    pub url: String,
    /// The client token, `UNLEASH_API_TOKEN`; never logged.
    pub api_token: Option<String>,
    pub app_name: String,
    pub interval_ms: u64,
}

impl UnleashSettings {
    /// research R2: every part refreshes every 15 s, well inside FR-004's minute.
    pub const REFRESH_INTERVAL_MS: u64 = 15_000;

    /// The settings `Config` carries, or `None` without `UNLEASH_URL` (declared defaults only).
    pub fn from_config(config: &Config) -> Option<Self> {
        let url = config.unleash_url.as_deref()?.trim();
        if url.is_empty() {
            return None;
        }
        Some(Self {
            url: url.to_string(),
            api_token: config.unleash_api_token.clone(),
            app_name: "mc-service".into(),
            interval_ms: Self::REFRESH_INTERVAL_MS,
        })
    }
}

/// The process's Unleash client.
pub struct UnleashFlags {
    client: Arc<Client<ByName>>,
}

impl UnleashFlags {
    /// Builds the client and spawns its registration and poll on the current Tokio runtime.
    /// Returns at once: nothing here waits for Unleash, reachable or not.
    pub fn start(settings: UnleashSettings) -> anyhow::Result<Arc<Self>> {
        let client: Client<ByName> = ClientBuilder::default()
            .enable_string_features()
            .interval(settings.interval_ms)
            .into_client(
                &settings.url,
                &settings.app_name,
                &format!("{}-{}", settings.app_name, std::process::id()),
                settings.api_token,
            )?;
        let client = Arc::new(client);
        let poller = Arc::clone(&client);
        tokio::spawn(async move {
            if let Err(err) = poller.register().await {
                // The poll below still runs; registration only feeds Unleash's instance list.
                tracing::warn!(error = %err, "feature flags: Unleash registration failed");
            }
            poller.poll_for_updates().await;
        });
        Ok(Arc::new(Self { client }))
    }

    fn context(context: &FlagContext) -> Context {
        Context {
            user_id: context.user_id.clone(),
            ..Context::default()
        }
    }
}

impl FeatureFlags for UnleashFlags {
    fn answer(&self, name: &str, context: &FlagContext) -> Option<FlagAnswer> {
        // Before the first fetch the SDK answers `false` whatever the default: that is no answer.
        if self.client.cached_state().is_none() {
            return None;
        }
        let ctx = Self::context(context);
        let picked = self.client.get_variant_str(name, &ctx);
        if picked.enabled && picked.name != "disabled" {
            return Some(FlagAnswer::Variant(picked.name));
        }
        // A flag Unleash does not know returns whichever default it is given; a known flag
        // returns its evaluation both times. So two different answers mean "unknown".
        let if_unknown_off = self.client.is_enabled_str(name, Some(&ctx), false);
        let if_unknown_on = self.client.is_enabled_str(name, Some(&ctx), true);
        match (if_unknown_off, if_unknown_on) {
            (true, true) => Some(FlagAnswer::On),
            (false, false) => Some(FlagAnswer::Off),
            _ => None,
        }
    }
}

/// The process's flag answers: Unleash when `UNLEASH_URL` is set, else declared defaults only.
pub fn from_config(config: &Config) -> Arc<dyn FeatureFlags> {
    match UnleashSettings::from_config(config).map(UnleashFlags::start) {
        Some(Ok(flags)) => {
            tracing::info!("feature flags: Unleash client started");
            flags
        }
        Some(Err(err)) => {
            tracing::warn!(error = %err, "feature flags: Unleash client not started; declared defaults apply");
            Arc::new(NoFlagService)
        }
        None => {
            tracing::info!("feature flags: UNLEASH_URL unset; declared defaults apply");
            Arc::new(NoFlagService)
        }
    }
}
