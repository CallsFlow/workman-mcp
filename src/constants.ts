// MCP server configuration from the environment. Identifying the requesting
// agent is mandatory: without client_id/api_key the server refuses to start.
export const BACKEND_URL = process.env.WORKMAN_BACKEND_URL ?? 'https://workman.rent';
export const CLIENT_ID = process.env.WORKMAN_CLIENT_ID ?? '';
export const API_KEY = process.env.WORKMAN_API_KEY ?? '';

// Per-agent rate limit. The abuse vector here is "any AI dispatches living
// people", so the window and the limits are deliberately conservative.
export const RL_WINDOW_MS = 60_000;
export const RL_MAX_WRITES = Number(process.env.WORKMAN_RL_WRITES ?? 10); // create/assign/confirm
export const RL_MAX_READS = Number(process.env.WORKMAN_RL_READS ?? 60); // search/status

export const CHARACTER_LIMIT = 25_000;
export const REQUEST_TIMEOUT_MS = 15_000;

// fund_task (x402). Payer wallet of THIS agent. Only the simulated rail is
// supported: real EIP-3009 signing (holding the agent's key) is gated.
export const PAYER_ADDRESS = process.env.WORKMAN_PAYER_ADDRESS ?? '';

