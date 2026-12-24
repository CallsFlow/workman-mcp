import { RL_WINDOW_MS, RL_MAX_READS, RL_MAX_WRITES } from './constants.js';

import { isIPv6 } from 'node:net';

// Sliding windows, two stages (remote /mcp serves many agents from one process):
//  - attempts: identity + client IP, charged BEFORE the call. client_id is unverified here, so
//    knowing someone's client_id is not enough to lock them out;
//  - verified: identity only, charged AFTER the backend accepted the credentials, so changing
//    IP does not raise an agent's limit, and bad credentials cannot fill the bucket.
// Separate maps: a flood of made-up identities cannot evict verified buckets.
// ponytail: in-memory, resets on restart and is per-process — fine for one node. Parallel calls
// from several IPs can overshoot the verified limit by the calls already in flight.
type Kind = 'read' | 'write';
const MAX_KEYS = 5000;
const attempts = new Map<string, number[]>();
const verified = new Map<string, number[]>();

export class RateLimitError extends Error {
  constructor(public readonly retryAfterMs: number) {
    super('rate limit exceeded');
    this.name = 'RateLimitError';
  }
}

/** One bucket per IPv6 /64: a single host controls the whole prefix. */
export function ipKey(ip: string | undefined): string {
  if (!ip) return 'local';
  if (!isIPv6(ip)) return ip;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped?.[1]) return mapped[1];
  const [head = '', tail] = ip.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const full = tail === undefined ? h : [...h, ...Array<string>(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t];
  return full.slice(0, 4).map((x) => (parseInt(x, 16) || 0).toString(16)).join(':') + '::/64';
}

const keyOf = (agent: string, kind: Kind) => `${agent.slice(0, 80)}:${kind}`;

function live(map: Map<string, number[]>, key: string, now: number): number[] {
  return (map.get(key) ?? []).filter((t) => now - t < RL_WINDOW_MS);
}

function check(bucket: number[], kind: Kind, now: number): void {
  if (bucket.length >= (kind === 'write' ? RL_MAX_WRITES : RL_MAX_READS)) {
    throw new RateLimitError(RL_WINDOW_MS - (now - (bucket[0] ?? now)));
  }
}

function push(map: Map<string, number[]>, key: string, bucket: number[], now: number): void {
  bucket.push(now);
  map.delete(key); // re-insert: Map order = least recently used first
  map.set(key, bucket);
  if (map.size > MAX_KEYS) map.delete(map.keys().next().value as string);
}

export function enforceRateLimit(agent: string, ip: string | undefined, kind: Kind): void {
  const now = Date.now();
  check(live(verified, keyOf(agent, kind), now), kind, now);
  const key = `${ipKey(ip)}|${keyOf(agent, kind)}`;
  const bucket = live(attempts, key, now);
  check(bucket, kind, now);
  push(attempts, key, bucket, now);
}

/** Call only after the backend has accepted this agent's credentials. */
export function chargeVerified(agent: string, kind: Kind): void {
  const now = Date.now();
  const key = keyOf(agent, kind);
  push(verified, key, live(verified, key, now), now);
}
