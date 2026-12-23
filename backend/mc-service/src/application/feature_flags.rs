//! The `FeatureFlags` port (feature 122).
//!
//! Handlers ask with a generated constant (`adapters::feature_flags::registry`), never a flag-name
//! literal. The adapter answers in process from its last fetched state; with no answer — no flag
//! service, Unleash down, or a flag it does not know — every flag takes the DECLARED DEFAULT from
//! its record under `feature-flags/` (FR-010). Nothing here blocks or fails a request.
//!
//! The flag types live here, not in the generated registry, so the dependency points inward: the
//! adapter-side registry re-exports them and adds only the constants.

use std::fmt;
use std::sync::Mutex;

/// What a flag is for; a kill switch is permanent, the others have a removal date.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FlagKind {
    Release,
    Experiment,
    KillSwitch,
}

/// One flag this part may use, with the value it falls back to when the flag service cannot answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FlagDefinition {
    pub name: &'static str,
    pub kind: FlagKind,
    pub default: &'static str,
    pub variants: &'static [&'static str],
}

/// A flag service's answer for one flag.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FlagAnswer {
    On,
    Off,
    Variant(String),
}

/// The evaluation context: the validated JWT `sub` only, never an email or username (research R4).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FlagContext {
    pub user_id: Option<String>,
}

impl FlagContext {
    pub fn for_user(user_id: impl Into<String>) -> Self {
        Self {
            user_id: Some(user_id.into()),
        }
    }
}

/// The port: answers in process, or `None` when it has no answer. Never blocks, never panics.
pub trait FeatureFlags: Send + Sync {
    fn answer(&self, name: &str, context: &FlagContext) -> Option<FlagAnswer>;
}

/// Whether a release flag or kill switch is on; the declared default with no answer.
pub fn is_on(flags: &dyn FeatureFlags, flag: &FlagDefinition, context: &FlagContext) -> bool {
    match flags.answer(flag.name, context) {
        Some(FlagAnswer::On) => true,
        Some(FlagAnswer::Off) => false,
        _ => flag.default == "on",
    }
}

/// An experiment's variant; the declared default when there is no answer or an undeclared one.
pub fn variant(flags: &dyn FeatureFlags, flag: &FlagDefinition, context: &FlagContext) -> String {
    match flags.answer(flag.name, context) {
        Some(FlagAnswer::Variant(v)) if flag.variants.contains(&v.as_str()) => v,
        _ => flag.default.to_string(),
    }
}

/// No flag service configured (`UNLEASH_URL` unset): every flag is its declared default.
#[derive(Debug, Clone, Copy, Default)]
pub struct NoFlagService;

impl FeatureFlags for NoFlagService {
    fn answer(&self, _name: &str, _context: &FlagContext) -> Option<FlagAnswer> {
        None
    }
}

/// The state a test fixes one flag to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FlagState {
    On,
    Off,
    Variant(&'static str),
}

/// Why a fix was refused.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FlagFixError {
    AlreadyFixed {
        fixed: &'static str,
        wanted: &'static str,
    },
    UnknownVariant {
        flag: &'static str,
        variant: &'static str,
    },
}

impl fmt::Display for FlagFixError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::AlreadyFixed { fixed, wanted } => write!(
                f,
                "one flag override per test: {fixed} is already fixed, so {wanted} cannot be \
                 (test one flag at a time, FR-023)"
            ),
            Self::UnknownVariant { flag, variant } => {
                write!(f, "{flag} has no variant '{variant}'")
            }
        }
    }
}

impl std::error::Error for FlagFixError {}

/// Test seam (FR-023): fixes exactly ONE flag over an inner provider; a second fix is refused.
/// Name the state a test covers in its doc comment as `[flag:<name>=<state>]` (FR-022).
pub struct FixedFlags<F> {
    inner: F,
    fixed: Mutex<Option<(&'static str, FlagAnswer)>>,
}

impl<F: FeatureFlags> FixedFlags<F> {
    pub fn new(inner: F) -> Self {
        Self {
            inner,
            fixed: Mutex::new(None),
        }
    }

    pub fn fix(&self, flag: &FlagDefinition, state: FlagState) -> Result<(), FlagFixError> {
        let mut fixed = self.fixed.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((name, _)) = *fixed {
            return Err(FlagFixError::AlreadyFixed {
                fixed: name,
                wanted: flag.name,
            });
        }
        let answer = match state {
            FlagState::On => FlagAnswer::On,
            FlagState::Off => FlagAnswer::Off,
            FlagState::Variant(v) if flag.variants.contains(&v) => FlagAnswer::Variant(v.into()),
            FlagState::Variant(v) => {
                return Err(FlagFixError::UnknownVariant {
                    flag: flag.name,
                    variant: v,
                });
            }
        };
        *fixed = Some((flag.name, answer));
        Ok(())
    }
}

impl<F: FeatureFlags> FeatureFlags for FixedFlags<F> {
    fn answer(&self, name: &str, context: &FlagContext) -> Option<FlagAnswer> {
        let fixed = self.fixed.lock().unwrap_or_else(|e| e.into_inner());
        match &*fixed {
            Some((n, answer)) if *n == name => Some(answer.clone()),
            _ => self.inner.answer(name, context),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: FlagDefinition = FlagDefinition {
        name: "mcm.test.sample",
        kind: FlagKind::Release,
        default: "off",
        variants: &[],
    };
    const LAYOUT: FlagDefinition = FlagDefinition {
        name: "mcm.test.layout",
        kind: FlagKind::Experiment,
        default: "control",
        variants: &["control", "compact"],
    };

    struct Answers(Vec<(&'static str, FlagAnswer)>);

    impl FeatureFlags for Answers {
        fn answer(&self, name: &str, _context: &FlagContext) -> Option<FlagAnswer> {
            self.0
                .iter()
                .find(|(n, _)| *n == name)
                .map(|(_, a)| a.clone())
        }
    }

    fn anon() -> FlagContext {
        FlagContext::default()
    }

    #[test]
    fn no_flag_service_gives_every_declared_default() {
        assert!(!is_on(&NoFlagService, &SAMPLE, &anon()));
        assert_eq!(variant(&NoFlagService, &LAYOUT, &anon()), "control");
    }

    #[test]
    fn an_answer_wins_over_the_default() {
        let flags = Answers(vec![
            ("mcm.test.sample", FlagAnswer::On),
            ("mcm.test.layout", FlagAnswer::Variant("compact".into())),
        ]);
        assert!(is_on(&flags, &SAMPLE, &anon()));
        assert_eq!(variant(&flags, &LAYOUT, &anon()), "compact");
    }

    #[test]
    fn an_undeclared_variant_falls_back_to_the_default() {
        let flags = Answers(vec![(
            "mcm.test.layout",
            FlagAnswer::Variant("grid".into()),
        )]);
        assert_eq!(variant(&flags, &LAYOUT, &anon()), "control");
    }

    #[test]
    fn a_variant_answer_for_a_release_flag_is_no_answer() {
        let flags = Answers(vec![(
            "mcm.test.sample",
            FlagAnswer::Variant("compact".into()),
        )]);
        assert!(!is_on(&flags, &SAMPLE, &anon()));
    }

    /// [flag:mcm.test.sample=on]
    #[test]
    fn fixed_flag_on() {
        let flags = FixedFlags::new(NoFlagService);
        flags.fix(&SAMPLE, FlagState::On).unwrap();
        assert!(is_on(&flags, &SAMPLE, &anon()));
    }

    /// [flag:mcm.test.sample=off]
    #[test]
    fn fixed_flag_off_overrides_the_inner_answer() {
        let flags = FixedFlags::new(Answers(vec![("mcm.test.sample", FlagAnswer::On)]));
        flags.fix(&SAMPLE, FlagState::Off).unwrap();
        assert!(!is_on(&flags, &SAMPLE, &anon()));
    }

    /// [flag:mcm.test.layout=compact]
    #[test]
    fn fixed_variant() {
        let flags = FixedFlags::new(NoFlagService);
        flags.fix(&LAYOUT, FlagState::Variant("compact")).unwrap();
        assert_eq!(variant(&flags, &LAYOUT, &anon()), "compact");
    }

    #[test]
    fn a_second_override_is_refused() {
        let flags = FixedFlags::new(NoFlagService);
        flags.fix(&SAMPLE, FlagState::On).unwrap();
        let err = flags
            .fix(&LAYOUT, FlagState::Variant("compact"))
            .unwrap_err();
        assert!(err.to_string().contains("one flag override"), "{err}");
    }

    #[test]
    fn an_undeclared_variant_or_a_variant_on_a_release_flag_is_refused() {
        let flags = FixedFlags::new(NoFlagService);
        let err = flags.fix(&LAYOUT, FlagState::Variant("grid")).unwrap_err();
        assert!(err.to_string().contains("no variant 'grid'"), "{err}");
        let err = flags
            .fix(&SAMPLE, FlagState::Variant("compact"))
            .unwrap_err();
        assert!(err.to_string().contains("no variant 'compact'"), "{err}");
    }

    #[test]
    fn unfixed_flags_still_come_from_the_inner_provider() {
        let flags = FixedFlags::new(Answers(vec![("mcm.test.sample", FlagAnswer::On)]));
        flags.fix(&LAYOUT, FlagState::Variant("compact")).unwrap();
        assert!(is_on(&flags, &SAMPLE, &anon()));
    }
}
