"""Shared pytest fixtures for movie-assistant tests.

Unit tests (tests/unit) may mock tools. Integration tests (tests/integration) MUST run
against real movie-mcp + real mc-service (constitution §Test Type Integrity); only the
LLM provider may be cassette/replayed for determinism (T032).
"""

import pytest


# Feature 122 (T013): the one-flag test seam.
@pytest.fixture
def fixed_flag():
    """Override exactly one feature flag in this test.

    Call it as fixed_flag(FLAG, "on" | "off" | {"variant": name}); a second call in the same test
    raises (FR-023). Name the state in the test's docstring as [flag:<name>=<state>]: that marker
    is what the feature-flag gate's both-states rule counts.
    """
    from src import flags

    flags._clear_fix()
    yield flags._fix
    flags._clear_fix()
