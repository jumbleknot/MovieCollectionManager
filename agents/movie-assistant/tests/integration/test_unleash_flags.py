"""Unleash flags integration: the process-wide client (feature 122 T019, was T075d).

Proves the gateway's flag client is ONE client per process (US1-AC7), that starting it against an
unreachable server never waits (US1-AC5), and that a REAL toggle on the Unleash v8 server reaches
`assistant_disabled` within 60 s at the production refresh interval (US1-AC4, FR-004):

  1. Asserts the kill-switch starts disabled.
  2. Enables the `development` environment via the Unleash admin API.
  3. Polls until `assistant_disabled` flips to True (bounded, no fixed sleep).
  4. Disables the environment again, and polls until it flips back to False.
  5. Teardown (finally): ensures the flag is left OFF even on assertion failure.

Admin API shape (v8 verified):
  POST /api/admin/projects/default/features/<flag>/environments/development/on
  POST /api/admin/projects/default/features/<flag>/environments/development/off
  Header: Authorization: <admin-token>

Enabling the development environment the first time auto-creates a flexibleRollout/100 strategy
— no separate strategy POST is required on v8.

Requires: Unleash v8 at http://localhost:4242 (the --profile observability stack).
Skip cleanly otherwise — never fails on a credential-less checkout.

The unreachable-server test needs no server and always runs.

Run:
  docker compose --profile observability up -d
  pnpm nx test:integration movie-assistant -- -k unleash
"""

from __future__ import annotations

import os
import threading
import time
from collections.abc import Callable, Iterator

import httpx
import pytest

# ── constants ────────────────────────────────────────────────────────────────

_UNLEASH_URL = "http://localhost:4242"
_UNLEASH_API_URL = f"{_UNLEASH_URL}/api"
# Generated per-machine tokens (021/022) from stacks/observability.env — no hardcoded secrets.
_CLIENT_TOKEN = os.environ.get("UNLEASH_CLIENT_TOKEN", "")
_ADMIN_TOKEN = os.environ.get("UNLEASH_ADMIN_TOKEN", "")
_ADMIN_HEADERS = {"Authorization": _ADMIN_TOKEN}

_KILL_SWITCH = "mcm.agent.kill-switch"
_PROJECT = "default"
_ENV = "development"

_POLL_TIMEOUT_S = 60  # FR-004: a change reaches every part within one minute
_POLL_SLEEP_S = 1


# ── skip guard (module-level) ─────────────────────────────────────────────────


def _unleash_reachable() -> bool:
    try:
        return httpx.get(f"{_UNLEASH_URL}/health", timeout=5).status_code == 200
    except Exception:  # noqa: BLE001
        return False


_requires_unleash = pytest.mark.skipif(
    not _unleash_reachable() or not (_CLIENT_TOKEN and _ADMIN_TOKEN),
    reason=(
        "needs Unleash v8 at http://localhost:4242 (--profile observability) and "
        "UNLEASH_ADMIN_TOKEN + UNLEASH_CLIENT_TOKEN exported "
        "(source infrastructure-as-code/docker/stacks/observability.env)"
    ),
)


# ── helper: toggle flag environment on / off via admin API ────────────────────


def _toggle_flag(flag: str, on: bool) -> None:
    """Enable or disable *flag* in the development environment via the admin API."""
    action = "on" if on else "off"
    url = (
        f"{_UNLEASH_URL}/api/admin/projects/{_PROJECT}/features/{flag}/environments/{_ENV}/{action}"
    )
    resp = httpx.post(url, headers=_ADMIN_HEADERS, timeout=10)
    # Unleash returns 200 (idempotent toggle) or 204; anything else is unexpected.
    assert resp.status_code in (200, 204), (
        f"Unleash admin toggle {action} failed: {resp.status_code} {resp.text[:300]}"
    )


def _ensure_flag(flag: str) -> None:
    """Create *flag* (type kill-switch, every environment off) when the server lacks it.

    A freshly created local Unleash has no flags (flags are configured in the UI, not in code), so
    without this the first toggle answers 404 `There's no feature named …` (measured 2026-12-12,
    feature 115). A new feature starts disabled in every environment.
    """
    base = f"{_UNLEASH_URL}/api/admin/projects/{_PROJECT}/features"
    resp = httpx.get(f"{base}/{flag}", headers=_ADMIN_HEADERS, timeout=10)
    if resp.status_code == 200:
        return
    assert resp.status_code == 404, f"Unleash flag lookup failed: {resp.status_code}"
    created = httpx.post(
        base, headers=_ADMIN_HEADERS, json={"name": flag, "type": "kill-switch"}, timeout=10
    )
    assert created.status_code in (200, 201), (
        f"Unleash flag create failed: {created.status_code} {created.text[:300]}"
    )


# ── helper: bounded poll ──────────────────────────────────────────────────────


def _poll_until(
    predicate: Callable[[], bool],
    expected: bool,
    *,
    timeout_s: float = _POLL_TIMEOUT_S,
    sleep_s: float = _POLL_SLEEP_S,
    label: str = "",
) -> None:
    """Poll predicate() until it returns *expected*, or fail after *timeout_s* seconds."""
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        if predicate() == expected:
            return
        time.sleep(sleep_s)
    raise AssertionError(
        f"Timed out after {timeout_s}s waiting for {label or 'predicate'} == {expected}"
    )


# ── fixtures ──────────────────────────────────────────────────────────────────


@pytest.fixture
def client_count(monkeypatch: pytest.MonkeyPatch) -> Iterator[list[object]]:
    """Every UnleashClient built while the test runs, with the process client reset around it."""
    import UnleashClient as sdk

    from src import flags

    flags.shutdown()
    built: list[object] = []
    real = sdk.UnleashClient

    class Counting(real):  # type: ignore[misc, valid-type]
        def __init__(self, *args: object, **kwargs: object) -> None:
            built.append(self)
            super().__init__(*args, **kwargs)

    monkeypatch.setattr(sdk, "UnleashClient", Counting)
    try:
        yield built
    finally:
        flags.shutdown()


# ── tests ─────────────────────────────────────────────────────────────────────


@_requires_unleash
def test_singleton_one_client_per_process(client_count: list[object]) -> None:
    """Repeated flag checks reuse one client and start no further threads (US1-AC7)."""
    from src.circuit_breaker import _degrade_via_flag
    from src.kill_switch import assistant_disabled
    from src.models import frontier_escalation_enabled

    env = {"UNLEASH_URL": _UNLEASH_API_URL, "UNLEASH_API_TOKEN": _CLIENT_TOKEN}
    assistant_disabled(env)
    threads = threading.active_count()
    for _ in range(5):
        assistant_disabled(env)
        frontier_escalation_enabled(env)
        _degrade_via_flag(env)
    assert len(client_count) == 1, f"expected 1 UnleashClient instance, got {len(client_count)}"
    assert threading.active_count() == threads, "a repeated flag check started a new thread"


def test_singleton_unreachable_server_never_waits(client_count: list[object]) -> None:
    """Against a refused port the first check answers the declared default at once (US1-AC5)."""
    from src.kill_switch import assistant_disabled

    env = {"UNLEASH_URL": "http://127.0.0.1:9/api", "UNLEASH_API_TOKEN": "unused"}
    started = time.monotonic()
    disabled = assistant_disabled(env)
    elapsed = time.monotonic() - started
    assert disabled is False, "with no answer the kill switch takes its declared default (off)"
    assert elapsed < 0.5, f"the first flag check waited {elapsed:.2f}s for an unreachable server"
    assert len(client_count) == 1, f"expected 1 UnleashClient instance, got {len(client_count)}"


@_requires_unleash
def test_singleton_reflects_real_toggle_within_60s(client_count: list[object]) -> None:
    """A toggle in Unleash reaches assistant_disabled() within 60 s (US1-AC4, FR-004)."""
    from src.kill_switch import assistant_disabled

    env = {"UNLEASH_URL": _UNLEASH_API_URL, "UNLEASH_API_TOKEN": _CLIENT_TOKEN}
    _ensure_flag(_KILL_SWITCH)
    try:
        _toggle_flag(_KILL_SWITCH, on=False)
        _poll_until(lambda: assistant_disabled(env), False, label="kill-switch starts disabled")

        _toggle_flag(_KILL_SWITCH, on=True)
        _poll_until(lambda: assistant_disabled(env), True, label="kill-switch flips to enabled")

        _toggle_flag(_KILL_SWITCH, on=False)
        _poll_until(lambda: assistant_disabled(env), False, label="kill-switch flips back")
        assert len(client_count) == 1, f"expected 1 UnleashClient instance, got {len(client_count)}"
    finally:
        try:
            _toggle_flag(_KILL_SWITCH, on=False)
        except Exception:  # noqa: BLE001
            pass  # best-effort; the server outlives this test
