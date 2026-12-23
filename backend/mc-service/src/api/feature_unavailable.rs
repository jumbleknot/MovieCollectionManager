//! The response of a flag-guarded endpoint while its flag is off for the caller (feature 122,
//! FR-005; contracts/feature-unavailable-problem.md).
//!
//! An RFC 9457 503 whose `type` ends `/errors/feature-unavailable`, with no flag name, user id or
//! internal detail in the body. The flag name and the caller's `sub` go to the structured log at
//! INFO instead (userId only, never an email: logging conventions).

use axum::{http::StatusCode, response::Response};

use crate::api::middleware::error_handler::problem_response;
use crate::application::feature_flags::FlagDefinition;

pub const DETAIL: &str = "This feature is temporarily unavailable.";

pub fn feature_unavailable(flag: &FlagDefinition, user_id: Option<&str>) -> Response {
    tracing::info!(
        flag = flag.name,
        user_id = user_id.unwrap_or(""),
        "feature unavailable: flag off for the caller"
    );
    problem_response(
        StatusCode::SERVICE_UNAVAILABLE,
        "feature-unavailable",
        "Temporarily unavailable",
        DETAIL,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::application::feature_flags::FlagKind;
    use http_body_util::BodyExt;

    #[tokio::test]
    async fn is_a_503_problem_without_the_flag_name() {
        let flag = FlagDefinition {
            name: "mcm.test.sample",
            kind: FlagKind::Release,
            default: "off",
            variants: &[],
        };
        let response = feature_unavailable(&flag, Some("kc-1"));
        assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(
            response.headers()["content-type"],
            "application/problem+json"
        );
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        let body: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert!(body["type"]
            .as_str()
            .unwrap()
            .ends_with("/errors/feature-unavailable"));
        assert_eq!(body["status"], 503);
        assert_eq!(body["detail"], DETAIL);
        assert!(!body.to_string().contains("mcm.test.sample"));
        assert!(!body.to_string().contains("kc-1"));
    }
}
