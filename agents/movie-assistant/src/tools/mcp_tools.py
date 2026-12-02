"""MCP tools: shared MCP client + per-agent allowlists + tool-call governance.

Implements: T018 (per-agent allowlists), T024 (gateway-side RFC 8693 re-exchange to
aud=mc-service + OPA authz, composed here), Slice F2 (the MCP→agent tool-call choke point).
Curator -> read-only; organizer -> read + write; supervisor -> none.

`invoke_tool` is the single path every agent tool call goes through; it composes the
governance + identity seams in order:

    is_tool_allowed -> AgentToolRateLimiter.check -> (movie-mcp) acquire downscoped token
    -> call_tool over streamable-HTTP -> guard_tool_output -> typed ToolOutcome.

Identity (research R3 / SC-004): the downscoped `aud=mc-service` token is acquired PER CALL
(the ≤60s cache lives in the injected `acquire_token`), forwarded out-of-band as the MCP
request's `Authorization: Bearer` via a dynamic `httpx.Auth` reading a ContextVar set
synchronously just before the call — NEVER an LLM-visible tool argument, never logged.
web-api-mcp carries no user token (outbound-only). The allowlist + composition are PURE/
injectable (unit-tested); the real streamable-HTTP transport (`call_mcp_tool`) is exercised
live in the curator/organizer integration tests.
"""

from __future__ import annotations

import asyncio
import logging
import re
from collections.abc import Awaitable, Callable, Generator, Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from typing import Any

import httpx
import httpx2

from src.audit_sink import emit_audit
from src.guardrails.output_validators import guard_tool_output
from src.tools.agent_rate_limit import AgentRateLimitExceeded, AgentToolRateLimiter
from src.tools.identity import MC_SERVICE_AUDIENCE
from src.tools.token_exchange import TokenExchangeError

logger = logging.getLogger(__name__)

# Audit emission is deliberately OFF the hot path — a 3 s sink timeout must never delay a tool
# result — but "off the hot path" is not the same as "fire and forget". A bare
# `asyncio.ensure_future` keeps no reference, so the task is only ever run if something else
# yields; a burst of writes whose transport never awaits can finish with every audit task still
# unscheduled, and the events are simply lost. Measured 2026-08-05 (RQ-5/T006): a 2,000-write
# apply produced ZERO audit events that way.
#
# §Immutable Audit Logging of Agent Actions is NON-NEGOTIABLE, so the tasks are tracked and the
# caller drains them once the burst is over — latency stays out of the write path, delivery is
# still guaranteed.
_PENDING_AUDITS: set[asyncio.Task[None]] = set()


def _spawn_audit(coro: Any) -> None:
    """Schedule an audit emission and KEEP A REFERENCE until it completes."""
    task = asyncio.ensure_future(coro)
    _PENDING_AUDITS.add(task)
    task.add_done_callback(_PENDING_AUDITS.discard)


async def drain_audit_tasks() -> None:
    """Await the audits scheduled BEFORE this call. Call once a burst of writes has finished.

    Safe to call when there is nothing pending. Exceptions are already swallowed inside
    `emit_audit`, so this cannot fail the caller.

    ⚠️ SNAPSHOT, NOT `while _PENDING_AUDITS`. That loop caused a 100% CPU livelock that wedged the
    whole gateway (item #179), captured 2026-08-12:

        Thread 1 (active+gil): "MainThread"
            _done_callback (asyncio/tasks.py:866)
            gather (asyncio/tasks.py:916)
            drain_audit_tasks (src/tools/mcp_tools.py:70)
            approval_gate (src/runtime_nodes.py:1165)

    `_PENDING_AUDITS` is module-level and shared by every concurrent turn, so "is the set empty" is
    a condition the caller does not control. While other turns keep spawning audits — the steady
    state under multi-worker load — it never became true. Each pass re-gathered the outstanding
    tasks and returned almost immediately, so the loop held the GIL and starved the event loop that
    this single-process gateway runs everything on: /health stopped answering while Docker still
    reported `status=running`, memory flat, one core pinned. Measured: with 500 audits outstanding,
    a producer adding just ONE per tick was enough to trap it indefinitely.

    Draining a snapshot keeps the guarantee that mattered — an audit scheduled before this call is
    awaited, so §Immutable Audit Logging of Agent Actions still holds — and gives up only the
    property that caused the wedge: waiting for OTHER turns' audits, which was never this caller's
    business. Anything spawned during the drain belongs to the next drain, and the references in
    `_PENDING_AUDITS` keep it alive until then.
    """
    pending = tuple(_PENDING_AUDITS)
    if pending:
        await asyncio.gather(*pending, return_exceptions=True)


# Tool categories — names match contracts/movie-mcp-tools.md + web-api-mcp-tools.md.
_READ_TOOLS = frozenset(
    {
        "get_collection",
        "list_movies",
        "count_movies",
        "list_collections",
        "search_title",
        "get_movie_details",
    }
)
_WRITE_TOOLS = frozenset({"add_movie", "update_movie", "delete_movie", "create_collection"})

# 047 US4 (RQ-4): reads the option values mc-service accepts for a movie, so the assistant can
# offer exactly those instead of holding a copy of domain data.
#
# Deliberately NOT folded into `_READ_TOOLS`. That set is not a classification used anywhere
# else in this module — it is literally the grant handed to curator, navigator, query and
# search, so widening it would give the tool to four agents that have no use for it. Only the
# organizer builds the ownership multi-selects, so only the organizer gets this
# (contracts/movie-metadata.md §3 reads "add to _READ_TOOLS and to the organizer"; those two
# instructions conflict here, and least privilege is the one that survives).
_METADATA_TOOLS = frozenset({"get_movie_metadata"})

# 112 (research R1): searches every collection the member can reach in ONE call, fanning out
# inside movie-mcp (at most 10 concurrent reads) so a search costs one limiter slot, not N+1.
#
# Deliberately NOT folded into `_READ_TOOLS`, for the same reason as `_METADATA_TOOLS`: that set
# is the grant handed to curator, navigator and query as well, and none of them needs a read that
# spans every collection. Only the search workflow gets it (least privilege;
# contracts/movie-mcp-search-collections.md "Authorization").
_CROSS_COLLECTION_SEARCH_TOOLS = frozenset({"search_collections"})

# 014 spreadsheet-mcp tools — file processing only (parse/build), called in PURE CODE from the
# import/export nodes (handle arg, never LLM-chosen). No backend/domain access.
_SPREADSHEET_TOOLS = frozenset(
    {"parse_spreadsheet", "build_workbook", "stash_parsed", "fetch_parsed"}
)

# Per-agent allowlists (least privilege, deny-by-default). Enforced by configuration.
_AGENT_ALLOWLISTS: dict[str, frozenset[str]] = {
    "supervisor": frozenset(),  # routes only — no domain tools
    "curator": _READ_TOOLS,  # discovery/enrichment — read-only
    # reorganization — reads + (HITL-gated) writes, plus the published movie option values it
    # needs to build the 047 US4 ownership multi-selects. Sole holder of _METADATA_TOOLS.
    "organizer": _READ_TOOLS | _WRITE_TOOLS | _METADATA_TOOLS,
    "navigator": _READ_TOOLS,  # in-app navigation (US3/T059) — read-only target resolution
    "query": _READ_TOOLS,  # collection Q&A (US4/T071) — read-only count/list/find
    # unified search workflow (US7/T066) — owned reads + web search_title, plus the 112
    # cross-collection read. Sole holder of _CROSS_COLLECTION_SEARCH_TOOLS.
    "search": _READ_TOOLS | _CROSS_COLLECTION_SEARCH_TOOLS,
    # 014 US2 import: read collections/movies (tab→collection match + dedup) + parse + HITL-gated
    # create/update writes (compose-then-replace, no blanking). No delete.
    "import_collection": frozenset({"list_collections", "list_movies"})
    | frozenset({"add_movie", "update_movie", "create_collection"})
    # parse the upload; stash/fetch the parsed dataset by handle across clarification turns so the
    # checkpoint carries only a small handle, not the whole parsed sheet (040 US2 T024).
    | frozenset({"parse_spreadsheet", "stash_parsed", "fetch_parsed"}),
    # 014 US3 export: read collections/movies (all pages) + build the workbook. Read-only on
    # domain data; build_workbook only writes the transient download store.
    "export_collection": frozenset({"list_collections", "list_movies"})
    | frozenset({"build_workbook"}),
}


def is_tool_allowed(agent: str, tool: str) -> bool:
    """Whether `agent` may call the MCP `tool`. Deny-by-default for unknown agent/tool."""
    return tool in _AGENT_ALLOWLISTS.get(agent, frozenset())


# ── Server config + result/outcome types ─────────────────────────────────────


@dataclass(frozen=True)
class McpServerConfig:
    """An MCP server the gateway connects to. `needs_token` marks user-identity servers."""

    name: str
    url: str
    needs_token: bool
    audience: str = MC_SERVICE_AUDIENCE


@dataclass
class McpCallResult:
    """Transport-level result of one MCP tool call (mapped from the SDK CallToolResult)."""

    is_error: bool
    data: Any
    text: str


@dataclass
class ToolOutcome:
    """The governed outcome surfaced to the planner (FR-018): success data or a safe error.

    `status` is the upstream mc-service HTTP status when the tool error carried one (T024a) —
    surfaced via movie-mcp's `mc-service-status:<code>` sentinel so the approval gate can
    classify a duplicate (409) as skipped_duplicate rather than a generic failure.
    """

    ok: bool
    data: Any | None = None
    error: str | None = None
    injection: list[str] = field(default_factory=list)
    status: int | None = None


# Deliberately NOT "Sorry — I couldn't complete that just now." — 047 T001 established that that
# exact sentence means "the supervisor's model call failed", and reusing it for a failed READ
# would put an operator back to guessing which component to look at.
_READ_FAILED = "Sorry — I couldn't read that just now. Please try again."


class ToolReadError(Exception):
    """A read of the member's own data that did not complete (FR-039).

    Raised in place of collapsing a failed read into a value that is indistinguishable from a
    truthful answer — an empty list, a zero count, or a half-fetched page of a paginated read.
    Every such collapse is a claim about the member's library that the system is not entitled to
    make: "you have no collections", "you have 0 movies", "that film isn't in there".

    Carries the member-facing reason `invoke_tool` already produced ("The assistant is busy —
    please try again shortly.", "You're not authorized to perform that action.") so the node that
    composes the reply can say WHY. Every `ToolOutcome.error` is member-safe by construction —
    see the allowlist branch of `invoke_tool`, which logs its detail rather than returning it.
    """

    def __init__(self, user_message: str | None = None) -> None:
        self.user_message = (user_message or "").strip() or _READ_FAILED
        super().__init__(self.user_message)


def read_or_raise(outcome: ToolOutcome, expected: type) -> Any:
    """Return a successful read's payload, or raise `ToolReadError` (FR-039).

    The single conversion point for every own-data read closure in `runtime_nodes.py`, so the
    "a failed read is never an empty one" rule is written once rather than re-derived 13 times.
    A payload of the wrong shape counts as a FAILED read, not an empty one — `ok` with an
    unusable body means the read did not deliver what was asked for.
    """
    if not outcome.ok or not isinstance(outcome.data, expected):
        raise ToolReadError(outcome.error)
    return outcome.data


# movie-mcp re-raises mc-service 4xx/5xx as a tool error prefixed with this sentinel (T024a).
_STATUS_SENTINEL = re.compile(r"mc-service-status:(\d{3})")


def _upstream_status(text: str | None) -> int | None:
    """Extract the upstream mc-service HTTP status from a tool-error text, if present."""
    match = _STATUS_SENTINEL.search(text or "")
    return int(match.group(1)) if match else None


# Client-validation statuses whose mc-service `detail` (appended after the sentinel by movie-mcp)
# is a fixed, non-sensitive reason worth surfacing in the import report (enhancement 3).
_DETAIL_STATUSES = frozenset({400, 422})


def _upstream_detail(text: str | None) -> str:
    """The mc-service validation `detail` movie-mcp appended after the status sentinel, if any.
    Trimmed + single-line + length-capped (defensive — it is shown to the user, not the LLM)."""
    match = _STATUS_SENTINEL.search(text or "")
    if not match:
        return ""
    tail = (text or "")[match.end() :].strip()
    return " ".join(tail.split())[:200]


def _is_transient_status(status: int | None) -> bool:
    """A 5xx is transient (retry may help); a 4xx is deterministic (do not retry)."""
    return status is not None and status >= 500


def _is_transient_exc(exc: BaseException) -> bool:
    """Whether a transport exception is worth retrying (connect/timeout/socket failure).

    The MCP streamable-HTTP client runs inside an anyio task group, so a connect failure
    surfaces as an ExceptionGroup wrapping the real httpx/OS error — unwrap it. A non-transport
    error (a bug) is NOT transient and propagates.

    BOTH client libraries are listed on purpose. mcp 2.x moved the MCP transport onto httpx2, whose
    exceptions are a SEPARATE hierarchy — `httpx2.ConnectError` is NOT an `httpx.ConnectError`. The
    gateway still speaks httpx(1) elsewhere (e.g. tools/opa.py), so dropping either base would make
    one caller's connect failure look like a bug and skip the retry/dead-letter path entirely.
    """
    if isinstance(exc, BaseExceptionGroup):
        return any(_is_transient_exc(inner) for inner in exc.exceptions)
    return isinstance(exc, (httpx.TransportError, httpx2.TransportError, OSError))


# Injected dependencies (kept as types so `invoke_tool` is pure + unit-testable).
ToolCallFn = Callable[[str, str, dict[str, Any], str | None], Awaitable[McpCallResult]]
AcquireTokenFn = Callable[[str, str], Awaitable[str]]


# ── Per-call downscoped-token transport (out-of-band; never an LLM arg) ───────

_call_token: ContextVar[str | None] = ContextVar("mcp_call_token", default=None)
# Per-run TMDB key (018 US2): the user's own key, attached out-of-band as `X-TMDB-Key` on
# web-api-mcp calls so that server uses per-user credentials instead of a shared env/Vault key
# (FR-021). Set by the curator/search node wrapper only around its web-api-mcp calls (never around
# a movie-mcp call), so the key is never sent to a user-identity server. Never logged (leak scan).
_call_tmdb_key: ContextVar[str | None] = ContextVar("mcp_call_tmdb_key", default=None)


@contextmanager
def tmdb_key_scope(key: str | None) -> Iterator[None]:
    """Bind the per-run TMDB key for web-api-mcp calls made within this scope (018 US2).

    A no-op when `key` is None (the pre-018 shared-env path). Reset on exit so it never leaks
    across runs or onto a movie-mcp call outside the scope.
    """
    token = _call_tmdb_key.set(key)
    try:
        yield
    finally:
        _call_tmdb_key.reset(token)


class DownscopedTokenAuth(httpx2.Auth):
    """httpx2 auth that injects the per-call credentials (from ContextVars) as request headers.

    Set synchronously just before the call in the same coroutine, so `auth_flow` (same task)
    observes it. The downscoped token (movie-mcp) rides as `Authorization: Bearer`; the per-run
    TMDB key (web-api-mcp, 018 US2) rides as `X-TMDB-Key`. Each is omitted when its ContextVar is
    unset, so a web-api-mcp call carries no Bearer and a movie-mcp call carries no TMDB key.

    Injected per REQUEST, never as a client default header: mcp 2.x has the caller supply the HTTP
    client, and a credential baked into that client's defaults would outlive its call (INV-9).
    """

    def auth_flow(self, request: httpx2.Request) -> Generator[httpx2.Request, httpx2.Response]:
        token = _call_token.get()
        if token:
            request.headers["Authorization"] = f"Bearer {token}"
        tmdb_key = _call_tmdb_key.get()
        if tmdb_key:
            request.headers["X-TMDB-Key"] = tmdb_key
        yield request


def _to_call_result(result: Any) -> McpCallResult:
    text = " ".join(c.text for c in result.content if getattr(c, "type", None) == "text")
    data = result.structured_content
    if isinstance(data, dict) and set(data) == {"result"}:
        data = data["result"]
    return McpCallResult(is_error=bool(result.is_error), data=data, text=text)


async def call_mcp_tool(
    server_url: str, tool_name: str, arguments: dict[str, Any], token: str | None
) -> McpCallResult:
    """Real streamable-HTTP MCP tool call. Forwards `token` out-of-band via DownscopedTokenAuth.

    Lazy SDK import keeps module load light for the pure allowlist/composition users. Exercised
    live in the curator/organizer integration tests (a running movie-mcp/web-api-mcp).
    """
    from mcp import ClientSession
    from mcp.client.streamable_http import streamable_http_client

    reset = _call_token.set(token)
    try:
        # mcp 2.x dropped `auth=` from the transport: the CALLER builds and owns the HTTP client the
        # credentials ride on. So this `async with` is load-bearing — it releases the client on the
        # failure path too, which on 1.x the transport did for us (contract INV-8). A leaked client
        # keeps a credential-bearing auth object alive.
        async with httpx2.AsyncClient(auth=DownscopedTokenAuth()) as http_client:
            # 2.x yields a 2-tuple of streams; 1.x yielded (read, write, get_session_id).
            async with streamable_http_client(server_url, http_client=http_client) as (read, write):
                async with ClientSession(read, write) as session:
                    await session.initialize()
                    result = await session.call_tool(tool_name, arguments)
        return _to_call_result(result)
    finally:
        _call_token.reset(reset)


async def list_mcp_tools(server_url: str) -> list[Any]:
    """List a server's tools (name/description/input_schema) — used to build agent tool sets."""
    from mcp import ClientSession
    from mcp.client.streamable_http import streamable_http_client

    # No credential here — tool discovery is unauthenticated, so no client is constructed and the
    # transport keeps ownership of its own.
    async with streamable_http_client(server_url) as (read, write):
        async with ClientSession(read, write) as session:
            await session.initialize()
            listed = await session.list_tools()
    return list(listed.tools)


# ── The tool-call choke point ────────────────────────────────────────────────


async def invoke_tool(
    *,
    agent: str,
    tool_name: str,
    arguments: dict[str, Any],
    server: McpServerConfig,
    subject_token: str | None,
    call: ToolCallFn,
    limiter: AgentToolRateLimiter,
    acquire_token: AcquireTokenFn,
    rate_scope: str = "",
    skip_rate_limit: bool = False,
    max_retries: int = 2,
    backoff_base: float = 0.2,
    sleep: Callable[[float], Awaitable[None]] | None = None,
) -> ToolOutcome:
    """Run one agent tool call through the governance + identity seams.

    `subject_token` is the run-scoped delegation token (threaded via LangGraph
    `config["configurable"]`, not a fragile deep-graph ContextVar). `acquire_token` is a
    per-call closure over `identity.acquire_downscoped_token` (OPA -> re-exchange -> ≤60s
    cache). Failures degrade gracefully to a typed error (FR-018) — the call is never made
    when blocked.

    Resilience (T024a): a transient transport failure or an upstream 5xx is retried with
    exponential backoff up to `max_retries` times; deterministic idempotency keys (T041/T043)
    keep a retried write at-most-once. Exhausted retries are dead-lettered — the planner gets a
    user-facing "couldn't complete" outcome and an audit line is emitted (no token/PII). A
    deterministic 4xx (e.g. 409 duplicate) is never retried; its status is surfaced for the
    approval gate to classify.
    """
    if not is_tool_allowed(agent, tool_name):
        # The names stay in the operator's log, never in the reply: FR-039 forwards
        # `ToolOutcome.error` straight to the member, so every error here must be member-safe.
        logger.warning(
            "agent tool call rejected by the allowlist: agent=%s tool=%s", agent, tool_name
        )
        return ToolOutcome(ok=False, error="That request couldn't be completed.")

    # The per-agent limiter stops a runaway LLM-driven tool loop. The HITL approval-gate apply is
    # exempt (`skip_rate_limit`): its writes are code-orchestrated over a FINITE set the user
    # explicitly approved at the preview — a bulk import of N rows is N legitimate writes, not a
    # loop. Throttling it silently failed the tail of a large import (014: 200 rows → 30 applied,
    # 170 "could not be imported"). The approval + bounded item list is the real safety gate.
    if not skip_rate_limit:
        try:
            limiter.check(agent, rate_scope)
        except AgentRateLimitExceeded:
            return ToolOutcome(ok=False, error="The assistant is busy — please try again shortly.")

    token: str | None = None
    if server.needs_token:
        if not subject_token:
            return ToolOutcome(ok=False, error="No caller identity is available for this action.")
        try:
            token = await acquire_token(subject_token, server.audience)
        except (PermissionError, TokenExchangeError):
            return ToolOutcome(ok=False, error="You're not authorized to perform that action.")

    nap = sleep or asyncio.sleep
    attempt = 0
    while True:
        try:
            result = await call(server.url, tool_name, arguments, token)
        except Exception as exc:  # noqa: BLE001 — classify transient vs fatal
            if not _is_transient_exc(exc):
                raise
            if attempt >= max_retries:
                _spawn_audit(
                    emit_audit(
                        "agent_tool_call",
                        {"agent": agent, "tool": tool_name, "status": "dead_letter"},
                    )
                )
                return _dead_letter(agent, tool_name, reason=f"transport:{type(exc).__name__}")
            await nap(backoff_base * 2**attempt)
            attempt += 1
            continue

        if result.is_error and _is_transient_status(_upstream_status(result.text)):
            if attempt >= max_retries:
                _spawn_audit(
                    emit_audit(
                        "agent_tool_call",
                        {"agent": agent, "tool": tool_name, "status": "dead_letter"},
                    )
                )
                return _dead_letter(agent, tool_name, reason="upstream_5xx")
            await nap(backoff_base * 2**attempt)
            attempt += 1
            continue
        break

    guard = guard_tool_output(result.text)
    if result.is_error:
        # Fire-and-forget audit: scheduled as a background task so the 3-second OpenSearch
        # timeout never delays the tool result.  All exceptions are swallowed inside emit_audit.
        _spawn_audit(
            emit_audit("agent_tool_call", {"agent": agent, "tool": tool_name, "status": "error"})
        )
        status = _upstream_status(result.text)
        detail = _upstream_detail(result.text)
        # Surface mc-service's field-level reason for client-validation errors (e.g. "Year must be
        # a 4-digit number") so the import report says WHY a row was rejected; otherwise stay
        # generic (no upstream body leaks for auth/5xx/etc.).
        show_detail = bool(detail) and status in _DETAIL_STATUSES
        error = detail if show_detail else "That request couldn't be completed."
        return ToolOutcome(
            ok=False,
            error=error,
            injection=guard.injection,
            status=status,
        )
    _spawn_audit(emit_audit("agent_tool_call", {"agent": agent, "tool": tool_name, "status": "ok"}))
    return ToolOutcome(ok=True, data=result.data, injection=guard.injection)


def _dead_letter(agent: str, tool_name: str, *, reason: str) -> ToolOutcome:
    """Audit an exhausted-retry failure (no token/PII) and return a user-facing outcome."""
    logger.error(
        "agent tool call dead-lettered after exhausted retries: agent=%s tool=%s reason=%s",
        agent,
        tool_name,
        reason,
    )
    return ToolOutcome(
        ok=False,
        error="The assistant couldn't complete that action. Please try again in a moment.",
    )
