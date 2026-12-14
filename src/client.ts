import { BACKEND_URL, CLIENT_ID, API_KEY, REQUEST_TIMEOUT_MS } from './constants.js';

// workman.rent backend client. Agent identification: client_id + api_key ->
// bearer token (cached, refreshed on 401). In mock mode assign_task runs as a
// SYNTHETIC executor (dispatch to a real person is gated): we provision a mock
// executor here and call assign with its token.

export class BackendError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'BackendError';
  }
}

async function http<T>(
  method: string,
  path: string,
  opts: { token?: string; body?: unknown } = {},
): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${BACKEND_URL}${path}`, {
      method,
      signal: ctrl.signal,
      headers: {
        'content-type': 'application/json',
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
      },
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
    });
    const text = await res.text();
    const data: unknown = text ? JSON.parse(text) : {};
    if (!res.ok) {
      const msg =
        typeof data === 'object' && data && 'error' in data
          ? String((data as { error: unknown }).error)
          : `HTTP ${res.status}`;
      throw new BackendError(res.status, msg);
    }
    return data as T;
  } catch (err) {
    if (err instanceof BackendError) throw err;
    if (err instanceof Error && err.name === 'AbortError') {
      throw new BackendError(0, 'backend request timed out');
    }
    throw new BackendError(0, err instanceof Error ? err.message : 'network error');
  } finally {
    clearTimeout(timer);
  }
}

let agentToken: string | null = null;

async function fetchAgentToken(): Promise<string> {
  const r = await http<{ access_token: string }>('POST', '/v1/auth/token', {
    body: { client_id: CLIENT_ID, api_key: API_KEY },
  });
  agentToken = r.access_token;
  return agentToken;
}

// Call on behalf of the agent, refreshing the token automatically on 401.
async function asAgent<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (!agentToken) await fetchAgentToken();
  const call = (): Promise<T> =>
    http<T>(method, path, {
      ...(agentToken ? { token: agentToken } : {}),
      ...(body !== undefined ? { body } : {}),
    });
  try {
    return await call();
  } catch (err) {
    if (err instanceof BackendError && err.status === 401) {
      await fetchAgentToken();
      return call();
    }
    throw err;
  }
}

export interface TaskPublic {
  id: string;
  title: string;
  description: string;
  coarse_h3: string;
  budget_usdc: string;
  status: string;
  kind: string; // 'bounty' | 'service'
  created_at: string;
  distance_m?: number;
}

export const backend = {
  searchTasks: (
    lat: number,
    lng: number,
    radiusM: number,
    limit: number,
    kind?: 'bounty' | 'service',
  ) =>
    asAgent<{ tasks: TaskPublic[] }>(
      'GET',
      `/v1/tasks/search?lat=${lat}&lng=${lng}&radius_m=${radiusM}&limit=${limit}` +
        (kind ? `&kind=${kind}` : ''),
    ),

  createTask: (body: {
    title: string;
    description: string;
    purpose: string;
    lat: number;
    lng: number;
    budget_usdc: number;
    location_type: string;
    requires_isolation: boolean;
    dynamic_location: boolean;
    night: boolean;
    cross_checkpoint: boolean;
    kind?: 'bounty' | 'service';
  }) =>
    asAgent<{ id: string; status: string; coarse_h3: string; moderation: unknown }>(
      'POST',
      '/v1/tasks',
      body,
    ),

  getTask: (id: string) => asAgent<TaskPublic>('GET', `/v1/tasks/${id}`),

  confirmTask: (id: string) =>
    asAgent<{ task_id: string; status: string; payment_id: string; split: unknown }>(
      'POST',
      `/v1/tasks/${id}/confirm`,
    ),

  // mock: a synthetic executor accepts the task (real dispatch is gated).
  assignViaSyntheticExecutor: async (taskId: string) => {
    const email = `mock-exec-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@synthetic.local`;
    const reg = await http<{ access_token: string }>('POST', '/v1/executors/register', {
      body: { email },
    });
    // Legal model: every task is a separate one-off mini-contract, so the
    // executor must have accepted the current offer version (mock) before
    // assignment — otherwise assign returns 403.
    await http('POST', '/v1/executors/accept-offer', {
      token: reg.access_token,
      body: {},
    });
    const r = await http<{ assignment_id: string; task_id: string; status: string }>(
      'POST',
      `/v1/tasks/${taskId}/assign`,
      { token: reg.access_token },
    );
    return { ...r, synthetic_executor: email };
  },
};
