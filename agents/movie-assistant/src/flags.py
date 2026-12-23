"""The assistant's feature flags (feature 122; was research R16).

Code asks with a generated constant from `src/flag_registry.py`, never a flag-name literal. One
Unleash client serves the whole process: `start(env)` creates it at gateway start (and lazily on
the first check), never waits for the flag service (research T003-a), and evaluates in process.
With no answer (no `UNLEASH_URL`, the service unreachable, or a flag it does not know) every flag
takes the DECLARED DEFAULT in its record under `feature-flags/` (FR-010).

Usage (call sites unchanged since T075c):
    if get_flag_provider(os.environ).enabled(KILL_SWITCH):
        ...
"""

from __future__ import annotations

import logging
import os
import tempfile
import threading
from collections.abc import Mapping
from typing import Any, Protocol

from src.flag_registry import (
    FLAG_AGENT_DEGRADE,
    FLAG_AGENT_FRONTIER_ESCALATION,
    FLAG_AGENT_KILL_SWITCH,
    FLAGS,
    FlagDefinition,
)

KILL_SWITCH = FLAG_AGENT_KILL_SWITCH
FRONTIER_ESCALATION = FLAG_AGENT_FRONTIER_ESCALATION
DEGRADE = FLAG_AGENT_DEGRADE

# research R3: every part refreshes every 15 s, so a change lands well inside FR-004's minute.
REFRESH_INTERVAL_S = 15
SDK_LOGGER = "UnleashClient"

logger = logging.getLogger(__name__)
_BY_NAME: dict[str, FlagDefinition] = {f.name: f for f in FLAGS}


class FlagProvider(Protocol):
    def enabled(self, flag: FlagDefinition) -> bool: ...


class _SdkLogBridge(logging.Filter):
    """Route the SDK's stdlib records through the gateway's logging (constitution: Third-Party
    Log Integration): ERROR becomes WARNING, because an unreachable flag service degrades to the
    declared defaults rather than failing anything, and the client token never reaches a record."""

    def __init__(self, token: str | None) -> None:
        super().__init__()
        self._token = token

    def filter(self, record: logging.LogRecord) -> bool:
        if record.levelno >= logging.ERROR:
            record.levelno, record.levelname = logging.WARNING, "WARNING"
        if self._token:
            message = record.getMessage()
            if self._token in message:
                record.msg, record.args = message.replace(self._token, "[redacted]"), None
        return True


def _bridge_sdk_logger(token: str | None) -> None:
    sdk = logging.getLogger(SDK_LOGGER)
    for old in [f for f in sdk.filters if isinstance(f, _SdkLogBridge)]:
        sdk.removeFilter(old)
    sdk.addFilter(_SdkLogBridge(token))
    sdk.propagate = True


class UnleashAnswers:
    """The process's Unleash client, answering in process from its last fetched state."""

    def __init__(self, url: str, env: Mapping[str, str]) -> None:
        from UnleashClient import UnleashClient
        from UnleashClient.config import PollingOptions

        # The gateway runs non-root with no writable HOME (feature 034). Unleash's FileCache
        # defaults to ~/.cache/... → /home/app, which the app user can't create → PermissionError
        # crashes every request (prod agent outage 2026-07-08). Pin the cache to a writable,
        # ephemeral temp dir; operators may relocate it via UNLEASH_CACHE_DIR.
        cache_dir = (env.get("UNLEASH_CACHE_DIR") or "").strip() or os.path.join(
            tempfile.gettempdir(), "unleash-movie-assistant"
        )
        # unleashclient 7 (feature 115) takes the token as `api_key` and sends it as the
        # Authorization header itself; `custom_headers` no longer exists, and an Authorization
        # header handed to a transport raises ValueError. Unset/blank → no key.
        token = (env.get("UNLEASH_API_TOKEN") or "").strip() or None
        _bridge_sdk_logger(token)
        self._client = UnleashClient(
            url=url,
            app_name="movie-assistant",
            api_key=token,
            cache_directory=cache_dir,
            mode=PollingOptions(interval=REFRESH_INTERVAL_S),
        )

    def start(self) -> None:
        """Initialise in a daemon thread: `initialize_client()` blocks ~2.3 s on an unreachable
        server (measured, research T003-a), and no request may wait for it."""
        threading.Thread(target=self._initialise, name="unleash-init", daemon=True).start()

    def _initialise(self) -> None:
        try:
            self._client.initialize_client()
        except Exception as exc:  # noqa: BLE001 — never fatal: the declared defaults apply
            logger.warning(
                "flag service unavailable, declared defaults apply: %s", type(exc).__name__
            )

    def answer(self, name: str, user_id: str | None) -> bool | str | None:
        context: dict[str, Any] = {"userId": user_id} if user_id else {}
        definition = _BY_NAME.get(name)
        if definition is not None and definition.kind == "experiment":
            chosen = self._client.get_variant(name, context)
            if not chosen.get("enabled") or chosen.get("name") in (None, "disabled"):
                return None
            return str(chosen["name"])
        unknown: list[bool] = []

        def no_answer(_name: str, _context: object) -> bool:
            unknown.append(True)
            return False

        on = self._client.is_enabled(name, context, fallback_function=no_answer)
        return None if unknown else bool(on)

    def stop(self) -> None:
        self._client.destroy()


class FlagAnswers(Protocol):
    """What answers for a flag: True/False, a variant name, or None when it has no answer."""

    def answer(self, name: str, user_id: str | None) -> bool | str | None: ...


_provider: FlagAnswers | None = None
_override: tuple[str, bool | str] | None = None
_lock = threading.Lock()


def start(env: Mapping[str, str]) -> None:
    """Create the process's flag client once; a no-op without UNLEASH_URL or when one exists."""
    global _provider
    if _provider is not None:
        return
    url = (env.get("UNLEASH_URL") or "").strip()
    if not url:
        return
    with _lock:
        if _provider is None:
            client = UnleashAnswers(url, env)
            client.start()
            _provider = client


def shutdown() -> None:
    """Stop and drop the process's flag client (tests, and a clean gateway exit)."""
    global _provider
    with _lock:
        stop = getattr(_provider, "stop", None)
        _provider = None
    if callable(stop):
        stop()


def _current_user_id() -> str | None:
    """The run's subject (`sub`), the Unleash `userId` for gradual rollouts; never an email."""
    from src.runtime_context import get_subject_token

    token = get_subject_token()
    if not token:
        return None
    from src.agui_identity import subject_user_id

    return subject_user_id(token) or None


def current_provider() -> FlagAnswers | None:
    return _provider


def set_provider(provider: FlagAnswers | None) -> None:
    """Install the process's flag provider (at gateway start); None means declared defaults only."""
    global _provider
    _provider = provider


def _answer(flag: FlagDefinition, user_id: str | None) -> bool | str | None:
    if _override is not None and _override[0] == flag.name:
        return _override[1]
    provider = _provider
    if provider is None:
        return None
    try:
        return provider.answer(flag.name, user_id if user_id is not None else _current_user_id())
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


class _Seam:
    """The `FlagProvider` the pre-registry call sites hold: each check goes through `is_on`."""

    def enabled(self, flag: FlagDefinition) -> bool:
        return is_on(flag)


_SEAM = _Seam()


def get_flag_provider(env: Mapping[str, str]) -> FlagProvider:
    """The process's flag answers, starting the one Unleash client on first use (US1-AC7)."""
    start(env)
    return _SEAM
