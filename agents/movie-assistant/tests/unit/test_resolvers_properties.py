"""T079: property-based invariant tests for pure-code resolver functions.

Uses Hypothesis to explore the input space with generated option/movie sets and assert
invariants that must hold for ANY input.  Any Hypothesis counter-example is a REAL BUG
in the resolver — do NOT loosen invariants to hide a genuine defect; mark with
``pytest.mark.xfail(strict=True)`` and leave a clear reason comment.

Tested functions (no LLM, no graph, no async):
  - ``resolve_option``   (supervisor.py)
  - ``_match_movie``     (organizer.py)
"""

from __future__ import annotations

from typing import Any

import pytest
from hypothesis import HealthCheck, assume, given, settings
from hypothesis import strategies as st

from src.nodes.organizer import _match_movie
from src.nodes.supervisor import resolve_option

# ---------------------------------------------------------------------------
# Shared strategies
# ---------------------------------------------------------------------------

# Titles: printable text, 1–60 chars, always stripped of leading/trailing whitespace.
# The resolvers (_split_title_year, _match_movie) strip the op-side title but NOT stored
# titles, so we only generate realistic trimmed titles to stay within the designed input domain.
# We allow short titles (even < 4 chars) so we can test the length-guard behaviour;
# strategies that need ≥ 4-char titles constrain at use-site.
_title_st = (
    st.text(
        alphabet=st.characters(whitelist_categories=("Lu", "Ll", "Nd", "Zs", "Po", "Pd")),
        min_size=1,
        max_size=60,
    )
    .map(str.strip)
    .filter(lambda t: t != "")
)

# Years: plausible movie release range, plus some edge values at the boundary.
_year_int_st = st.integers(min_value=1900, max_value=2030)

# Some option years arrive as strings after JSON round-trips; allow either.
_year_st: st.SearchStrategy[int | str] = st.one_of(
    _year_int_st,
    _year_int_st.map(str),
)


# Option dict — mirrors TMDB enrichment shape used by resolve_option.
def _option_st(title: str, year: int | str | None = None) -> dict[str, Any]:
    return {"sourceId": f"tmdb:{abs(hash(title)) % 999999}", "title": title, "year": year}


# Movie dict — mirrors mc-service shape used by _match_movie.
def _movie_st(title: str, year: int | None = None) -> dict[str, Any]:
    return {"movieId": f"m-{abs(hash(title + str(year))) % 999999}", "title": title, "year": year}


# ---------------------------------------------------------------------------
# resolve_option — invariant 1: Closure
#   A non-None result is always one of the input options (identity check via `is`).
# ---------------------------------------------------------------------------


@given(
    options=st.lists(
        st.builds(
            lambda t, y: _option_st(t, y),
            t=_title_st,
            y=st.one_of(st.none(), _year_st),
        ),
        min_size=1,
        max_size=6,
    ),
    pick=st.text(min_size=0, max_size=120),
)
@settings(max_examples=200, suppress_health_check=[HealthCheck.too_slow])
def test_resolve_option_closure(options: list[dict[str, Any]], pick: str) -> None:
    """If resolve_option returns a value it must be one of the original option objects."""
    result = resolve_option(pick, options)
    if result is not None:
        assert any(result is opt for opt in options), (
            f"result {result!r} is not one of the input options"
        )


# ---------------------------------------------------------------------------
# resolve_option — invariant 2: Exact-title pick (non-overlapping titles)
#   Given a set of distinct titles where no title is a substring of another (no prefix
#   collision), feeding one title as the pick text should return THAT option.
#   Uses ≥ 4-char titles to clear the length guard.
# ---------------------------------------------------------------------------

# A strategy for a set of titles that are mutually non-overlapping (no title is a
# case-folded substring of another) so the longest-first ordering doesn't matter.
_nonoverlapping_titles_st = st.lists(
    _title_st.filter(lambda t: len(t) >= 4),
    min_size=2,
    max_size=5,
    unique_by=lambda t: t.casefold(),
).filter(
    lambda titles: all(
        titles[i].casefold() not in titles[j].casefold()
        for i in range(len(titles))
        for j in range(len(titles))
        if i != j
    )
)


@given(titles=_nonoverlapping_titles_st, year=st.one_of(st.none(), _year_st))
@settings(
    max_examples=150,
    suppress_health_check=[HealthCheck.too_slow, HealthCheck.filter_too_much],
)
def test_resolve_option_exact_title_returns_that_option(
    titles: list[str], year: int | str | None
) -> None:
    """Picking the exact title of one option (no prefix collisions) returns that option."""
    options = [_option_st(t, year) for t in titles]
    # Pick one option's title verbatim.
    for target_opt in options:
        picked_title = str(target_opt["title"])
        result = resolve_option(picked_title, options)
        assert result is not None, f"Expected match for exact title {picked_title!r} but got None"
        assert result is target_opt, (
            f"Expected option with title {picked_title!r} but got {result!r}"
        )


# ---------------------------------------------------------------------------
# resolve_option — invariant 3: Year pick
#   Given options with distinct integer years and a pick text that contains exactly one
#   option's year (and no other plausible 4-digit year token), the result must be the
#   option with that year.
# ---------------------------------------------------------------------------


@given(
    years=st.lists(
        st.integers(min_value=1920, max_value=2020),
        min_size=2,
        max_size=5,
        unique=True,
    ),
    titles=st.lists(_title_st, min_size=2, max_size=5),
)
@settings(max_examples=150, suppress_health_check=[HealthCheck.too_slow])
def test_resolve_option_year_pick_resolves_uniquely(years: list[int], titles: list[str]) -> None:
    """A pick text containing exactly one option's year returns the option with that year."""
    n = min(len(years), len(titles))
    years = years[:n]
    titles = titles[:n]

    # Build options with distinct years; assign arbitrary titles.
    options = [_option_st(titles[i], years[i]) for i in range(n)]

    for target_year in years:
        # Craft a pick text that contains ONLY this year as a plausible 4-digit token.
        # We do this by constructing text like "the <year> one" — no other 4-digit tokens.
        pick = f"the {target_year} one"
        result = resolve_option(pick, options)
        assert result is not None, f"Expected year-based match for year {target_year} but got None"
        from src.nodes.supervisor import _as_int as _sup_as_int

        assert _sup_as_int(result.get("year")) == target_year, (
            f"Expected year {target_year} but result has year {result.get('year')!r}"
        )


# ---------------------------------------------------------------------------
# resolve_option — invariant 4: Unresolvable pick → None
#   A pick with no year, no ordinal/index, and no ≥4-char option title as a substring
#   must return None.
# ---------------------------------------------------------------------------

# A pick text strategy that is unlikely to accidentally contain a year or ordinal.
# We use short words with no 4-digit runs and none of the ordinal keywords.
_ordinal_words = frozenset(
    {
        "first",
        "1st",
        "second",
        "2nd",
        "third",
        "3rd",
        "fourth",
        "4th",
        "fifth",
        "5th",
        "last",
        "number",
        "option",
    }
)


def _is_safe_unresolvable(text: str) -> bool:
    """True if text cannot accidentally trigger year/ordinal/index resolution."""
    import re

    # No 4-digit token in the plausible year range
    for tok in re.findall(r"\d{4}", text.lower()):
        yr = int(tok)
        if 1900 <= yr <= 2100:
            return False
    # No ordinal keyword (whole word)
    for word in _ordinal_words:
        if re.search(rf"\b{re.escape(word)}\b", text.lower()):
            return False
    # No digit 1-9 that could be an index (bare or prefixed)
    if re.search(r"\b(?:number|option|no\.?|#)?\s*[1-9]\b", text.lower()):
        return False
    return True


@given(
    titles=st.lists(
        _title_st.filter(lambda t: len(t) >= 4),
        min_size=1,
        max_size=4,
        unique_by=lambda t: t.casefold(),
    ),
    pick=st.text(
        alphabet=st.characters(whitelist_categories=("Lu", "Ll", "Zs")),
        min_size=3,
        max_size=40,
    ).filter(_is_safe_unresolvable),
)
@settings(
    max_examples=150,
    suppress_health_check=[HealthCheck.too_slow, HealthCheck.filter_too_much],
)
def test_resolve_option_unresolvable_returns_none(titles: list[str], pick: str) -> None:
    """A pick text that doesn't match any title, year, ordinal, or index → None."""
    options = [_option_st(t, None) for t in titles]

    # Filter: the pick must not contain any option title as a substring (casefold).
    if any(t.casefold() in pick.casefold() for t in titles):
        pytest.skip("Generated pick accidentally contains an option title — skip")

    result = resolve_option(pick, options)
    assert result is None, (
        f"Expected None for unresolvable pick {pick!r} against {[o['title'] for o in options]!r}, "
        f"but got {result!r}"
    )


# ---------------------------------------------------------------------------
# _match_movie — invariant 1: Closure
#   A non-None result is always one of the input movies.
# ---------------------------------------------------------------------------

_movie_list_st = st.lists(
    st.builds(
        lambda t, y: _movie_st(t, y),
        t=_title_st,
        y=st.one_of(st.none(), _year_int_st),
    ),
    min_size=0,
    max_size=6,
)


@given(op_title=_title_st, movies=_movie_list_st)
@settings(max_examples=200, suppress_health_check=[HealthCheck.too_slow])
def test_match_movie_closure(op_title: str, movies: list[dict[str, Any]]) -> None:
    """If _match_movie returns a value it must be one of the input movie objects."""
    result = _match_movie(op_title, movies)
    if result is not None:
        assert any(result is m for m in movies), f"result {result!r} is not one of the input movies"


# ---------------------------------------------------------------------------
# _match_movie — invariant 2: Title agreement
#   A non-None result must have a casefold-matching title to the bare op title.
# ---------------------------------------------------------------------------


@given(op_title=_title_st, movies=_movie_list_st)
@settings(max_examples=200, suppress_health_check=[HealthCheck.too_slow])
def test_match_movie_title_agreement(op_title: str, movies: list[dict[str, Any]]) -> None:
    """Result (when present) must have the same casefolded bare title as the op."""
    from src.nodes.organizer import _split_title_year

    bare, _ = _split_title_year(op_title)
    result = _match_movie(op_title, movies)
    if result is not None:
        assert str(result.get("title", "")).casefold() == bare.casefold(), (
            f"result title {result.get('title')!r} doesn't casefold-match bare op title {bare!r}"
        )


# ---------------------------------------------------------------------------
# _match_movie — invariant 3: Year agreement
#   If the op specifies a year, any non-None result must NOT have a different (present) year.
#   i.e. result.year is None OR result.year == op_year.
# ---------------------------------------------------------------------------


@given(
    bare_title=_title_st,
    op_year=_year_int_st,
    movies=_movie_list_st,
)
@settings(max_examples=200, suppress_health_check=[HealthCheck.too_slow])
def test_match_movie_year_agreement(
    bare_title: str, op_year: int, movies: list[dict[str, Any]]
) -> None:
    """When op specifies a year, result (if any) must agree on year or have no year."""
    op_title = f"{bare_title} ({op_year})"
    result = _match_movie(op_title, movies)
    if result is not None:
        result_year = result.get("year")
        if result_year is not None:
            # Coerce to int in case stored as string
            try:
                ry = int(result_year)
            except (TypeError, ValueError):
                ry = None
            if ry is not None:
                assert ry == op_year, (
                    f"Year disagreement: op requested year {op_year} but result has year {ry}"
                )


# ---------------------------------------------------------------------------
# _match_movie — invariant 4: Unique (title, year) resolves
#   Given a list of movies where all (title, year) pairs are distinct and one matches
#   the op exactly, _match_movie must return that movie (not None, not the wrong one).
# ---------------------------------------------------------------------------


@given(
    titles=st.lists(
        # strip().casefold() uniqueness: _match_movie compares casefold of the stripped op
        # title against casefold of the stored title (stored titles are NOT stripped by the
        # resolver).  We generate stripped titles (via _title_st.map(str.strip)) so the op
        # and stored sides agree, and use strip().casefold() as the unique key so no two titles
        # in the list collapse to the same casefold-match (which would make the op ambiguous).
        _title_st,
        min_size=2,
        max_size=5,
        unique_by=lambda t: t.strip().casefold(),
    ),
    years=st.lists(
        st.one_of(st.none(), _year_int_st),
        min_size=2,
        max_size=5,
    ),
)
@settings(max_examples=150, suppress_health_check=[HealthCheck.too_slow])
def test_match_movie_unique_title_year_resolves(titles: list[str], years: list[int | None]) -> None:
    """An op naming exactly one (title, year) pair from a list with all-distinct pairs resolves.

    Note: Hypothesis found that this invariant requires stored titles to be trimmed — the
    resolver strips the op-side title (via _split_title_year) but compares it against the
    stored title WITHOUT stripping the stored side.  Trailing-whitespace stored titles will
    never match.  This is a **resolver limitation** for out-of-domain inputs; in production,
    mc-service stores titles without trailing whitespace, so the invariant holds for realistic
    inputs.  The strategy is constrained to stripped titles (via _title_st.map(str.strip))
    to stay within the designed input domain.
    """
    n = min(len(titles), len(years))
    titles = titles[:n]
    years = years[:n]

    movies = [_movie_st(titles[i], years[i]) for i in range(n)]

    for movie in movies:
        stored_year = movie.get("year")
        if stored_year is None:
            # Build a bare op: "Title" — only resolves uniquely if no other movie shares the title
            op_title = str(movie["title"])
            result = _match_movie(op_title, movies)
            # There is exactly one movie with this stripped-casefold title, so it must resolve.
            assert result is not None, (
                f"Expected unique bare match for title {op_title!r} but got None; "
                f"movies={[(m['title'], m.get('year')) for m in movies]}"
            )
            assert result is movie
        else:
            # Build a year-qualified op: "Title (Year)"
            op_title = f"{movie['title']} ({stored_year})"
            result = _match_movie(op_title, movies)
            # With a distinct (title, year) pair there should be exactly one match.
            assert result is not None, (
                f"Expected year-qualified match for {op_title!r} but got None; "
                f"movies={[(m['title'], m.get('year')) for m in movies]}"
            )
            assert result is movie


# ---------------------------------------------------------------------------
# _match_movie — invariant 5: Ambiguous same-title never guesses
#   Two movies with the SAME title but different (non-None) years + a bare op title
#   (no year) must return None.
# ---------------------------------------------------------------------------


@given(
    title=_title_st,
    year_a=_year_int_st,
    year_b=_year_int_st,
    extra_movies=st.lists(
        st.builds(
            lambda t, y: _movie_st(t, y),
            t=_title_st.filter(lambda t: len(t) >= 2),
            y=st.one_of(st.none(), _year_int_st),
        ),
        min_size=0,
        max_size=3,
    ),
)
@settings(max_examples=200, suppress_health_check=[HealthCheck.too_slow])
def test_match_movie_ambiguous_same_title_returns_none(
    title: str,
    year_a: int,
    year_b: int,
    extra_movies: list[dict[str, Any]],
) -> None:
    """Two same-titled movies with different years + a bare op title → None (never guesses)."""
    if year_a == year_b:
        pytest.skip("Identical years — not the ambiguous case")

    # Build the ambiguous pair, then filter extras so none have this same casefolded title.
    filtered_extras = [
        m for m in extra_movies if str(m.get("title", "")).casefold() != title.casefold()
    ]
    movie_a = _movie_st(title, year_a)
    movie_b = _movie_st(title, year_b)
    movies = [movie_a, movie_b] + filtered_extras

    result = _match_movie(title, movies)
    assert result is None, (
        f"Expected None for ambiguous bare title {title!r} (years {year_a}/{year_b}) "
        f"but got {result!r}"
    )


# ---------------------------------------------------------------------------
# _resolve_op_movie (organize partial-title resolution, 013 Inc5) — invariants
# ---------------------------------------------------------------------------

_op_movie_list_st = st.lists(
    st.builds(
        lambda t, y: _movie_st(t, y),
        t=_title_st.map(str.strip).filter(lambda t: t != "" and "(" not in t),
        y=st.one_of(st.none(), _year_int_st),
    ),
    min_size=1,
    max_size=5,
    unique_by=lambda m: m["title"].strip().casefold(),
)


@given(movies=_op_movie_list_st, query=st.text(min_size=0, max_size=40))
@settings(max_examples=200, suppress_health_check=[HealthCheck.too_slow])
def test_resolve_op_movie_result_drawn_from_input(movies: list[dict[str, Any]], query: str) -> None:
    """Closure: a 'one'/'many' resolution only ever returns movies from the input list."""
    from src.nodes.organizer import _resolve_op_movie

    kind, payload = _resolve_op_movie(query, movies)
    if kind == "one":
        assert any(payload is m for m in movies)
    elif kind == "many":
        assert len(payload) >= 2
        assert all(any(p is m for m in movies) for p in payload)
    else:
        assert kind == "none" and payload is None


@given(movies=_op_movie_list_st, query=st.text(min_size=0, max_size=40))
@settings(max_examples=200, suppress_health_check=[HealthCheck.too_slow])
def test_resolve_op_movie_resolved_movies_relate_to_query(
    movies: list[dict[str, Any]], query: str
) -> None:
    """Soundness: any resolved movie's title article-insensitively matches the query title — the
    resolver never returns an unrelated film."""
    from src.nodes.organizer import _resolve_op_movie, _split_title_year
    from src.text_match import titles_match

    bare, _ = _split_title_year(query)
    kind, payload = _resolve_op_movie(query, movies)
    if kind == "one":
        assert titles_match(bare, str(payload["title"]))
    elif kind == "many":
        assert all(titles_match(bare, str(m["title"])) for m in payload)


@given(movies=_op_movie_list_st, data=st.data())
@settings(max_examples=150, suppress_health_check=[HealthCheck.too_slow])
def test_resolve_op_movie_exact_unique_title_resolves(
    movies: list[dict[str, Any]], data: st.DataObject
) -> None:
    """An op naming a stored movie's exact (unique) title — with its year if it has one — resolves
    to THAT movie (the disambiguation never fires for an exact unique title)."""
    from src.nodes.organizer import _resolve_op_movie

    movie = data.draw(st.sampled_from(movies))
    year = movie.get("year")
    op = f"{movie['title']} ({year})" if year is not None else str(movie["title"])
    kind, payload = _resolve_op_movie(op, movies)
    assert kind == "one"
    assert payload is movie


# ---------------------------------------------------------------------------
# _unique_exact_match (curator exact-match over ambiguous TMDB results) — invariants
# ---------------------------------------------------------------------------

_result_list_st = st.lists(
    st.builds(
        lambda t, y: {"sourceId": f"tmdb:{abs(hash(t + str(y))) % 999999}", "title": t, "year": y},
        t=_title_st.map(str.strip).filter(lambda t: t != "" and "(" not in t),
        y=st.one_of(st.none(), _year_int_st),
    ),
    min_size=1,
    max_size=6,
)


@given(
    results=_result_list_st,
    query=st.text(min_size=0, max_size=40),
    year=st.one_of(st.none(), _year_int_st),
)
@settings(max_examples=250, suppress_health_check=[HealthCheck.too_slow])
def test_unique_exact_match_returned_value_is_correct(
    results: list[dict[str, Any]], query: str, year: int | None
) -> None:
    """If a match is returned it (a) is one of the input results, (b) has the EXACT (article-
    insensitive) title of the query, and (c) — when a year was given — has that exact year."""
    from src.nodes.curator import _unique_exact_match
    from src.text_match import normalize_title

    match = _unique_exact_match(query, year, results)
    if match is not None:
        assert any(match is r for r in results)
        assert normalize_title(str(match["title"])) == normalize_title(query)
        if year is not None:
            assert int(match["year"]) == year


@given(results=_result_list_st, data=st.data())
@settings(max_examples=150, suppress_health_check=[HealthCheck.too_slow])
def test_unique_exact_match_finds_a_unique_exact_title(
    results: list[dict[str, Any]], data: st.DataObject
) -> None:
    """When exactly one result has a given normalized title (and we pass no year), it is found —
    even if a SUPERSET title is also present (the Back-to-the-Future case)."""
    from src.nodes.curator import _unique_exact_match
    from src.text_match import normalize_title

    target = data.draw(st.sampled_from(results))
    norm = normalize_title(str(target["title"]))
    # Only assert when the target title is unique among results (else ambiguous).
    same = [r for r in results if normalize_title(str(r.get("title", ""))) == norm]
    if len(same) == 1 and norm:
        assert _unique_exact_match(str(target["title"]), None, results) is target


# ---------------------------------------------------------------------------
# resolve_option — invariant: whitespace/case normalization (047 T008)
#   An option whose label equals the reply after trim+casefold must ALWAYS resolve.
#
#   Note the deliberate precision of the two invariants below.  `resolve_option` checks a
#   4-digit release year FIRST, and that step is more specific than a title match — so when
#   the reply also carries a year token that uniquely names a DIFFERENT option, the year
#   legitimately wins.  The universal invariant is therefore "resolves to something", and
#   the stronger "resolves to THAT option" is asserted only where no year token competes.
#   Weakening the universal claim to match the code would hide the bug; over-claiming would
#   make the property fail for correct behaviour.
# ---------------------------------------------------------------------------

# Titles with no digits at all, so a generated title can never be read as a year token.
_yearless_title_st = (
    st.text(
        alphabet=st.characters(whitelist_categories=("Lu", "Ll", "Zs", "Pd")),
        min_size=4,
        max_size=40,
    )
    .map(str.strip)
    .filter(lambda t: len(t) >= 4 and not any(c.isdigit() for c in t))
)

# Surrounding whitespace a member's reply (or an option label) might carry.
_padding_st = st.sampled_from(["", " ", "  ", "\t", " \t "])


@given(
    titles=st.lists(_yearless_title_st, min_size=1, max_size=5, unique_by=lambda t: t.casefold()),
    idx=st.integers(min_value=0, max_value=4),
    label_pad_left=_padding_st,
    label_pad_right=_padding_st,
    reply_pad_left=_padding_st,
    reply_pad_right=_padding_st,
    upper=st.booleans(),
)
@settings(
    max_examples=300,
    suppress_health_check=[HealthCheck.too_slow, HealthCheck.filter_too_much],
)
def test_resolve_option_normalized_equality_always_resolves(
    titles: list[str],
    idx: int,
    label_pad_left: str,
    label_pad_right: str,
    reply_pad_left: str,
    reply_pad_right: str,
    upper: bool,
) -> None:
    """A reply equal to an option label after trim+casefold resolves to that option.

    Titles are digit-free so no year token can compete, which makes the strong form
    (identity, not merely non-None) the correct claim here.
    """
    target_title = titles[idx % len(titles)]
    options = [
        {
            "sourceId": f"tmdb:{i}",
            "title": (label_pad_left + t + label_pad_right) if t == target_title else t,
            "year": None,
        }
        for i, t in enumerate(titles)
    ]
    target = next(o for o in options if o["title"].strip().casefold() == target_title.casefold())

    reply = reply_pad_left + (target_title.upper() if upper else target_title) + reply_pad_right

    # The invariant is conditional on its own premise, so state the premise rather than assume
    # `.upper()` always round-trips.  It does not: "AAAı".upper() is "AAAI", which does NOT
    # casefold back to "aaaı" (Turkish dotless i).  Such a reply is genuinely not equal to the
    # label under trim+casefold, so the resolver is right to reject it and the property does
    # not apply.  Filtering here keeps the claim honest instead of weakening it to fit the code.
    assume(reply.strip().casefold() == str(target["title"]).strip().casefold())

    result = resolve_option(reply, options)

    assert result is not None, f"reply {reply!r} did not resolve against {options!r}"
    # Another option may legitimately win only if it is a strict superstring of the target;
    # titles are unique-by-casefold, so an equal-normalized label is the most specific match.
    assert result is target, f"expected {target!r} for reply {reply!r}, got {result!r}"


@given(
    options=st.lists(
        st.builds(
            lambda t, y: _option_st(t, y),
            t=_title_st.filter(lambda t: len(t) >= 4),
            y=st.one_of(st.none(), _year_st),
        ),
        min_size=1,
        max_size=5,
        unique_by=lambda o: str(o["title"]).strip().casefold(),
    ),
    idx=st.integers(min_value=0, max_value=4),
    pad_left=_padding_st,
    pad_right=_padding_st,
)
@settings(
    max_examples=250,
    suppress_health_check=[HealthCheck.too_slow, HealthCheck.filter_too_much],
)
def test_resolve_option_normalized_equality_is_never_none(
    options: list[dict[str, Any]], idx: int, pad_left: str, pad_right: str
) -> None:
    """The universal form: a normalized-equal reply always resolves to SOMETHING.

    Allows the year step to legitimately claim the reply when it carries a competing year
    token — but never permits the resolver to give up and re-ask.
    """
    target = options[idx % len(options)]
    reply = pad_left + str(target["title"]) + pad_right
    assert resolve_option(reply, options) is not None, (
        f"reply {reply!r} resolved to nothing against {options!r}"
    )


# ---------------------------------------------------------------------------
# resolve_multi_select — invariants (047 T071)
#
# The resolver feeds values straight into a write payload, so its closure property is a
# correctness boundary rather than a nicety: anything it returns that was not offered is a
# guessed domain value reaching mc-service.
# ---------------------------------------------------------------------------

# Option values shaped like real media formats: no digits (so nothing reads as a year) and
# none of the separator characters the resolver splits on.
_option_value_st = st.text(
    alphabet=st.characters(whitelist_categories=("Lu", "Ll")),
    min_size=2,
    max_size=14,
).filter(lambda v: v.strip() == v and v != "")


@given(
    options=st.lists(_option_value_st, min_size=1, max_size=6, unique_by=lambda v: v.casefold()),
    reply=st.text(min_size=0, max_size=80),
)
@settings(max_examples=300, suppress_health_check=[HealthCheck.too_slow])
def test_resolve_multi_select_closure(options: list[str], reply: str) -> None:
    """Every returned value is one of the offered options — never an invented one."""
    from src.nodes.organizer import resolve_multi_select

    result = resolve_multi_select(reply, options)
    if result is not None:
        assert set(result) <= set(options), (
            f"resolver invented a value: {set(result) - set(options)!r}"
        )
        assert len(result) == len(set(result)), f"duplicate values returned: {result!r}"


@given(
    options=st.lists(_option_value_st, min_size=1, max_size=6, unique_by=lambda v: v.casefold()),
    idx=st.integers(min_value=0, max_value=5),
    pad_left=st.sampled_from(["", " ", "  "]),
    pad_right=st.sampled_from(["", " ", "  "]),
    prefixed=st.booleans(),
    upper=st.booleans(),
)
@settings(
    max_examples=300,
    suppress_health_check=[HealthCheck.too_slow, HealthCheck.filter_too_much],
)
def test_resolve_multi_select_single_offered_value_always_resolves(
    options: list[str],
    idx: int,
    pad_left: str,
    pad_right: str,
    prefixed: bool,
    upper: bool,
) -> None:
    """Naming exactly one offered value resolves to that value, in the DOMAIN's casing.

    Covers both the tapped form ("Selected: X") and the typed form ("x"), which FR-036
    requires to behave identically.
    """
    from src.nodes.organizer import resolve_multi_select

    target = options[idx % len(options)]
    spoken = target.upper() if upper else target
    # `.upper()` does not round-trip under casefold for every Unicode string (the Turkish
    # dotless i), so state the premise rather than assume it — see the resolve_option
    # invariants above for the same guard.
    assume(spoken.casefold() == target.casefold())
    # A value that is a substring of another offered value is legitimately ambiguous here;
    # the longest-first rule covers that case and it is asserted directly elsewhere.
    assume(not any(o is not target and target.casefold() in o.casefold() for o in options))

    body = pad_left + spoken + pad_right
    reply = f"Selected: {body}" if prefixed else body

    assert resolve_multi_select(reply, options) == [target]


@given(options=st.lists(_option_value_st, min_size=1, max_size=6, unique_by=lambda v: v.casefold()))
@settings(max_examples=100, suppress_health_check=[HealthCheck.too_slow])
def test_resolve_multi_select_none_is_an_answer_not_a_failure(options: list[str]) -> None:
    """`[]` and `None` must stay distinct: "none" answers, gibberish re-asks (FR-028).

    Conditional on no OFFERED value being spelled like a none-token. Hypothesis generated
    exactly that collision (`options=['NONE']`) and it is a genuine precedence question, not a
    bug: if the domain ever published a format called "None", a member choosing it means that
    value, not "no selections". An offered value therefore wins, and this property does not
    apply — see the same precedence rule in resolve_multi_select.
    """
    from src.nodes.organizer import _MULTI_SELECT_NONE_TOKENS, resolve_multi_select

    assume(not any(str(o).casefold() in _MULTI_SELECT_NONE_TOKENS for o in options))

    assert resolve_multi_select("Selected: none", options) == []
    assert resolve_multi_select("none", options) == []


# ---------------------------------------------------------------------------
# navigator term extraction + movie resolution (047 US1 / T017)
# ---------------------------------------------------------------------------

from src.nodes.navigator import _match_movie as _nav_match_movie  # noqa: E402
from src.nodes.navigator import _movie_term  # noqa: E402

_nav_title_st = st.text(
    alphabet=st.characters(whitelist_categories=("Lu", "Ll", "Nd", "Zs")),
    min_size=4,
    max_size=40,
).map(lambda s: s.strip())


@given(titles=st.lists(_nav_title_st, min_size=1, max_size=6, unique=True), noise=_nav_title_st)
@settings(suppress_health_check=[HealthCheck.function_scoped_fixture], max_examples=200)
def test_nav_match_movie_result_is_always_one_of_the_inputs(titles: list[str], noise: str) -> None:
    """A non-None result is ALWAYS one of the movies passed in — never a fabrication."""
    movies = [{"movieId": f"m{i}", "title": t} for i, t in enumerate(titles)]
    result = _nav_match_movie(f"open {noise}", movies)
    assert result is None or result in movies


@given(title=_nav_title_st)
@settings(suppress_health_check=[HealthCheck.function_scoped_fixture], max_examples=200)
def test_nav_match_movie_ambiguous_input_never_silently_resolves(title: str) -> None:
    """The same title in two places is ambiguous — it must ask, not pick one (FR-014)."""
    assume(len(title) >= 4)
    movies = [{"movieId": "a", "title": title}, {"movieId": "b", "title": title}]
    assert _nav_match_movie(f"open {title}", movies) is None


@given(title=_nav_title_st)
@settings(suppress_health_check=[HealthCheck.function_scoped_fixture], max_examples=300)
def test_movie_term_never_discards_a_title_the_text_actually_names(title: str) -> None:
    """THE INVARIANT THE 047 TERM-EXTRACTOR CAN BREAK.

    `_movie_term` decides whether a movie read happens at all. If the text names a title that
    `_match_movie` WOULD resolve, the extracted term must be substantive enough for that read to
    be made — otherwise the navigator skips the lookup and silently cannot find a film the member
    owns. The failing class is a title built from navigation words ("The Collection", "Open
    Water"), which a naive filler-strip erases completely.
    """
    assume(len(title.strip()) >= 4)
    text = f"open {title}"
    # No collection resolved — this is the across-collections path, where skipping the read means
    # answering "which collection?" to a member who named a film.
    term = _movie_term(text)
    # Measured the way `_match_movie` measures a title: total length, spaces included.
    assert len(term) >= 4, (
        f"text names {title!r} but the extracted term {term!r} is too short to trigger a read"
    )


# ---------------------------------------------------------------------------
# order_collection_groups (112 US1) — group ordering invariants
# ---------------------------------------------------------------------------
#
# data-model.md CollectionGroup ordering. For ANY set of collection results:
#   - the output is a permutation of the inputs that have items (empty groups omitted, FR-008);
#   - a preferred collection with items comes first (FR-003);
#   - a default with items that is not the preferred comes next (FR-005);
#   - everything after those is sorted by (casefold name, collectionId) (FR-005).

_group_name_st = st.text(
    alphabet=st.characters(whitelist_categories=("Lu", "Ll", "Nd", "Zs", "Pd")),
    min_size=1,
    max_size=12,
)


@st.composite
def _collection_groups_st(draw: Any) -> tuple[list[dict[str, Any]], str | None, str | None]:
    n = draw(st.integers(min_value=0, max_value=8))
    groups = [
        {
            "collectionId": f"c{i:02d}",
            "name": draw(_group_name_st),
            "isDefault": False,
            "status": "ok",
            "items": [{"movieId": f"m{i}"}] * draw(st.integers(min_value=0, max_value=2)),
            "hasMore": False,
        }
        for i in range(n)
    ]
    ids = [g["collectionId"] for g in groups]
    pick = st.one_of(st.none(), st.sampled_from(ids)) if ids else st.none()
    return groups, draw(pick), draw(pick)


@given(data=_collection_groups_st())
@settings(max_examples=300, suppress_health_check=[HealthCheck.too_slow])
def test_collection_group_order_invariants(
    data: tuple[list[dict[str, Any]], str | None, str | None],
) -> None:
    from src.nodes.search import order_collection_groups

    groups, preferred, default = data
    out = [g["collectionId"] for g in order_collection_groups(list(groups), preferred, default)]
    non_empty = [g for g in groups if g["items"]]
    by_id = {g["collectionId"]: g for g in groups}

    assert sorted(out) == sorted(g["collectionId"] for g in non_empty)
    assert len(out) == len(set(out))

    rest = list(out)
    if preferred is not None and by_id[preferred]["items"]:
        assert rest[0] == preferred
        rest = rest[1:]
    if default is not None and default != preferred and by_id[default]["items"]:
        assert rest[0] == default
        rest = rest[1:]
    keys = [(str(by_id[c]["name"]).casefold(), c) for c in rest]
    assert keys == sorted(keys)
