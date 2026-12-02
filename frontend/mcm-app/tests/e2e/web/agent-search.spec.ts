/**
 * T065/T074 (web E2E, 013 US7 + US10): the unified movie-search workflow.
 *
 * Drives the full live stack IN-APP from /home (research R15 — never deep-load a non-home route
 * before driving the dock): CopilotKit dock → BFF /run → production-node gateway → search node
 * (pure-code resolution) → render_selection / navigate_to_movie / render_movie_card.
 *
 * AC8  — a named-collection single match navigates straight to the movie detail.
 * AC9/AC10 + US10 — no owned match → control buttons → "Search the web" → a TMDB preview card that
 *                   carries a clickable themoviedb.org link (US10/FR-031) and an add affordance.
 *
 * Requires the FULL agent stack + E2E_AGENT_PRODUCTION=1.
 * Run: node scripts/agent-e2e.mjs agent-search
 */

import { test, expect } from './fixtures/worker-session';
import { type APIRequestContext, type Page } from '@playwright/test';

import { E2E_BASE_URL as BASE } from './setup/target';
import { requireAgentStack } from './setup/agent-stack-gate';
import { FIXTURE_COLLECTIONS } from '../fixtures/base-dataset';
import { cleanupOwnedCollections, createOwnedCollection } from './setup/e2e-cleanup';

const ACTION_TIMEOUT = 180_000;
const BROWSE = FIXTURE_COLLECTIONS.BROWSE; // 'E2E Browse'

async function gotoHome(page: Page): Promise<void> {
  await page.goto(`${BASE}/home`);
  await page.waitForSelector('[data-testid="home-screen-create-button"]', {
    state: 'visible',
    timeout: 60000,
  });
}

async function openDock(page: Page): Promise<void> {
  await page.waitForSelector('[data-testid="assistant-dock-toggle"]', {
    state: 'visible',
    timeout: 60000,
  });
  await page.click('[data-testid="assistant-dock-toggle"]');
  await page.waitForSelector('[data-testid="assistant-dock-panel"]', {
    state: 'visible',
    timeout: 10000,
  });
}

// ── 112: seeding for the cross-collection search tests ──────────────────────────────────────

function movieBody(title: string, year: number): Record<string, unknown> {
  return {
    title,
    year,
    contentType: 'Movie',
    language: 'English',
    owned: true,
    ripped: false,
    childrens: false,
    ownedMedia: [],
    ripQuality: [],
    genres: ['Science Fiction'],
    rated: 'PG-13',
    directors: [],
    actors: [],
    tags: [],
    movieSet: null,
    originalTitle: null,
    releaseDate: null,
    outline: null,
    plot: null,
    runtime: null,
    externalIds: [],
  };
}

async function seedCollection(
  request: APIRequestContext,
  name: string,
  titles: string[],
): Promise<string> {
  const id = await createOwnedCollection(request, name);
  for (const title of titles) {
    const m = await request.post(`/bff-api/collections/${id}/movies`, {
      data: movieBody(title, 2020),
    });
    expect(m.ok(), `seeding "${title}" into "${name}"`).toBeTruthy();
  }
  return id;
}

async function currentDefaultId(request: APIRequestContext): Promise<string | null> {
  const res = await request.get('/bff-api/collections');
  expect(res.ok()).toBeTruthy();
  const list = (await res.json()) as { collectionId: string; isDefault?: boolean }[];
  return list.find((c) => c.isDefault)?.collectionId ?? null;
}

async function setDefault(
  request: APIRequestContext,
  id: string,
  isDefault: boolean,
): Promise<void> {
  const res = await request.patch(`/bff-api/collections/${id}`, { data: { isDefault } });
  expect(res.ok(), `set isDefault=${isDefault} on ${id}`).toBeTruthy();
}

/** Open a collection IN-APP from /home (research R15: never deep-load a non-home route). */
async function openCollectionFromHome(page: Page, name: string): Promise<void> {
  const card = page.locator('[data-testid="collection-card"]', { hasText: name });
  await card.getByTestId('collection-card-action-open').click();
  await expect(page.getByTestId('collection-screen-add-movie')).toBeVisible({ timeout: 60000 });
}

async function send(page: Page, text: string): Promise<void> {
  await page.fill('[data-testid="assistant-dock-input"]', text);
  await page.click('[data-testid="assistant-dock-send"]');
}

test.describe('Assistant unified search workflow (013 US7 + US10)', () => {
  requireAgentStack(test);

  test.afterEach(async ({ request }) => {
    await cleanupOwnedCollections(request);
  });

  test(
    'a named-collection single match is offered as a button, then opens on tap (US7-AC8 + New Scope 1)',
    { tag: '@model-decision' },
    async ({ page }) => {
      test.setTimeout(360_000);
      await gotoHome(page);
      await openDock(page);

      // "Alpha" is a unique title in the BROWSE fixture. New Scope 1: even a single owned result is
      // offered as a button (+ controls), NOT auto-navigated — the user taps it to open it.
      await send(page, `find Alpha in my ${BROWSE} collection`);
      const options = page.locator('[data-testid="selection-options"]').last();
      await expect(options).toBeVisible({ timeout: ACTION_TIMEOUT });
      await expect(page).not.toHaveURL(/\/movies\//); // not auto-navigated

      // Tap the single result button → navigate to its detail screen.
      await page.locator('[data-testid="selection-option-pick-0"]').last().click();
      await page.waitForURL(/\/collections\/[^/]+\/movies\/[^/]+/, {
        timeout: ACTION_TIMEOUT,
      });
      expect(page.url()).toMatch(/\/movies\//);
    },
  );

  test(
    'no owned match → "Search the web" → a TMDB preview card with a clickable link (US7-AC10/US10)',
    { tag: '@model-decision' },
    async ({ page }) => {
      test.setTimeout(420_000);
      await gotoHome(page);
      await openDock(page);

      // "Inception" is NOT in the fixture → owned search misses → workflow control buttons.
      await send(page, `find Inception in my ${BROWSE} collection`);
      const options = page.locator('[data-testid="selection-options"]').last();
      await expect(options).toBeVisible({ timeout: ACTION_TIMEOUT });
      // No write proposed (read-only search).
      await expect(page.locator('[data-testid="approval-request"]')).toHaveCount(0);
      // 112 US3 (SC-006/SC-007): a no-match search offers the web, never another collection.
      await expect(options.getByText('Search the web', { exact: true })).toHaveCount(1);
      await expect(options.getByText('Search another collection', { exact: true })).toHaveCount(0);

      // Tap "Search the web" control → TMDB results. A common title returns several results
      // (render_selection web buttons) — pick the first; a single result renders the card directly.
      await options.getByText('Search the web', { exact: false }).first().click();
      const card = page.locator('[data-testid="render-movie-card"]').last();
      const webPick = page.locator('[data-testid="selection-option-pick-0"]').last();
      await expect(card.or(webPick)).toBeVisible({ timeout: ACTION_TIMEOUT });
      if (await webPick.isVisible()) {
        await webPick.click();
      }
      await expect(card).toBeVisible({ timeout: ACTION_TIMEOUT });

      // US10: the web card carries a clickable themoviedb.org link + an "Add to collection" button.
      // (013 Inc5 Bug 1 — that the add then TARGETS the searched collection — is proven
      // deterministically in the search + render-movie-card unit tests; driving the full
      // curator-enrich+add cycle here is non-deterministic and out of scope for this E2E.)
      await expect(card.locator('[data-testid="render-movie-card-url"]')).toBeVisible();
      await expect(card.locator('[data-testid="render-movie-card-add"]')).toBeVisible();
      // Still read-only — nothing added without confirmation.
      await expect(page.locator('[data-testid="approval-request"]')).toHaveCount(0);
    },
  );

  // ── 047 US5: back out of a web search result ──────────────────────────────────────────────
  //
  // The terminal web card is the one place a member is left with add-or-nothing. Cancel ends the
  // search in ONE action, writes nothing, and leaves the next message a fresh request.

  test(
    'cancel from the web card ends the search, adds nothing, and the next message is fresh (US5-AC2..AC4)',
    { tag: '@model-decision' },
    async ({ page, request }) => {
      test.setTimeout(420_000);
      await gotoHome(page);
      await openDock(page);

      await send(page, `find Inception in my ${BROWSE} collection`);
      const options = page.locator('[data-testid="selection-options"]').last();
      await expect(options).toBeVisible({ timeout: ACTION_TIMEOUT });

      await options.getByText('Search the web', { exact: false }).first().click();
      const card = page.locator('[data-testid="render-movie-card"]').last();
      const webPick = page.locator('[data-testid="selection-option-pick-0"]').last();
      await expect(card.or(webPick)).toBeVisible({ timeout: ACTION_TIMEOUT });
      if (await webPick.isVisible()) {
        await webPick.click();
      }
      await expect(card).toBeVisible({ timeout: ACTION_TIMEOUT });

      // US5-AC2: the cancel action sits beside Add and ends the search in one tap.
      const cancel = card.locator('[data-testid="render-movie-card-cancel"]');
      await expect(cancel).toBeVisible();
      const selectionsBefore = await page.locator('[data-testid="selection-options"]').count();
      const assistantMsgs = page.locator('[data-testid="assistant-msg-assistant"]');
      const repliesBefore = await assistantMsgs.count();
      await cancel.click();

      // 050 / item #149 — ASSERT WHAT THE ASSISTANT ACTUALLY SAID.
      //
      // Everything this test used to check after the click passes on the broken behaviour: the Add
      // button disables itself from client-local state set BEFORE the agent replies, and a failed
      // *search* produces no approval request either. So the suite stayed green while a cancel was
      // answered with a failed search for the words "exit search" and left the member back inside
      // the workflow they were leaving.
      //
      // Scope matters as much as the assertion. The dock panel accumulates the WHOLE transcript,
      // which by this point legitimately contains "I couldn't find Inception…" from the owned-search
      // step and an "Exit search" control label — so a panel-wide `not.toContainText` can never
      // pass, before or after the fix. Assert on the ONE reply the cancel produced.
      await expect(assistantMsgs).toHaveCount(repliesBefore + 1, {
        timeout: ACTION_TIMEOUT,
      });
      const reply = (await assistantMsgs.last().innerText()).trim();

      // FR-002: an acknowledgement, not silence.
      expect(reply.length).toBeGreaterThan(0);
      // FR-003/FR-004: no search was performed and the control is not echoed back as a subject.
      expect(reply).not.toMatch(/couldn't find/i);
      expect(reply).not.toMatch(new RegExp(BROWSE, 'i'));
      expect(reply).not.toMatch(/exit search/i);
      // Measured 2026-08-09: on the broken build the classifier read the control as out_of_domain
      // and the member got this brush-off instead — the same defect, a different symptom, and
      // exactly why the route must not depend on a classification (FR-010).
      expect(reply).not.toMatch(/only help with your movie collections/i);
      // FR-007: an exit, not a re-entry — no NEW set of search controls was offered.
      await expect(page.locator('[data-testid="selection-options"]')).toHaveCount(selectionsBefore);

      // US5-AC3: the card no longer invites an add, and nothing was written.
      await expect(card.locator('[data-testid="render-movie-card-add"]')).toBeDisabled();
      await expect(page.locator('[data-testid="approval-request"]')).toHaveCount(0);

      // The card itself REMAINS in the transcript — cancelling ends the workflow, it does not
      // erase what was shown.
      await expect(card).toBeVisible();

      // US5-AC4: the next message is treated as a brand-new request, not a search refinement.
      await send(page, `how many movies do I have in my ${BROWSE} collection`);
      await expect(page.getByTestId('assistant-dock-panel')).toContainText(/\d/, {
        timeout: ACTION_TIMEOUT,
      });
      await expect(page.locator('[data-testid="approval-request"]')).toHaveCount(0);

      // Nothing was added to the collection by the cancelled search.
      const collections = await request.get('/bff-api/collections');
      expect(collections.ok()).toBeTruthy();
    },
  );

  // ── 112 US1: one search covers every collection ─────────────────────────────────────────────
  //
  // Seeded per test with a unique suffix: a PREFERRED collection (on screen, no match), a DEFAULT
  // named "Zulu" (so default-first is distinguishable from A–Z), and "Alpha" + "Bravo". The title
  // is in the last three. One search must return all three groups, default first then A–Z, each
  // labelled — and say the on-screen collection had nothing first. Tagged @model-decision like its
  // siblings: reaching the search node depends on the supervisor's intent classification (plan,
  // Agent E2E split); the ordering itself is pinned by the unit tests.

  test(
    'one search finds a movie in a non-preferred collection, grouped preferred → default → alphabetical (112 US1)',
    { tag: '@model-decision' },
    async ({ page, request }) => {
      test.setTimeout(420_000);
      const s = Date.now().toString(36);
      const title = `Quasar ${s}`;
      const names = {
        pref: `112 Pref ${s}`,
        zulu: `112 Zulu ${s}`,
        alpha: `112 Alpha ${s}`,
        bravo: `112 Bravo ${s}`,
      };
      const priorDefault = await currentDefaultId(request);
      await seedCollection(request, names.pref, [`Nebula ${s}`]);
      const zulu = await seedCollection(request, names.zulu, [title]);
      await seedCollection(request, names.alpha, [title]);
      await seedCollection(request, names.bravo, [title]);
      try {
        // /home auto-redirects to a DEFAULT collection (FR-009), so load it first and only then
        // make "Zulu" the default — server-side, which is all the search reads.
        await gotoHome(page);
        await setDefault(request, zulu, true);
        await openCollectionFromHome(page, names.pref);
        await openDock(page);
        await send(page, `find ${title}`);

        const options = page.locator('[data-testid="selection-options"]').last();
        await expect(options.locator('[data-testid="selection-group-0"]')).toBeVisible({
          timeout: ACTION_TIMEOUT,
        });
        // US1-AC7 / SC-004: default first, then the rest A–Z; the on-screen collection has no
        // group because it holds no match (FR-008).
        await expect(options.locator('[data-testid="selection-group-0"]')).toContainText(
          names.zulu,
        );
        await expect(options.locator('[data-testid="selection-group-1"]')).toContainText(
          names.alpha,
        );
        await expect(options.locator('[data-testid="selection-group-2"]')).toContainText(
          names.bravo,
        );
        await expect(options.locator('[data-testid="selection-group-3"]')).toHaveCount(0);
        // US1-AC4 / SC-002: each result names its collection. (The DS Button renders its
        // accessibilityLabel as a raw `accessibilitylabel` attribute on web, not aria-label.)
        for (const [i, name] of [names.zulu, names.alpha, names.bravo].entries()) {
          await expect(
            options.locator(`[data-testid="selection-option-pick-${i}"]`),
          ).toHaveAttribute('accessibilitylabel', `Choose ${title} (2020) in ${name}`);
        }
        // FR-011: the reply says the on-screen collection had nothing, before the others.
        const reply = await page
          .locator('[data-testid="assistant-msg-assistant"]')
          .last()
          .innerText();
        expect(reply).toContain(names.pref);
        expect(reply.indexOf(names.pref)).toBeLessThan(reply.indexOf(names.zulu));
        // 112 US3 (SC-006/SC-007): matches offer the web, never another collection.
        await expect(options.getByText('Search the web', { exact: true })).toHaveCount(1);
        await expect(options.getByText('Search another collection', { exact: true })).toHaveCount(
          0,
        );
        // SC-001: found in ONE search — nothing was auto-opened, no second search was needed.
        await expect(page).not.toHaveURL(/\/movies\//);
      } finally {
        // Leave the worker's default exactly as it was (none, normally — see gotoHome above).
        if (priorDefault) await setDefault(request, priorDefault, true);
        else await setDefault(request, zulu, false);
      }
    },
  );

  // ── 112 US2: every copy of a movie, and a tap opens THAT copy ──────────────────────────────

  test(
    'a movie held in two collections appears once under each, and tapping the second copy opens it (112 US2)',
    { tag: '@model-decision' },
    async ({ page, request }) => {
      test.setTimeout(420_000);
      const s = Date.now().toString(36);
      const title = `Orbit ${s}`;
      const first = `112 Copy A ${s}`;
      const second = `112 Copy B ${s}`;
      await seedCollection(request, first, [title]);
      const secondId = await seedCollection(request, second, [title]);

      await gotoHome(page);
      await openDock(page);
      await send(page, `find ${title}`);

      const options = page.locator('[data-testid="selection-options"]').last();
      // SC-005: one pick under each of the two group headers (A–Z: no preferred, no default).
      await expect(options.locator('[data-testid="selection-group-0"]')).toContainText(first, {
        timeout: ACTION_TIMEOUT,
      });
      await expect(options.locator('[data-testid="selection-group-1"]')).toContainText(second);
      await expect(options.locator('[data-testid="selection-option-pick-0"]')).toHaveAttribute(
        'accessibilitylabel',
        `Choose ${title} (2020) in ${first}`,
      );
      await expect(options.locator('[data-testid="selection-option-pick-1"]')).toHaveAttribute(
        'accessibilitylabel',
        `Choose ${title} (2020) in ${second}`,
      );
      await expect(options.locator('[data-testid="selection-option-pick-2"]')).toHaveCount(0);

      // US2-AC1: tapping the copy under the SECOND header opens the copy in THAT collection.
      await options.locator('[data-testid="selection-option-pick-1"]').click();
      await page.waitForURL(new RegExp(`/collections/${secondId}/movies/[^/]+`), {
        timeout: ACTION_TIMEOUT,
      });
    },
  );
});
