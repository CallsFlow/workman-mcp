#!/usr/bin/env node
/**
 * workman.rent MCP server — stdio entry (local).
 * Hosted remote endpoint: https://workman.rent/mcp (see http.ts).
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CLIENT_ID, API_KEY, PAYER_ADDRESS } from './constants.js';
import { buildServer } from './server.js';

async function main(): Promise<void> {
  // Without credentials only the pairing tools are exposed (onboarding).
  const creds = CLIENT_ID && API_KEY ? { clientId: CLIENT_ID, apiKey: API_KEY } : null;
  if (!creds) process.stderr.write('[workman-mcp-server] no WORKMAN_CLIENT_ID/API_KEY: pairing tools only\n');
  const server = buildServer({ creds, payer: PAYER_ADDRESS });
  await server.connect(new StdioServerTransport());
  process.stderr.write('[workman-mcp-server] running via stdio\n');
}

main().catch((err: unknown) => {
  process.stderr.write(`server error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
