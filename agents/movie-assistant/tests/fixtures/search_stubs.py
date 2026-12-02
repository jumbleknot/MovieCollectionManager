"""Test adapter for the 112 search seam (`search_collections`).

Feature 112 replaced the search node's per-collection `list_movies(cid, term)` seam with one
`search_collections(term)` call that returns a CollectionSearchResult per collection
(specs/112-cross-collection-search/data-model.md). Tests written against the old seam keep their
per-collection fixtures — and any read recording they do — by wrapping them here, so what each
old test asserts still means what it meant.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any

ListCollections = Callable[[], Awaitable[list[dict[str, Any]]]]
ListMovies = Callable[[str, str], Awaitable[list[dict[str, Any]]]]


def search_collections_over(
    list_collections: ListCollections, list_movies: ListMovies
) -> Callable[[str], Awaitable[list[dict[str, Any]]]]:
    """A `search_collections(term)` stub built from per-collection `list_movies(cid, term)`."""

    async def search_collections(term: str) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for c in await list_collections():
            cid = str(c.get("collectionId") or "")
            out.append(
                {
                    "collectionId": cid,
                    "name": c.get("name", ""),
                    "isDefault": bool(c.get("isDefault", False)),
                    "status": "ok",
                    "items": list(await list_movies(cid, term)),
                    "hasMore": False,
                }
            )
        return out

    return search_collections
