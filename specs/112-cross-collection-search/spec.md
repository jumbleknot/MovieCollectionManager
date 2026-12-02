# Feature Specification: Cross-Collection Assistant Search

**Feature Branch**: `112-cross-collection-search`

**Created**: 2026-12-02

**Status**: Draft

**Input**: User description: "Proposal #1173: Proposal: Cross-Collection Assistant Search"

## Clarifications

### Session 2026-12-02

- Q: In what order should the other collections' groups appear below the preferred collection? → A: The default collection first (when it is not already the preferred collection), then the remaining collections alphabetically by name.
- Q: When a search matches many movies across many collections, should the assistant limit how many results it shows? → A: Keep today's limit, applied per collection: each collection shows up to as many results as a one-collection search shows today, and says when it has more.
- Q: If the member names a collection in a search, should the assistant still search every collection? → A: Yes, always search all collections; naming a collection only decides which results come first.
- Q: How much longer than today's one-collection search may a search across all collections take? → A: No more than 2 seconds longer, for a member with up to 10 collections.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Find a movie anywhere in one search (Priority: P1)

A member asks the movie assistant to search for a movie. Today the assistant looks in one collection only: the collection the member is currently in, their default collection, or one they name. To find out whether they own the movie anywhere, or which collection holds it, the member has to search, choose to search another collection, and repeat until every collection has been covered.

With this feature, one search looks in all of the member's collections. Every result names the collection it is in. Matches from the preferred collection (the current, default or named one, chosen exactly as it is today) are listed first, and matches from every other collection follow, grouped by collection: the default collection next (when it is not already the preferred one), then the rest alphabetically by name.

**Why this priority**: This is the whole reason for the feature. It turns the two questions the member asks most, "do I own this anywhere?" and "which collection is this in?", from several searches into one.

**Independent Test**: With a member who has at least three collections and a movie that is only in a collection other than the preferred one, run a single assistant search for that movie and confirm it is found, labelled with its collection, without any further search.

**Acceptance Scenarios**:

1. **Given** a member with several collections and a movie held only in a collection that is not the preferred one, **When** they ask the assistant to search for that movie, **Then** the result is returned in that one search and names the collection it is in.
2. **Given** a search that matches movies in the preferred collection and in other collections, **When** the results are shown, **Then** every match from the preferred collection appears above every match from any other collection.
3. **Given** a search that matches movies in two or more non-preferred collections, **When** the results are shown, **Then** each of those collections' matches are kept together, one collection after another, and are never interleaved.
4. **Given** any search with collection results, **When** the results are shown on web and on Android, **Then** every result shows the name of its collection on both.
5. **Given** a member who names a collection in their request, **When** the results are shown, **Then** that named collection is treated as the preferred collection, its matches are listed first, and matches from all other collections are still returned below it.
6. **Given** a member with several collections, **When** they search, **Then** only movies from that member's own collections are returned.
7. **Given** a search where the preferred collection is not the default collection and matches exist in the default collection and in two other collections, **When** the results are shown, **Then** the groups appear in this order: preferred collection, default collection, then the other two alphabetically by name.

---

### User Story 2 - See every copy of a movie (Priority: P2)

A member holds the same movie in more than one collection, for example in both "Favorites" and "Sci-Fi". When they search for it, they want to see every place it lives, not just one of them.

**Why this priority**: It completes the "which collection is this in?" answer. Without it, a member could believe a movie is in one collection only and miss a duplicate.

**Independent Test**: With a movie held in two collections, run a single assistant search for it and confirm it appears twice, once under each collection.

**Acceptance Scenarios**:

1. **Given** a movie held in two of the member's collections, **When** the member searches for it, **Then** it appears once under each of those two collections, each labelled with its own collection.
2. **Given** a movie held in both the preferred collection and another collection, **When** the member searches for it, **Then** the preferred collection's copy appears in the first group and the other copy appears in its own collection's group below.

---

### User Story 3 - Simpler follow-up options (Priority: P3)

After a search, the assistant today offers to search another collection and to search the web. Because a search now covers every collection, the first option no longer has a purpose. The web search option remains, offered with every search.

**Why this priority**: It removes an option that has become redundant and could confuse, but the feature already delivers its value without it.

**Independent Test**: Run an assistant search that matches and one that does not, and confirm in both cases that "search the web" is offered and "search another collection" is not.

**Acceptance Scenarios**:

1. **Given** a search that returned matches from the member's collections, **When** the follow-up options are shown, **Then** the option to search the web is offered and no option to search another collection is offered.
2. **Given** a search that matched nothing in any collection, **When** the follow-up options are shown, **Then** the option to search the web is offered and no option to search another collection is offered.
3. **Given** a member who chooses to search the web, **When** the web search runs, **Then** it behaves exactly as it does today.

---

### Edge Cases

- **Nothing matches in any collection**: the assistant says no collection holds a match and offers the web search.
- **The preferred collection has no matches but other collections do**: the assistant says the preferred collection had no matches, then lists the other collections' matches grouped by collection.
- **The member has only one collection**: the search behaves as it does today, and its results are still labelled with that collection.
- **A collection has no matches**: it is not listed at all; no empty groups are shown.
- **The member names a collection that does not exist**: handled as it is today; this feature does not change that behaviour.
- **No preferred collection can be chosen** (several collections, none named, none current, no default): there is no first group; all collections' results are grouped and listed alphabetically by name.
- **A collection cannot be read during the search**: the assistant tells the member the results are incomplete and which collection is missing, rather than silently leaving it out.
- **A collection has more matches than the limit**: that collection's group shows results up to today's limit and says it has more (FR-012); other collections' groups are unaffected.
- **The member asks to search only one collection**: the search still covers all collections; the named collection's results come first (FR-013).

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: An assistant search MUST look in all of the member's collections, not only one.
- **FR-002**: The preferred collection for a search MUST be decided exactly as it is today: the collection the member names, otherwise the current collection, otherwise the default collection.
- **FR-003**: All matches from the preferred collection MUST be listed before any match from another collection.
- **FR-004**: Matches from collections other than the preferred one MUST be grouped by collection, each collection's matches kept together.
- **FR-005**: The groups for the non-preferred collections MUST appear in this order: the default collection first, when it is not already the preferred collection, then the remaining collections alphabetically by name.
- **FR-006**: Every result MUST show the name of the collection it is in.
- **FR-007**: A movie held in more than one collection MUST appear once under each collection that holds it.
- **FR-008**: A collection with no matches MUST NOT be listed.
- **FR-009**: The option to search another collection MUST no longer be offered.
- **FR-010**: The option to search the web MUST be offered with every search, whether or not any collection had a match, and MUST behave as it does today.
- **FR-011**: When the preferred collection has no matches and at least one other collection does, the assistant MUST say so before listing the other collections' matches.
- **FR-012**: Each collection's group MUST show at most as many results as a one-collection search shows today, and MUST tell the member when that collection has more matches than are shown.
- **FR-013**: Naming a collection in a search request MUST only decide which collection's results come first; the search MUST still cover all of the member's collections, and no way to restrict a search to a single collection is provided.
- **FR-014**: When no collection holds a match, the assistant MUST say so and offer the web search.
- **FR-015**: A member MUST only ever receive results from their own collections.
- **FR-016**: If one or more collections cannot be searched, the assistant MUST tell the member the results are incomplete and name the collections that could not be searched.
- **FR-017**: The search MUST behave identically on web and Android, with nothing available on one and missing on the other.
- **FR-018**: What counts as a match MUST NOT change; only where the search looks and how results are arranged.

### Key Entities *(include if feature involves data)*

- **Collection**: a named set of movies belonging to one member. A member may have several, one of which is their default.
- **Preferred collection**: for a single search, the collection whose matches are listed first: the named, current or default collection.
- **Search result**: one movie in one collection that matched the search, shown together with the name of that collection. The same movie in two collections is two search results.
- **Collection group**: all of one collection's search results, shown together, limited to today's per-search result limit.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A single search covers all of the member's collections; a second search to check another collection is never needed.
- **SC-002**: 100% of collection results show the name of their collection, on both web and Android.
- **SC-003**: In every search, all matches from the current, default or named collection appear above all other matches.
- **SC-004**: In every search, matches from the other collections are grouped by collection with no interleaving, the default collection's group first and the rest in alphabetical order by name.
- **SC-005**: A movie held in N collections appears exactly N times, once under each collection.
- **SC-006**: The option to search another collection is offered in 0% of searches.
- **SC-007**: The option to search the web is offered in 100% of searches, with or without collection matches.
- **SC-008**: All of the above are demonstrated on both web and Android with a member who has at least three collections and one movie held in two of them.
- **SC-009**: A search across all collections completes no more than 2 seconds later than a search of one collection does today, for a member with up to 10 collections.
- **SC-010**: Whenever a collection has more matches than are shown, the member is told so in 100% of cases.

## Assumptions

- The persona is the **Member**: a signed-in person who keeps one or more movie collections and uses the movie assistant to search them.
- "All collections" means every collection belonging to the signed-in member. Nothing is searched on behalf of, or shared from, another member.
- How the preferred collection is chosen (named, current, default) is unchanged from today.
- The per-collection result limit is whatever a one-collection assistant search shows today; this feature does not change that number.
- Out of scope: the app's own search and filter screens; how matching works; the web search itself, its result cards and the add-to-collection flow; and other assistant actions (adding, moving, organizing, importing, navigating), which keep working on one collection as they do today.
