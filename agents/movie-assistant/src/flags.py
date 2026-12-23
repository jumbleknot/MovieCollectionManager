"""Feature-flag provider (research R16). Config-gated: UNLEASH_URL set -> Unleash, else env flags.

Every flag is DEFAULT-OFF so an unconfigured / unreachable provider matches today's behavior.

Usage (call sites wired in the next task — T075c):
    provider = get_flag_provider(os.environ)
    if provider.enabled(KILL_SWITCH):
        ...
"""

from __future__ import annotations

import os
import tempfile
from collections.abc import Mapping
from typing import Protocol

from src.flag_registry import FlagDefinition

KILL_SWITCH = "mcm.agent.kill-switch"
FRONTIER_ESCALATION = "mcm.agent.frontier-escalation"
DEGRADE = "mcm.agent.degrade"

# Only the kill-switch had a pre-existing env flag; escalation/degrade default off.
_ENV_BY_FLAG: dict[str, str] = {KILL_SWITCH: "AGENT_KILL_SWITCH"}
_TRUTHY: frozenset[str] = frozenset({"1", "true", "yes", "on", "disabled"})


class FlagProvider(Protocol):
    def enabled(self, flag: str) -> bool: ...


class EnvFlags:
    """Pure env-var flag provider — no network, no SDK dependency."""

    def __init__(self, env: Mapping[str, str]) -> None:
        self._env = env

    def enabled(self, flag: str) -> bool:
        var = _ENV_BY_FLAG.get(flag)
        if var is None:
            return False  # default-off (escalation/degrade had no env flag historically)
        return (self._env.get(var) or "").strip().lower() in _TRUTHY


class UnleashFlags:
    """Unleash-backed flag provider; falls back to EnvFlags when Unleash can't answer."""

    def __init__(self, url: str, env: Mapping[str, str]) -> None:
        from UnleashClient import UnleashClient

        # The gateway runs non-root with no writable HOME (feature 034). Unleash's FileCache
        # defaults to ~/.cache/... → /home/app, which the app user can't create → PermissionError
        # crashes every request (prod agent outage 2026-07-08). Pin the cache to a writable,
        # ephemeral temp dir; operators may relocate it via UNLEASH_CACHE_DIR.
        cache_dir = (env.get("UNLEASH_CACHE_DIR") or "").strip() or os.path.join(
            tempfile.gettempdir(), "unleash-movie-assistant"
        )
        # unleashclient 7 (feature 115) takes the token as `api_key` and sends it as the
        # Authorization header itself; `custom_headers` no longer exists, and an Authorization
        # header handed to a transport raises ValueError. Unset/blank → no key (env fallback).
        token = (env.get("UNLEASH_API_TOKEN") or "").strip() or None
        self._client = UnleashClient(
            url=url,
            app_name="movie-assistant",
            api_key=token,
            cache_directory=cache_dir,
        )
        self._client.initialize_client()
        self._fallback = EnvFlags(env)

    def enabled(self, flag: str) -> bool:
        # Unleash is authoritative; env fallback is called only when Unleash has no answer.
        return bool(
            self._client.is_enabled(
                flag, fallback_function=lambda f, _ctx: self._fallback.enabled(f)
            )
        )


# ── Feature 122: the governed flag seam ──────────────────────────────────────────────────────────
# Code asks with a generated constant (src/flag_registry.py), never a name literal. With no answer
# from the flag service the record's declared default applies (FR-010). The pre-registry API above
# stays until T051-T053 move its three flags onto records and T026 makes the Unleash client a
# process singleton.


class FlagAnswers(Protocol):
    """What answers for a flag: True/False, a variant name, or None when it has no answer."""

    def answer(self, name: str, user_id: str | None) -> bool | str | None: ...


_provider: FlagAnswers | None = None
_override: tuple[str, bool | str] | None = None


def current_provider() -> FlagAnswers | None:
    return _provider


def set_provider(provider: FlagAnswers | None) -> None:
    """Install the process's flag provider (at gateway start); None means declared defaults only."""
    global _provider
    _provider = provider


def _answer(flag: FlagDefinition, user_id: str | None) -> bool | str | None:
    if _override is not None and _override[0] == flag.name:
        return _override[1]
    if _provider is None:
        return None
    try:
        return _provider.answer(flag.name, user_id)
    except Exception:  # noqa: BLE001 — a failing flag service never fails the request (FR-010)
        return None


def is_on(flag: FlagDefinition, *, user_id: str | None = None) -> bool:
    """Whether a release flag or kill switch is on; the declared default with no answer."""
    a = _answer(flag, user_id)
    return a if isinstance(a, bool) else flag.default == "on"


def variant(flag: FlagDefinition, *, user_id: str | None = None) -> str:
    """An experiment's variant; the declared default when there is no answer or an unknown one."""
    a = _answer(flag, user_id)
    return a if isinstance(a, str) and a in flag.variants else flag.default


def _fix(flag: FlagDefinition, state: str | dict[str, str]) -> None:
    """Test seam behind the `fixed_flag` fixture: override exactly one flag (FR-023)."""
    global _override
    if _override is not None:
        raise RuntimeError(
            f"one flag override per test: {_override[0]} is already fixed, so {flag.name} "
            "cannot be (test one flag at a time, FR-023)"
        )
    if isinstance(state, dict):
        v = state.get("variant")
        if v not in flag.variants:
            known = ", ".join(flag.variants)
            raise ValueError(f"{flag.name} has no variant {v!r} (variants: {known})")
        _override = (flag.name, v)
    elif state in ("on", "off"):
        _override = (flag.name, state == "on")
    else:
        raise ValueError(f"a flag state is 'on', 'off' or {{'variant': name}}, not {state!r}")


def _clear_fix() -> None:
    global _override
    _override = None


def get_flag_provider(env: Mapping[str, str]) -> FlagProvider:
    """Return the appropriate flag provider based on the environment configuration."""
    url = (env.get("UNLEASH_URL") or "").strip()
    return UnleashFlags(url, env) if url else EnvFlags(env)
