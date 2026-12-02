"""movie-mcp MCP server: registers the read + write tools over streamable-HTTP.

Implements: T021 (read tools), T043/T051 (write tools). Each handler reads the per-request
downscoped `aud=mc-service` JWT from the request ContextVar (captured by
`TokenCaptureMiddleware` from the gateway's `Authorization` header — out-of-band, never an
LLM-visible arg, SC-004), builds an mc-service client, and calls the thin wrapper in
`tools.py`. No domain logic (FR-022); mc-service errors surface as MCP tool errors (FR-018).

Stateless streamable-HTTP so each tool call is an independent request carrying its own
per-call token. Attaches to backend-network in the container (must reach mc-service).
"""

from __future__ import annotations

import os
from typing import Any

import httpx
from mcp.server.mcpserver import MCPServer
from mcp.server.transport_security import TransportSecuritySettings

from src import tools
from src.context import TokenCaptureMiddleware, get_request_token
from src.observability import configure_otel, tool_span

MC_SERVICE_URL = os.environ.get("MC_SERVICE_URL", "http://localhost:3001")

# DNS-rebinding Host validation is a browser-facing protection; the MCP SDK auto-enables it for
# the default localhost host and its `allowed_hosts` then 421-rejects a Docker service-name Host
# (e.g. `movie-mcp:8000`), breaking containerized gateway→MCP calls. This server is reachable only
# on the private backend network with the Agent Gateway as the sole caller, so disable it.
mcp = MCPServer("movie-mcp")

# DNS-rebinding protection stays DISABLED (see above). These three were MCPServer() constructor
# kwargs on mcp 1.x (FastMCP); on 2.x they are `streamable_http_app()` parameters, so build_app()
# passes them explicitly below.
#
# `host` is deliberately NOT passed. It is NOT a bind address — that stays MC_MCP_HOST in main().
# In the SDK it is only the trigger for an auto-enable branch:
#
#     if transport_security is None and host in ("127.0.0.1", "localhost", "::1"):
#         transport_security = TransportSecuritySettings(...)   # DNS-rebinding protection ON
#
# We pass `transport_security` explicitly, so that branch never runs and `host` is never read.
# Passing a value would imply a binding effect it does not have.
_TRANSPORT_SECURITY = TransportSecuritySettings(enable_dns_rebinding_protection=False)


# ── Read tools (curator + organizer allowlist) ───────────────────────────────


@mcp.tool()
async def list_collections() -> list[dict[str, Any]]:
    """List the collections the user can reach (mc-service DAC)."""
    with tool_span("list_collections"):
        async with tools.make_mc_client(MC_SERVICE_URL, get_request_token()) as client:
            return await tools.list_collections(client)


@mcp.tool()
async def get_collection(collectionId: str) -> dict[str, Any]:  # noqa: N803 (MCP arg name)
    """Get a single collection (404 if not reachable — DAC parity)."""
    with tool_span("get_collection"):
        async with tools.make_mc_client(MC_SERVICE_URL, get_request_token()) as client:
            return await tools.get_collection(client, collectionId)


@mcp.tool()
async def list_movies(
    collectionId: str,  # noqa: N803 (MCP arg name)
    cursor: str | None = None,
    filter: dict[str, Any] | None = None,  # noqa: A002 (contract arg name)
) -> dict[str, Any]:
    """List a collection's movies (keyset page { items, nextCursor }); also re-validation."""
    with tool_span("list_movies"):
        async with tools.make_mc_client(MC_SERVICE_URL, get_request_token()) as client:
            return await tools.list_movies(client, collectionId, cursor=cursor, filters=filter)


@mcp.tool()
async def search_collections(search: str) -> dict[str, Any]:
    """Search every collection the user can reach for one term, in one call (feature 112).

    One entry per collection: { collectionId, name, isDefault, status, items, hasMore }. A
    collection that could not be searched is `status: "unavailable"` rather than a tool error.
    """
    with tool_span("search_collections"):
        async with tools.make_mc_client(MC_SERVICE_URL, get_request_token()) as client:
            try:
                return await tools.search_collections(client, search)
            except httpx.HTTPStatusError as exc:
                # The collections listing failed: surface its status, never its body.
                raise tools.tool_error_from_http_status(exc) from exc


@mcp.tool()
async def count_movies(
    collectionId: str,  # noqa: N803 (MCP arg name)
    filter: dict[str, Any] | None = None,  # noqa: A002 (contract arg name)
) -> dict[str, Any]:
    """Count a collection's movies matching `filter` (server-side count `{ count }`; US4)."""
    with tool_span("count_movies"):
        async with tools.make_mc_client(MC_SERVICE_URL, get_request_token()) as client:
            return await tools.count_movies(client, collectionId, filters=filter)


@mcp.tool()
async def get_movie_metadata() -> dict[str, Any]:
    """The values mc-service accepts for a movie's media formats and rip quality."""
    with tool_span("get_movie_metadata"):
        async with tools.make_mc_client(MC_SERVICE_URL, get_request_token()) as client:
            return await tools.get_movie_metadata(client)


# ── Write tools (organizer allowlist; HITL-gated; approved-resume path only) ──


@mcp.tool()
async def create_collection(name: str, idempotencyKey: str) -> dict[str, Any]:  # noqa: N803
    """Create a collection (create-if-missing target, FR-005a)."""
    with tool_span("create_collection"):
        async with tools.make_mc_client(MC_SERVICE_URL, get_request_token()) as client:
            try:
                return await tools.create_collection(
                    client, name=name, idempotency_key=idempotencyKey
                )
            except httpx.HTTPStatusError as exc:
                # Surface the upstream status to the gateway (409 -> skipped_duplicate; FR-009a).
                raise tools.tool_error_from_http_status(exc) from exc


@mcp.tool()
async def add_movie(
    collectionId: str,  # noqa: N803
    movie: dict[str, Any],
    idempotencyKey: str,  # noqa: N803
) -> dict[str, Any]:
    """Add a movie to a collection (movie shaped from an EnrichedMovieCandidate)."""
    with tool_span("add_movie"):
        async with tools.make_mc_client(MC_SERVICE_URL, get_request_token()) as client:
            try:
                return await tools.add_movie(
                    client, collectionId, movie, idempotency_key=idempotencyKey
                )
            except httpx.HTTPStatusError as exc:
                # Surface the upstream status to the gateway (409 -> skipped_duplicate; FR-009a).
                raise tools.tool_error_from_http_status(exc) from exc


@mcp.tool()
async def update_movie(
    collectionId: str,  # noqa: N803
    movieId: str,  # noqa: N803
    movie: dict[str, Any],
    idempotencyKey: str,  # noqa: N803
) -> dict[str, Any]:
    """Update a movie (full-replacement; `movie` is the complete payload)."""
    with tool_span("update_movie"):
        async with tools.make_mc_client(MC_SERVICE_URL, get_request_token()) as client:
            try:
                return await tools.update_movie(
                    client, collectionId, movieId, movie, idempotency_key=idempotencyKey
                )
            except httpx.HTTPStatusError as exc:
                # Surface the upstream status (404 -> skipped_missing at approval time; FR-009a).
                raise tools.tool_error_from_http_status(exc) from exc


@mcp.tool()
async def delete_movie(
    collectionId: str,  # noqa: N803
    movieId: str,  # noqa: N803
    idempotencyKey: str,  # noqa: N803
) -> dict[str, Any]:
    """Delete a movie from a collection (hard delete)."""
    with tool_span("delete_movie"):
        async with tools.make_mc_client(MC_SERVICE_URL, get_request_token()) as client:
            try:
                return await tools.delete_movie(
                    client, collectionId, movieId, idempotency_key=idempotencyKey
                )
            except httpx.HTTPStatusError as exc:
                # Surface the upstream status (404 -> skipped_missing at approval time; FR-009a).
                raise tools.tool_error_from_http_status(exc) from exc


def build_app() -> Any:
    """Streamable-HTTP ASGI app wrapped with the per-request token-capture middleware."""
    configure_otel()  # OTel infra tracing (T030b) — no-op unless OTEL_EXPORTER_OTLP_ENDPOINT set
    return TokenCaptureMiddleware(
        mcp.streamable_http_app(
            stateless_http=True,
            json_response=True,
            transport_security=_TRANSPORT_SECURITY,
        )
    )


def main() -> None:
    """Container entrypoint — serve the streamable-HTTP app on backend-network."""
    import uvicorn

    host = os.environ.get("MC_MCP_HOST", "0.0.0.0")  # noqa: S104 (container bind)
    port = int(os.environ.get("MC_MCP_PORT", "8000"))
    uvicorn.run(build_app(), host=host, port=port)


if __name__ == "__main__":
    main()
