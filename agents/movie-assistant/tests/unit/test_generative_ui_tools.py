"""Unit tests for render_movie_card props (013 US3 / T028).

A movie card built for an in-collection movie carries movieId + collectionId so the client can
deep-link to its detail screen; a look-up-only (TMDB preview) card omits them (null), so the
client renders it non-interactive.
"""

from __future__ import annotations

from src.proposals import EnrichedMovieCandidate
from src.tools.generative_ui_tools import (
    RENDER_MULTI_SELECT,
    render_movie_card,
    render_multi_select,
)


def _candidate() -> EnrichedMovieCandidate:
    return EnrichedMovieCandidate(
        sourceId="tmdb:603",
        title="The Matrix",
        year=1999,
        overview="A hacker learns the truth.",
        genres=["Action", "Sci-Fi"],
        posterUrl="https://image.tmdb.org/p.jpg",
    )


def test_in_collection_card_carries_movie_and_collection_ids() -> None:
    props = render_movie_card(
        _candidate(),
        movie_id="607f191e810c19729de860ea",
        collection_id="507f1f77bcf86cd799439011",
    )
    assert props["movieId"] == "607f191e810c19729de860ea"
    assert props["collectionId"] == "507f1f77bcf86cd799439011"
    assert props["title"] == "The Matrix"


def test_lookup_only_card_omits_ids() -> None:
    props = render_movie_card(_candidate())
    assert props["movieId"] is None
    assert props["collectionId"] is None


# ── 047 US4 (T069): render_multi_select props ───────────────────────────────────────────────
#
# The multi-valued counterpart to render_selection: the organizer emits it when it needs a set
# of answers (media formats, rip qualities) rather than one. Asserted against
# contracts/render-multi-select.md, not against the implementation.


def test_multi_select_props_match_the_contract_shape() -> None:
    props = render_multi_select(
        prompt="Which formats do you own it on?",
        options=[
            {"label": "DVD", "value": "DVD"},
            {"label": "Blu-Ray", "value": "Blu-Ray"},
        ],
    )
    assert props == {
        "prompt": "Which formats do you own it on?",
        "options": [
            {"label": "DVD", "value": "DVD", "selected": False},
            {"label": "Blu-Ray", "value": "Blu-Ray", "selected": False},
        ],
        "confirmLabel": "Done",
    }


def test_multi_select_selected_defaults_false_and_is_preserved_when_given() -> None:
    """A re-ask can show what was already chosen (contract: `selected` is the initial state)."""
    props = render_multi_select(
        prompt="Which formats?",
        options=[
            {"label": "DVD", "value": "DVD", "selected": True},
            {"label": "Blu-Ray", "value": "Blu-Ray"},
        ],
    )
    assert [o["selected"] for o in props["options"]] == [True, False]


def test_multi_select_confirm_label_is_overridable() -> None:
    props = render_multi_select(
        prompt="Which qualities?",
        options=[{"label": "DVD", "value": "DVD"}],
        confirm_label="Save",
    )
    assert props["confirmLabel"] == "Save"


def test_multi_select_falls_back_to_the_label_when_no_value_is_given() -> None:
    props = render_multi_select(prompt="?", options=[{"label": "DVD"}])
    assert props["options"][0]["value"] == "DVD"


def test_multi_select_carries_no_token_or_pii() -> None:
    """Pure props only — the 012 generative-UI contract forbids anything else."""
    props = render_multi_select(prompt="Which formats?", options=[{"label": "DVD"}])
    assert set(props.keys()) == {"prompt", "options", "confirmLabel"}
    for option in props["options"]:
        assert set(option.keys()) == {"label", "value", "selected"}


def test_multi_select_tool_name_is_stable() -> None:
    assert RENDER_MULTI_SELECT == "render_multi_select"


def test_multi_select_coerces_values_to_strings() -> None:
    """Option values are posted back as message text, so they must be text."""
    props = render_multi_select(prompt="?", options=[{"label": 1, "value": 2, "selected": "yes"}])
    assert props["options"][0] == {"label": "1", "value": "2", "selected": True}


# ── 112 US1 (T011): render_selection(options, groups=None) ───────────────────────────────────
#
# contracts/render-selection-groups.md "Emitter rules": `groups` is emitted only when given (never
# empty); `group` is kept only on `movie` options whose key is in `groups`; a call without groups
# is byte-identical to the feature-013 output, so web-result and legacy payloads do not change.

_OPTS_GROUPED = [
    {"label": "Dune (2021)", "value": "Dune (2021)", "kind": "movie", "group": "c-sci"},
    {"label": "Dune (2021)", "value": "Dune (2021)", "kind": "movie", "group": "c-fav"},
    {"label": "Search the web", "value": "search the web", "kind": "control", "group": "c-sci"},
]
_GROUPS = [
    {"key": "c-sci", "title": "Sci-Fi", "hasMore": True},
    {"key": "c-fav", "title": "Favorites", "hasMore": False},
]


def test_render_selection_emits_groups_in_order_when_given() -> None:
    from src.tools.generative_ui_tools import render_selection

    props = render_selection(_OPTS_GROUPED, groups=_GROUPS)
    assert props["groups"] == _GROUPS
    assert [o.get("group") for o in props["options"]] == ["c-sci", "c-fav", None]


def test_render_selection_group_is_kept_only_on_movie_options_with_a_known_key() -> None:
    from src.tools.generative_ui_tools import render_selection

    options = [
        {"label": "A (2000)", "value": "A (2000)", "kind": "movie", "group": "c-sci"},
        {"label": "B (2001)", "value": "B (2001)", "kind": "movie", "group": "c-unknown"},
        {"label": "Horror", "value": "Horror", "kind": "collection", "group": "c-sci"},
        {"label": "Exit search", "value": "exit search", "kind": "control", "group": "c-sci"},
    ]
    props = render_selection(
        options, groups=[{"key": "c-sci", "title": "Sci-Fi", "hasMore": False}]
    )
    assert "group" in props["options"][0] and props["options"][0]["group"] == "c-sci"
    assert all("group" not in o for o in props["options"][1:])


def test_render_selection_group_keys_are_dropped_when_no_groups_given() -> None:
    from src.tools.generative_ui_tools import render_selection

    props = render_selection(_OPTS_GROUPED, groups=None)
    assert "groups" not in props
    assert all("group" not in o for o in props["options"])


def test_render_selection_empty_groups_are_omitted_not_emitted_empty() -> None:
    from src.tools.generative_ui_tools import render_selection

    props = render_selection(_OPTS_GROUPED, groups=[])
    assert "groups" not in props


def test_render_selection_without_groups_is_byte_identical_to_feature_013() -> None:
    import json

    from src.tools.generative_ui_tools import render_selection

    options = [
        {"label": "Dune (2021)", "value": "Dune (2021)", "kind": "movie"},
        {"label": "Exit search", "value": "exit search", "kind": "weird"},
    ]
    expected = {
        "options": [
            {"label": "Dune (2021)", "value": "Dune (2021)", "kind": "movie"},
            {"label": "Exit search", "value": "exit search", "kind": "control"},
        ]
    }
    assert json.dumps(render_selection(options, groups=None)) == json.dumps(expected)
    assert json.dumps(render_selection(options)) == json.dumps(expected)


def test_render_selection_group_fields_are_coerced_to_contract_types() -> None:
    from src.tools.generative_ui_tools import render_selection

    props = render_selection(
        [{"label": "A", "value": "A", "kind": "movie", "group": 7}],
        groups=[{"key": 7, "title": None, "hasMore": 1, "extra": "dropped"}],
    )
    assert props["groups"] == [{"key": "7", "title": "", "hasMore": True}]
    assert props["options"][0]["group"] == "7"
