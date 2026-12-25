"""Feature 123: the flag client token must read the environment this deployment expects.

On 2026-12-24 production ran with a development-scoped Unleash client token, so every production
flag change was silently ignored. `check_at_start` reports that once, at start, as an ERROR line
naming the token's environment (never its secret), and `/health` carries the status while staying
200 (FR-003: a flag misconfiguration never takes the assistant down).
"""

import logging

import pytest
from fastapi.testclient import TestClient
from langgraph.checkpoint.memory import MemorySaver
from langgraph.graph import END, START, MessagesState, StateGraph

from src.flag_token import check_at_start, classify
from src.gateway import build_app

SECRET = "s3cr3t"


@pytest.mark.parametrize(
    ("token", "expected", "status", "environment"),
    [
        ("default:development.s3cr3t", None, "not-checked", None),
        ("default:development.s3cr3t", "  ", "not-checked", None),
        ("default:production.s3cr3t", "production", "ok", "production"),
        ("default:production.s3cr3t", " production ", "ok", "production"),
        ("default:production.s3cr3t", "Production", "wrong-environment", "production"),
        ("default:development.s3cr3t", "production", "wrong-environment", "development"),
        ("*:*.s3cr3t", "production", "wrong-environment", "*"),
        ("user:abc123", "production", "unknown", None),
        (None, "production", "missing", None),
        ("", "production", "missing", None),
        ("   ", "production", "missing", None),
    ],
)
def test_classify(token, expected, status, environment) -> None:
    result = classify(token, expected)
    assert result.status == status
    assert result.token_environment == environment


MESSAGES = {
    "wrong-environment": (
        {"UNLEASH_API_TOKEN": "default:development.s3cr3t"},
        "feature flags: client token reads environment 'development' but this deployment expects "
        "'production'; flag changes made in 'production' will not reach this part",
    ),
    "unknown": (
        {"UNLEASH_API_TOKEN": "user:s3cr3t"},
        "feature flags: client token environment cannot be read but this deployment expects "
        "'production'; replace the token",
    ),
    "missing": (
        {},
        "feature flags: client token missing but this deployment expects 'production'; every flag "
        "uses its declared default",
    ),
}


@pytest.mark.parametrize("status", sorted(MESSAGES))
def test_check_at_start_logs_one_error_for_a_bad_token(status, caplog) -> None:
    env, message = MESSAGES[status]
    with caplog.at_level(logging.DEBUG):
        assert check_at_start({**env, "UNLEASH_EXPECTED_ENVIRONMENT": "production"}) == status
    records = [
        r for r in caplog.records if r.getMessage().startswith("feature flags: client token")
    ]
    assert len(records) == 1
    assert records[0].levelno == logging.ERROR
    assert records[0].getMessage() == message
    assert records[0].status == status
    assert records[0].expectedEnvironment == "production"
    for record in caplog.records:
        assert SECRET not in record.getMessage()
        assert SECRET not in repr(record.__dict__)


@pytest.mark.parametrize(
    "env",
    [
        {
            "UNLEASH_API_TOKEN": "default:production.s3cr3t",
            "UNLEASH_EXPECTED_ENVIRONMENT": "production",
        },
        {"UNLEASH_API_TOKEN": "default:development.s3cr3t"},
    ],
)
def test_check_at_start_is_silent_when_ok_or_not_checked(env, caplog) -> None:
    with caplog.at_level(logging.DEBUG):
        check_at_start(env)
    assert not [
        r for r in caplog.records if r.getMessage().startswith("feature flags: client token")
    ]


def _echo_graph():
    def echo(state):
        return {"messages": [("ai", "echo")]}

    g = StateGraph(MessagesState)
    g.add_node("echo", echo)
    g.add_edge(START, "echo")
    g.add_edge("echo", END)
    return g.compile(checkpointer=MemorySaver())


def test_health_carries_the_status_and_stays_200() -> None:
    response = TestClient(build_app(_echo_graph(), flag_token="wrong-environment")).get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "flagToken": "wrong-environment"}


def test_health_defaults_to_not_checked() -> None:
    response = TestClient(build_app(_echo_graph())).get("/health")
    assert response.json() == {"status": "ok", "flagToken": "not-checked"}
