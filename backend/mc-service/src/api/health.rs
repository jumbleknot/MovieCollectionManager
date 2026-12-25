use axum::{http::StatusCode, response::Json};
use serde_json::{json, Value};

use crate::application::flag_token::FlagTokenStatus;

/// `GET /health` — public endpoint for load balancer and orchestrator health checks.
/// Returns `{"status":"ok","flagToken":"<status>"}` with HTTP 200. No auth required.
///
/// `flagToken` is the start-up flag-token check (feature 123). It never changes the status code:
/// a flag misconfiguration must not take the service down or roll a deploy back.
#[tracing::instrument]
pub async fn health_handler(flag_token: FlagTokenStatus) -> (StatusCode, Json<Value>) {
    (
        StatusCode::OK,
        Json(json!({ "status": "ok", "flagToken": flag_token.as_str() })),
    )
}
