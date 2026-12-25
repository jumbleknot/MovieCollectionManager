/**
 * BFF /health endpoint (feature 123; contracts/flag-token-check.md, api-specs/bff-health-api.yaml).
 * GET /bff-api/health — public, no auth, always 200.
 *
 * Carries the flag-token check, coarsely (`ok`, `not-checked` or `misconfigured`): the post-deploy
 * probe reads it and warns on `misconfigured`, and a flag misconfiguration never fails health. The
 * first call — made by server.js itself just after it listens — logs the check's ERROR line.
 */

import { checkFlagTokenOnce, publicFlagTokenStatus } from '@/bff-server/flag-token-check';
import { withRequestContext } from '@/bff-server/request-context';
import { securityHeaders } from '@/bff-server/security-headers';

export async function GET(_req: Request): Promise<Response> {
  return withRequestContext(async () =>
    Response.json(
      { status: 'ok', flagToken: publicFlagTokenStatus(checkFlagTokenOnce(process.env)) },
      { status: 200, headers: securityHeaders({ 'Cache-Control': 'no-store' }) },
    ),
  );
}
