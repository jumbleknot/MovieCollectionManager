/**
 * Feature 114 (T074, FR-040): browser JS coverage for mcm-app's informational `e2e-web-gate` figure.
 *
 * Active ONLY when all three hold, so every other run is byte-for-byte the suite it was:
 *   - `E2E_COVERAGE_DIR` is set (app-e2e forwards it to the gate-tier container alone);
 *   - `E2E_TIER === 'gate'` (the model tier is non-deterministic and never measured);
 *   - the browser is Chromium (`page.coverage` is a Chromium-only API).
 *
 * Each test's raw V8 entries are written to `$E2E_COVERAGE_DIR/browser/<testId>.json`;
 * `scripts/convert-v8-coverage.mjs --browser` maps them through the exported client's source maps.
 * Composed into the chain `worker-session.ts` exports, so no spec imports it directly.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { test as base } from './client-evidence';

const DIR = process.env['E2E_COVERAGE_DIR'];
const ENABLED = Boolean(DIR) && process.env['E2E_TIER'] === 'gate';

export const test = base.extend({
  page: async ({ page, browserName }, use, testInfo) => {
    if (!ENABLED || browserName !== 'chromium') {
      await use(page);
      return;
    }
    await page.coverage.startJSCoverage({ resetOnNavigation: false });
    await use(page);
    const entries = await page.coverage.stopJSCoverage();
    const out = join(DIR as string, 'browser');
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, `${testInfo.testId}.json`), JSON.stringify(entries));
  },
});
