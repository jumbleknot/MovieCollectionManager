"""Feature 123: does the flag client token read the environment this deployment expects?

An Unleash client token is `<project>:<environment>.<secret>` and reads only the environment in its
prefix. On 2026-12-24 production ran with a development-scoped token, so every production flag
change was silently ignored. `classify` reads the environment segment (never the secret) and
compares it with UNLEASH_EXPECTED_ENVIRONMENT, set to `production` only in production.
`check_at_start` logs one ERROR line for a bad token; `/health` carries the status and stays 200.
Contract: specs/123-unleash-token-environment/data-model.md.
"""

from __future__ import annotations

import logging
import re
from collections.abc import Mapping
from dataclasses import dataclass

# Project and environment: non-empty, no ':', '.' or whitespace. Only the environment group is used.
_TOKEN = re.compile(r"^([^:.\s]+):([^:.\s]+)\.(.+)$")

_log = logging.getLogger(__name__)


@dataclass(frozen=True)
class FlagTokenCheck:
    status: str
    token_environment: str | None = None
    expected_environment: str | None = None

    def log_message(self) -> str | None:
        """The ERROR line for this status (data-model.md "Log line"), or None when all is well."""
        expected = self.expected_environment
        if self.status == "wrong-environment":
            return (
                "feature flags: client token reads environment "
                f"'{self.token_environment}' but this deployment expects '{expected}'; "
                f"flag changes made in '{expected}' will not reach this part"
            )
        if self.status == "unknown":
            return (
                "feature flags: client token environment cannot be read but this deployment "
                f"expects '{expected}'; replace the token"
            )
        if self.status == "missing":
            return (
                f"feature flags: client token missing but this deployment expects '{expected}'; "
                "every flag uses its declared default"
            )
        return None


def classify(token: str | None, expected: str | None) -> FlagTokenCheck:
    """Classify `token` against `expected` (data-model.md Inputs: trimmed, blank means unset,
    compared case-sensitively, as Unleash environment names are)."""
    expected = (expected or "").strip() or None
    if expected is None:
        return FlagTokenCheck("not-checked")
    token = (token or "").strip() or None
    if token is None:
        return FlagTokenCheck("missing", expected_environment=expected)
    match = _TOKEN.match(token)
    if match is None:
        return FlagTokenCheck("unknown", expected_environment=expected)
    environment = match.group(2)
    status = "ok" if environment == expected else "wrong-environment"
    return FlagTokenCheck(status, token_environment=environment, expected_environment=expected)


def check_at_start(env: Mapping[str, str]) -> str:
    """Classify this process's token, log the ERROR line when it is wrong, return the status."""
    check = classify(env.get("UNLEASH_API_TOKEN"), env.get("UNLEASH_EXPECTED_ENVIRONMENT"))
    message = check.log_message()
    if message is not None:
        extra = {"status": check.status, "expectedEnvironment": check.expected_environment}
        if check.token_environment is not None:
            extra["tokenEnvironment"] = check.token_environment
        _log.error(message, extra=extra)
    return check.status
