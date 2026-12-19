"""Subject-token bridge: ContextVar → LangGraph `config["configurable"]` (gateway cut-over).

The BFF supplies the run-scoped subject token as `Authorization: Bearer` on each AG-UI request;
`runtime_context.SubjectTokenMiddleware` captures it into a request-local ContextVar. The graph's
real nodes (organizer / approval_gate) need it in `config["configurable"]` — task-safe and never
checkpointed (SC-004) — because a ContextVar set at the ASGI boundary does NOT reliably propagate
into LangGraph's per-node executor tasks deep in the graph.

`IdentityAwareAGUIAgent` overrides `prepare_stream` (which runs in the request task, where the
ContextVar IS visible) to inject the token + user_id into `config["configurable"]` BEFORE the
graph stream is built — bridging the boundary value into the explicit per-run channel. No token
(tool-free graph / no BFF token) → a no-op, so behaviour is unchanged (SC-005).
"""

from __future__ import annotations

import base64
import binascii
import json
import logging
import os
from collections.abc import AsyncGenerator, Mapping
from typing import Any

from ag_ui.core import EventType, RunErrorEvent, RunStartedEvent
from copilotkit import LangGraphAGUIAgent

from src.provider_errors import log_provider_error
from src.runtime_context import (
    FILE_HANDLE_KEY,
    SUBJECT_TOKEN_KEY,
    get_agent_config,
    get_import_file,
    get_subject_token,
    get_ui_snapshot,
)

logger = logging.getLogger(__name__)


def subject_user_id(token: str) -> str:
    """Decode the `sub` claim from a JWT for the cache/OPA key. No signature check (provenance
    only — the token is validated downstream by mc-service); empty string on any decode failure.
    """
    try:
        payload = token.split(".")[1]
        payload += "=" * (-len(payload) % 4)
        claims = json.loads(base64.urlsafe_b64decode(payload))
        return str(claims.get("sub", ""))
    except (IndexError, ValueError, binascii.Error):
        return ""


def inject_subject_identity(config: dict[str, Any], token: str | None) -> None:
    """Mutate `config["configurable"]` with the run-scoped subject token + user_id.

    No-op when there is no token (preserves the tool-free graph's behaviour). Existing
    `configurable` keys (e.g. thread_id) are preserved.
    """
    if not token:
        return
    configurable = config.setdefault("configurable", {})
    configurable[SUBJECT_TOKEN_KEY] = token
    configurable["user_id"] = subject_user_id(token)


def inject_ui_snapshot(config: dict[str, Any], snapshot: dict[str, Any] | None) -> None:
    """Mutate `config["configurable"]` with the sanitized UI snapshot (US3/R15).

    No-op when there is no snapshot (preserves behaviour when the client pushed none — the
    organizer then can't resolve "this" and clarifies). Existing keys are preserved.
    """
    if not snapshot:
        return
    config.setdefault("configurable", {})["ui_snapshot"] = snapshot


def inject_import_file(config: dict[str, Any], import_file: dict[str, Any] | None) -> None:
    """Mutate `config["configurable"]` with the import-file reference (014 US2).

    Sets `file_handle` (+ `filename` when present) from the BFF-supplied `{handle, filename}`.
    No-op when there is no reference (a non-import turn), so existing behaviour is unchanged.
    The handle is an opaque transient-store key — never file bytes, never a credential.
    """
    if not import_file:
        return
    handle = str(import_file.get("handle") or "").strip()
    if not handle:
        return
    configurable = config.setdefault("configurable", {})
    configurable[FILE_HANDLE_KEY] = handle
    filename = str(import_file.get("filename") or "").strip()
    if filename:
        configurable["filename"] = filename


def inject_agent_config(config: dict[str, Any], agent_config: dict[str, Any] | None) -> None:
    """Mutate `config["configurable"]` with the run-scoped per-user agent config (018 US2).

    Carries the user's provider / model base URL / decrypted provider+TMDB keys for this run so
    the model-build closures source their credentials per-user instead of the shared process env.
    No-op when absent (an unconfigured run never reaches here — the BFF short-circuits — so this
    preserves the no-shared-credential default; SC-002/SC-005). Existing keys are preserved.

    INVARIANT (SC-004/SC-006): this rides ONLY in `configurable` (and the request/node ContextVar)
    for the duration of the run — never written to GraphState, the checkpoint, traces, or logs.
    """
    if not agent_config:
        return
    config.setdefault("configurable", {})["agent_config"] = agent_config


def inject_observability(config: dict[str, Any], env: Mapping[str, str]) -> None:
    """Attach the LangFuse trace callback + per-turn budget metadata to the run config (T030).

    No-op when LangFuse is not configured (default dev/test/E2E → SC-005 additive). The handler
    makes each turn a LangFuse trace (model/tokens/cost + latency); the budgets ride as trace
    metadata so a breach is visible/queryable (SC-008). `user_id`/`thread_id` from the run's
    `configurable` become the LangFuse user/session for per-conversation cost roll-up.
    """
    from src.observability import build_langfuse_handler, langfuse_run_metadata, load_budgets

    handler = build_langfuse_handler(env)
    if handler is None:
        return
    configurable = config.get("configurable", {})
    metadata = langfuse_run_metadata(
        load_budgets(env),
        user_id=str(configurable.get("user_id") or "") or None,
        session_id=str(configurable.get("thread_id") or "") or None,
        tags=["movie-assistant"],
    )
    config.setdefault("metadata", {}).update(metadata)
    existing = config.get("callbacks")
    if existing is None:
        config["callbacks"] = [handler]
    elif isinstance(existing, list):
        existing.append(handler)
    else:  # a BaseCallbackManager
        try:
            existing.add_handler(handler, inherit=True)
        except Exception:  # noqa: BLE001 — never let tracing wiring break a run
            config["callbacks"] = [handler]


class SanitisedRunErrorEvent(RunErrorEvent):
    """A `RUN_ERROR` built by THIS module — provider facts and exception class only (065 FR-010).

    No extra fields, so it serialises exactly as a `RunErrorEvent`. It exists so `run()` can tell
    its own terminal events from the runtime's by type rather than by matching message text (079).
    """


# 079 FR-003 — what a RUN_ERROR this repository did not build is rewritten to. Fixed text: the
# original came from `str(exc)` or an upstream `error` event, and either can echo member content.
FOREIGN_RUN_ERROR_MESSAGE = "agent run failed: upstream error"


def _sanitised_run_error(exc: Exception) -> SanitisedRunErrorEvent:
    """Log the ONE facts-only record and build the terminal event from the same description."""
    described = log_provider_error(logger, exc, frame="stream")
    return SanitisedRunErrorEvent(
        type=EventType.RUN_ERROR,
        message=(
            f"provider call failed: status={described.status or 'unknown'} "
            f"type={described.type or 'unknown'} exc={type(exc).__name__}"
            if described.kind == "provider_http"
            else f"agent run failed: {type(exc).__name__}"
        ),
        code=described.kind,
    )


_TERMINAL = (EventType.RUN_ERROR, EventType.RUN_FINISHED)

# Spec 102 US2-AC3 — the terminal code for a resume of a thread whose checkpoint is gone (evicted by
# the bounded saver, or lost to a gateway restart). A code the client can act on, with fixed text.
CONVERSATION_EXPIRED = "conversation_expired"
CONVERSATION_EXPIRED_MESSAGE = "This conversation has expired. Start a new conversation."


def _requests_resume(input: Any) -> bool:  # noqa: A002 — the runtime's parameter name
    """True when the run input resumes an interrupt, in either form the runtime accepts.

    Mirrors `ag_ui_langgraph`'s own test (0.0.47 `_handle_stream_events`): a non-empty AG-UI
    `resume[]`, or a legacy `forwardedProps.command.resume` that is present and not None.
    """
    if getattr(input, "resume", None):
        return True
    forwarded = getattr(input, "forwarded_props", None) or {}
    command = forwarded.get("command") if isinstance(forwarded, dict) else None
    return isinstance(command, dict) and command.get("resume") is not None


class IdentityAwareAGUIAgent(LangGraphAGUIAgent):
    """AG-UI agent that bridges the per-request subject token into `config["configurable"]`.

    `clone()` (called per request by the endpoint) re-creates via `type(self)(...)`, so the
    subclass is preserved. The one `__init__` parameter of its own is the runtime's
    `emit_raw_events`, with the opposite default (079 FR-010, item #1298).
    """

    def __init__(self, *args: Any, emit_raw_events: bool = False, **kwargs: Any) -> None:
        """Build no `RAW` passthrough unless a caller explicitly asks for one (079 FR-010).

        The runtime re-emits every underlying LangGraph event as a `RAW` event plus a `raw_event`
        copy on most others. From `langchain-core` 1.9.5 that includes `on_chain_error` with the
        live exception serialised: the provider's message, body and request headers (item #1298).
        Nothing downstream reads the passthrough. A NAMED parameter, because the runtime's
        `clone()` is signature-aware: it raises on a non-default flag the subclass cannot accept,
        rather than silently reverting it. `run()`'s outbound guard enforces the same rule
        whatever this flag says.
        """
        super().__init__(*args, emit_raw_events=emit_raw_events, **kwargs)

    async def prepare_stream(self, input: Any, agent_state: Any, config: Any) -> Any:  # noqa: A002
        if _requests_resume(input) and getattr(agent_state, "created_at", None) is None:
            # Spec 102 US2-AC3: nothing to resume. Without this the runtime runs
            # `Command(resume=…)` against an empty thread, which is a silent fresh run.
            # `created_at is None` is LangGraph's "no checkpoint for this thread".
            return {
                "stream": None,
                "state": None,
                "config": None,
                "events_to_dispatch": [
                    RunStartedEvent(
                        type=EventType.RUN_STARTED, thread_id=input.thread_id, run_id=input.run_id
                    ),
                    SanitisedRunErrorEvent(
                        type=EventType.RUN_ERROR,
                        message=CONVERSATION_EXPIRED_MESSAGE,
                        code=CONVERSATION_EXPIRED,
                    ),
                ],
            }
        inject_subject_identity(config, get_subject_token())
        inject_ui_snapshot(config, get_ui_snapshot())
        inject_import_file(config, get_import_file())
        inject_agent_config(config, get_agent_config())
        inject_observability(config, os.environ)
        return await super().prepare_stream(input=input, agent_state=agent_state, config=config)

    async def run(self, input: Any) -> AsyncGenerator[Any]:  # noqa: A002
        """Turn an escaping exception into a TERMINAL `RUN_ERROR`, never an aborted socket (065).

        `ag_ui_langgraph`'s `_handle_stream_events` re-raises a hard exception "for the existing
        run-level error handling". There is no run-level error handling: `endpoint.py` hands the
        generator to a `StreamingResponse` whose 200 and headers are already flushed, so the
        exception has nowhere to go and the connection is aborted MID-CHUNK with no terminal
        event. Measured 2026-09-03 against the real app: 4 SSE lines, then
        `RemoteProtocolError: peer closed connection without sending complete message body`. A
        client waiting on a terminal event — not on the socket — then waits for its full timeout.
        That is item #325's hang, and it is why an out-of-credit account cost 150 s per test while
        every observable pointed at the UI.

        THIS IS THE RIGHT SEAM, for three reasons:

        * It is the ONE place every node's failure must pass through. Wrapping the domain nodes
          individually would need a `try` on each node and on every node added later — and the one
          that gets forgotten is the one that hangs.
        * It is repository code, not a library patch (FR-007). `endpoint.py` clones the agent per
          request via `type(self)(...)`, so the override survives the clone exactly as
          `prepare_stream` already does.
        * `except Exception` — deliberately NOT `BaseException`. `CancelledError` and
          `GeneratorExit` inherit from `BaseException`, and yielding into a cancelled generator
          raises `RuntimeError: async generator ignored GeneratorExit`. A disconnecting client
          must unwind silently (FR-008). This is the same rule the library applies at its own
          `except Exception` boundary.

        The message carries the provider FACTS and the exception class only — never `str(exc)`.
        This one crosses the network to a client, and a provider echoes request content in some
        error messages (FR-010).

        SINCE ag-ui-langgraph 0.0.46 (079, item #641) the runtime's own `run()` catches the
        exception first and yields `RUN_ERROR(message=str(exc))` — the very leak FR-010 forbids —
        so the conversion that keeps the provider facts now happens one level in, in
        `_handle_stream_events` below. What stays here:

        * the OUTBOUND GUARD (079 FR-003): any `RUN_ERROR` this module did not build — the
          runtime's `str(exc)` one, or one built from an upstream `error` event — leaves with a
          fixed message and no raw event. It cannot recover the facts, but it cannot leak either,
          so a runtime that stops calling `_handle_stream_events` degrades to "less specific", not
          to "leaks again";
        * the PASSTHROUGH GUARD (079 FR-009, item #1298): no `RAW` event leaves, and no event keeps
          its `raw_event`. `langchain-core` 1.9.5 started streaming `on_chain_error` with the live
          exception, which the runtime serialised to the client, request headers included. A new
          upstream event type cannot reopen that, whatever `emit_raw_events` says;
        * this `except`, for an exception raised outside the stream on a runtime that still lets
          it escape (0.0.45).
        """
        terminal = False
        try:
            # `LangGraphAGUIAgent.run` carries no annotations, which mypy --strict reports as an
            # untyped call. The same reason `add_langgraph_fastapi_endpoint` is imported under
            # `type: ignore[import-untyped]` in gateway.py — the library ships no type information.
            async for event in super().run(input):  # type: ignore[no-untyped-call]
                if getattr(event, "type", None) == EventType.RAW:
                    continue  # 079 FR-009 — the underlying runtime event never leaves (#1298)
                if getattr(event, "type", None) == EventType.RUN_ERROR and not isinstance(
                    event, SanitisedRunErrorEvent
                ):
                    event = event.model_copy(
                        update={"message": FOREIGN_RUN_ERROR_MESSAGE, "raw_event": None}
                    )
                elif getattr(event, "raw_event", None) is not None:
                    event = event.model_copy(update={"raw_event": None})
                terminal = terminal or getattr(event, "type", None) in _TERMINAL
                yield event
        except Exception as exc:  # noqa: BLE001 — the terminal event is the whole point
            if terminal:  # 079 FR-005 — clients reject every event after a terminal
                raise
            yield _sanitised_run_error(exc)

    async def _handle_stream_events(self, input: Any) -> AsyncGenerator[Any]:  # noqa: A002
        """Convert a stream failure HERE, inside the runtime's own handler (079, item #641).

        ag-ui-langgraph 0.0.46 wrapped this generator, in `LangGraphAgent.run()`, with an
        `except Exception` that yields `RUN_ERROR(message=str(exc))` and calls
        `logger.exception` — which writes the provider's echo of member text to the log through
        the traceback. Catching one level in means that handler never sees the exception: the
        client gets the facts-only event, and the log gets only `log_provider_error`'s record.

        The runtime's rules are kept: nothing is yielded after a terminal event (re-raise, as the
        runtime does), a run that never started gets its `RUN_STARTED` first (the protocol
        requires one before a terminal), and `CancelledError`/`GeneratorExit` pass through
        (`except Exception`, 065 FR-008).

        This overrides a PRIVATE method. If a future runtime stops calling it, `run()`'s outbound
        guard still stops the leak, and the integration test's facts assertion goes red.
        """
        started = False
        terminal = False
        try:
            async for event in super()._handle_stream_events(input):
                kind = getattr(event, "type", None)
                started = started or kind == EventType.RUN_STARTED
                terminal = terminal or kind in _TERMINAL
                yield event
        except Exception as exc:  # noqa: BLE001 — the terminal event is the whole point
            if terminal:
                raise
            if not started:
                yield RunStartedEvent(
                    type=EventType.RUN_STARTED, thread_id=input.thread_id, run_id=input.run_id
                )
            yield _sanitised_run_error(exc)
