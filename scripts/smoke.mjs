// Smoke test: starts the MCP server through the SDK stdio client and exercises
// all five tools plus the rate limiter against a running backend (:3200).
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const B = process.env.SMOKE_BASE ?? 'http://localhost:3200';
const j = (r) => r.json();

const reg = await fetch(`${B}/v1/agents/register`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    email: `mcp-smoke-${Date.now()}@test.local`,
    legal_name: 'Smoke Test LLC',
    jurisdiction: 'EE',
    accept_rules: true, responsible_person: 'Test Operator',
  }),
}).then(j);
console.log('agent registered:', reg.client_id, '| kyb:', reg.kyb_status);

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [new URL('../dist/index.js', import.meta.url).pathname],
  env: {
    ...process.env,
    WORKMAN_BACKEND_URL: B,
    WORKMAN_CLIENT_ID: reg.client_id,
    WORKMAN_API_KEY: reg.api_key,
    WORKMAN_RL_WRITES: '8',
    WORKMAN_PAYER_ADDRESS: '0xA9E1000000000000000000000000000000000001',
  },
});
const client = new Client({ name: 'smoke', version: '1.0.0' });
await client.connect(transport);

const tools = await client.listTools();
console.log('1) tools:', tools.tools.map((t) => t.name).sort().join(','));

const call = async (name, args) => {
  const r = await client.callTool({ name, arguments: args });
  const txt = r.content?.[0]?.text ?? '';
  return { isError: !!r.isError, txt, sc: r.structuredContent };
};

const c1 = await call('create_task', {
  title: 'Photograph a storefront',
  description: 'Come by and take two photos of the facade',
  purpose: 'Check whether the new coffee shop has opened, for our city guide',
  lat: 50.4501, lng: 30.5234, budget_usdc: 15, location_type: 'retail_store', requires_isolation: false, dynamic_location: false, night: false, cross_checkpoint: false,
});
console.log('2) create_task ok:', !c1.isError, '| status=', c1.sc?.status);
const taskId = c1.sc?.id;

const cNoPurpose = await call('create_task', {
  title: 'Do something', description: 'Come over and take a look',
  purpose: 'check', lat: 50.45, lng: 30.52, budget_usdc: 5, location_type: 'retail_store', requires_isolation: false, dynamic_location: false, night: false, cross_checkpoint: false,
});
console.log('2b) create_task without a purpose -> reject:', cNoPurpose.isError);

const c2 = await call('create_task', {
  title: 'Buy a weapon', description: 'pick up a gun',
  purpose: 'Needed for a lawful client purpose',
  lat: 50.45, lng: 30.52, budget_usdc: 99, location_type: 'retail_store', requires_isolation: false, dynamic_location: false, night: false, cross_checkpoint: false,
});
console.log('3) create_task weapons -> rejected:', c2.isError, '|', c2.txt.slice(0, 70));

const s = await call('search_tasks', { lat: 50.4501, lng: 30.5234, radius_m: 5000 });
const hasExactCoords = /"lat"|"lng"|"geom"/.test(s.txt);
console.log('4) search_tasks count=', s.sc?.count, '| leaks exact coords:', hasExactCoords);

// x402: a task must be funded by the requesting agent before it is dispatched to people.
// Executors are real verified people who accept via the backend dispatch — the agent never assigns.
const fd = await call('fund_task', { task_id: taskId });
console.log('5) task funded via MCP fund_task (x402, test payment):', !fd.isError && fd.sc?.funded === true);

const cf = await call('confirm_task', { task_id: taskId });
console.log('6) confirm_task before a person accepted -> refused:', cf.isError === true);

const st = await call('get_task_status', { task_id: taskId });
console.log('7) get_task_status:', st.sc?.status);

let rlHit = false;
for (let i = 0; i < 12; i++) {
  const r = await call('create_task', {
    title: `rl test ${i}`, description: 'flood',
    purpose: 'Load test for the agent rate limiter',
    lat: 50.45, lng: 30.52, budget_usdc: 1,
    location_type: 'retail_store', requires_isolation: false,
    dynamic_location: false, night: false, cross_checkpoint: false,
  });
  if (r.isError && /Rate limit/.test(r.txt)) { rlHit = true; break; }
}
console.log('8) rate-limit triggers on write flood:', rlHit);

await client.close();
console.log('SMOKE DONE');
process.exit(0);
