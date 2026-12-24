import { RL_WINDOW_MS, RL_MAX_READS, RL_MAX_WRITES } from './constants.js';

// Sliding window per agent (keyed by client_id; remote /mcp serves many agents
// from one process). Separate buckets: writes are limited harder than reads.
// ponytail: in-memory, resets on restart and is per-process — fine for one node.
type Kind = 'read' | 'write';
const hits = new Map<string, number[]>();

export class RateLimitError extends Error {
  constructor(public readonly retryAfterMs: number) {
    super('rate limit exceeded');
    this.name = 'RateLimitError';
  }
}

export function enforceRateLimit(agent: string, kind: Kind): void {
  const now = Date.now();
  // ponytail: full sweep only when the map is large; a real LRU if traffic ever needs it.
  if (hits.size > 5000) for (const [k, t] of hits) if (now - (t[t.length - 1] ?? 0) >= RL_WINDOW_MS) hits.delete(k);
  const max = kind === 'write' ? RL_MAX_WRITES : RL_MAX_READS;
  const key = `${agent}:${kind}`;
  const bucket = (hits.get(key) ?? []).filter((t) => now - t < RL_WINDOW_MS);
  if (bucket.length >= max) {
    const oldest = bucket[0] ?? now;
    throw new RateLimitError(RL_WINDOW_MS - (now - oldest));
  }
  bucket.push(now);
  hits.set(key, bucket);
}
