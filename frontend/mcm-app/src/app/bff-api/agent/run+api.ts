/**
 * BFF /bff-api/agent/run route (T028 + T029) — CopilotKit runtime endpoint.
 *
 * The @copilotkit/react-native client speaks the CopilotKit runtime protocol (runtimeUrl),
 * so this route hosts the CopilotKit runtime (CopilotRuntime + an AG-UI `HttpAgent` →
 * the AG-UI-native gateway). The gateway exposes a native AG-UI endpoint (FastAPI +
 * ag_ui_langgraph), so the runtime binds it with the AG-UI `HttpAgent` from `@ag-ui/client`
 * — NOT `LangGraphHttpAgent`, which speaks the LangGraph Platform REST API (different
 * protocol) and 404s against the AG-UI endpoint. This is the framework's STANDARD library
 * bridge — not the bespoke per-event translation the constitution prohibits; the gateway
 * still emits AG-UI natively (research R6). The BFF remains the security boundary and sole
 * gateway caller.
 *
 * Auth is enforced per-handler BEFORE delegating to the runtime (401 UNAUTHORIZED /
 * 403 FORBIDDEN), consistent with every existing BFF route and proven by T028a.
 *
 * T023/T025: the gateway URL is resolved by `agent-gateway-client` (mode-aware) and,
 * when token exchange is configured, the BFF mints a run-scoped RFC 8693 subject token
 * (`agent-subject-token`) and attaches it to the AG-UI `HttpAgent` so backend tool calls
 * (US1) carry the user's downscoped identity. A refused mint refuses the request (feature 085):
 * 401 when Keycloak rejects the member's credential, a retryable 503 when it is unreachable — never
 * a run without identity, which is what surfaced as "No caller identity is available".
 */

import {
  CopilotRuntime,
  ExperimentalEmptyAdapter,
  copilotRuntimeNextJSAppRouterEndpoint,
} from '@copilotkit/runtime';

import { requireAuth } from '@/bff-server/auth';
import { requireMcUser } from '@/bff-server/role-check';
import { withRequestContext } from '@/bff-server/request-context';
import { handleMcApiError } from '@/bff-server/mc-api-error';
import { createMovieAssistantAgent } from '@/bff-server/agent-gateway-client';
import {
  mintSubjectToken,
  isSubjectTokenExchangeConfigured,
} from '@/bff-server/agent-subject-token';
import {
  checkAgentRequestRateLimit,
  enforceAgentCostCeiling,
  recordEstimatedTurnCost,
  isBillableAgentRun,
} from '@/bff-server/agent-rate-limiter';
import { enforceAllowedAgentMethod } from '@/bff-server/agent-method-allowlist';
import { enforceAgentThreadOwnership } from '@/bff-server/agent-thread-owner';
import { extractApprovalDecision, extractThreadId } from '@/bff-server/agent-resume';
import { resolveForRun } from '@/bff-server/agent-config-service';
import { securityHeaders } from '@/bff-server/security-headers';
import type { ResolvedRunConfig } from '@/types/agent-config';
import {
  getAgentUiSnapshot,
  getAgentImportFile,
  clearAgentImportFile,
} from '@/bff-server/cache-service';
import { audit } from '@/bff-server/audit-sink';

const ENDPOINT = '/bff-api/agent/run';

/**
 * Mint the run-scoped subject token. Undefined only when token exchange is not configured for this
 * environment (FR-004); a refused exchange throws (feature 085). The
 * minted token is never logged or checkpointed (SC-004).
 */
async function resolveSubjectToken(userToken: string): Promise<string | undefined> {
  if (!isSubjectTokenExchangeConfigured()) return undefined;
  // Feature 085 (item #844): a refused mint is NOT swallowed. It propagates as an
  // AgentIdentityError — 401 (renew, then sign in) or a retryable 503 — and the route answers with it
  // before the gateway is reached, so no assistant step runs without the member's identity.
  const { token } = await mintSubjectToken(userToken);
  return token;
}

/**
 * Read the per-user sanitized UI snapshot cached by /ui-state (US3/R15) and parse it for the
 * `X-UI-Snapshot` header. Returns undefined when none is cached or the value is corrupt — the
 * run proceeds without it and the assistant clarifies a "this" reference rather than guessing.
 */
async function resolveUiSnapshot(userId: string): Promise<Record<string, unknown> | undefined> {
  try {
    const raw = await getAgentUiSnapshot(userId);
    if (!raw) return undefined;
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Read (and consume) the per-user import-file reference stashed by /import-upload (014 US2).
 * Single-use per run: cleared after reading so it bridges to exactly the next import turn. The
 * handle is an opaque transient-store key — never file bytes, never a credential.
 */
async function resolveImportFile(
  userId: string,
): Promise<{ handle: string; filename?: string } | undefined> {
  try {
    const raw = await getAgentImportFile(userId);
    if (!raw) return undefined;
    await clearAgentImportFile(userId);
    const parsed: unknown = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof (parsed as { handle?: unknown }).handle === 'string' &&
      (parsed as { handle: string }).handle
    ) {
      const ref = parsed as { handle: string; filename?: unknown };
      return {
        handle: ref.handle,
        filename: typeof ref.filename === 'string' ? ref.filename : undefined,
      };
    }
    return undefined;
  } catch {
    return undefined;
  }
}

async function gated(req: Request, enforceLimits: boolean): Promise<Response> {
  try {
    const headers = Object.fromEntries(req.headers.entries());
    const { user, accessToken } = await requireAuth(headers);
    requireMcUser(user);

    // Per-run resolved credentials (decrypted in memory) for a runnable config; null until
    // resolved for a billable run. Threaded to the gateway in US2 (T032); never persisted.
    let runConfig: ResolvedRunConfig | null = null;

    // Item #284: whether THIS request actually runs the graph. Hoisted out of the `enforceLimits`
    // block below because the per-run bridges (UI snapshot, single-use import file) are resolved
    // after it and must key off the same signal — a CopilotKit handshake POST runs no graph, so it
    // must not consume a pending upload. Stays false for the /info GET, whose empty body would
    // otherwise classify as billable under `isBillableAgentRun`'s default-deny.
    let billable = false;

    // Per-user request rate limit + cross-user thread guard + per-user/session cost ceiling (T027,
    // FR-020a / SC-011). Applied for an actual POST, not the runtime /info GET probe. A breach
    // throws RateLimitError → 429 with a friendly message and no run is started (no action). The
    // per-agent gateway limit is T027a.
    if (enforceLimits) {
      // Read the POST body once (cloned) for op classification + thread-ownership binding + audit.
      let bodyText = '';
      try {
        bodyText = await req.clone().text();
      } catch {
        /* unreadable body → names no method → refused below */
      }
      // Only the methods the app uses go further (spec 116, item #1212).
      enforceAllowedAgentMethod(bodyText);

      // Only a model run (`agent/run`, `agent/suggest`) is billable. The CopilotKit handshakes
      // (`info` = the runtime-info fetch the dock issues on OPEN, `agent/connect`, `agent/stop`, …;
      // item #806) run no model and cost nothing — cost-gating them would lock a user who is over the ceiling
      // out of even opening the dock (a cryptic runtime_info_fetch_failed) and burn budget on every
      // dock mount. The rate limit and the cross-user thread guard still apply to EVERY POST.
      billable = isBillableAgentRun(bodyText);

      // FR-002 gate (US1): a billable LLM run requires a runnable per-user config (enabled +
      // the chosen provider's credential + a TMDB key). Resolve it BEFORE any rate-limit/cost
      // accrual or gateway call — an unconfigured/disabled user incurs no cost and triggers no
      // model/TMDB call (SC-001/SC-002). The decrypted creds are per-run, in-memory only.
      if (billable) {
        runConfig = await resolveForRun(user.id);
        if (!runConfig) {
          return Response.json(
            { type: 'assistant_not_configured' },
            { status: 200, headers: securityHeaders() },
          );
        }
      }

      await checkAgentRequestRateLimit(user.id);
      // US5: a runnable config's personal costLimitUsd overrides the global ceiling for this
      // user; unset → the global default governs (SC-005). resolveForRun returns it per-run.
      if (billable) await enforceAgentCostCeiling(user.id, runConfig?.costLimitUsd ?? undefined);

      // Bind the client-supplied thread to its owner BEFORE any gateway call. A cross-user
      // thread_id throws ForbiddenError → 403 and no run starts (cross-user resume guard,
      // implementation-review 2026-06-09). First use claims the thread for this user.
      await enforceAgentThreadOwnership(user.id, extractThreadId(bodyText));

      // SC-002 approval audit: CopilotKit's useInterrupt resumes through THIS /run endpoint (not
      // /resume), forwarding the decision in the body. Record an ApprovalDecision before the run
      // applies any write. Best-effort (never throws) — the audit must not block.
      try {
        const approval = extractApprovalDecision(bodyText);
        if (approval) {
          audit('approval_decision', {
            userId: user.id,
            threadId: approval.threadId,
            proposalId: approval.proposalId,
            decision: approval.decision,
          });
        }
      } catch {
        /* best-effort audit — never block the run */
      }

      // Accrue the per-turn cost estimate so the session cost ceiling actually trips (SC-011 —
      // the real LangFuse figure is observability-gated; this fixed estimate bounds spend in the
      // default config). Only a billable LLM run accrues — a non-LLM handshake read costs nothing
      // and must not burn budget. The pre-flight ceiling check above already guaranteed "no action"
      // on a prior breach; this counts the turn now starting so the NEXT turn sees it.
      if (billable) await recordEstimatedTurnCost(user.id);
    }

    const subjectToken = await resolveSubjectToken(accessToken);
    // US3/R15: bridge the cached sanitized UI snapshot to the gateway (billable turns only — a
    // handshake read runs no graph). Resolves "this"/current-screen references.
    const uiSnapshot = billable ? await resolveUiSnapshot(user.id) : undefined;
    // 014 US2: bridge a pending uploaded spreadsheet (billable turns only) so an `import` turn
    // reaches the gateway with its file handle. Single-use — consumed here.
    //
    // Item #284: gated on `billable`, NOT on `enforceLimits`. Every POST sets `enforceLimits`,
    // including the CopilotKit handshakes (`info` — issued on dock OPEN — `agent/connect`, …).
    // Item #806: those were GraphQL op names once; the single-endpoint client sends `{ method }`
    // envelopes, and a classifier still keyed on the op name made every handshake billable again. Under the old condition any handshake landing between the upload
    // and the import turn silently ATE the single-use handle, and the import turn then reached the
    // gateway with nothing: the assistant answered as though no spreadsheet had been uploaded, with
    // no error anywhere. Both bridges share the one condition so they cannot drift apart again.
    const importFile = billable ? await resolveImportFile(user.id) : undefined;
    // US2 (T032): pass the per-run resolved credentials to the gateway as X-Agent-Config so the
    // model + TMDB calls use the user's own keys. Only present for a billable run that resolved a
    // runnable config above; never set for the /info handshake. Decrypted, in-memory, per-run only.
    const runtime = new CopilotRuntime({
      // This map used to carry `as unknown as AgentsConfig` (item #371). The reason was real: the
      // gateway `HttpAgent` came from the app's `@ag-ui/client` while `@copilotkit/runtime@1.59.5`
      // bundled an OLDER copy (0.0.53), so their `AbstractAgent` types were nominally distinct
      // though structurally identical, and the assignment was a TS2322.
      //
      // Since feature 066 both sides are one `@ag-ui/client` — `@copilotkit/runtime` depends on
      // exactly the version this app pins (0.0.59 at 1.70.1; 1.0.2 at 1.79.1, feature 081 US7, and
      // still 1.0.2 at 1.87.1, item #1015, where the lockfile holds that single version) — so there
      // is one `AbstractAgent` type and the cast has nothing left to bridge. Verified by removing
      // it: `tsc --noEmit` is clean.
      //
      // The warning that came with the old cast still stands, and is the reason this is written out
      // rather than deleted: do NOT force the versions together with `pnpm.overrides` if they ever
      // diverge again. That makes tsc pass WITHOUT a cast but BREAKS copilotkit's runtime — forcing
      // its bundled 0.0.53 to 0.0.57 killed the streamed-reply path and app-e2e's assistant.spec
      // failed 2/2 (PR #100, 2026-07-22). Convergence upstream is what made the cast removable; a
      // dedupe is not the same thing and is not a substitute. If a future bump reintroduces the
      // mismatch, restore the cast — do not override the version.
      agents: {
        movie_assistant: createMovieAssistantAgent({
          subjectToken,
          uiSnapshot,
          importFile,
          agentConfig: runConfig ?? undefined,
        }),
      },
    });

    const { handleRequest } = copilotRuntimeNextJSAppRouterEndpoint({
      runtime,
      serviceAdapter: new ExperimentalEmptyAdapter(),
      endpoint: ENDPOINT,
    });
    // Feature 032 (US2, FR-008/FR-009): the CopilotKit runtime defaults to `cors: true`, stamping
    // `Access-Control-Allow-Origin: *` on its Response (ZAP 10098). The web client and BFF are
    // same-origin, so no cross-origin allowance is needed — strip it (and the credentials header)
    // from the returned Response headers. The streaming body and all content headers are untouched.
    const res = await handleRequest(req);
    res.headers.delete('access-control-allow-origin');
    res.headers.delete('access-control-allow-credentials');
    return res;
  } catch (err) {
    return handleMcApiError(err, 'agent_run');
  }
}

export async function POST(req: Request): Promise<Response> {
  return withRequestContext(() => gated(req, true));
}

export async function GET(req: Request): Promise<Response> {
  // The CopilotKit client issues a GET for runtime /info; gate it like the run POST
  // (auth only — the /info probe is a handshake, not a billable agent turn).
  return withRequestContext(() => gated(req, false));
}
