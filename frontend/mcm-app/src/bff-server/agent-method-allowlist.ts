/**
 * The CopilotKit single-route methods `/bff-api/agent/run` accepts (spec 116, item #1212).
 *
 * Security: the runtime serves more methods than the app uses, and each names its thread in its own
 * place. `resource/request` carries a runtime path (`/threads/<id>/messages`) in `params.path`,
 * where `extractThreadId` does not look, so the ownership check saw nothing to bind and the runtime
 * answered with another member's conversation. Listing what is allowed, rather than teaching the
 * check each new shape, also refuses any method a CopilotKit upgrade adds.
 *
 * Before adding a method, make `extractThreadId` read the thread that method acts on.
 */

import { ForbiddenError } from '@/types/errors';

const ALLOWED_AGENT_METHODS: ReadonlySet<string> = new Set([
  'info', // runtime info, fetched when the dock opens
  'agent/connect',
  'agent/run',
  'agent/stop',
]);

/** Throws ForbiddenError (403) unless the POST body names an allowed method, matched exactly. */
export function enforceAllowedAgentMethod(bodyText: string): void {
  let method: unknown;
  try {
    method = (JSON.parse(bodyText) as { method?: unknown } | null)?.method;
  } catch {
    /* unparseable → no method → refused below */
  }
  if (typeof method !== 'string' || !ALLOWED_AGENT_METHODS.has(method)) {
    throw new ForbiddenError('This assistant operation is not available.');
  }
}
