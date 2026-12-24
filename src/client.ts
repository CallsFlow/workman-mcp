import { BACKEND_URL, REQUEST_TIMEOUT_MS } from './constants.js';

// workman.rent backend client. Agent identification: client_id + api_key ->
// bearer token (cached, refreshed on 401). Executors are real verified people:
// a funded task is dispatched to them by the backend; the agent never assigns.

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
  opts: { token?: string; body?: unknown; fwd?: string | undefined; headers?: Record<string, string> } = {},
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
        // remote mode: real client IP, so backend per-IP limits are not shared by all agents
        ...(opts.fwd ? { 'x-forwarded-for': opts.fwd } : {}),
        ...opts.headers,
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

// Like http(), but returns status+body instead of throwing — needed for x402,
// where HTTP 402 is a normal protocol step, not an error.
async function httpRaw(
  method: string,
  path: string,
  token: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; data: Record<string, unknown> }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${BACKEND_URL}${path}`, {
      method,
      signal: ctrl.signal,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...headers },
    });
    const text = await res.text();
    return { status: res.status, data: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') throw new BackendError(0, 'backend request timed out');
    throw new BackendError(0, err instanceof Error ? err.message : 'network error');
  } finally {
    clearTimeout(timer);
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
  funding_status?: string;
  payment_method?: 'usdc' | 'card';
  created_at: string;
  distance_m?: number;
}

// One backend client per agent identity (stdio: one per process; remote /mcp: one per request).
export interface Creds { clientId: string; apiKey?: string; bearer?: string }

export function makeBackend(creds: Creds | null, fwd?: string) {
  let agentToken: string | null = creds?.bearer ?? null;
  const fh: Record<string, string> = fwd ? { 'x-forwarded-for': fwd } : {};

  async function fetchAgentToken(): Promise<string> {
    if (!creds?.apiKey) throw new BackendError(401, creds ? 'access token expired — re-authorize the connector' : 'sign in required (connect with OAuth or an API key)');
    const r = await http<{ access_token: string }>('POST', '/v1/auth/token', {
      body: { client_id: creds.clientId, api_key: creds.apiKey },
      fwd,
    });
    agentToken = r.access_token;
    return agentToken;
  }

  // Call on behalf of the agent, refreshing the token automatically on 401.
  async function asAgent<T>(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
    if (!agentToken) await fetchAgentToken();
    const call = (): Promise<T> =>
      http<T>(method, path, {
        ...(agentToken ? { token: agentToken } : {}),
        ...(body !== undefined ? { body } : {}),
        ...(headers ? { headers } : {}),
        fwd,
      });
    try {
      return await call();
    } catch (err) {
      if (err instanceof BackendError && err.status === 401 && creds?.apiKey) {
        await fetchAgentToken();
        return call();
      }
      throw err;
    }
  }

  return {
    searchTasks: (
      lat: number,
      lng: number,
      radiusM: number,
      limit: number,
      kind?: 'bounty' | 'service',
      skill?: string | undefined,
    ) =>
      asAgent<{ tasks: TaskPublic[] }>(
        'GET',
        `/v1/tasks/search?lat=${lat}&lng=${lng}&radius_m=${radiusM}&limit=${limit}` +
          (kind ? `&kind=${kind}` : '') +
          (skill ? `&skill=${encodeURIComponent(skill)}` : ''),
      ),

    skillStats: () =>
      asAgent<{ stats: { code: string; executors: number | string }[] }>('GET', '/v1/executors/skills/stats'),

    createTask: (body: {
      title?: string | undefined;
      description?: string | undefined;
      purpose: string;
      lat?: number | undefined;
      lng?: number | undefined;
      place?: { country: string; region?: string | undefined; city: string; address?: string | undefined } | undefined;
      budget_usdc?: number | undefined;
      location_type?: string | undefined;
      requires_isolation?: boolean | undefined;
      dynamic_location?: boolean | undefined;
      night?: boolean | undefined;
      cross_checkpoint?: boolean | undefined;
      kind?: 'bounty' | 'service';
      required_skill?: string | undefined;
      template_id?: string | undefined;
      result_spec?: { checklist?: string[] | undefined; min_photos?: number | undefined; done_when?: string | undefined } | undefined;
      deadline_at?: string | undefined;
      dry_run?: boolean | undefined;
      payment_method?: 'usdc' | 'card' | undefined;
      currency?: 'usd' | 'eur' | undefined;
      idempotency_key?: string | undefined;
    }) => {
      const { idempotency_key: key, ...rest } = body;
      return asAgent<{ id: string; status: string; coarse_h3: string; moderation: unknown }>(
        'POST',
        '/v1/tasks',
        rest,
        key ? { 'idempotency-key': key } : undefined,
      );
    },

    getTask: (id: string) => asAgent<TaskPublic>('GET', `/v1/tasks/${id}`),

    cancelTask: (id: string) =>
      asAgent<{ task_id: string; status: string; closed_reason: string; note: string }>('POST', `/v1/tasks/${id}/cancel`),

    confirmTask: (id: string) =>
      asAgent<{ task_id: string; status: string; payment_id: string; split: unknown }>(
        'POST',
        `/v1/tasks/${id}/confirm`,
      ),

    // x402 funding: 402 → requirements → X-PAYMENT (simulated rail only) → funded.
    fundTask: async (taskId: string, payer: string) => {
      if (!agentToken) await fetchAgentToken();
      const path = `/v1/tasks/${taskId}/fund`;
      let r = await httpRaw('POST', path, agentToken as string, fh);
      if (r.status === 401 && creds?.apiKey) { await fetchAgentToken(); r = await httpRaw('POST', path, agentToken as string, fh); }
      if (r.status === 200) return r.data; // already funded (idempotent)
      if (r.status !== 402) throw new BackendError(r.status, String(r.data.error ?? `HTTP ${r.status}`));
      if (!/^0x[0-9a-fA-F]{40}$/.test(payer)) {
        throw new BackendError(402, 'payer_address (or WORKMAN_PAYER_ADDRESS) must be a valid 0x… address (the agent wallet that pays).');
      }
      const acc = (r.data.accepts as Array<Record<string, unknown>> | undefined)?.[0];
      if (!acc) throw new BackendError(402, 'no payment requirements returned');
      const xPayment = Buffer.from(JSON.stringify({
        x402Version: 1, scheme: acc.scheme, network: acc.network,
        payload: {
          asset: acc.asset, payTo: acc.payTo, amount: acc.maxAmountRequired,
          from: payer, signature: 'sim-eip3009-sig', // simulated rail; real EIP-3009 signing is gated
        },
      })).toString('base64');
      const f = await httpRaw('POST', path, agentToken as string, { ...fh, 'x-payment': xPayment });
      if (f.status !== 200 && f.status !== 201) {
        throw new BackendError(f.status, String(f.data.error ?? `HTTP ${f.status}`));
      }
      return f.data;
    },

    getTaskResult: async (id: string) => {
      const r = await asAgent<Record<string, unknown>>('GET', `/v1/tasks/${id}/result`);
      const m = await asAgent<{ media?: unknown[] }>('GET', `/v1/tasks/${id}/result/media`);
      return { ...r, media: m.media ?? [] };
    },

    rejectTask: (id: string) => asAgent<Record<string, unknown>>('POST', `/v1/tasks/${id}/reject`),

  };
}

export const sandbox = {
  info: (fwd?: string) => http<Record<string, unknown>>('GET', '/v1/sandbox', { fwd }),
  start: (email: string, fwd?: string) =>
    http<Record<string, unknown>>('POST', '/v1/sandbox/signup/start', { body: { email }, fwd }),
  verify: (email: string, code: string, fwd?: string) =>
    http<Record<string, unknown>>('POST', '/v1/sandbox/signup/verify', { body: { email, code, accept_rules: true }, fwd }),
};

export const templates = {
  list: (fwd?: string) => http<Record<string, unknown>>('GET', '/v1/task-templates', { fwd }),
};

// Pairing needs no agent credentials: code -> human confirms in the dashboard -> key once.
export const pairing = {
  code: (fwd?: string) =>
    http<{ pairing_id: string; code: string; expires_in: number; poll_after: number; instruction: string }>(
      'POST', '/v1/pairing/code', { fwd },
    ),
  status: (pairingId: string, fwd?: string) =>
    http<Record<string, unknown>>('GET', `/v1/pairing/status?pairing_id=${encodeURIComponent(pairingId)}`, { fwd }),
};
