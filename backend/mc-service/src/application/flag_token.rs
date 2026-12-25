//! Feature 123: does the flag client token read the environment this deployment expects?
//!
//! An Unleash client token is `<project>:<environment>.<secret>`; it reads only the environment in
//! its prefix. On 2026-12-24 production ran with a development-scoped token, so every production
//! flag change was silently ignored. [`classify`] reads the environment segment (never the secret)
//! and compares it with `UNLEASH_EXPECTED_ENVIRONMENT`, set to `production` only in production.
//! Pure, no I/O: the result is logged once at start and served by `/health`, which stays 200.
//! Contract: specs/123-unleash-token-environment/data-model.md.

/// The outcome of the check (data-model.md `FlagTokenStatus`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FlagTokenStatus {
    /// No expected environment is configured (local development and CI).
    NotChecked,
    /// The token reads the expected environment.
    Ok,
    /// The token reads another environment, including `*` (all environments).
    WrongEnvironment,
    /// The token is not in `<project>:<environment>.<secret>` form.
    Unknown,
    /// An environment is expected but no token is set.
    Missing,
}

impl FlagTokenStatus {
    /// The status as `/health` and the log name it.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::NotChecked => "not-checked",
            Self::Ok => "ok",
            Self::WrongEnvironment => "wrong-environment",
            Self::Unknown => "unknown",
            Self::Missing => "missing",
        }
    }
}

/// The status with the two environments it compared. Holds no part of the secret.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FlagTokenCheck {
    pub status: FlagTokenStatus,
    /// The token's environment segment, when the token could be read.
    pub token_environment: Option<String>,
    /// The trimmed expectation, when one is configured.
    pub expected_environment: Option<String>,
}

impl FlagTokenCheck {
    /// The ERROR line to log at start (data-model.md "Log line"), or `None` when all is well.
    #[must_use]
    pub fn log_message(&self) -> Option<String> {
        let expected = self.expected_environment.as_deref()?;
        match self.status {
            FlagTokenStatus::NotChecked | FlagTokenStatus::Ok => None,
            FlagTokenStatus::WrongEnvironment => Some(format!(
                "feature flags: client token reads environment '{}' but this deployment expects \
                 '{expected}'; flag changes made in '{expected}' will not reach this part",
                self.token_environment.as_deref().unwrap_or_default()
            )),
            FlagTokenStatus::Unknown => Some(format!(
                "feature flags: client token environment cannot be read but this deployment \
                 expects '{expected}'; replace the token"
            )),
            FlagTokenStatus::Missing => Some(format!(
                "feature flags: client token missing but this deployment expects '{expected}'; \
                 every flag uses its declared default"
            )),
        }
    }
}

/// The environment segment of `<project>:<environment>.<secret>`, or `None` when the token is not
/// in that form. Project and environment are non-empty and hold no `:`, `.` or whitespace.
fn token_environment(token: &str) -> Option<&str> {
    let (project, rest) = token.split_once(':')?;
    let (environment, secret) = rest.split_once('.')?;
    let plain =
        |s: &str| !s.is_empty() && !s.contains(['.', ':']) && !s.contains(char::is_whitespace);
    (plain(project) && plain(environment) && !secret.is_empty()).then_some(environment)
}

/// Classify `token` against `expected` (data-model.md Inputs: the expectation is trimmed, blank
/// means unset, and the comparison is case-sensitive, as Unleash environment names are).
#[must_use]
pub fn classify(token: Option<&str>, expected: Option<&str>) -> FlagTokenCheck {
    let expected = expected.map(str::trim).filter(|e| !e.is_empty());
    let Some(expected) = expected else {
        return FlagTokenCheck {
            status: FlagTokenStatus::NotChecked,
            token_environment: None,
            expected_environment: None,
        };
    };
    let token = token.map(str::trim).filter(|t| !t.is_empty());
    let environment = token.and_then(token_environment);
    let status = match (token, environment) {
        (None, _) => FlagTokenStatus::Missing,
        (Some(_), None) => FlagTokenStatus::Unknown,
        (Some(_), Some(env)) if env == expected => FlagTokenStatus::Ok,
        (Some(_), Some(_)) => FlagTokenStatus::WrongEnvironment,
    };
    FlagTokenCheck {
        status,
        token_environment: environment.map(str::to_string),
        expected_environment: Some(expected.to_string()),
    }
}

/// Log the check's ERROR line, once, at start (FR-002). Fields use the data-model.md names.
pub fn log_at_start(check: &FlagTokenCheck) {
    if let Some(message) = check.log_message() {
        tracing::error!(
            status = check.status.as_str(),
            tokenEnvironment = check.token_environment.as_deref(),
            expectedEnvironment = check.expected_environment.as_deref(),
            "{message}"
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SECRET: &str = "s3cr3t";

    fn check(token: Option<&str>, expected: Option<&str>) -> FlagTokenCheck {
        classify(token, expected)
    }

    #[test]
    fn no_expectation_is_not_checked() {
        let c = check(Some("default:development.s3cr3t"), None);
        assert_eq!(c.status, FlagTokenStatus::NotChecked);
        assert_eq!(c.log_message(), None);
    }

    #[test]
    fn blank_expectation_is_not_checked() {
        assert_eq!(
            check(Some("default:development.s3cr3t"), Some("  ")).status,
            FlagTokenStatus::NotChecked
        );
    }

    #[test]
    fn production_token_with_production_expected_is_ok() {
        let c = check(Some("default:production.s3cr3t"), Some("production"));
        assert_eq!(c.status, FlagTokenStatus::Ok);
        assert_eq!(c.token_environment.as_deref(), Some("production"));
        assert_eq!(c.log_message(), None);
    }

    #[test]
    fn expectation_is_trimmed() {
        assert_eq!(
            check(Some("default:production.s3cr3t"), Some(" production ")).status,
            FlagTokenStatus::Ok
        );
    }

    #[test]
    fn expectation_is_case_sensitive() {
        assert_eq!(
            check(Some("default:production.s3cr3t"), Some("Production")).status,
            FlagTokenStatus::WrongEnvironment
        );
    }

    #[test]
    fn development_token_is_wrong_environment() {
        let c = check(Some("default:development.s3cr3t"), Some("production"));
        assert_eq!(c.status, FlagTokenStatus::WrongEnvironment);
        assert_eq!(c.token_environment.as_deref(), Some("development"));
        assert_eq!(
            c.log_message().as_deref(),
            Some(
                "feature flags: client token reads environment 'development' but this deployment \
                 expects 'production'; flag changes made in 'production' will not reach this part"
            )
        );
    }

    #[test]
    fn all_environments_token_is_wrong_environment() {
        let c = check(Some("*:*.s3cr3t"), Some("production"));
        assert_eq!(c.status, FlagTokenStatus::WrongEnvironment);
        assert_eq!(c.token_environment.as_deref(), Some("*"));
    }

    #[test]
    fn personal_access_token_is_unknown() {
        let c = check(Some("user:abc123"), Some("production"));
        assert_eq!(c.status, FlagTokenStatus::Unknown);
        assert_eq!(c.token_environment, None);
        assert_eq!(
            c.log_message().as_deref(),
            Some(
                "feature flags: client token environment cannot be read but this deployment \
                 expects 'production'; replace the token"
            )
        );
    }

    #[test]
    fn missing_or_blank_token_is_missing() {
        for token in [None, Some(""), Some("   ")] {
            let c = check(token, Some("production"));
            assert_eq!(c.status, FlagTokenStatus::Missing, "token {token:?}");
            assert_eq!(
                c.log_message().as_deref(),
                Some(
                    "feature flags: client token missing but this deployment expects \
                     'production'; every flag uses its declared default"
                )
            );
        }
    }

    #[test]
    fn statuses_serialise_kebab_case() {
        let names: Vec<&str> = [
            FlagTokenStatus::NotChecked,
            FlagTokenStatus::Ok,
            FlagTokenStatus::WrongEnvironment,
            FlagTokenStatus::Unknown,
            FlagTokenStatus::Missing,
        ]
        .iter()
        .map(|s| s.as_str())
        .collect();
        assert_eq!(
            names,
            [
                "not-checked",
                "ok",
                "wrong-environment",
                "unknown",
                "missing"
            ]
        );
    }

    #[test]
    fn no_output_carries_the_secret() {
        for token in [
            "default:development.s3cr3t",
            "*:*.s3cr3t",
            "default:production.s3cr3t",
            "user:s3cr3t",
            "default:dev.with.dots.s3cr3t",
        ] {
            let c = check(Some(token), Some("production"));
            let rendered = format!("{:?} {:?}", c, c.log_message());
            assert!(!rendered.contains(SECRET), "{token} leaked: {rendered}");
        }
    }
}
