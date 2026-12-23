"""The assistant's three governed flags and the process Unleash client (feature 122; was T075b/c).

Each flag (records in feature-flags/) is tested on and off through the `fixed_flag` seam, one flag
per test: the `[flag:<name>=<state>]` docstring markers are what the feature-flag gate's
both-states rule counts (FR-022, FR-023). With no flag service every flag takes its declared
default (FR-010); the retired AGENT_KILL_SWITCH env var no longer engages anything (R11).

Network-free: the UnleashClient is either a mock or the real class with its network call patched.
"""

from __future__ import annotations

import logging
from unittest.mock import MagicMock, patch

from src import flags
from src.circuit_breaker import _degrade_via_flag
from src.flags import DEGRADE, FRONTIER_ESCALATION, KILL_SWITCH, UnleashAnswers, get_flag_provider
from src.kill_switch import assistant_disabled
from src.models import frontier_escalation_enabled

_URL = "http://unleash.example/api"


# ── declared defaults (FR-010, R11) ───────────────────────────────────────────────────────────


def test_every_agent_flag_declares_default_off() -> None:
    assert [f.default for f in (KILL_SWITCH, DEGRADE, FRONTIER_ESCALATION)] == ["off"] * 3
    assert {f.kind for f in (KILL_SWITCH, DEGRADE, FRONTIER_ESCALATION)} == {"kill-switch"}


def test_agent_kill_switch_env_var_yields_the_declared_default() -> None:
    # The pre-registry env path is gone: with no Unleash the record's default answers.
    engaged = assistant_disabled({"AGENT_KILL_SWITCH": "1"})
    assert engaged is False, (
        "kill switch engaged by AGENT_KILL_SWITCH; expected declared default off"
    )


def test_no_unleash_url_starts_no_client() -> None:
    with patch("UnleashClient.UnleashClient") as mock_client:
        assert get_flag_provider({}).enabled(KILL_SWITCH) is False
    mock_client.assert_not_called()
    assert flags.current_provider() is None


# ── one flag per test, on and off (FR-022, FR-023) ────────────────────────────────────────────


def test_kill_switch_on(fixed_flag) -> None:
    """[flag:mcm.agent.kill-switch=on]"""
    fixed_flag(KILL_SWITCH, "on")
    assert assistant_disabled({}) is True


def test_kill_switch_off(fixed_flag) -> None:
    """[flag:mcm.agent.kill-switch=off]"""
    fixed_flag(KILL_SWITCH, "off")
    assert assistant_disabled({}) is False


def test_frontier_escalation_on(fixed_flag) -> None:
    """[flag:mcm.agent.frontier-escalation=on]"""
    fixed_flag(FRONTIER_ESCALATION, "on")
    assert frontier_escalation_enabled({}) is True


def test_frontier_escalation_off(fixed_flag) -> None:
    """[flag:mcm.agent.frontier-escalation=off]"""
    fixed_flag(FRONTIER_ESCALATION, "off")
    assert frontier_escalation_enabled({}) is False


def test_degrade_on(fixed_flag) -> None:
    """[flag:mcm.agent.degrade=on]"""
    fixed_flag(DEGRADE, "on")
    assert _degrade_via_flag({}) is True


def test_degrade_off(fixed_flag) -> None:
    """[flag:mcm.agent.degrade=off]"""
    fixed_flag(DEGRADE, "off")
    assert _degrade_via_flag({}) is False


def test_a_fixed_flag_leaves_the_others_at_their_default(fixed_flag) -> None:
    """[flag:mcm.agent.kill-switch=on]"""
    fixed_flag(KILL_SWITCH, "on")
    assert frontier_escalation_enabled({}) is False
    assert _degrade_via_flag({}) is False


# ── the Unleash client: construction (regressions kept from features 034 and 115) ─────────────


def test_unleash_client_pins_writable_cache_directory() -> None:
    # Regression (prod agent down 2026-07-08): the gateway runs non-root with no writable
    # HOME (feature 034), so Unleash's FileCache default (~/.cache → /home/app) crashes with
    # PermissionError on every request. The client MUST get an explicit, writable cache_directory.
    import os
    import tempfile

    with patch("UnleashClient.UnleashClient") as mock_client:
        UnleashAnswers(_URL, {})

    _, kwargs = mock_client.call_args
    cache_dir = kwargs.get("cache_directory")
    assert cache_dir, "UnleashClient must be constructed with an explicit cache_directory"
    assert cache_dir.startswith(tempfile.gettempdir())
    assert os.path.dirname(cache_dir), "cache_directory must be an absolute path"


def test_unleash_client_cache_directory_env_override() -> None:
    with patch("UnleashClient.UnleashClient") as mock_client:
        UnleashAnswers(_URL, {"UNLEASH_CACHE_DIR": "/var/cache/unleash"})

    _, kwargs = mock_client.call_args
    assert kwargs.get("cache_directory") == "/var/cache/unleash"


def test_unleash_client_passes_token_as_api_key() -> None:
    # unleashclient 7 (feature 115, item #1244) removed `custom_headers`; the token goes in
    # `api_key`, which the SDK sends as the Authorization header itself.
    with patch("UnleashClient.UnleashClient") as mock_client:
        UnleashAnswers(_URL, {"UNLEASH_API_TOKEN": "client-token"})

    _, kwargs = mock_client.call_args
    assert kwargs.get("api_key") == "client-token"
    assert "custom_headers" not in kwargs


def test_unleash_client_builds_real_v7_client_with_15s_refresh() -> None:
    # The REAL SDK class, not a mock (feature 115 FR-003): a class mock accepts any keyword.
    # Construction makes no network call; only start() does, and it is not called here.
    with_token = UnleashAnswers(_URL, {"UNLEASH_API_TOKEN": "tok"})
    no_token = UnleashAnswers(_URL, {})
    blank_token = UnleashAnswers(_URL, {"UNLEASH_API_TOKEN": "  "})

    assert with_token._client._config.api_key == "tok"  # noqa: SLF001
    assert no_token._client._config.api_key is None  # noqa: SLF001
    assert blank_token._client._config.api_key is None  # noqa: SLF001
    assert with_token._client._config.mode.interval == flags.REFRESH_INTERVAL_S  # noqa: SLF001


def test_start_is_one_client_and_never_initialises_on_the_caller() -> None:
    with patch("UnleashClient.UnleashClient") as mock_client:
        try:
            for _ in range(3):
                get_flag_provider({"UNLEASH_URL": _URL})
            assert mock_client.call_count == 1
        finally:
            flags.shutdown()
    mock_client.return_value.destroy.assert_called_once()


# ── the Unleash client: answers ───────────────────────────────────────────────────────────────


def _answers(client: MagicMock) -> UnleashAnswers:
    answers = UnleashAnswers.__new__(UnleashAnswers)
    answers._client = client  # noqa: SLF001
    return answers


def test_an_unleash_answer_is_returned_with_the_user_id_context() -> None:
    client = MagicMock()
    client.is_enabled.return_value = True
    assert _answers(client).answer(KILL_SWITCH.name, "user-1") is True
    args = client.is_enabled.call_args.args
    assert args[:2] == (KILL_SWITCH.name, {"userId": "user-1"})


def test_a_flag_unleash_does_not_know_is_no_answer() -> None:
    client = MagicMock()

    def unknown(name, context, fallback_function):
        return fallback_function(name, context)

    client.is_enabled.side_effect = unknown
    assert _answers(client).answer(KILL_SWITCH.name, None) is None


def test_a_failing_client_falls_back_to_the_declared_default() -> None:
    client = MagicMock()
    client.is_enabled.side_effect = RuntimeError("boom")
    flags.set_provider(_answers(client))
    try:
        assert assistant_disabled({}) is False
    finally:
        flags.set_provider(None)


def test_the_user_id_comes_from_the_subject_token() -> None:
    import base64
    import json

    from src.runtime_context import _subject_token

    seen: list[str | None] = []

    class Recording:
        def answer(self, name: str, user_id: str | None) -> bool | str | None:
            seen.append(user_id)
            return None

    claims = base64.urlsafe_b64encode(json.dumps({"sub": "kc-123"}).encode()).decode().rstrip("=")
    flags.set_provider(Recording())
    reset = _subject_token.set(f"h.{claims}.s")
    try:
        flags.is_on(KILL_SWITCH)
    finally:
        _subject_token.reset(reset)
        flags.set_provider(None)
    assert seen == ["kc-123"]


# ── SDK log bridge (constitution: Third-Party Log Integration) ────────────────────────────────


def test_sdk_errors_are_warnings_and_never_carry_the_token(caplog) -> None:
    with patch("UnleashClient.UnleashClient"):
        UnleashAnswers(_URL, {"UNLEASH_API_TOKEN": "secret-token"})
    with caplog.at_level(logging.DEBUG, logger=flags.SDK_LOGGER):
        logging.getLogger(flags.SDK_LOGGER).error("fetch failed with %s", "secret-token")
    record = caplog.records[-1]
    assert record.levelno == logging.WARNING
    assert "secret-token" not in record.getMessage()
