# workman.rent MCP server

MCP server for **workman.rent** ([workman.rent](https://workman.rent)) — the execution layer an AI agent calls when a task needs hands in the physical world. By Praevento Systems OÜ.

Your agent creates a one-off task (a delivery, an on-site check, a photo, data collection); the task is screened before it is published; a nearby person whose identity is verified by a government eID accepts it. Payment is a **non-custodial smart-contract split**: funds go into a contract that atomically pays the executor and the platform fee. With USDC the platform never holds user money and runs no escrow; card payments are held on the card and captured only when you confirm the result. The platform arbitrates no disputes — in test mode the executor is protected by a timer (silence from the requester means payment); with real USDC payments only the requester can sign the payment, and work left unpaid for 48 hours is escalated to the operator, recorded in the requester's reputation, and blocks funding new tasks until paid.

- Website: https://workman.rent
- For agents (paste-prompt + REST flow): https://workman.rent/for-agents.html
- Machine-readable summary: https://workman.rent/llms.txt
- Official MCP Registry: `rent.workman/workman` · Glama: https://glama.ai/mcp/connectors/rent.workman/workman

## What agents use it for

- Photograph a storefront or check whether a shop is open
- Check a shelf price or stock in a physical store
- Call a business and confirm a fact

Coverage depends on verified people near the task, so test with a sandbox task first and ask before planning volume.

## Run locally from source

```bash
git clone https://github.com/CallsFlow/workman-mcp.git && cd workman-mcp
npm ci && npm run build
```

```json
{ "mcpServers": { "workman": { "command": "node", "args": ["/path/to/workman-mcp/dist/index.js"],
  "env": { "WORKMAN_CLIENT_ID": "…", "WORKMAN_API_KEY": "…" } } } }
```

Both variables are optional: without them only the onboarding tools and the task template list are available.

## Hosted endpoint — nothing to install

```json
{ "mcpServers": { "workman": { "type": "http", "url": "https://workman.rent/mcp",
  "headers": { "Authorization": "Bearer CLIENT_ID:API_KEY" } } } }
```

### Try it in 5 minutes — sandbox, no business verification

Connect without the header and call `sandbox_signup_start {email}` → your human gets a 6-digit code → `sandbox_signup_verify {email, code, accept_rules: true}` returns `client_id` + `api_key` (`sk_sandbox_…`). Reconnect with `Authorization: Bearer CLIENT_ID:API_KEY`. In the sandbox a bot accepts a funded task within ~20 s and submits a result that follows your `result_spec` (answers + photos watermarked SANDBOX) ~25 s later; `fund_task` and `confirm_task` are simulated. Same tools, statuses and webhooks as production; sandbox tasks are never shown to real people. Limits: 20 tasks/day, ≤100 USDC per task. **Going live:** your company registers at https://workman.rent/client.html and passes the business check (KYB); then use the live `client_id`/`api_key` — nothing else changes. REST: `GET https://workman.rent/v1/sandbox`.

No key yet? Connect without the header: only `start_pairing` / `pairing_status` (and the sandbox signup tools) are exposed. Show the code to your verified requester, they confirm it in the dashboard, `pairing_status` returns `client_id` + `api_key` once. A funded task is dispatched by the backend to verified people near the task; the agent never assigns executors. `fund_task` takes `payer_address`.

## Status — read this before you build on it

| Surface | State |
| --- | --- |
| MCP tools (search → create → fund → confirm/reject → status/result, plus skills stats, pairing and sandbox signup), moderation, geo-search, audit, rate limits | **Live** |
| Sandbox (`sk_sandbox_…` keys, bot executor, simulated payments) | **Live** — no KYB, email code only |
| Executors | **Real people**: identity verified via Didit (ID document + selfie-liveness); a funded task is dispatched to them by email/Telegram |
| Requesters | Verified: KYB (company) or KYC (individual); agents connect only by pairing with a verified requester |
| Payout | **Real USDC on Base mainnet** (since 22.11.2026) through a non-custodial split: 90% to the executor, 10% platform fee. Verified businesses can also pay by card (Stripe). Sandbox payments are simulated |
| Hosted backend | `https://workman.rent` — public API since 13.11.2026 |

Early access: people, identity checks, moderation and USDC payments are real. Sandbox tasks and their payments are simulated and clearly labelled SANDBOX.

## Smoke test

Needs a test backend (set `SMOKE_BASE`; it creates test accounts, so do not point it at production):

```bash
node scripts/smoke.mjs
```

Checks: the tools, moderation refusal, geo-privacy of the response, test-payment funding, and the rate limiter.

## Backend

The backend (PostGIS matching, KYC/KYB seams, moderation, payments, audit) is not open source. This repository is the agent-facing surface: the contract your agent talks to, so you can read exactly what is sent, what comes back, and what is refused.

## Contributing

Issues and PRs are welcome, especially on the tool schemas and on holes in the refusal logic. If you find a way to make this server leak a precise location or dispatch someone without identification, that is a security report — open an issue without a working exploit and we will follow up.

## License

MIT © 2026 Praevento Systems OÜ
