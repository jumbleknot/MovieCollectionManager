"""Assistant kill switch (T061, FR-019 / SC-009).

The assistant feature MUST be independently disableable without affecting any existing app
functionality. `assistant_disabled(env)` is the single predicate the graph entry checks per
run: when the switch is on, the supervisor short-circuits to a graceful "unavailable" reply
with ZERO side effects (no classify, no tool call, no write) — and because the assistant is an
additive overlay (the dock; SC-005), disabling it leaves every existing app flow untouched.

The switch is the governed flag `KILL_SWITCH` (feature 122): Unleash when UNLEASH_URL is
set, through the process's one client; with no answer, its declared default (off).
"""

from __future__ import annotations

from collections.abc import Mapping

from src.flags import KILL_SWITCH, get_flag_provider


def assistant_disabled(env: Mapping[str, str]) -> bool:
    """Kill switch engaged? Unleash's answer, else the flag's declared default (off)."""
    return get_flag_provider(env).enabled(KILL_SWITCH)
