"""Search node: the unified movie-search workflow (013 US7, FR-021–FR-031).

ONE conversational resolution path for any search-style movie prompt ("show me / find / search /
open / go to <movie>"), replacing the prior split query(find) + navigator(movie) handling for
those prompts. Fixes Bug 1 (a generic "my collection" now resolves to the current/default/only
collection instead of summing across all) and Bug 2 (multiple matches DISAMBIGUATE with buttons
instead of opening the first).

Multi-turn via a PURE-CODE state machine (mirrors the T069 add state machine — picks resolved in
code, so the only golden surface is the supervisor intent label, not this node). Button taps post
canonical tokens that re-enter the node and advance `search_stage`:

    ""                     fresh search — extract title, search EVERY collection (112)
    "awaiting_scope"       legacy (pre-112): >1 collection, none resolvable — "a collection"/web
    "awaiting_collection"  legacy (pre-112): pick which collection to search
    "awaiting_pick"        results shown — pick a result, or a control button

Cross-collection search (112): ONE movie-mcp `search_collections` call searches every collection
the member owns. The PREFERRED collection is still resolved exactly as before (pure code, Bug 1:
named → current-screen (ui_snapshot) → default → only; none when >1 and nothing resolves), but it
now only decides which group comes first: results are grouped by collection, preferred → default →
the rest A–Z (`order_collection_groups`), each group labelled with its collection's name. A
collection with no match has no group; one that could not be searched is named as missing.
Zero collections → straight to web search (AC5).

Title extraction is PURE CODE (strip lead verb + trailing collection clause) — so the assistant
never injects an article it wasn't given (Bug 3a) and there is no extraction golden kind. Owned
matching is article-insensitive (US8, `text_match`). Owned pick → `navigate_to_movie` (AC8); web
pick → a TMDB preview card (US10, AC10). "exit search" leaves the workflow (AC11).

Reads return only the user's OWN data (downscoped token), so a navigate target is reachable by
construction (FR-030 / DAC parity). `build_search_node(list_collections, search_collections,
web_search)` is the seam: all three are async closures over `invoke_tool` in production (stubs in
tests).
"""

from __future__ import annotations

import re
from collections.abc import Awaitable, Callable, Sequence
from typing import Any

from langchain_core.messages import AIMessage

from src.nodes.organizer import (
    _GENERIC_TARGETS,
    _last_user_text,
    _resolve_current_collection,
)
from src.nodes.supervisor import resolve_option
from src.proposals import tmdb_movie_url
from src.text_match import normalize_title, titles_match
from src.tools.generative_ui_tools import (
    RENDER_MOVIE_CARD,
    RENDER_SELECTION,
    render_selection,
)
from src.tools.ui_action_tools import NAVIGATE_TO_MOVIE, navigate_to_movie

ListCollectionsFn = Callable[[], Awaitable[list[dict[str, Any]]]]
# Owned search across every collection (112): search_term → one CollectionSearchResult per
# collection, `{collectionId, name, isDefault, status, items, hasMore}` (movie-mcp
# `search_collections`; `items` is mc-service's first page — the node post-filters it
# article-insensitively, so what counts as a match is unchanged, FR-018).
SearchCollectionsFn = Callable[[str], Awaitable[list[dict[str, Any]]]]
# Web search: (query, year) → { results: [{title, year, sourceId, posterUrl, overview}], ... }.
WebSearchFn = Callable[[str, int | None], Awaitable[dict[str, Any]]]

# ── canonical control/scope tokens (button `value`s; also accepted typed) ──────────────────
SCOPE_A_COLLECTION = "search a collection"
SCOPE_THE_WEB = "search the web"
CTRL_ANOTHER = "search another collection"
CTRL_EXIT = "exit search"


def is_search_cancel(text: str) -> bool:
    """True when `text` IS the canonical search-cancel control (050 FR-004; pure).

    EXACT match on the whole message, trimmed and case-folded — deliberately not a substring test
    and deliberately not extended to the bare synonyms, because this predicate is what the
    supervisor routes on with no stage to disambiguate it:

    - A substring test would hijack a real request. "find How to Exit Search a Building" contains
      the phrase; the member is searching for a film, not leaving. (The in-stage guard below can
      afford `CTRL_EXIT in low` precisely because a live search stage already establishes intent.)
    - The bare synonyms ("exit", "cancel", "never mind") stay scoped to a live search stage. Routed
      globally, "cancel" would steal the cancel reply from the import and organize workflows, which
      have their own — `is_cancel_import` and `is_organize_cancel`.

    Mirrors `is_cancel_import` in shape; see `contracts/search-cancel-control.md` in feature 050.
    """
    return (text or "").strip().casefold() == CTRL_EXIT


# The looser cancels accepted ONLY while a search stage is live (see `is_search_cancel` above).
_STAGE_CANCEL_REPLIES = frozenset({"exit", "cancel", "never mind", "nevermind"})

# How many result/collection buttons the client shows before "view more" (US4 cap; client-side).
_BUTTON_CAP = 5

# Clears the search workflow (terminal turns: navigate / web card / exit / scope→collection list).
_SEARCH_RESET: dict[str, Any] = {
    "search_stage": "",
    "search_scope": "",
    "search_query": "",
    "search_results": [],
}
# A search turn is unrelated to any in-progress add — clear that lifecycle too (mirrors navigator).
_LIFECYCLE_RESET = {"pending_proposal": None, "add_stage": "", "resolved_pick": None}

# Lead search verbs stripped to isolate the title (pure, article-safe — never injects "the").
# Includes existence lead-ins ("do I have / do I own / have I got / is / are there <X>") so an
# existence question routed here (013 Inc5 concern: "do I have X" => search, not query) isolates
# the title rather than searching the literal phrase.
_SEARCH_VERB_RE = re.compile(
    r"^\s*(?:please\s+)?(?:can you\s+|could you\s+)?"
    r"(?:do (?:i|you|we) (?:have|own)|have (?:i|we) got|are there(?: any)?|is|"
    r"show me|show|find me|find|search for|search|look up|look for|"
    r"open|go to|navigate to|take me to|pull up|bring up|get me)\s+",
    re.IGNORECASE,
)
# Trailing "… in my <Name> collection/list" → a NAMED collection scope.
_CLAUSE_NAMED_RE = re.compile(
    r"\s+(?:in|from|within|inside)\s+(?:my\s+|the\s+|our\s+)?"
    r"(?P<ref>[\w][\w\s'&-]*?)\s+(?:collection|list)\s*$",
    re.IGNORECASE,
)
# Trailing "… in my collection / this collection / here / this" → a GENERIC/current scope.
_CLAUSE_GENERIC_RE = re.compile(
    r"\s+(?:in|from|within|inside)?\s*"
    r"(?:my\s+collections?|my\s+list|the\s+collection|this\s+collection|this|here|current)\s*$",
    re.IGNORECASE,
)
_TRAILING_YEAR_RE = re.compile(r"\s*\(?\b((?:19|20)\d{2})\b\)?\s*$")


def _extract_search(text: str) -> dict[str, Any]:
    """Pull `{title, collection_ref, current, year}` from a search prompt — PURE CODE.

    Strips a leading search verb and a trailing "in <…> collection" clause; the remainder is the
    title, echoed VERBATIM (no article ever prepended — Bug 3a). `current` is set when the clause
    referenced this/here/current; `collection_ref` is a named collection, else "".
    """
    s = _SEARCH_VERB_RE.sub("", text or "", count=1).strip()
    ref = ""
    current = False
    named = _CLAUSE_NAMED_RE.search(s)
    if named:
        ref = named.group("ref").strip()
        # "this/here/current collection" is the CURRENT screen, not a collection literally named
        # "this" — route it to current-screen resolution (Bug 1 / FR-029).
        if ref.casefold() in {"this", "here", "current"}:
            current = True
            ref = ""
        s = s[: named.start()].strip()
    else:
        generic = _CLAUSE_GENERIC_RE.search(s)
        if generic:
            current = bool(re.search(r"\b(?:this|here|current)\b", generic.group(0), re.IGNORECASE))
            s = s[: generic.start()].strip()
    year: int | None = None
    ym = _TRAILING_YEAR_RE.search(s)
    if ym:
        year = int(ym.group(1))
        s = s[: ym.start()].strip()
    title = s.strip().strip('"').strip()
    return {"title": title, "collection_ref": ref, "current": current, "year": year}


def split_trailing_collection(title: str, collections: Sequence[dict[str, Any]]) -> tuple[str, str]:
    """Peel a trailing "in <collection name>" off `title`, matched against REAL collections.

    `_CLAUSE_NAMED_RE` only recognises the qualified form ("… in my Favorites **collection**"), so
    the bare form a member actually types — "open Dune in Favorites" — left the whole phrase as the
    title and the assistant answered *"Where should I look for 'Dune in Favorites'?"*, which reads
    as not having understood the request at all.

    Matching against the member's OWN collection names rather than loosening the grammar is what
    makes this safe: "Dune in 2013", "The Man in the High Castle" and "Dune in my head" are all
    left alone, because none of those trailing phrases IS a collection. Longest name wins, so
    "Sci-Fi" cannot shadow "Sci-Fi Classics" — the same rule the navigator and `resolve_option`
    already use.

    Returns `(title, ref)`; `ref` is "" when nothing was peeled.
    """
    low = (title or "").casefold()
    best = ""
    for collection in collections:
        name = str(collection.get("name") or "").strip()
        if not name:
            continue
        suffix = f" in {name.casefold()}"
        if low.endswith(suffix) and len(name) > len(best):
            best = name
    if not best:
        return (title, "")
    return (title[: len(title) - len(best) - 4].strip(), best)


def _resolve_scope_collection(
    extraction: dict[str, Any], ui_snapshot: Any, collections: list[dict[str, Any]]
) -> dict[str, Any] | None:
    """Resolve the collection to search (Bug 1): named → current-screen → default → only, else None.

    None means >1 collection and none resolvable → the caller offers scope buttons (AC4). Never
    sums across collections.
    """
    ref = str(extraction.get("collection_ref") or "").casefold().strip()
    named = bool(ref and ref not in _GENERIC_TARGETS)
    if named:
        exact = [c for c in collections if str(c.get("name", "")).casefold() == ref]
        if len(exact) == 1:
            return exact[0]
        partial = [
            c
            for c in collections
            if (n := str(c.get("name", "")).casefold()) and len(n) >= 2 and n in ref
        ]
        if len(partial) == 1:
            return partial[0]

    # No explicitly NAMED collection → prefer the ON-SCREEN collection (Bug 1). This applies for
    # ANY bare search ("look up X"), not only an explicit "this/here/current": a search run while
    # viewing a collection targets THAT collection, not the default. A named-but-unresolved ref is
    # NOT redirected to the current screen (it falls through to default/only/None below).
    if not named:
        current = _resolve_current_collection(ui_snapshot, collections)
        if current is not None:
            return next(
                (c for c in collections if str(c.get("collectionId")) == current.collection_id),
                None,
            )

    default = next((c for c in collections if c.get("isDefault")), None)
    if default is not None:
        return default
    if len(collections) == 1:
        return collections[0]
    return None


def order_collection_groups(
    results: Sequence[dict[str, Any]], preferred_id: str | None, default_id: str | None
) -> list[dict[str, Any]]:
    """Order per-collection results for display (112, data-model.md CollectionGroup ordering).

    PURE. Collections with no items are omitted (FR-008). Then:
      1. the preferred collection, if one resolved (FR-003);
      2. the default collection, when it is not the preferred one (FR-005);
      3. the rest by `name.casefold()`, ties broken by `collectionId` so the order is deterministic.
    Names are compared as-is (no article or punctuation stripping): this is presentation order,
    not matching.
    """
    present = [r for r in results if r.get("items")]

    def cid(r: dict[str, Any]) -> str:
        return str(r.get("collectionId") or "")

    head: list[dict[str, Any]] = []
    for wanted in (preferred_id, default_id):
        if not wanted or any(cid(h) == wanted for h in head):
            continue
        hit = next((r for r in present if cid(r) == wanted), None)
        if hit is not None:
            head.append(hit)
    taken = {cid(h) for h in head}
    rest = sorted(
        (r for r in present if cid(r) not in taken),
        key=lambda r: (str(r.get("name") or "").casefold(), cid(r)),
    )
    return head + rest


def _result_label(item: dict[str, Any]) -> str:
    title = str(item.get("title") or "")
    year = item.get("year")
    return f"{title} ({year})" if year else title


def _owned_value(item: dict[str, Any], collection_name: str) -> str:
    """The text an owned result's button posts: "<Title> (<Year>) in <Collection>" (112, R6).

    Unique within one turn's results — a movie held in two collections posts two different
    values, so a tap names exactly one copy (FR-007).
    """
    return f"{_result_label(item)} in {collection_name}"


def _normalized(text: str) -> str:
    return " ".join((text or "").split()).casefold()


def resolve_exact_value(text: str, results: Sequence[dict[str, Any]]) -> dict[str, Any] | None:
    """The result whose posted `value` IS `text` (trimmed, whitespace-collapsed, casefolded). PURE.

    A tapped button posts its value verbatim, so this is how a tap on one of two copies of a film
    reaches THAT copy (112 US2, research R6). Anything that is not a whole value → None.
    """
    wanted = _normalized(text)
    if not wanted:
        return None
    return next((r for r in results if r.get("value") and _normalized(r["value"]) == wanted), None)


def resolve_search_pick(text: str, results: Sequence[dict[str, Any]]) -> dict[str, Any] | None:
    """Resolve a reply in `awaiting_pick` to one result, or None to ask again. PURE.

    1. an exact posted value (a tap) — `resolve_exact_value`;
    2. otherwise the shared `resolve_option` (typed year / title / ordinal / index);
    3. but when that names an owned film held in MORE than one collection (same title, same year),
       return None: a typed "Dune" cannot say which copy, and guessing would open the wrong one
       (013 FR-014: re-ask, never guess).
    """
    exact = resolve_exact_value(text, results)
    if exact is not None:
        return exact
    pick = resolve_option(text, list(results))
    if pick is None or pick.get("kind") != "owned":
        return pick
    key = (_normalized(str(pick.get("title") or "")), str(pick.get("year")))
    twins = [
        r
        for r in results
        if r.get("kind") == "owned"
        and (_normalized(str(r.get("title") or "")), str(r.get("year"))) == key
    ]
    return pick if len(twins) <= 1 else None


def _result_options(results: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """One selectable `movie` button per result; the tap posts the result's canonical value.

    An owned result posts "<Title> (<Year>) in <Collection>" and carries its collection as `group`
    (112), so the client shows it under that collection's header; a web result posts
    "<Title> (<Year>)". Labels are always "<Title> (<Year>)".
    """
    options: list[dict[str, Any]] = []
    for r in results:
        option: dict[str, Any] = {
            "label": _result_label(r),
            "value": str(r.get("value") or _result_label(r)),
            "kind": "movie",
        }
        if r.get("kind") == "owned" and r.get("collectionId"):
            option["group"] = str(r["collectionId"])
        options.append(option)
    return options


def _groups_from_results(results: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Rebuild the collection groups, in display order, from stored owned results (a re-pick).

    The stored results are already in display order, so first appearance IS the group order.
    `hasMore` is not stored with the results, so a re-offered group does not repeat that note.
    """
    groups: list[dict[str, Any]] = []
    seen: set[str] = set()
    for r in results:
        cid = str(r.get("collectionId") or "")
        if r.get("kind") != "owned" or not cid or cid in seen:
            continue
        seen.add(cid)
        groups.append({"key": cid, "title": str(r.get("collectionName") or ""), "hasMore": False})
    return groups


def _quoted_names(names: Sequence[str]) -> str:
    """'"A"', '"A" and "B"', '"A", "B" and "C"' — for naming collections in a reply."""
    quoted = [f'"{n}"' for n in names]
    if len(quoted) <= 1:
        return "".join(quoted)
    return ", ".join(quoted[:-1]) + " and " + quoted[-1]


def _control_options(*, on_web: bool) -> list[dict[str, Any]]:
    """The workflow control buttons offered alongside results / on no results (AC6/AC9/AC11)."""
    if on_web:
        return [
            {"label": "Search a collection", "value": SCOPE_A_COLLECTION, "kind": "control"},
            {"label": "Exit search", "value": CTRL_EXIT, "kind": "control"},
        ]
    return [
        {"label": "Search another collection", "value": CTRL_ANOTHER, "kind": "control"},
        {"label": "Search the web", "value": SCOPE_THE_WEB, "kind": "control"},
        {"label": "Exit search", "value": CTRL_EXIT, "kind": "control"},
    ]


def _selection(
    content: str,
    options: list[dict[str, Any]],
    *,
    call_id: str,
    groups: list[dict[str, Any]] | None = None,
    **state: Any,
) -> dict[str, Any]:
    """An assistant turn carrying a `render_selection` tool call + the advanced search state."""
    args = render_selection(options, groups=groups)
    return {
        **_LIFECYCLE_RESET,
        **state,
        "messages": [
            AIMessage(
                content=content,
                tool_calls=[{"name": RENDER_SELECTION, "args": args, "id": call_id}],
            )
        ],
    }


def _navigate(collection_id: str, movie: dict[str, Any]) -> dict[str, Any]:
    """Terminal: open the resolved owned movie (AC8) + clear the workflow."""
    mid = str(movie.get("movieId") or "")
    return {
        **_LIFECYCLE_RESET,
        **_SEARCH_RESET,
        "messages": [
            AIMessage(
                content=f'Opening "{movie.get("title")}".',
                tool_calls=[
                    {
                        "name": NAVIGATE_TO_MOVIE,
                        "args": navigate_to_movie(collection_id, mid),
                        "id": f"search-nav-{collection_id}-{mid}",
                    }
                ],
            )
        ],
    }


def _web_card_props(result: dict[str, Any]) -> dict[str, Any]:
    """render_movie_card props for a TMDB web result — read-only preview + US10 url + add (AC10).

    `addCollectionId`/`addCollectionName` carry the collection the search was scoped to (013 Inc5
    Bug 1) so the card's "add to collection" targets THAT collection — not the user's default. They
    ride on the stored result (`addCollectionId`/`addCollectionName` keys) so a multi-result pick
    preserves them; absent ⇒ null (the add falls back to default/create).
    """
    source_id = str(result.get("sourceId") or "")
    return {
        "movieId": None,
        "collectionId": None,
        "title": str(result.get("title") or ""),
        "year": result.get("year"),
        "posterUrl": result.get("posterUrl"),
        "genres": list(result.get("genres") or []),
        "overview": str(result.get("overview") or ""),
        "source": "tmdb",
        "proposalItemId": None,
        "url": tmdb_movie_url(source_id),
        "addable": True,
        # 047 US5 (FR-032): this is the terminal card — the member's only choices from here are
        # add or nothing, so it carries the cancel affordance.
        #
        # 050 (item #149) corrects what this comment used to say. It claimed the tap "posts the
        # canonical exit value the search node already treats as a universal control, so no new
        # agent-side parsing is introduced" — and that reasoning is what shipped the bug. The
        # control was universal across STAGES, and `_web_card` clears the workflow before rendering
        # this card, so the one place offering Cancel was the one place with no stage. The exit is
        # now honoured with no stage at all (`is_search_cancel`, in the dispatcher) and routed
        # before the classifier in `graph.py`, so the claim is finally true as written.
        "cancelable": True,
        "addCollectionId": str(result.get("addCollectionId") or "") or None,
        "addCollectionName": str(result.get("addCollectionName") or "") or None,
    }


def _web_card(result: dict[str, Any]) -> dict[str, Any]:
    """Terminal: a read-only TMDB preview card (never auto-adds) + clear the workflow (AC10)."""
    return {
        **_LIFECYCLE_RESET,
        **_SEARCH_RESET,
        "messages": [
            AIMessage(
                content=f'Here\'s "{result.get("title")}" from TMDB. '
                "You can open it on TMDB or add it to a collection.",
                tool_calls=[
                    {
                        "name": RENDER_MOVIE_CARD,
                        "args": _web_card_props(result),
                        "id": f"search-web-{result.get('sourceId')}",
                    }
                ],
            )
        ],
    }


def _add_target_fields(add_target: dict[str, Any] | None) -> dict[str, Any]:
    """The `addCollectionId`/`addCollectionName` to stamp on web results from a scoped collection.

    Absent ⇒ both null (the card's add falls back to the user's default collection / create).
    """
    if not add_target:
        return {"addCollectionId": None, "addCollectionName": None}
    return {
        "addCollectionId": str(add_target.get("collectionId") or "") or None,
        "addCollectionName": str(add_target.get("name") or "") or None,
    }


def _exit() -> dict[str, Any]:
    return {
        **_LIFECYCLE_RESET,
        **_SEARCH_RESET,
        "messages": [AIMessage(content="Okay — exited search.")],
    }


def _scope_buttons(query: str) -> dict[str, Any]:
    """>1 collection, none resolvable → ask where to search (AC4)."""
    return _selection(
        f'Where should I look for "{query}"?',
        [
            {"label": "Search a collection", "value": SCOPE_A_COLLECTION, "kind": "scope"},
            {"label": "Search the web", "value": SCOPE_THE_WEB, "kind": "scope"},
        ],
        call_id="search-scope",
        search_stage="awaiting_scope",
        search_query=query,
        search_results=[],
    )


def _collection_buttons(query: str, collections: list[dict[str, Any]]) -> dict[str, Any]:
    """Offer the user's collections as buttons (AC5); the client caps at 5 + view more."""
    options = [
        {"label": str(c.get("name") or ""), "value": str(c.get("name") or ""), "kind": "collection"}
        for c in collections
        if c.get("name")
    ]
    return _selection(
        "Which collection should I search?",
        options,
        call_id="search-collections",
        search_stage="awaiting_collection",
        search_query=query,
        search_results=[],
    )


def build_search_node(
    *,
    list_collections: ListCollectionsFn,
    search_collections: SearchCollectionsFn,
    web_search: WebSearchFn,
) -> Any:
    """Build the unified search node from injected downscoped reads (movie-mcp) + web search."""

    async def _run_owned(
        query: str, collections: list[dict[str, Any]], preferred: dict[str, Any] | None
    ) -> dict[str, Any]:
        """Search EVERY collection in one call and offer the matches grouped by collection (112).

        `preferred` (named → current → default → only, resolved by the caller exactly as before
        112) only decides which group comes first; `search_scope` records it as the web add target.
        """
        preferred_id = str(preferred.get("collectionId") or "") if preferred else ""
        preferred_name = str(preferred.get("name") or "") if preferred else ""
        default = next((c for c in collections if c.get("isDefault")), None)
        default_id = str(default.get("collectionId") or "") if default else ""

        entries = await search_collections(normalize_title(query) or query)
        readable = [e for e in entries if e.get("status") != "unavailable"]
        missing = [str(e.get("name") or "") for e in entries if e.get("status") == "unavailable"]
        # FR-018: what counts as a match is unchanged — the same article-insensitive post-filter
        # of mc-service's first page, now applied to each collection's page.
        filtered = [
            {
                **e,
                "items": [
                    m
                    for m in (e.get("items") or [])
                    if titles_match(query, str(m.get("title", "")))
                ],
            }
            for e in readable
        ]
        ordered = order_collection_groups(filtered, preferred_id or None, default_id or None)
        results = [
            {
                "title": str(m.get("title") or ""),
                "year": m.get("year"),
                "collectionId": str(e.get("collectionId") or ""),
                "collectionName": str(e.get("name") or ""),
                "movieId": str(m.get("movieId") or ""),
                "kind": "owned",
                "value": _owned_value(m, str(e.get("name") or "")),
            }
            for e in ordered
            for m in e["items"]
        ]
        groups = [
            {
                "key": str(e.get("collectionId") or ""),
                "title": str(e.get("name") or ""),
                "hasMore": bool(e.get("hasMore", False)),
            }
            for e in ordered
        ]
        # FR-016: a collection that could not be searched is NAMED, never silently left out.
        missing_note = (
            f" I couldn't search {_quoted_names(missing)} just now, so these results may be "
            "incomplete."
            if missing
            else ""
        )
        state: dict[str, Any] = {
            "search_stage": "awaiting_pick",
            "search_scope": preferred_id,
            "search_query": query,
            "search_results": results,
        }

        if entries and not readable:
            # Nothing could be read — never claim "no matches" for collections never searched.
            return _selection(
                f"I couldn't search your collections just now, so I can't tell whether you have "
                f'"{query}". Want to try the web?',
                _control_options(on_web=False),
                call_id="search-unavailable",
                **state,
            )

        if not results:
            if missing:
                lead = f'I couldn\'t find "{query}" in the collections I could search.'
            elif preferred_name:
                lead = (
                    f'I couldn\'t find "{query}" in "{preferred_name}" — none of your collections '
                    "has it."
                )
            else:
                lead = f'None of your collections has "{query}".'
            return _selection(
                f"{lead}{missing_note} Want to look elsewhere?",
                _control_options(on_web=False),
                call_id="search-none",
                **state,
            )

        # New Scope 1 (013): ANY owned result(s) — even exactly one — are offered as buttons (+ the
        # control buttons); never auto-navigate (navigation happens only on a tap, awaiting_pick).
        parts: list[str] = []
        if preferred_id and all(g["key"] != preferred_id for g in groups):
            # FR-011: say the preferred collection had nothing BEFORE listing the others.
            parts.append(
                f'I couldn\'t find "{query}" in "{preferred_name}", but I found it elsewhere.'
            )
        if len(results) == 1:
            only = results[0]
            parts.append(
                f'I found "{_result_label(only)}" in "{only["collectionName"]}". '
                "Open it, or search the web?"
            )
        else:
            listing = "; ".join(
                f"{e['name']}: " + ", ".join(_result_label(m) for m in e["items"][:_BUTTON_CAP])
                for e in ordered
            )
            parts.append(f'I found matches for "{query}" — {listing}. Which one?')
        # FR-012 / SC-010: say so whenever a collection has more matches than are shown.
        parts.extend(
            f'There are more matches in "{g["title"]}" than shown — try a fuller title.'
            for g in groups
            if g["hasMore"]
        )
        return _selection(
            " ".join(parts) + missing_note,
            _result_options(results) + _control_options(on_web=False),
            call_id="search-pick",
            groups=groups,
            **state,
        )

    async def _run_web(
        query: str, year: int | None = None, *, add_target: dict[str, Any] | None = None
    ) -> dict[str, Any]:
        # `add_target` is the collection the search was scoped to (013 Inc5 Bug 1); it is stamped
        # onto every web result so the preview card's "add to collection" targets it.
        add_fields = _add_target_fields(add_target)
        out = await web_search(query, year)
        results = list(out.get("results") or []) if isinstance(out, dict) else []
        if not results:
            return _selection(
                f'I couldn\'t find "{query}" on TMDB either. What next?',
                _control_options(on_web=True),
                call_id="search-web-none",
                search_stage="awaiting_pick",
                search_scope="web",
                search_query=query,
                search_results=[],
            )
        if len(results) == 1:
            return _web_card({**results[0], **add_fields})
        stored = [
            {
                "title": str(r.get("title") or ""),
                "year": r.get("year"),
                "sourceId": str(r.get("sourceId") or ""),
                "posterUrl": r.get("posterUrl"),
                "overview": str(r.get("overview") or ""),
                "kind": "web",
                **add_fields,
            }
            for r in results
        ]
        listed = ", ".join(_result_label(r) for r in stored[:_BUTTON_CAP])
        return _selection(
            f'TMDB has a few matches for "{query}": {listed}. Which one?',
            _result_options(stored) + _control_options(on_web=True),
            call_id="search-web-pick",
            search_stage="awaiting_pick",
            search_scope="web",
            search_query=query,
            search_results=stored,
        )

    async def search(state: dict[str, Any]) -> dict[str, Any]:
        text = _last_user_text(state.get("messages", []))
        stage = str(state.get("search_stage") or "")
        query = str(state.get("search_query") or "")
        low = text.casefold().strip()

        # The canonical cancel control — honoured whatever the stage, INCLUDING no stage at all
        # (050 FR-001 / item #149). The stage guard used to cover this line, and that is precisely
        # what broke: `_web_card` clears the workflow BEFORE rendering the card, so by the time the
        # member can press Cancel there is no stage and the control fell through to the fresh-search
        # branch as a movie title — answering them with `I couldn't find "exit search" in your
        # "<their collection>" collection. Want to look elsewhere?`, a real read, and a re-offer of
        # the very workflow they were leaving.
        if is_search_cancel(text):
            return _exit()
        # The looser synonyms stay gated on a live stage: they are too ambiguous to route without
        # one ("cancel" belongs to the import and organize workflows just as much as to this one).
        if stage and (CTRL_EXIT in low or low in _STAGE_CANCEL_REPLIES):
            return _exit()

        if stage == "awaiting_scope":
            if "web" in low:
                return await _run_web(query)
            if "collection" in low or low == "a collection":
                collections = await list_collections()
                return _collection_buttons(query, collections)
            return _scope_buttons(query)

        if stage == "awaiting_collection":
            collections = await list_collections()
            chosen = next(
                (c for c in collections if str(c.get("name", "")).casefold() == low), None
            ) or next(
                (
                    c
                    for c in collections
                    if (n := str(c.get("name", "")).casefold()) and len(n) >= 2 and n in low
                ),
                None,
            )
            if chosen is not None:
                return await _run_owned(query, collections, chosen)
            return _collection_buttons(query, collections)

        if stage == "awaiting_pick":
            if low in {SCOPE_THE_WEB, "the web", "web"}:
                # Going to the web AFTER searching a specific collection → carry that collection as
                # the add target so the preview card adds to it, not the default (013 Inc5 Bug 1).
                scope_cid = str(state.get("search_scope") or "")
                add_target: dict[str, Any] | None = None
                if scope_cid and scope_cid != "web":
                    add_target = next(
                        (
                            c
                            for c in await list_collections()
                            if str(c.get("collectionId")) == scope_cid
                        ),
                        None,
                    )
                return await _run_web(query, add_target=add_target)
            if low in {CTRL_ANOTHER, SCOPE_A_COLLECTION, "another collection", "a collection"}:
                collections = await list_collections()
                return _collection_buttons(query, collections)
            results = list(state.get("search_results") or [])
            # 112 US2: an exact posted value first (a tap names one copy), then the shared
            # resolver — never guessing between two copies of the same film.
            pick = resolve_search_pick(text, results)
            if pick is not None:
                if pick.get("kind") == "web":
                    return _web_card(pick)
                return _navigate(str(pick.get("collectionId") or ""), pick)
            # Unresolvable reply → re-offer the same buttons (never guess).
            on_web = str(state.get("search_scope") or "") == "web"
            return _selection(
                "Sorry, I didn't catch which one. Please pick a button.",
                _result_options(results) + _control_options(on_web=on_web),
                call_id="search-repick",
                groups=_groups_from_results(results),
                search_stage="awaiting_pick",
                search_scope=str(state.get("search_scope") or ""),
                search_query=query,
                search_results=results,
            )

        # ── fresh search (stage == "") ──────────────────────────────────────────────────────
        extraction = _extract_search(text)
        title = str(extraction.get("title") or "").strip()
        if not title:
            return {
                **_LIFECYCLE_RESET,
                **_SEARCH_RESET,
                "messages": [AIMessage(content="What movie would you like to search for?")],
            }
        collections = await list_collections()
        if not collections:  # AC5: nothing owned → straight to the web
            return await _run_web(title, extraction.get("year"))
        # The bare form — "open Dune in Favorites", no trailing "collection" — is only resolvable
        # once the member's real collection names are known, so it happens here rather than in the
        # pure extraction above. Without it the whole phrase stays the title and the assistant
        # asks where to look for "Dune in Favorites", which reads as not having understood.
        if not extraction.get("collection_ref"):
            title, peeled = split_trailing_collection(title, collections)
            if peeled:
                extraction = {**extraction, "title": title, "collection_ref": peeled}
        # FR-002: the preferred collection is resolved exactly as before 112; None (>1 collection,
        # nothing named/on screen, no default) now means "no first group", not a scope question.
        preferred = _resolve_scope_collection(extraction, state.get("ui_snapshot"), collections)
        return await _run_owned(title, collections, preferred)

    return search
