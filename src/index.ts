#!/usr/bin/env node
/**
 * workman.rent MCP server — mock/testnet-first.
 *
 * Wraps the workman.rent backend. Every tool identifies the calling agent
 * (client_id/api_key from env), passes a per-agent rate limit and leaves an
 * audit record. Real people and real money are behind a gate: assignment and
 * the payout split here are SIMULATED (synthetic executor, no on-chain tx).
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { CLIENT_ID, API_KEY } from './constants.js';
import { backend, BackendError } from './client.js';
import { enforceRateLimit, RateLimitError } from './ratelimit.js';
import { auditTool } from './audit.js';

type ToolResult = {
  content: Array<{ type: 'text'; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

function ok(data: Record<string, unknown>): ToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }], structuredContent: data };
}
function fail(message: string): ToolResult {
  return { content: [{ type: 'text', text: `Error: ${message}` }], isError: true };
}

// One wrapper for every tool: rate limit -> action -> audit -> error mapping.
async function guarded(
  tool: string,
  kind: 'read' | 'write',
  fn: () => Promise<Record<string, unknown>>,
): Promise<ToolResult> {
  try {
    enforceRateLimit(kind);
  } catch (err) {
    if (err instanceof RateLimitError) {
      auditTool(tool, 'denied', { reason: 'rate_limit' });
      return fail(
        `Rate limit exceeded for this agent. Retry after ~${Math.ceil(err.retryAfterMs / 1000)}s. ` +
          `This protects real humans from abusive dispatch volume.`,
      );
    }
    throw err;
  }
  try {
    const data = await fn();
    auditTool(tool, 'ok');
    return ok(data);
  } catch (err) {
    if (err instanceof BackendError) {
      auditTool(tool, 'error', { status: err.status, message: err.message });
      if (err.status === 422) {
        return fail(`Task rejected by moderation: ${err.message}. Revise the task and retry.`);
      }
      if (err.status === 401 || err.status === 403) {
        return fail(`Not authorized: ${err.message}. Check RENTAHUMAN_CLIENT_ID/API_KEY.`);
      }
      if (err.status === 409) return fail(`Conflict: ${err.message}.`);
      if (err.status === 404) return fail(`Not found: ${err.message}.`);
      return fail(`Backend error (${err.status || 'network'}): ${err.message}`);
    }
    auditTool(tool, 'error', { message: err instanceof Error ? err.message : 'unknown' });
    return fail(err instanceof Error ? err.message : 'unexpected error');
  }
}

const server = new McpServer({ name: 'workman-mcp-server', version: '0.1.0' });

const SearchSchema = z
  .object({
    lat: z.number().min(-90).max(90).describe('Search centre latitude'),
    lng: z.number().min(-180).max(180).describe('Search centre longitude'),
    radius_m: z.number().int().min(1).max(50_000).default(5_000).describe('Radius in metres (max 50000)'),
    limit: z.number().int().min(1).max(100).default(50).describe('Maximum number of results'),
    kind: z
      .enum(['bounty', 'service'])
      .optional()
      .describe('Catalogue filter: bounty (open task) or service (fixed offer). Omit for both.'),
  })
  .strict();

server.registerTool(
  'search_tasks',
  {
    title: 'Search open tasks near a location',
    description:
      'Find open tasks near a point. Returns ONLY a coarse zone ' +
      '(coarse_h3, about 5 km) and a distance — precise coordinates are never ' +
      'exposed before a task is accepted (privacy). Read-only.\n' +
      'Returns: { count, tasks: [{ id, title, description, coarse_h3, ' +
      'budget_usdc, status, kind, distance_m }] }',
    inputSchema: SearchSchema.shape,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  async (p) =>
    guarded('search_tasks', 'read', async () => {
      const r = await backend.searchTasks(p.lat, p.lng, p.radius_m, p.limit, p.kind);
      return { count: r.tasks.length, tasks: r.tasks };
    }),
);

const CreateSchema = z
  .object({
    title: z.string().min(3).max(200).describe('Short task title'),
    description: z.string().min(3).max(4000).describe('What has to be done'),
    purpose: z
      .string()
      .min(10)
      .max(1000)
      .describe(
        'REQUIRED: why the requester needs this task (the real purpose). ' +
          'An anonymous "just go and check" with no purpose is rejected. The ' +
          'purpose is moderated and stored as an accountability record.',
      ),
    lat: z.number().min(-90).max(90).describe('Task location latitude'),
    lng: z.number().min(-180).max(180).describe('Task location longitude'),
    budget_usdc: z.number().positive().max(1_000_000).describe('Budget in USDC'),
    kind: z
      .enum(['bounty', 'service'])
      .default('bounty')
      .describe('bounty — open task (default); service — fixed offer. Money works the same either way (non-custodial split).'),
    // Safety class of the task. The authoritative list lives in the backend
    // (lib/safety_class.ts ALLOWED_LOCATION_TYPES); this is a mirror.
    location_type: z
      .enum([
        'street_public',
        'gov_office',
        'retail_store',
        'post_office',
        'bank_branch',
        'notary_public',
        'pharmacy',
        'public_transport_hub',
        'online_verifiable',
      ])
      .describe(
        'Type of PUBLIC location (allow-list). Private, dynamic or unknown ' +
          'locations are refused structurally — the task is never published.',
      ),
    requires_isolation: z
      .boolean()
      .describe('true if the executor would be alone in an enclosed or unverifiable space — REFUSED'),
    dynamic_location: z.boolean().describe('true if the location is only revealed after the executor sets off — REFUSED'),
    night: z.boolean().describe('true if the task runs outside daylight hours — REFUSED'),
    cross_checkpoint: z.boolean().describe('true if it involves crossing a checkpoint or a border — REFUSED'),
  })
  .strict();

server.registerTool(
  'create_task',
  {
    title: 'Create a task for a human to perform',
    description:
      'Create a task for a human to perform. A stated PURPOSE is REQUIRED — ' +
      'anonymous or unmotivated tasks are rejected. Moderation is MANDATORY ' +
      '(the purpose is moderated too): banned or unsafe tasks are refused ' +
      'with 422 and never published. The precise point stays private until ' +
      'the task is accepted.\n' +
      'Returns: { id, status, coarse_h3, moderation }\n' +
      'Error: "Task rejected by moderation: ..." when the task is refused.',
    inputSchema: CreateSchema.shape,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  async (p) => guarded('create_task', 'write', async () => backend.createTask(p)),
);

const IdSchema = z.object({ task_id: z.string().uuid().describe('Task UUID') }).strict();

server.registerTool(
  'assign_task',
  {
    title: 'Assign a task (mock: synthetic executor accepts)',
    description:
      'MOCK: simulates an executor accepting the task. Dispatch to a real ' +
      'person is gated; until that gate opens a synthetic executor is used. ' +
      'Moves the task open -> assigned.\n' +
      'Returns: { assignment_id, task_id, status, synthetic_executor }',
    inputSchema: IdSchema.shape,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  async (p) =>
    guarded('assign_task', 'write', async () => backend.assignViaSyntheticExecutor(p.task_id)),
);

server.registerTool(
  'confirm_task',
  {
    title: 'Confirm task done → simulated non-custodial split',
    description:
      'The agent confirms completion, which produces a SIMULATED ' +
      'non-custodial split instruction (executor + platform fee). There is NO ' +
      'real transaction yet (testnet/gate). The task moves to done.\n' +
      'Returns: { task_id, status, payment_id, split: { network, ' +
      'amount_usdc, executor_usdc, fee_usdc, simulated:true } }',
    inputSchema: IdSchema.shape,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  async (p) => guarded('confirm_task', 'write', async () => backend.confirmTask(p.task_id)),
);

server.registerTool(
  'get_task_status',
  {
    title: 'Get task status by id',
    description:
      'Current task status (coarse zone only, never precise coordinates). ' +
      'Read-only.\nReturns: { id, title, status, coarse_h3, budget_usdc }',
    inputSchema: IdSchema.shape,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  async (p) =>
    guarded('get_task_status', 'read', async () => {
      const t = await backend.getTask(p.task_id);
      return { ...t };
    }),
);

async function main(): Promise<void> {
  if (!CLIENT_ID || !API_KEY) {
    // Agent identification is mandatory — fail loudly, never silently.
    process.stderr.write(
      'ERROR: RENTAHUMAN_CLIENT_ID and RENTAHUMAN_API_KEY are required ' +
        '(the requesting agent must be identified). Exiting.\n',
    );
    process.exit(1);
  }
  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write('[workman-mcp-server] running via stdio (mock/testnet)\n');
}

main().catch((err: unknown) => {
  process.stderr.write(`server error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
