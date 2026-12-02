"""013 US7 — unified search workflow state machine (pure code; fixes Bug 1 + Bug 2).

Collection resolution (Bug 1), multi-result disambiguation (Bug 2), web fallback + preview card,
control buttons, and "exit search" — all verified with stubbed reads (no LLM, no golden surface).
"""

from typing import Any

import pytest
from langchain_core.messages import AIMessage, HumanMessage

from src.nodes.search import (
    CTRL_EXIT,
    SCOPE_THE_WEB,
    build_search_node,
)
from src.tools.generative_ui_tools import RENDER_MOVIE_CARD, RENDER_SELECTION
from src.tools.ui_action_tools import NAVIGATE_TO_MOVIE
from tests.fixtures.search_stubs import search_collections_over


def _collections(colls: list[dict[str, Any]]):
    async def f() -> list[dict[str, Any]]:
        return colls

    return f


def _movies(by_cid: dict[str, list[dict[str, Any]]]):
    async def f(cid: str, term: str) -> list[dict[str, Any]]:
        items = by_cid.get(cid, [])
        if not term:
            return items
        low = term.casefold()
        return [m for m in items if low in str(m.get("title", "")).casefold()]

    return f


def _web(results: list[dict[str, Any]]):
    async def f(query: str, year: int | None) -> dict[str, Any]:
        return {"results": results}

    return f


def _node(colls, by_cid=None, web=None):
    # 112: the node's owned read is `search_collections`; these pre-112 tests keep their
    # per-collection fixtures through the adapter (tests/fixtures/search_stubs.py).
    return build_search_node(
        list_collections=_collections(colls),
        search_collections=search_collections_over(_collections(colls), _movies(by_cid or {})),
        web_search=_web(web or []),
    )


def _state(text: str, **extra: Any) -> dict[str, Any]:
    return {"messages": [HumanMessage(content=text)], **extra}


def _tool_call(result: dict[str, Any]) -> dict[str, Any]:
    msg = result["messages"][-1]
    assert isinstance(msg, AIMessage)
    return msg.tool_calls[0]


def _selection_values(result: dict[str, Any]) -> list[str]:
    call = _tool_call(result)
    assert call["name"] == RENDER_SELECTION
    return [o["value"] for o in call["args"]["options"]]


def _assert_owned_result(out: dict[str, Any], *, cid: str, title: str) -> None:
    """A fresh owned search now offers result(s) as BUTTONS (013 Inc5 New Scope 1) — even exactly
    one — so assert the result button + the searched collection (`search_scope`), not a direct
    navigate. Navigation happens only when the user taps a result."""
    call = _tool_call(out)
    assert call["name"] == RENDER_SELECTION
    assert out["search_scope"] == cid
    assert out["search_stage"] == "awaiting_pick"
    assert any(title.casefold() in str(o["value"]).casefold() for o in call["args"]["options"])


# ── Bug 1: a generic "my collection" resolves to ONE collection (default/current/only) ──────


@pytest.mark.asyncio
async def test_generic_collection_resolves_to_default_not_all():
    colls = [
        {"collectionId": "c1", "name": "Sci-Fi", "isDefault": True},
        {"collectionId": "c2", "name": "Horror"},
    ]
    by_cid = {"c1": [{"movieId": "m1", "title": "Avatar", "year": 2009}], "c2": []}
    node = _node(colls, by_cid)
    result = await node(_state("show me avatar in my collection"))
    # one match in the default collection → offered as a button, scoped to c1 (no summing across
    # collections; New Scope 1 — even a single result is a button, not an auto-navigate)
    _assert_owned_result(result, cid="c1", title="Avatar")


@pytest.mark.asyncio
async def test_bare_search_uses_current_screen_collection_over_default():
    # Bug 1: while VIEWING a non-default collection, a bare "look up X" (no named collection, no
    # explicit "this") must search the ON-SCREEN collection — not silently fall to the default.
    colls = [
        {"collectionId": "c1", "name": "Movie Collection", "isDefault": True},
        {"collectionId": "c2", "name": "Wish List"},
    ]
    by_cid = {
        "c1": [{"movieId": "m1", "title": "Avatar", "year": 2009}],
        "c2": [{"movieId": "m2", "title": "Avatar", "year": 2009}],
    }
    node = _node(colls, by_cid)
    snap = {"current_screen": "collection", "collection_id": "c2"}
    out = await node(_state("look up Avatar", ui_snapshot=snap))
    _assert_owned_result(out, cid="c2", title="Avatar")  # current screen c2, NOT default c1


@pytest.mark.asyncio
async def test_bare_search_on_home_screen_falls_to_default():
    # Regression guard for the Bug 1 fix: with no on-screen collection (home), a bare search still
    # falls back to the default collection.
    colls = [
        {"collectionId": "c1", "name": "Movie Collection", "isDefault": True},
        {"collectionId": "c2", "name": "Wish List"},
    ]
    by_cid = {"c1": [{"movieId": "m1", "title": "Avatar", "year": 2009}], "c2": []}
    node = _node(colls, by_cid)
    out = await node(_state("look up Avatar", ui_snapshot={"current_screen": "home"}))
    _assert_owned_result(out, cid="c1", title="Avatar")  # home → default


@pytest.mark.asyncio
async def test_single_owned_result_offers_buttons_not_auto_navigate():
    # 013 Inc5 New Scope 1: exactly ONE owned match is offered as a button + the control buttons
    # ("Search the web", "Exit search" — 112 retired "Search another collection"), NOT
    # auto-opened. The user navigates only by tapping the result (awaiting_pick is unchanged).
    colls = [{"collectionId": "c1", "name": "Sci-Fi", "isDefault": True}]
    by_cid = {"c1": [{"movieId": "m1", "title": "Avatar", "year": 2009}]}
    out = await _node(colls, by_cid)(_state("find Avatar"))
    call = _tool_call(out)
    assert call["name"] == RENDER_SELECTION
    labels = [o["label"] for o in call["args"]["options"]]
    assert "Avatar (2009)" in labels
    # 112 US3 (FR-009): the retired single-collection control is never offered
    assert "Search another collection" not in labels
    assert "Search the web" in labels
    assert "Exit search" in labels
    # Tapping the single result navigates (the pick path still opens the movie).
    picked = await _node(colls, by_cid)(
        _state(
            "Avatar (2009)",
            search_stage="awaiting_pick",
            search_scope="c1",
            search_query="Avatar",
            search_results=out["search_results"],
        )
    )
    pick_call = _tool_call(picked)
    assert pick_call["name"] == NAVIGATE_TO_MOVIE
    assert pick_call["args"] == {"collectionId": "c1", "movieId": "m1"}


@pytest.mark.asyncio
async def test_existence_question_extracts_title_and_offers_result():
    # 013 Inc5 concern: "do I have X in my <Name> collection" now routes to SEARCH (was query). The
    # node must strip the existence lead-in so the title isolates ("Avatar") — not search the
    # literal phrase "do I have Avatar" (which matches nothing) — and the hit is offered as a
    # button.
    colls = [
        {"collectionId": "c1", "name": "Sci-Fi", "isDefault": True},
        {"collectionId": "c2", "name": "Horror"},
    ]
    by_cid = {"c1": [{"movieId": "m1", "title": "Avatar", "year": 2009}], "c2": []}
    node = _node(colls, by_cid)
    out = await node(_state("do I have Avatar in my Sci-Fi collection"))
    _assert_owned_result(out, cid="c1", title="Avatar")


@pytest.mark.asyncio
async def test_is_x_in_my_collection_extracts_title():
    # "is X in my collection" is an existence check → search; strip the "is" lead-in to isolate X.
    colls = [{"collectionId": "c1", "name": "Sci-Fi", "isDefault": True}]
    by_cid = {"c1": [{"movieId": "m1", "title": "Inception", "year": 2010}]}
    node = _node(colls, by_cid)
    out = await node(_state("is Inception in my collection"))
    _assert_owned_result(out, cid="c1", title="Inception")


@pytest.mark.asyncio
async def test_named_collection_is_searched():
    colls = [
        {"collectionId": "c1", "name": "Sci-Fi", "isDefault": True},
        {"collectionId": "c2", "name": "Horror"},
    ]
    by_cid = {"c2": [{"movieId": "m9", "title": "Hereditary", "year": 2018}]}
    node = _node(colls, by_cid)
    result = await node(_state("find Hereditary in my Horror collection"))
    _assert_owned_result(result, cid="c2", title="Hereditary")


@pytest.mark.asyncio
async def test_more_than_one_collection_none_resolvable_searches_all_without_scope_question():
    # 112 (research R4) supersedes the pre-112 scope question this test used to pin: with >1
    # collection and none resolvable, every collection is searched in the same turn — there is no
    # "search a collection" step left to ask about. Still a guard: it fails if the question returns.
    colls = [
        {"collectionId": "c1", "name": "Sci-Fi"},  # no default, >1 → can't resolve generic
        {"collectionId": "c2", "name": "Horror"},
    ]
    node = _node(colls, {"c1": [], "c2": []})
    result = await node(_state("search for Dune"))
    values = _selection_values(result)
    assert "search a collection" not in values and SCOPE_THE_WEB in values
    assert result["search_stage"] == "awaiting_pick"
    assert result["search_query"] == "Dune"


@pytest.mark.asyncio
async def test_zero_collections_goes_straight_to_web():
    web = [{"title": "Dune", "year": 2021, "sourceId": "tmdb:438631"}]
    node = _node([], {}, web)
    result = await node(_state("search for Dune"))
    # single web result → preview card
    call = _tool_call(result)
    assert call["name"] == RENDER_MOVIE_CARD
    assert call["args"]["source"] == "tmdb"


# ── Bug 2: multiple matches DISAMBIGUATE (never auto-open the first) ─────────────────────────


@pytest.mark.asyncio
async def test_multiple_matches_show_result_buttons_no_autopick():
    colls = [{"collectionId": "c1", "name": "Sci-Fi", "isDefault": True}]
    by_cid = {
        "c1": [
            {"movieId": "m1", "title": "Avatar", "year": 2009},
            {"movieId": "m2", "title": "Avatar: The Way of Water", "year": 2022},
        ]
    }
    node = _node(colls, by_cid)
    result = await node(_state("navigate to Avatar in movie collection"))
    call = _tool_call(result)
    assert call["name"] == RENDER_SELECTION  # buttons, NOT navigate_to_movie
    values = call["args"]["options"]
    labels = [o["label"] for o in values if o["kind"] == "movie"]
    assert "Avatar (2009)" in labels and "Avatar: The Way of Water (2022)" in labels
    # 112 US2 (research R6): an owned button POSTS "<Title> (<Year>) in <Collection>"
    posted = [o["value"] for o in values if o["kind"] == "movie"]
    assert posted == ["Avatar (2009) in Sci-Fi", "Avatar: The Way of Water (2022) in Sci-Fi"]
    assert result["search_stage"] == "awaiting_pick"


@pytest.mark.asyncio
async def test_awaiting_pick_year_disambiguates_to_navigate():
    colls = [{"collectionId": "c1", "name": "Sci-Fi", "isDefault": True}]
    results = [
        {"title": "Avatar", "year": 2009, "collectionId": "c1", "movieId": "m1", "kind": "owned"},
        {"title": "Avatar", "year": 2022, "collectionId": "c1", "movieId": "m2", "kind": "owned"},
    ]
    node = _node(colls)
    out = await node(
        _state(
            "the 2022 one",
            search_stage="awaiting_pick",
            search_scope="c1",
            search_query="Avatar",
            search_results=results,
        )
    )
    call = _tool_call(out)
    assert call["name"] == NAVIGATE_TO_MOVIE
    assert call["args"]["movieId"] == "m2"


# ── US8 article-insensitivity inside the search flow ────────────────────────────────────────


@pytest.mark.asyncio
async def test_article_insensitive_owned_match():
    colls = [{"collectionId": "c1", "name": "Animated", "isDefault": True}]
    by_cid = {"c1": [{"movieId": "m1", "title": "The Secret of NIMH", "year": 1982}]}
    node = _node(colls, by_cid)
    result = await node(_state("show me secret of nimh in this collection"))
    _assert_owned_result(result, cid="c1", title="Secret of NIMH")


# ── web fallback + control buttons + exit ───────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_no_owned_results_offers_control_buttons():
    colls = [{"collectionId": "c1", "name": "Sci-Fi", "isDefault": True}]
    node = _node(colls, {"c1": []})
    result = await node(_state("find Nonexistent Movie"))
    values = _selection_values(result)
    assert SCOPE_THE_WEB in values and CTRL_EXIT in values
    assert result["search_stage"] == "awaiting_pick"


@pytest.mark.asyncio
async def test_search_the_web_from_pick_then_web_card_has_tmdb_url():
    colls = [{"collectionId": "c1", "name": "Sci-Fi", "isDefault": True}]
    web = [{"title": "Coherence", "year": 2013, "sourceId": "tmdb:264644"}]
    node = _node(colls, {"c1": []}, web)
    out = await node(
        _state(
            SCOPE_THE_WEB,
            search_stage="awaiting_pick",
            search_scope="c1",
            search_query="Coherence",
            search_results=[],
        )
    )
    call = _tool_call(out)
    assert call["name"] == RENDER_MOVIE_CARD
    assert call["args"]["url"] == "https://www.themoviedb.org/movie/264644"
    assert call["args"]["addable"] is True
    assert call["args"]["movieId"] is None  # read-only preview, not in a collection


@pytest.mark.asyncio
async def test_web_card_from_pick_carries_searched_collection_as_add_target():
    # 013 Inc5 Bug 1: searching the web AFTER an owned search in a specific collection → the
    # preview card's "add to collection" must target THAT collection (Wish List), not the default
    # (the live bug added Harry Potter to "Movie Collection" instead of the current "Wish List").
    colls = [
        {"collectionId": "c1", "name": "Movie Collection", "isDefault": True},
        {"collectionId": "c2", "name": "Wish List"},
    ]
    web = [{"title": "Harry Potter", "year": 2001, "sourceId": "tmdb:671"}]
    node = _node(colls, {"c2": []}, web)
    out = await node(
        _state(
            SCOPE_THE_WEB,
            search_stage="awaiting_pick",
            search_scope="c2",
            search_query="Harry Potter",
            search_results=[],
        )
    )
    card = _tool_call(out)
    assert card["name"] == RENDER_MOVIE_CARD
    assert card["args"]["addCollectionId"] == "c2"
    assert card["args"]["addCollectionName"] == "Wish List"


@pytest.mark.asyncio
async def test_web_card_pick_preserves_searched_collection_add_target():
    # The multi-result web pick path must ALSO carry the add target through to the chosen card.
    colls = [
        {"collectionId": "c1", "name": "Movie Collection", "isDefault": True},
        {"collectionId": "c2", "name": "Wish List"},
    ]
    web = [
        {"title": "Harry Potter and the Philosopher's Stone", "year": 2001, "sourceId": "tmdb:671"},
        {"title": "Harry Potter and the Chamber of Secrets", "year": 2002, "sourceId": "tmdb:672"},
    ]
    node = _node(colls, {"c2": []}, web)
    listed = await node(
        _state(
            SCOPE_THE_WEB,
            search_stage="awaiting_pick",
            search_scope="c2",
            search_query="Harry Potter",
            search_results=[],
        )
    )
    assert _tool_call(listed)["name"] == RENDER_SELECTION
    picked = await node(
        _state(
            "Harry Potter and the Philosopher's Stone (2001)",
            search_stage="awaiting_pick",
            search_scope="web",
            search_query="Harry Potter",
            search_results=listed["search_results"],
        )
    )
    card = _tool_call(picked)
    assert card["name"] == RENDER_MOVIE_CARD
    assert card["args"]["addCollectionId"] == "c2"
    assert card["args"]["addCollectionName"] == "Wish List"


@pytest.mark.asyncio
async def test_web_card_with_no_collection_context_has_no_add_target():
    # Zero collections → web card carries no add target (the add falls back to default/create).
    node = _node([], {}, [{"title": "Dune", "year": 2021, "sourceId": "tmdb:438631"}])
    card = _tool_call(await node(_state("find Dune")))
    assert card["name"] == RENDER_MOVIE_CARD
    assert card["args"]["addCollectionId"] is None
    assert card["args"]["addCollectionName"] is None


@pytest.mark.asyncio
async def test_exit_search_clears_workflow():
    node = _node([{"collectionId": "c1", "name": "Sci-Fi", "isDefault": True}])
    out = await node(
        _state(
            CTRL_EXIT,
            search_stage="awaiting_pick",
            search_scope="c1",
            search_query="Avatar",
            search_results=[],
        )
    )
    assert out["search_stage"] == ""
    assert out["search_results"] == []
    # plain assistant message, no tool call
    assert isinstance(out["messages"][-1], AIMessage)
    assert not out["messages"][-1].tool_calls


@pytest.mark.asyncio
async def test_legacy_awaiting_collection_stage_is_a_fresh_search():
    # 112 (data-model.md): `awaiting_collection` is retired. A checkpoint still holding it treats
    # the next message as a fresh search across every collection — never a collection picker.
    colls = [
        {"collectionId": "c1", "name": "Sci-Fi"},
        {"collectionId": "c2", "name": "Horror"},
    ]
    by_cid = {"c2": [{"movieId": "m9", "title": "Hereditary", "year": 2018}]}
    node = _node(colls, by_cid)
    out = await node(
        _state("find Hereditary", search_stage="awaiting_collection", search_query="Dune")
    )
    assert out["search_stage"] == "awaiting_pick"
    assert out["search_query"] == "Hereditary"
    call = _tool_call(out)
    assert [o["group"] for o in call["args"]["options"] if o["kind"] == "movie"] == ["c2"]


# ── gap coverage: secondary transitions of the state machine ────────────────────────────────


@pytest.mark.asyncio
async def test_fresh_empty_title_asks_what_movie():
    # A search verb with no movie after it reduces to an empty title → ask, don't search.
    node = _node([{"collectionId": "c1", "name": "Sci-Fi", "isDefault": True}], {"c1": []})
    out = await node(_state("search for "))
    msg = out["messages"][-1]
    assert not msg.tool_calls
    assert "what movie" in str(msg.content).lower()
    assert out["search_stage"] == ""


@pytest.mark.asyncio
async def test_only_collection_used_when_no_default():
    # AC: with exactly one collection (no default), a generic search uses that one.
    colls = [{"collectionId": "c1", "name": "Sci-Fi"}]  # the only collection, not default
    by_cid = {"c1": [{"movieId": "m1", "title": "Avatar", "year": 2009}]}
    out = await _node(colls, by_cid)(_state("find Avatar"))
    _assert_owned_result(out, cid="c1", title="Avatar")


@pytest.mark.asyncio
async def test_web_no_results_offers_on_web_controls():
    colls = [{"collectionId": "c1", "name": "Sci-Fi", "isDefault": True}]
    node = _node(colls, {"c1": []}, web=[])  # nothing owned, nothing on TMDB
    out = await node(
        _state(
            SCOPE_THE_WEB,
            search_stage="awaiting_pick",
            search_scope="c1",
            search_query="Nope",
            search_results=[],
        )
    )
    values = _selection_values(out)
    assert "search my collections" in values and CTRL_EXIT in values  # on-web set (112 R8)
    assert out["search_scope"] == "web"


@pytest.mark.asyncio
async def test_web_multiple_results_then_pick_renders_card():
    # The kind="web" pick branch: multiple TMDB results → buttons → pick one → preview card (US10).
    colls = [{"collectionId": "c1", "name": "Sci-Fi", "isDefault": True}]
    web = [
        {"title": "The Matrix", "year": 1999, "sourceId": "tmdb:603"},
        {"title": "The Matrix Reloaded", "year": 2003, "sourceId": "tmdb:604"},
    ]
    node = _node(colls, {"c1": []}, web)
    out = await node(
        _state(
            SCOPE_THE_WEB,
            search_stage="awaiting_pick",
            search_scope="c1",
            search_query="The Matrix",
            search_results=[],
        )
    )
    call = _tool_call(out)
    assert call["name"] == RENDER_SELECTION  # >1 web results → buttons, not an auto-card
    assert out["search_scope"] == "web" and out["search_stage"] == "awaiting_pick"
    assert "The Matrix (1999)" in [o["value"] for o in call["args"]["options"]]
    # pick the 1999 one → its TMDB preview card with the US10 link
    picked = await node(
        _state(
            "The Matrix (1999)",
            search_stage="awaiting_pick",
            search_scope="web",
            search_query="The Matrix",
            search_results=out["search_results"],
        )
    )
    card = _tool_call(picked)
    assert card["name"] == RENDER_MOVIE_CARD
    assert card["args"]["source"] == "tmdb"
    assert card["args"]["url"] == "https://www.themoviedb.org/movie/603"


@pytest.mark.asyncio
async def test_awaiting_pick_unresolved_reoffers_buttons():
    colls = [{"collectionId": "c1", "name": "Sci-Fi", "isDefault": True}]
    results = [
        {"title": "Avatar", "year": 2009, "collectionId": "c1", "movieId": "m1", "kind": "owned"},
        {"title": "Avatar", "year": 2022, "collectionId": "c1", "movieId": "m2", "kind": "owned"},
    ]
    out = await _node(colls)(
        _state(
            "uhh what",
            search_stage="awaiting_pick",
            search_scope="c1",
            search_query="Avatar",
            search_results=results,
        )
    )
    assert _tool_call(out)["name"] == RENDER_SELECTION  # no guess
    assert out["search_stage"] == "awaiting_pick"  # still waiting on a pick


@pytest.mark.asyncio
async def test_exit_at_awaiting_scope_clears_workflow():
    node = _node([{"collectionId": "c1", "name": "A"}, {"collectionId": "c2", "name": "B"}])
    out = await node(_state(CTRL_EXIT, search_stage="awaiting_scope", search_query="Dune"))
    assert out["search_stage"] == ""
    assert not out["messages"][-1].tool_calls


# ── 047 US5 (T086/T088): a cancel action on the web search card ──────────────────────────────
#
# The terminal web-result card leaves the member with an add-or-nothing choice and no way to say
# "not that one" from the card itself. `cancelable` adds one — emitted ONLY by that card, so
# look-up-only previews and in-collection cards are unaffected (FR-032).
#
# `_web_card` clears the search workflow via _SEARCH_RESET before rendering. 047 read that as
# "cancelling is therefore only an acknowledgement, not a state transition" — and drew the wrong
# conclusion from a correct observation (050 / item #149): if the stage is already gone, then a
# control gated on a live stage is UNREACHABLE from this card. The clearing is the bug's cause,
# not its excuse. The tests below now drive the dispatcher rather than `_exit()`, so they can
# tell a working route from a broken one.


def _web_result() -> dict[str, Any]:
    return {
        "sourceId": "tmdb:603",
        "title": "The Matrix",
        "year": 1999,
        "posterUrl": None,
        "genres": ["Action"],
        "overview": "A hacker learns the truth.",
    }


def test_cancelable_is_emitted_by_the_terminal_web_card() -> None:
    from src.nodes.search import _web_card_props

    assert _web_card_props(_web_result())["cancelable"] is True


def test_cancelable_is_absent_from_other_movie_cards() -> None:
    """FR-032: only the web card offers cancel — other emitters keep their current shape."""
    from src.proposals import EnrichedMovieCandidate
    from src.tools.generative_ui_tools import render_movie_card

    candidate = EnrichedMovieCandidate(
        sourceId="tmdb:603", title="The Matrix", year=1999, overview="", genres=[], posterUrl=None
    )
    # A look-up-only preview and an in-collection card both default to NOT cancelable.
    assert render_movie_card(candidate).get("cancelable") is False
    assert (
        render_movie_card(candidate, movie_id="m1", collection_id="c1").get("cancelable") is False
    )


@pytest.mark.asyncio
async def test_cancel_no_writes_produces_an_acknowledgement_and_zero_write_calls() -> None:
    """047 FR-033/FR-034 + 050 FR-002/003/004/007: cancelling FROM THE CARD ends the search.

    050 (item #149) rewrote this test. It used to call `_exit()` directly — which asserted that the
    exit function behaves, and never that pressing Cancel REACHES it. `_exit()` was always correct;
    the route to it was not, and the test could not tell the difference. So the bug shipped green.

    It now drives the node through its real dispatcher in the state the terminal card leaves
    behind: NO search stage. That is the condition the member is actually in when the Cancel button
    is on screen.
    """
    from src.nodes.search import CTRL_EXIT

    reads: list[tuple[str, str]] = []

    async def list_collections() -> list[dict[str, Any]]:
        return [{"collectionId": "wish", "name": "Wish List", "isDefault": True}]

    async def list_movies(cid: str, term: str) -> list[dict[str, Any]]:
        reads.append((cid, term))
        return []

    async def web_search(query: str, _year: int | None) -> dict[str, Any]:
        reads.append(("web", query))
        return {"results": []}

    node = build_search_node(
        list_collections=list_collections,
        search_collections=search_collections_over(list_collections, list_movies),
        web_search=web_search,
    )
    out = await node(_state(CTRL_EXIT))  # no search_stage — the terminal-card condition

    # An acknowledgement, not silence.
    assert out["messages"], "cancelling must acknowledge, not end the turn silently"
    content = str(out["messages"][-1].content)
    assert content.strip(), "cancelling produced an empty reply"

    # FR-003: a cancel is a READ-NOTHING turn. The bug issued list_movies("wish", "exit search").
    assert reads == [], f"cancelling performed a search: {reads}"

    # FR-007: ZERO tool calls of any kind — not merely zero writes. The bug emitted a
    # render_selection, which is what re-offered the search the member was trying to leave.
    for message in out["messages"]:
        calls = getattr(message, "tool_calls", None) or []
        assert not calls, f"cancelling emitted tool calls: {[c['name'] for c in calls]}"

    # FR-004: the member's control value is never echoed back as something we looked for, and no
    # collection is named — those two together ARE the reported message.
    assert CTRL_EXIT not in content.casefold()
    assert "wish list" not in content.casefold()
    assert "couldn't find" not in content.casefold()

    # The workflow is cleared, so the NEXT message is a fresh request (FR-006).
    assert out["search_stage"] == ""
    assert out["search_results"] == []
    assert out["pending_proposal"] is None
    # The canonical value the card's Cancel button posts — see contracts/search-cancel-control.md.
    assert CTRL_EXIT == "exit search"


@pytest.mark.asyncio
async def test_cancel_still_exits_mid_search() -> None:
    """The in-stage control must keep working — 050 widens the guard, it must not narrow it."""
    node = _node(
        [{"collectionId": "c1", "name": "Sci-Fi", "isDefault": True}],
        by_cid={"c1": []},
    )
    for text in ("exit search", "cancel", "never mind"):
        out = await node(
            _state(text, search_stage="awaiting_pick", search_scope="c1", search_query="X")
        )
        assert out["search_stage"] == "", f"{text!r} did not exit a live search"
        assert not out["messages"][-1].tool_calls


def test_cancel_no_writes_web_card_already_cleared_the_workflow() -> None:
    """The card is rendered with the workflow ALREADY cleared — cancelling must not regress that.

    050: this clearing is not a detail, it is the bug. Because the stage is gone by the time the
    member can press Cancel, a control gated on a live stage is unreachable from the one card that
    offers it.
    """
    from src.nodes.search import _web_card

    out = _web_card(_web_result())
    assert out["search_stage"] == ""
    assert out["search_results"] == []
    assert out["pending_proposal"] is None


# ── 050 (T002): the canonical cancel control is matched EXACTLY ───────────────────────────────
#
# `is_search_cancel` is the predicate both the search node and the supervisor route on, so its
# matching rule decides two different failure modes:
#
#   too loose  → a real movie title containing the words is hijacked, and the bare synonyms steal
#                the cancel reply from the import / organize workflows, which own their own.
#   too strict → the member's tap does nothing (the 149 bug, in a different disguise).
#
# Exact-on-the-whole-message, trimmed and case-folded, is the same rule `is_cancel_import` uses.


@pytest.mark.parametrize(
    "text",
    [
        "exit search",
        "  exit search  ",
        "Exit Search",
        "EXIT SEARCH",
        "\texit search\n",
    ],
)
def test_is_search_cancel_accepts_the_canonical_value(text: str) -> None:
    """FR-004: the value the card posts, however the surface cased or padded it."""
    from src.nodes.search import is_search_cancel

    assert is_search_cancel(text) is True


@pytest.mark.parametrize(
    "text",
    [
        # A title that CONTAINS the phrase must stay searchable (spec edge case). This is why the
        # predicate is not a substring test — the in-stage guard's `CTRL_EXIT in low` would match
        # all three of these.
        "find How to Exit Search a Building",
        "exit search strategies",
        "show me exit search",
        # The bare synonyms stay scoped to a LIVE search stage: `cancel` is a plausible reply to an
        # import question and to an organize disambiguation, both of which handle their own.
        "exit",
        "cancel",
        "never mind",
        "nevermind",
        # Nothing at all.
        "",
        "   ",
    ],
)
def test_is_search_cancel_rejects_everything_else(text: str) -> None:
    """FR-004 + research R4: exact match only — never a substring, never a bare synonym."""
    from src.nodes.search import is_search_cancel

    assert is_search_cancel(text) is False


# ── 047: "open <movie> in <collection>" without the word "collection" ─────────────────────────────


def test_scope_resolves_a_bare_trailing_collection_name() -> None:
    """A member naming a collection WITHOUT the word "collection" must still scope the search.

    `_CLAUSE_NAMED_RE` only peels a trailing "in <ref> collection|list", so "open Dune in
    Favorites" left the whole phrase as the title — the assistant then asked *"Where should I look
    for 'Dune in Favorites'?"*, which reads as if it had not understood at all. Resolving against
    the member's ACTUAL collection names is exact: it cannot mistake "in 2013" or "in my head" for
    a scope the way a looser grammar rule would.
    """
    from src.nodes.search import _extract_search, split_trailing_collection

    collections = [
        {"collectionId": "c1", "name": "Favorites"},
        {"collectionId": "c2", "name": "us6-nav-1754400000000"},
    ]

    ex = _extract_search("open Dune in Favorites")
    assert ex["collection_ref"] == "", "precondition: the bare form is not peeled by the regex"
    title, ref = split_trailing_collection(ex["title"], collections)
    assert (title, ref) == ("Dune", "Favorites")

    # The E2E's generated name shape — hyphens and digits, still an exact collection name.
    ex2 = _extract_search("open Zephyrine Protocol in us6-nav-1754400000000")
    title2, ref2 = split_trailing_collection(ex2["title"], collections)
    assert (title2, ref2) == ("Zephyrine Protocol", "us6-nav-1754400000000")


def test_scope_split_never_invents_a_collection() -> None:
    """Only a REAL collection name is peeled — everything else stays part of the title."""
    from src.nodes.search import split_trailing_collection

    collections = [{"collectionId": "c1", "name": "Favorites"}]
    for title in (
        "Dune in 2013",  # a year, not a collection
        "The Man in the High Castle",  # "in" inside a real title
        "Dune in my head",
        "Dune",
    ):
        assert split_trailing_collection(title, collections) == (title, ""), title


def test_scope_split_prefers_the_longest_matching_collection_name() -> None:
    """Two collections whose names overlap — the more specific one wins, as elsewhere."""
    from src.nodes.search import split_trailing_collection

    collections = [
        {"collectionId": "c1", "name": "Sci-Fi"},
        {"collectionId": "c2", "name": "Sci-Fi Classics"},
    ]
    assert split_trailing_collection("Coherence in Sci-Fi Classics", collections) == (
        "Coherence",
        "Sci-Fi Classics",
    )


# ── 112 US1 (T009): one search covers every collection, grouped preferred → default → A–Z ─────
#
# The new seam is `build_search_node(list_collections=…, search_collections=…, web_search=…)`.
# `search_collections(term)` stands in for movie-mcp's tool: one entry per collection,
# `{collectionId, name, isDefault, status, items, hasMore}` (data-model.md CollectionSearchResult).
# Every assertion is about what the member sees and in what order — derived from spec.md US1 and
# data-model.md, not from the implementation.


def _xc_searcher(
    colls: list[dict[str, Any]],
    by_cid: dict[str, list[dict[str, Any]]],
    *,
    unavailable: tuple[str, ...] = (),
    has_more: tuple[str, ...] = (),
    calls: list[str] | None = None,
):
    """A `search_collections` stub: mc-service-like substring match per collection."""

    async def f(term: str) -> list[dict[str, Any]]:
        if calls is not None:
            calls.append(term)
        low = term.casefold()
        out = []
        for c in colls:
            cid = str(c["collectionId"])
            down = cid in unavailable
            items = (
                []
                if down
                else [m for m in by_cid.get(cid, []) if low in str(m.get("title", "")).casefold()]
            )
            out.append(
                {
                    "collectionId": cid,
                    "name": c.get("name", ""),
                    "isDefault": bool(c.get("isDefault", False)),
                    "status": "unavailable" if down else "ok",
                    "items": items,
                    "hasMore": cid in has_more,
                }
            )
        return out

    return f


def _xc_node(colls, by_cid=None, *, web=None, **searcher_kwargs):
    return build_search_node(
        list_collections=_collections(colls),
        search_collections=_xc_searcher(colls, by_cid or {}, **searcher_kwargs),
        web_search=_web(web or []),
    )


def _movie_options(out: dict[str, Any]) -> list[dict[str, Any]]:
    call = _tool_call(out)
    assert call["name"] == RENDER_SELECTION
    return [o for o in call["args"]["options"] if o["kind"] == "movie"]


def _group_keys(out: dict[str, Any]) -> list[str]:
    return [g["key"] for g in _tool_call(out)["args"].get("groups", [])]


def _text(out: dict[str, Any]) -> str:
    return str(out["messages"][-1].content)


# Member A from quickstart.md: Favorites (default), Sci-Fi, Animation.
_XC_COLLS = [
    {"collectionId": "c-fav", "name": "Favorites", "isDefault": True},
    {"collectionId": "c-sci", "name": "Sci-Fi"},
    {"collectionId": "c-ani", "name": "Animation"},
]
_XC_MOVIES = {
    "c-fav": [{"movieId": "m-dune-fav", "title": "Dune", "year": 2021}],
    "c-sci": [
        {"movieId": "m-dune-sci", "title": "Dune", "year": 2021},
        {"movieId": "m-arrival", "title": "Arrival", "year": 2016},
    ],
    "c-ani": [{"movieId": "m-up", "title": "Up", "year": 2009}],
}
_ON_ANIMATION = {"current_screen": "collection", "collection_id": "c-ani"}
_ON_SCIFI = {"current_screen": "collection", "collection_id": "c-sci"}


@pytest.mark.asyncio
async def test_cross_collection_finds_a_movie_only_in_a_non_preferred_collection_in_one_turn():
    # (1) US1-AC1 / SC-001: Arrival lives only in Sci-Fi; the member is on Animation.
    calls: list[str] = []
    node = _xc_node(_XC_COLLS, _XC_MOVIES, calls=calls)
    out = await node(_state("find Arrival", ui_snapshot=_ON_ANIMATION))
    options = _movie_options(out)
    assert [o["label"] for o in options] == ["Arrival (2016)"]
    assert options[0]["group"] == "c-sci"
    assert len(calls) == 1  # ONE search call — never a second search per collection
    assert out["search_stage"] == "awaiting_pick"
    assert out["search_results"][0]["collectionName"] == "Sci-Fi"  # FR-006


@pytest.mark.asyncio
async def test_cross_collection_preferred_collection_options_come_first():
    # (2) US1-AC2 / FR-003 / SC-003: on Sci-Fi, both Sci-Fi copies precede any other group's.
    node = _xc_node(_XC_COLLS, _XC_MOVIES)
    out = await node(_state("find Dune", ui_snapshot=_ON_SCIFI))
    groups = [o["group"] for o in _movie_options(out)]
    assert groups[0] == "c-sci"
    first_other = next(i for i, g in enumerate(groups) if g != "c-sci")
    assert all(g != "c-sci" for g in groups[first_other:])


@pytest.mark.asyncio
async def test_cross_collection_groups_never_interleave():
    # (3) US1-AC3 / FR-004: two non-preferred groups, each kept together.
    colls = [
        {"collectionId": "c-home", "name": "Home", "isDefault": True},
        {"collectionId": "c-b", "name": "Beta"},
        {"collectionId": "c-a", "name": "Alpha"},
    ]
    by_cid = {
        "c-a": [
            {"movieId": "a1", "title": "Star Wars", "year": 1977},
            {"movieId": "a2", "title": "Star Trek", "year": 2009},
        ],
        "c-b": [
            {"movieId": "b1", "title": "Star Wars", "year": 1977},
            {"movieId": "b2", "title": "Star Trek", "year": 2009},
        ],
    }
    out = await _xc_node(colls, by_cid)(_state("find Star"))
    groups = [o["group"] for o in _movie_options(out)]
    # contiguous runs only: the sequence of distinct groups has no repeats
    runs = [g for i, g in enumerate(groups) if i == 0 or groups[i - 1] != g]
    assert runs == ["c-a", "c-b"]
    assert len(runs) == len(set(runs))


@pytest.mark.asyncio
async def test_cross_collection_named_collection_is_first_and_others_still_follow():
    # (4) US1-AC5 / FR-013: naming Sci-Fi orders it first; Favorites still returns below it.
    node = _xc_node(_XC_COLLS, _XC_MOVIES)
    out = await node(_state("find Dune in Sci-Fi"))
    assert _group_keys(out) == ["c-sci", "c-fav"]
    assert out["search_scope"] == "c-sci"  # the preferred collection (data-model search_scope)


@pytest.mark.asyncio
async def test_cross_collection_order_is_preferred_then_default_then_alphabetical():
    # (5) US1-AC7 / FR-005 / data-model CollectionGroup ordering: casefold name, then id.
    colls = [
        {"collectionId": "c-def", "name": "My Movies", "isDefault": True},
        {"collectionId": "c-pref", "name": "Zed"},
        {"collectionId": "c-z2", "name": "beta"},
        {"collectionId": "c-z1", "name": "Beta"},
        {"collectionId": "c-alpha", "name": "alpha"},
    ]
    film = {"title": "Heat", "year": 1995}
    by_cid = {c["collectionId"]: [{**film, "movieId": f"m-{c['collectionId']}"}] for c in colls}
    snap = {"current_screen": "collection", "collection_id": "c-pref"}
    out = await _xc_node(colls, by_cid)(_state("find Heat", ui_snapshot=snap))
    # preferred (on screen) → default → alpha, then the two "beta"s tie on casefold → by id
    assert _group_keys(out) == ["c-pref", "c-def", "c-alpha", "c-z1", "c-z2"]


@pytest.mark.asyncio
async def test_cross_collection_collections_without_matches_produce_no_group():
    # (6) FR-008: Animation holds no Dune → no Animation group (and no empty header).
    out = await _xc_node(_XC_COLLS, _XC_MOVIES)(_state("find Dune"))
    assert "c-ani" not in _group_keys(out)
    assert set(_group_keys(out)) == {"c-fav", "c-sci"}


@pytest.mark.asyncio
async def test_cross_collection_post_filter_drops_a_group_whose_items_do_not_title_match():
    # (6, cont.) the article-insensitive post-filter is unchanged (FR-018): a server-side hit
    # that is not a title match ("Dunes of Mars" for "Dune" is fine; "Dunkirk" is not) is dropped,
    # and a collection left empty by that filter has no group.
    colls = [
        {"collectionId": "c1", "name": "Home", "isDefault": True},
        {"collectionId": "c2", "name": "War"},
    ]

    async def searcher(term: str) -> list[dict[str, Any]]:
        return [
            {
                "collectionId": "c1",
                "name": "Home",
                "isDefault": True,
                "status": "ok",
                "items": [{"movieId": "m1", "title": "Dune", "year": 2021}],
                "hasMore": False,
            },
            {
                "collectionId": "c2",
                "name": "War",
                "isDefault": False,
                "status": "ok",
                "items": [{"movieId": "m2", "title": "Dunkirk", "year": 2017}],
                "hasMore": False,
            },
        ]

    node = build_search_node(
        list_collections=_collections(colls), search_collections=searcher, web_search=_web([])
    )
    out = await node(_state("find Dune"))
    assert _group_keys(out) == ["c1"]


@pytest.mark.asyncio
async def test_cross_collection_says_the_preferred_collection_had_no_matches_first():
    # (7) FR-011 / quickstart Scenario 1: on Animation, Arrival is only in Sci-Fi.
    out = await _xc_node(_XC_COLLS, _XC_MOVIES)(_state("find Arrival", ui_snapshot=_ON_ANIMATION))
    text = _text(out)
    assert "Animation" in text
    assert text.index("Animation") < text.index("Sci-Fi")
    assert "couldn't find" in text.casefold() or "no matches" in text.casefold()


@pytest.mark.asyncio
async def test_cross_collection_calls_out_a_group_with_more_matches_than_shown():
    # (8) FR-012 / SC-010.
    out = await _xc_node(_XC_COLLS, _XC_MOVIES, has_more=("c-sci",))(_state("find Dune"))
    text = _text(out).casefold()
    assert "more" in text and "sci-fi" in text
    groups = {g["key"]: g for g in _tool_call(out)["args"]["groups"]}
    assert groups["c-sci"]["hasMore"] is True
    assert groups["c-fav"]["hasMore"] is False


@pytest.mark.asyncio
async def test_cross_collection_names_an_unavailable_collection_and_calls_results_incomplete():
    # (9) FR-016: Sci-Fi could not be searched; Favorites' Dune is still shown.
    out = await _xc_node(_XC_COLLS, _XC_MOVIES, unavailable=("c-sci",))(_state("find Dune"))
    text = _text(out)
    assert "Sci-Fi" in text
    assert "incomplete" in text.casefold()
    assert _group_keys(out) == ["c-fav"]


@pytest.mark.asyncio
async def test_cross_collection_all_unavailable_says_so_and_never_claims_no_matches():
    # (10) FR-016: nothing could be read → say that, not "no matches"; offer the web.
    every = tuple(c["collectionId"] for c in _XC_COLLS)
    out = await _xc_node(_XC_COLLS, _XC_MOVIES, unavailable=every)(_state("find Dune"))
    text = _text(out).casefold()
    assert "couldn't search" in text
    assert "no match" not in text and "none of your collections" not in text
    assert _movie_options(out) == []
    assert SCOPE_THE_WEB in _selection_values(out)


@pytest.mark.asyncio
async def test_cross_collection_single_collection_member_still_gets_a_labelled_group():
    # (11) edge "only one collection".
    colls = [{"collectionId": "c1", "name": "Sci-Fi"}]
    by_cid = {"c1": [{"movieId": "m1", "title": "Avatar", "year": 2009}]}
    out = await _xc_node(colls, by_cid)(_state("find Avatar"))
    groups = _tool_call(out)["args"]["groups"]
    assert groups == [{"key": "c1", "title": "Sci-Fi", "hasMore": False}]
    assert _movie_options(out)[0]["group"] == "c1"


@pytest.mark.asyncio
async def test_cross_collection_none_resolvable_lists_groups_a_to_z_without_scope_question():
    # (12) edge "no preferred collection can be chosen": no scope question, A–Z groups.
    colls = [
        {"collectionId": "c1", "name": "Sci-Fi"},
        {"collectionId": "c2", "name": "Horror"},
    ]
    by_cid = {
        "c1": [{"movieId": "m1", "title": "Dune", "year": 2021}],
        "c2": [{"movieId": "m2", "title": "Dune", "year": 1984}],
    }
    out = await _xc_node(colls, by_cid)(_state("search for Dune"))
    assert out["search_stage"] == "awaiting_pick"
    assert _group_keys(out) == ["c2", "c1"]  # Horror, Sci-Fi
    assert "search a collection" not in _selection_values(out)
    assert out["search_scope"] == ""


@pytest.mark.asyncio
async def test_cross_collection_render_selection_carries_groups_in_display_order():
    # (13) contracts/render-selection-groups.md: groups in display order; each owned movie
    # option carries its group key; the group title is the collection name.
    out = await _xc_node(_XC_COLLS, _XC_MOVIES)(_state("find Dune", ui_snapshot=_ON_SCIFI))
    args = _tool_call(out)["args"]
    assert args["groups"] == [
        {"key": "c-sci", "title": "Sci-Fi", "hasMore": False},
        {"key": "c-fav", "title": "Favorites", "hasMore": False},
    ]
    assert [o["group"] for o in _movie_options(out)] == ["c-sci", "c-fav"]
    assert all("group" not in o for o in args["options"] if o["kind"] != "movie")


@pytest.mark.asyncio
async def test_cross_collection_no_match_anywhere_says_no_collection_holds_it():
    # (14) FR-014: every collection read fine and none matched → say so; no group.
    out = await _xc_node(_XC_COLLS, _XC_MOVIES)(_state("find Nosuchfilm"))
    text = _text(out).casefold()
    assert "none of your collections" in text
    assert "nosuchfilm" in text
    assert "groups" not in _tool_call(out)["args"]
    assert _movie_options(out) == []
    assert SCOPE_THE_WEB in _selection_values(out)


# ── 112 US2 (T020): every copy of a movie, and a tap opens THAT copy ─────────────────────────
#
# data-model.md SearchResult.value: an owned result posts "<Title> (<Year>) in <Collection>", unique
# within one turn's results (research R6), so the same film in two collections can be told apart
# by a tap. A typed bare title that names two same-year copies is asked again — never guessed.

_DUP_COLLS = [
    {"collectionId": "col-favorites", "name": "Favorites", "isDefault": True},
    {"collectionId": "col-scifi", "name": "Sci-Fi"},
]
_DUP_MOVIES = {
    "col-favorites": [{"movieId": "m-fav", "title": "Dune", "year": 2021}],
    "col-scifi": [{"movieId": "m-sci", "title": "Dune", "year": 2021}],
}


async def _dup_results() -> tuple[Any, dict[str, Any]]:
    node = _xc_node(_DUP_COLLS, _DUP_MOVIES)
    out = await node(_state("find Dune"))
    return node, out


def _pick_state(text: str, out: dict[str, Any]) -> dict[str, Any]:
    return _state(
        text,
        search_stage="awaiting_pick",
        search_scope=out["search_scope"],
        search_query=out["search_query"],
        search_results=out["search_results"],
    )


@pytest.mark.asyncio
async def test_duplicate_copies_yield_one_result_per_collection_each_in_its_group():
    _node_, out = await _dup_results()
    results = out["search_results"]
    assert [(r["collectionId"], r["movieId"]) for r in results] == [
        ("col-favorites", "m-fav"),
        ("col-scifi", "m-sci"),
    ]
    assert [o["group"] for o in _movie_options(out)] == ["col-favorites", "col-scifi"]


@pytest.mark.asyncio
async def test_duplicate_copies_post_distinct_values_naming_their_collection():
    _node_, out = await _dup_results()
    values = [o["value"] for o in _movie_options(out)]
    assert values == ["Dune (2021) in Favorites", "Dune (2021) in Sci-Fi"]
    assert len(set(values)) == len(values)
    # labels stay "<Title> (<Year>)" — the collection is shown by the group header
    assert [o["label"] for o in _movie_options(out)] == ["Dune (2021)", "Dune (2021)"]
    assert [r["value"] for r in out["search_results"]] == values


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("posted", "collection_id", "movie_id"),
    [
        ("Dune (2021) in Favorites", "col-favorites", "m-fav"),
        ("Dune (2021) in Sci-Fi", "col-scifi", "m-sci"),
    ],
)
async def test_duplicate_copies_tapping_either_value_opens_that_copy(
    posted: str, collection_id: str, movie_id: str
):
    node, out = await _dup_results()
    picked = await node(_pick_state(posted, out))
    call = _tool_call(picked)
    assert call["name"] == NAVIGATE_TO_MOVIE
    assert call["args"] == {"collectionId": collection_id, "movieId": movie_id}


@pytest.mark.asyncio
async def test_duplicate_copies_value_match_ignores_case_and_padding():
    node, out = await _dup_results()
    picked = await node(_pick_state("   dune (2021) IN sci-fi  ", out))
    assert _tool_call(picked)["args"] == {"collectionId": "col-scifi", "movieId": "m-sci"}


@pytest.mark.asyncio
async def test_duplicate_copies_bare_title_asks_again_never_guesses():
    node, out = await _dup_results()
    again = await node(_pick_state("Dune", out))
    call = _tool_call(again)
    assert call["name"] == RENDER_SELECTION
    assert again["search_stage"] == "awaiting_pick"
    # still grouped on the re-ask, with the same distinct values
    assert [o["value"] for o in _movie_options(again)] == [
        "Dune (2021) in Favorites",
        "Dune (2021) in Sci-Fi",
    ]


# ── 112 US3 (T025): simpler follow-up options ────────────────────────────────────────────────
#
# FR-009/FR-010 (research R8): owned-search turns — matches or none — offer exactly "Search the
# web" and "Exit search"; web-result screens offer "Search my collections" and "Exit search". The
# web search itself is unchanged, and its add target is the PREFERRED collection.


def _controls(out: dict[str, Any]) -> list[str]:
    return [o["value"] for o in _tool_call(out)["args"]["options"] if o["kind"] == "control"]


@pytest.mark.asyncio
async def test_follow_up_controls_on_owned_matches_are_web_and_exit_only():
    out = await _xc_node(_XC_COLLS, _XC_MOVIES)(_state("find Dune"))
    assert _controls(out) == ["search the web", "exit search"]


@pytest.mark.asyncio
async def test_follow_up_controls_on_no_match_are_web_and_exit_only():
    out = await _xc_node(_XC_COLLS, _XC_MOVIES)(_state("find Nosuchfilm"))
    assert _controls(out) == ["search the web", "exit search"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "web",
    [
        [],
        [
            {"title": "The Matrix", "year": 1999, "sourceId": "tmdb:603"},
            {"title": "The Matrix Reloaded", "year": 2003, "sourceId": "tmdb:604"},
        ],
    ],
    ids=["no-web-results", "several-web-results"],
)
async def test_follow_up_controls_on_web_results_are_my_collections_and_exit(web):
    node = _xc_node(_XC_COLLS, _XC_MOVIES, web=web)
    out = await node(
        _state(
            SCOPE_THE_WEB,
            search_stage="awaiting_pick",
            search_scope="c-sci",
            search_query="The Matrix",
            search_results=[],
        )
    )
    assert _controls(out) == ["search my collections", "exit search"]


@pytest.mark.asyncio
async def test_follow_up_controls_web_add_target_is_the_preferred_collection():
    single = [{"title": "Arrival", "year": 2016, "sourceId": "tmdb:329865"}]
    node = _xc_node(_XC_COLLS, _XC_MOVIES, web=single)
    owned = await node(_state("find Nosuchfilm", ui_snapshot=_ON_ANIMATION))
    assert owned["search_scope"] == "c-ani"  # preferred = on-screen Animation
    card = await node(_pick_state(SCOPE_THE_WEB, owned))
    args = _tool_call(card)["args"]
    assert args["addCollectionId"] == "c-ani"
    assert args["addCollectionName"] == "Animation"


@pytest.mark.asyncio
async def test_follow_up_controls_web_add_target_is_none_without_a_preferred_collection():
    colls = [{"collectionId": "c1", "name": "Sci-Fi"}, {"collectionId": "c2", "name": "Horror"}]
    single = [{"title": "Arrival", "year": 2016, "sourceId": "tmdb:329865"}]
    node = _xc_node(colls, {}, web=single)
    owned = await node(_state("find Nosuchfilm"))
    assert owned["search_scope"] == ""
    card = await node(_pick_state(SCOPE_THE_WEB, owned))
    assert _tool_call(card)["args"]["addCollectionId"] is None


@pytest.mark.parametrize(
    "name", ["CTRL_ANOTHER", "SCOPE_A_COLLECTION", "_scope_buttons", "_collection_buttons"]
)
def test_follow_up_controls_retired_single_collection_names_are_gone(name):
    import src.nodes.search as search_module

    assert not hasattr(search_module, name), f"{name} should be retired (112 R8)"
