"""Feature 122 (T012): the assistant's flag seam (FR-010, FR-022, FR-023).

Code asks `flags.is_on(FLAG)` / `flags.variant(FLAG)` with a generated constant. With no answer
from the flag service, the declared default applies. In a test, the `fixed_flag` fixture overrides
exactly one flag, and a second override in the same test is refused, so no test can exercise two
flags at once (FR-023).
"""

from __future__ import annotations

from collections.abc import Callable

import pytest

from src import flags
from tests.flag_registry_fixtures import FLAG_TEST_LAYOUT, FLAG_TEST_SAMPLE


class _NoAnswer:
    """A provider that never has an answer, like Unleash before its first fetch."""

    def answer(self, name: str, user_id: str | None) -> bool | str | None:
        return None


class _Answers:
    def __init__(self, values: dict[str, bool | str]) -> None:
        self._values = values

    def answer(self, name: str, user_id: str | None) -> bool | str | None:
        return self._values.get(name)


@pytest.fixture
def provider() -> Callable[[object], None]:
    previous = flags.current_provider()

    def install(p: object) -> None:
        flags.set_provider(p)  # type: ignore[arg-type]

    yield install
    flags.set_provider(previous)


def test_no_provider_means_the_declared_default() -> None:
    assert flags.is_on(FLAG_TEST_SAMPLE) is False
    assert flags.variant(FLAG_TEST_LAYOUT) == "control"


def test_a_provider_with_no_answer_means_the_declared_default(provider) -> None:
    provider(_NoAnswer())
    assert flags.is_on(FLAG_TEST_SAMPLE) is False
    assert flags.variant(FLAG_TEST_LAYOUT) == "control"


def test_a_provider_answer_wins_over_the_default(provider) -> None:
    provider(_Answers({"mcm.test.sample": True, "mcm.test.layout": "compact"}))
    assert flags.is_on(FLAG_TEST_SAMPLE) is True
    assert flags.variant(FLAG_TEST_LAYOUT) == "compact"


def test_an_unknown_variant_from_the_provider_falls_back_to_the_default(provider) -> None:
    provider(_Answers({"mcm.test.layout": "grid"}))
    assert flags.variant(FLAG_TEST_LAYOUT) == "control"


def test_flag_mcm_test_sample_on(fixed_flag) -> None:
    """[flag:mcm.test.sample=on]"""
    fixed_flag(FLAG_TEST_SAMPLE, "on")
    assert flags.is_on(FLAG_TEST_SAMPLE) is True


def test_flag_mcm_test_sample_off(fixed_flag, provider) -> None:
    """[flag:mcm.test.sample=off]"""
    provider(_Answers({"mcm.test.sample": True}))
    fixed_flag(FLAG_TEST_SAMPLE, "off")
    assert flags.is_on(FLAG_TEST_SAMPLE) is False


def test_flag_mcm_test_layout_compact(fixed_flag) -> None:
    """[flag:mcm.test.layout=compact]"""
    fixed_flag(FLAG_TEST_LAYOUT, {"variant": "compact"})
    assert flags.variant(FLAG_TEST_LAYOUT) == "compact"


def test_a_second_override_in_one_test_is_refused(fixed_flag) -> None:
    fixed_flag(FLAG_TEST_SAMPLE, "on")
    with pytest.raises(RuntimeError, match="one flag"):
        fixed_flag(FLAG_TEST_LAYOUT, {"variant": "compact"})


def test_an_override_does_not_outlive_its_test() -> None:
    # Runs after the override tests above: the fixture's teardown cleared them.
    assert flags.is_on(FLAG_TEST_SAMPLE) is False
    assert flags.variant(FLAG_TEST_LAYOUT) == "control"


def test_an_override_must_name_a_known_state(fixed_flag) -> None:
    with pytest.raises(ValueError, match="variant"):
        fixed_flag(FLAG_TEST_LAYOUT, {"variant": "grid"})


class _Broken:
    def answer(self, name: str, user_id: str | None) -> bool | str | None:
        raise ConnectionError("flag service down")


def test_a_failing_provider_never_fails_the_caller(provider) -> None:
    provider(_Broken())
    assert flags.is_on(FLAG_TEST_SAMPLE) is False
    assert flags.variant(FLAG_TEST_LAYOUT) == "control"


def test_an_override_rejects_an_unknown_state(fixed_flag) -> None:
    with pytest.raises(ValueError, match="'on', 'off'"):
        fixed_flag(FLAG_TEST_SAMPLE, "maybe")
