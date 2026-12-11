/**
 * The run route accepts only the CopilotKit methods the app uses (spec 116, item #1212).
 *
 * The single-route runtime also serves `resource/request`, whose target path rides in
 * `params.path` (`/threads/<id>/messages`). The ownership check never sees a thread there, so it
 * had nothing to refuse and the runtime answered with another member's conversation. Driven end to
 * end through the REAL `extractThreadId` and `enforceAgentThreadOwnership`, like
 * `agent-stop-ownership.test.ts`, so the assertion is the observable one: the refused request never
 * reaches the runtime.
 */

import { ClientRole } from '@/types/auth';
import type { UserProfile } from '@/types/auth';
import { ForbiddenError } from '@/types/errors';

const mockRequireAuth = jest.fn();
jest.mock('@/bff-server/auth', () => ({
  requireAuth: (...args: unknown[]) => mockRequireAuth(...args),
}));

jest.mock('@/bff-server/request-context', () => ({
  withRequestContext: (fn: () => Promise<unknown>) => fn(),
}));

jest.mock('@/bff-server/security-headers', () => ({ securityHeaders: () => new Headers() }));

// Rethrow, so the refusal is observed as the typed error rather than a mapped 403 body.
jest.mock('@/bff-server/mc-api-error', () => ({
  handleMcApiError: (err: unknown) => {
    throw err;
  },
}));

jest.mock('@/bff-server/agent-subject-token', () => ({
  isSubjectTokenExchangeConfigured: () => false,
  mintSubjectToken: jest.fn(),
}));

jest.mock('@/bff-server/agent-config-service', () => ({
  resolveForRun: jest.fn(async () => ({ costLimitUsd: null })),
}));

jest.mock('@/bff-server/audit-sink', () => ({ audit: jest.fn() }));
jest.mock('@/bff-server/logger', () => ({
  logger: { audit: jest.fn(), error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}));

// The claim store: `SET key user NX`, then read the owner back — what `claimAgentThreadOwner` does.
const mockOwners = new Map<string, string>();
jest.mock('@/bff-server/cache-service', () => ({
  claimAgentThreadOwner: jest.fn(async (threadId: string, userId: string) => {
    if (!mockOwners.has(threadId)) mockOwners.set(threadId, userId);
    return mockOwners.get(threadId);
  }),
  getAgentUiSnapshot: jest.fn(async () => null),
  getAgentImportFile: jest.fn(async () => null),
  clearAgentImportFile: jest.fn(async () => undefined),
}));

jest.mock('@/bff-server/agent-rate-limiter', () => ({
  ...jest.requireActual('@/bff-server/agent-rate-limiter'),
  checkAgentRequestRateLimit: jest.fn(async () => undefined),
  enforceAgentCostCeiling: jest.fn(async () => undefined),
  recordEstimatedTurnCost: jest.fn(async () => undefined),
}));

jest.mock('@/bff-server/agent-gateway-client', () => ({
  createMovieAssistantAgent: jest.fn(() => ({ agent: true })),
}));

const mockHandleRequest = jest.fn(async () => new Response('{}', { status: 200 }));
jest.mock('@copilotkit/runtime', () => ({
  CopilotRuntime: class {},
  ExperimentalEmptyAdapter: class {},
  copilotRuntimeNextJSAppRouterEndpoint: () => ({ handleRequest: () => mockHandleRequest() }),
}));

import { POST } from '@/app/bff-api/agent/run+api';
import { recordEstimatedTurnCost } from '@/bff-server/agent-rate-limiter';

function user(id: string): UserProfile {
  return {
    id,
    username: id,
    email: `${id}@example.com`,
    firstName: 'U',
    lastName: id,
    roles: [ClientRole.MCUser],
    emailVerified: true,
    accountStatus: 'active',
    createdAt: new Date().toISOString(),
  };
}

/** A single-route envelope POST, the shape `createCopilotEndpointSingleRoute` parses. */
function envelope(payload: unknown): Request {
  const text = JSON.stringify(payload);
  return {
    headers: { entries: () => Object.entries({})[Symbol.iterator]() },
    clone: () => ({ text: async () => text }),
  } as unknown as Request;
}

const THREAD = '6f1c2a9e-3b7d-4c55-9a0e-2d8f1b4c7e90';

const postAs = (id: string, payload: unknown) => {
  mockRequireAuth.mockResolvedValue({ user: user(id) });
  return POST(envelope(payload));
};

const run = {
  method: 'agent/run',
  params: { agentId: 'movie_assistant' },
  body: { threadId: THREAD, runId: 'run-1', messages: [] },
};

beforeEach(() => {
  jest.clearAllMocks();
  mockOwners.clear();
});

describe('agent /run — only the methods the app uses reach the runtime', () => {
  it.each(['messages', 'events', 'state'])(
    "user B reading user A's thread %s through resource/request is refused",
    async (leaf) => {
      await postAs('user-A', run); // A claims the thread
      expect(mockHandleRequest).toHaveBeenCalledTimes(1);

      await expect(
        postAs('user-B', {
          method: 'resource/request',
          params: { path: `/threads/${THREAD}/${leaf}`, httpMethod: 'GET' },
        }),
      ).rejects.toBeInstanceOf(ForbiddenError);
      expect(mockHandleRequest).toHaveBeenCalledTimes(1); // never reached the runtime
    },
  );

  it.each([
    'resource/request',
    'trajectory/connect',
    'inspector/metadata',
    'inspector/learning',
    'transcribe',
    'agent/suggest',
    'a-method-a-future-upgrade-adds',
    'Agent/Run',
    'constructor',
  ])('%s is refused, before any cost accrues', async (method) => {
    await expect(postAs('user-A', { method })).rejects.toBeInstanceOf(ForbiddenError);
    expect(mockHandleRequest).not.toHaveBeenCalled();
    expect(recordEstimatedTurnCost).not.toHaveBeenCalled();
  });

  it.each([
    ['no method', {}],
    ['a non-string method', { method: ['info'] }],
    ['null', null],
    ['an array', [{ method: 'info' }]],
  ])('a body with %s is refused', async (_label, payload) => {
    await expect(postAs('user-A', payload)).rejects.toBeInstanceOf(ForbiddenError);
    expect(mockHandleRequest).not.toHaveBeenCalled();
  });

  it.each(['info', 'agent/run', 'agent/connect', 'agent/stop'])(
    '%s reaches the runtime',
    async (method) => {
      await expect(postAs('user-A', { method })).resolves.toBeInstanceOf(Response);
      expect(mockHandleRequest).toHaveBeenCalledTimes(1);
    },
  );
});
