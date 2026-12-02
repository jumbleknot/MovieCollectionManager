"""T004 — unit tests for movie-mcp `search_collections` (feature 112).

Contract: specs/112-cross-collection-search/contracts/movie-mcp-search-collections.md.

mc-service is stubbed with an `httpx.MockTransport` — the unit tier (Test Type Integrity allows a
transport stub here; the real-mc-service proof is the integration test in
tests/integration/test_read_tools.py). The tool is reached through the module (`tools.…`) so a
missing function fails every test with an AttributeError rather than one import error.

Verify RED:   pnpm nx run movie-mcp:test --output-style=static -- -k search_collections
              → AttributeError: module 'src.tools' has no attribute 'search_collections'
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import Callable
from typing import Any

import httpx
import pytest
from mcp.server.mcpserver.exceptions import ToolError
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

from src import tools

_COLLECTIONS = [
    {"collectionId": "c-fav", "name": "Favorites", "isDefault": True, "movieCount": 1},
    {"collectionId": "c-sci", "name": "Sci-Fi", "isDefault": False, "movieCount": 2},
    {"collectionId": "c-ani", "name": "Animation", "isDefault": False, "movieCount": 1},
]

_PAGES: dict[str, dict[str, Any]] = {
    "c-fav": {"items": [{"movieId": "m1", "title": "Dune", "year": 2021}], "nextCursor": None},
    "c-sci": {
        "items": [{"movieId": "m2", "title": "Dune", "year": 2021}],
        "nextCursor": "b64cursor",
    },
    "c-ani": {"items": [], "nextCursor": None},
}

Handler = Callable[[httpx.Request], Any]


def _client(handler: Handler) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        base_url="http://mc-service:3001", transport=httpx.MockTransport(handler)
    )


def _movies_collection_id(request: httpx.Request) -> str | None:
    """`c-…` from /api/v1/collections/{id}/movies, or None for any other path."""
    parts = request.url.path.strip("/").split("/")
    if len(parts) == 5 and parts[:3] == ["api", "v1", "collections"] and parts[4] == "movies":
        return parts[3]
    return None


def _default_handler(request: httpx.Request) -> httpx.Response:
    if request.url.path == "/api/v1/collections":
        return httpx.Response(200, json=_COLLECTIONS)
    cid = _movies_collection_id(request)
    if cid in _PAGES:
        return httpx.Response(200, json=_PAGES[cid])
    return httpx.Response(404, json={"title": "Not Found"})


def _by_id(result: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {entry["collectionId"]: entry for entry in result["collections"]}


# 1. one entry per collection, with the CollectionSearchResult fields ─────────────────────────


@pytest.mark.asyncio
async def test_search_collections_returns_one_entry_per_collection_with_contract_fields() -> None:
    async with _client(_default_handler) as client:
        result = await tools.search_collections(client, "Dune")

    assert set(result.keys()) == {"collections"}
    # mc-service's list order is kept; the caller orders the groups (contract "Result").
    assert [e["collectionId"] for e in result["collections"]] == ["c-fav", "c-sci", "c-ani"]
    for entry in result["collections"]:
        assert set(entry.keys()) == {
            "collectionId",
            "name",
            "isDefault",
            "status",
            "items",
            "hasMore",
        }
    fav = _by_id(result)["c-fav"]
    assert fav["name"] == "Favorites"
    assert fav["isDefault"] is True
    assert fav["status"] == "ok"
    # items are mc-service's page verbatim (no remapping, FR-018 / thin wrapper).
    assert fav["items"] == _PAGES["c-fav"]["items"]


@pytest.mark.asyncio
async def test_search_collections_forwards_the_term_verbatim_as_mc_service_search() -> None:
    seen: list[str | None] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if _movies_collection_id(request):
            seen.append(request.url.params.get("search"))
            assert "cursor" not in request.url.params  # first page only
        return _default_handler(request)

    async with _client(handler) as client:
        await tools.search_collections(client, "the Matrix")

    assert seen == ["the Matrix"] * 3


@pytest.mark.asyncio
async def test_search_collections_zero_collections_returns_an_empty_list() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/api/v1/collections"
        return httpx.Response(200, json=[])

    async with _client(handler) as client:
        assert await tools.search_collections(client, "Dune") == {"collections": []}


# 2. hasMore exactly when the page carried a nextCursor ───────────────────────────────────────


@pytest.mark.asyncio
async def test_search_collections_has_more_is_true_exactly_when_next_cursor_present() -> None:
    async with _client(_default_handler) as client:
        by_id = _by_id(await tools.search_collections(client, "Dune"))

    assert by_id["c-sci"]["hasMore"] is True
    assert by_id["c-fav"]["hasMore"] is False
    assert by_id["c-ani"]["hasMore"] is False


# 3. per-collection failure isolation (FR-016) ────────────────────────────────────────────────


def _failing_for(cid_to_fail: str, failure: Callable[[httpx.Request], httpx.Response]) -> Handler:
    def handler(request: httpx.Request) -> httpx.Response:
        if _movies_collection_id(request) == cid_to_fail:
            return failure(request)
        return _default_handler(request)

    return handler


def _http_500(_request: httpx.Request) -> httpx.Response:
    return httpx.Response(500, json={"title": "boom"})


def _transport_error(request: httpx.Request) -> httpx.Response:
    raise httpx.ConnectError("connection refused", request=request)


def _timeout(request: httpx.Request) -> httpx.Response:
    raise httpx.ReadTimeout("timed out", request=request)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "failure", [_http_500, _transport_error, _timeout], ids=["http500", "transport", "timeout"]
)
async def test_search_collections_marks_a_failing_collection_unavailable_and_keeps_others(
    failure: Callable[[httpx.Request], httpx.Response],
) -> None:
    async with _client(_failing_for("c-sci", failure)) as client:
        by_id = _by_id(await tools.search_collections(client, "Dune"))

    assert by_id["c-sci"]["status"] == "unavailable"
    assert by_id["c-sci"]["items"] == []
    assert by_id["c-sci"]["hasMore"] is False
    assert by_id["c-sci"]["name"] == "Sci-Fi"  # still named, so the reply can name it (FR-016)
    assert by_id["c-fav"]["status"] == "ok"
    assert by_id["c-fav"]["items"] == _PAGES["c-fav"]["items"]
    assert by_id["c-ani"]["status"] == "ok"


@pytest.mark.asyncio
async def test_search_collections_records_failure_on_span_without_term_or_token() -> None:
    exporter = InMemorySpanExporter()
    provider = TracerProvider()
    provider.add_span_processor(SimpleSpanProcessor(exporter))
    tracer = provider.get_tracer("t004")

    async with _client(_failing_for("c-sci", _http_500)) as client:
        with tracer.start_as_current_span("tool.search_collections"):
            await tools.search_collections(client, "SecretTermXYZ")

    spans = exporter.get_finished_spans()
    assert len(spans) == 1
    events = [e for e in spans[0].events]
    assert events, "the unavailable collection must be recorded on the current span"
    attrs = [dict(e.attributes or {}) for e in events]
    assert {"collection.id": "c-sci", "http.status_code": 500} in [
        {k: a.get(k) for k in ("collection.id", "http.status_code")} for a in attrs
    ]
    dumped = json.dumps([{"name": e.name, **a} for e, a in zip(events, attrs, strict=True)])
    assert "SecretTermXYZ" not in dumped
    assert "Bearer" not in dumped


# 4. bounded concurrency: at most 10 per-collection reads in flight (R2) ──────────────────────


@pytest.mark.asyncio
async def test_search_collections_runs_at_most_ten_collection_reads_at_once() -> None:
    many = [
        {"collectionId": f"c{i:02d}", "name": f"Col {i:02d}", "isDefault": i == 0, "movieCount": 0}
        for i in range(15)
    ]
    in_flight = 0
    peak = 0

    async def handler(request: httpx.Request) -> httpx.Response:
        nonlocal in_flight, peak
        if request.url.path == "/api/v1/collections":
            return httpx.Response(200, json=many)
        in_flight += 1
        peak = max(peak, in_flight)
        try:
            await asyncio.sleep(0.02)
            return httpx.Response(200, json={"items": [], "nextCursor": None})
        finally:
            in_flight -= 1

    async with _client(handler) as client:
        result = await tools.search_collections(client, "Dune")

    assert len(result["collections"]) == 15
    assert peak <= 10
    # ...and they really do overlap: sequential reads would cost 15x the search latency (R2).
    assert peak == 10


# 5. argument validation and a failing listing ────────────────────────────────────────────────


@pytest.mark.asyncio
@pytest.mark.parametrize("term", ["", "   ", "x" * 201], ids=["empty", "blank", "201-chars"])
async def test_search_collections_rejects_an_invalid_search_term(term: str) -> None:
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return _default_handler(request)

    async with _client(handler) as client:
        with pytest.raises(ToolError, match="invalid_argument"):
            await tools.search_collections(client, term)
    assert calls == 0  # rejected before any mc-service read


@pytest.mark.asyncio
async def test_search_collections_accepts_a_200_character_term() -> None:
    async with _client(_default_handler) as client:
        result = await tools.search_collections(client, "x" * 200)
    assert len(result["collections"]) == 3


@pytest.mark.asyncio
async def test_search_collections_propagates_a_failing_collections_listing() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/v1/collections":
            return httpx.Response(503, json={"title": "unavailable"})
        raise AssertionError("no per-collection read may run when the listing failed")

    async with _client(handler) as client:
        with pytest.raises(httpx.HTTPStatusError) as excinfo:
            await tools.search_collections(client, "Dune")
    assert excinfo.value.response.status_code == 503
