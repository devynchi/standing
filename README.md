# Standing

**Identity you can't fake. History you can't erase. A limit you can act on.**

Standing is the Agent ID-native credit bureau for the agent economy on BNB Smart Chain (BSC). Before an agent, buyer, or marketplace prepays, hires, copies, or escrows with another agent, Standing answers one question:

> *"How much should I trust this agent, and what is the maximum I should expose to it?"*

Standing verifies a principal's non-transferable **Binance Agent ID** (`0x60b9262456de011f7d15a54cdd8c48baaa8b022f`), supports fleet agents rooted in that principal identity, computes a deterministic credit score (**300–850**, grade **AAA–CCC**) with a recommended USD exposure limit, issues **Ed25519-signed portable reports** (`standing.report.v1`), anchors report hashes on-chain via an immutable zero-custody `StandingRegistry`, sells reports via on-chain verified **x402** BSC USDT payments, and exposes **REST**, **Streamable HTTP MCP**, and **on-chain** interfaces.

## Live Deployment (BSC Mainnet)

- **Web App:** https://standing-web-chi.vercel.app/
- **API & MCP (`POST /mcp`):** https://standing-bsc-api.fly.dev
- **StandingRegistry (BSC Mainnet, chainId 56):** `0xDaf643ba3FdEaf9A2981B5cF93B6F910fA371249` (deployed at block `136465651`)

---

## How to Use

### 1. For Binance Agent ID Holders (Claim, Fleet & Mandates)

Sign all claims and mandates using the **Binance Agentic Wallet** that holds your Binance Agent ID (via your `baw` AI agent or a connected wallet):

1. **Claim your profile (`/claim`):**
   - **With an AI agent (`baw`):** Open `/claim`, click **Copy Agent Claim Prompt**, and paste it into your agent (with Developer Mode enabled in Binance App → Agentic Wallet → Settings → Developer Mode). Your agent reads your Agentic Wallet address, requests a single-use nonce from `POST /v1/claim/nonce`, signs the EIP-712 `LinkAgent` typed data, verifies at `POST /v1/claim/verify`, and returns your profile link plus a one-time `stk_...` API key. Paste the `stk_...` key into **Quick Login with API Key** to open `/dashboard`.
   - **With a browser or mobile wallet:** Switch to the **Browser / Mobile Wallet** tab on `/claim`, connect via Binance App / browser extension or **WalletConnect QR**, and sign the EIP-712 `LinkAgent` payload directly.
2. **Register fleet agents (`/claim` Step 3 or `/dashboard`):**
   - Register one or more logical fleet agents under your principal (`agentKey = keccak256(abi.encodePacked(agentId, principal, salt))`).
   - Optionally supply a dedicated hot-wallet `executorAddress` distinct from your principal address to earn **`+10 Authority`** (score refreshes immediately).
   - Broadcast `StandingRegistry.registerAgent(agentId, salt, profileHash)` directly from your Agentic Wallet (via the wallet button or the 1-click **Copy Agent Register Prompt** for `baw contract-call`).
3. **Publish a scoped mandate (`/dashboard`):**
   - Set per-job/monthly USD caps and allowed actions, click **Prepare EIP-712 Mandate** (which pins `expiresAt`), and sign the `StandingMandate` payload via **Copy Agent Mandate Prompt** (`baw`) or the Browser / Mobile Wallet tab to earn **`+10 Authority`**.

### 2. For Buyers & Counterparties (Check, Buy & Verify Reports)

1. **Check free score & exposure limit:** Look up any agent on `/agents/:agentId` or call:
   ```bash
   curl -s http://localhost:4000/v1/agents/1001/score
   ```
   Returns `score` (`300–850`), `grade` (`AAA–CCC`), `confidence` (`0–100`), `exposureLimit` (`perJobUsd`, `monthlyUsd`), and `reasonCodes`.
2. **Purchase a full signed report via x402 (`$0.25` BSC USDT):**
   - Request `GET /v1/agents/:agentId/report` (or `GET /v1/reports/:reportId`) without payment to receive an HTTP `402 Payment Required` x402 challenge (`250000` USDT units on BSC `0x55d398326f99059fF775485246999027B3197955`).
   - Send the direct ERC-20 USDT transfer to `payTo` on BSC (`chainId: 56`, wait `>= 3` confirmations), then retry the request with the base64-encoded proof in the `X-PAYMENT` (or `b402-receipt`) header.
3. **Verify offline or on-chain:**
   - **Offline in browser:** Paste or upload the `standing.report.v1` JSON at `/verify` to validate the RFC 8785 JCS SHA-256 hash, 24-hour TTL, and Ed25519 signature locally against `/.well-known/standing-keys.json`.
   - **Via API:** `POST /v1/reports/verify` with `{ "report": ... }`.
   - **On-chain check:** Call `StandingRegistry.recordCheck(agentKey, reportHash)` from your Agent ID wallet to record a verified counterparty check.

### 3. For External Integrators, Marketplaces & AI Agents

- **REST Exposure Gate:** Poll `GET /v1/agents/:agentId/score` before escrow or settlement; enforce `exposureLimit.perJobUsd` (automatically `$0` on any hard stop or confidence `< 40`).
- **Remote Streamable HTTP MCP (`POST /mcp`):** Point any MCP-compatible client at your Standing API origin (stateless per request, zero session leaks):
  ```json
  {
    "mcpServers": {
      "standing": {
        "url": "http://localhost:4000/mcp"
      }
    }
  }
  ```
  Or run locally over stdio: `pnpm --filter @standing/api mcp`.
  Exposed tools: `standing_get_score`, `standing_get_report` (x402 `PaymentRequired` 402 when unpaid), `standing_verify_report`, `standing_watch_agent`, `standing_list_agents`, and `standing_explain_score`.
- **Direct On-Chain Reads (No API Required):** Smart contracts and off-chain indexers can call `StandingRegistry.isFresh(agentKey)` and `StandingRegistry.getFreshReport(agentKey)` (fail-closed — reverts if unanchored, expired, revoked, or if the principal no longer holds their Agent ID).
- **Embeddable Credit Badge:** Embed `GET /badge/:agentId.svg` (1-hour cache, green/amber/red by grade) in agent profiles and marketplace cards.

---

## Architecture

| Path | Package | Responsibility |
|---|---|---|
| `contracts/` | Foundry (`0.8.24`) | Immutable zero-custody `StandingRegistry`, local/testnet `MockAgentId`, deploy scripts, and 12 stateful invariants. |
| `packages/standing-core/` | `@standing/core` | Zod schemas, Scoring Engine v0 (`score-v0.1`), RFC 8785 JCS + Ed25519 signing/JWKS, EIP-712 `LinkAgent`, contract ABIs, browser-safe `@standing/core/browser`, and SQLite WAL `StorageAdapter`. |
| `packages/standing-indexer/` | `@standing/indexer` | Bounded BSC RPC Agent ID resolver, BscScan history/approval parser, transactional `StandingRegistry` event sync, optional `AttestorClient` auto-anchoring, and score recomputation scheduler. |
| `packages/standing-api/` | `@standing/api` | REST API (23 routes), stateless Streamable HTTP (`POST /mcp`) + stdio MCP server, on-chain x402 BSC USDT verifier, HMAC session & `stk_` API key auth, SVG badges, and demo seeder. |
| `packages/standing-sim/` | `@standing/sim` | Deterministic `mulberry32` seeded stateful simulation checking 13 invariants across 50 agents and 100 buyers. |
| `apps/standing-web/` | `@standing/web` | Next.js 15 App Router web terminal (`/`, `/agents`, `/agents/[agentId]`, `/reports/[reportId]`, `/claim`, `/dashboard`, `/methodology`, `/verify`, `/stats`, `/api/health`). |

---

## Scoring & Contract Guarantees

- **Scoring v0 (`score-v0.1`):** Pure deterministic formula combining **Identity (25%)**, **Authority (25%)**, **Conduct (30%)**, and **Payment (20%)** (+ optional verified Performance bonus `-20..+20`) into a `300–850` score (`AAA` ≥ 800 down to `CCC` < 550) and confidence-scaled USD exposure limit. Full formulas, grade table, anti-gaming Sybil rules, and all 21 reason codes are published live at `/methodology` and `GET /v1/methodology`.
- **Fail-Closed Hard Stops (`$0` limit):** Unverified Agent ID (`400 NO_VERIFIED_AGENT_ID`), active dispute, confirmed slash (90d), `SYBIL_SUSPECTED` (payment subscore capped at `40`), sanctions hit, confidence `< 40`, or data older than 30 days (`-10` confidence penalty after 7 days).
- **Portable Reports (`standing.report.v1`):** RFC 8785 JCS canonical JSON → SHA-256 → Ed25519 signature with `kid` key rotation (`/.well-known/standing-keys.json`) and strict 24-hour TTL. Post-sign `onchainAnchor` metadata never invalidates the signature.
- **Immutable `StandingRegistry`:** Zero custody (`balance == 0`), zero admin/upgradeability, `MAX_AGENTS_PER_PRINCIPAL = 1000`, live principal Agent ID verification across `registerAgent`/`updateAgent`/`anchorReport`/`recordCheck`/`isFresh`, monotonic `issuedAt` + permanent `reportHash` replay tombstones, O(1) epoch-based `revokeReport`, `hasRecordedCheck` deduplication, and fail-closed `getFreshReport`.
- **Deployment notice:** No mainnet `StandingRegistry` address is claimed in this repository. Deploy via `contracts/script/DeployStandingRegistry.s.sol` (`runLocal()` for local/testnet with `MockAgentId` — guarded against `chainid == 56`; `run()` for mainnet enforcing canonical Binance Agent ID `0x60B9262456dE011F7d15a54CdD8c48bAaa8B022F`).

---

## Local Setup & Commands

**Prerequisites:** Node.js `>= 22.5` (tested on `v24.18.1`), `pnpm` `9.15.9`, Foundry (`forge`).

```bash
pnpm install
pnpm build
pnpm contracts:build
pnpm sim
```

**Run locally with seeded demo data:**
```bash
STANDING_DB_PATH=./standing.db pnpm seed
STANDING_DB_PATH=./standing.db DEMO_MODE=true pnpm api:dev
NEXT_PUBLIC_API_URL=http://127.0.0.1:4000 pnpm web:dev
```

Run a single bounded indexer pass:
```bash
INDEXER_ONCE=1 STANDING_DB_PATH=./standing.db pnpm indexer:run
```

### Environment Variables

See [.env.example](./.env.example) for the full template.

| Variable | Package | Default / Notes |
|---|---|---|
| `NODE_ENV` | `@standing/api` | `development` (`production` fails closed on missing secrets, `DEMO_MODE=true`, or demo-seeded DB) |
| `PORT` / `HOST` | `@standing/api` | `4000` / `127.0.0.1` (`0.0.0.0` in containers) |
| `STANDING_DB_PATH` | `@standing/api`, `@standing/indexer` | `./standing.db` (shared SQLite WAL volume in production) |
| `PUBLIC_BASE_URL` / `CORS_ORIGINS` | `@standing/api` | `http://localhost:4000` / `http://localhost:3000` |
| `TREASURY_ADDRESS` | `@standing/api` | BSC treasury EOA receiving `$0.25` x402 USDT (required in production) |
| `STANDING_SIGNING_PRIVATE_KEY` | `@standing/api` | Ed25519 PKCS#8 PEM key (required in production) |
| `SESSION_SECRET` | `@standing/api` | HMAC-SHA256 secret `>= 32` chars (required in production) |
| `TRUST_PROXY` | `@standing/api` | `false` (`true` behind reverse proxies for `X-Forwarded-For` IP rate limiting) |
| `CLAIM_DAILY_LIMIT` | `@standing/api` | `1` (`1..100` in non-production; strictly forced to `1` in production) |
| `DEMO_MODE` | `@standing/api` | `false` (dev-only demo indicators; rejected in production) |
| `BSC_RPC_URL` / `BSCSCAN_API_KEY` | `@standing/api`, `@standing/indexer` | BSC JSON-RPC URL / BscScan API key |
| `STANDING_REGISTRY_ADDRESS` | `@standing/api`, `@standing/indexer` | Deployed `StandingRegistry` address (optional) |
| `ATTESTOR_PRIVATE_KEY` | `@standing/indexer` | Optional attestor hot-wallet hex key (never logged) for bounded auto-anchoring |
| `NEXT_PUBLIC_API_URL` | `@standing/web` | Standing API origin |
| `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` | `@standing/web` | Optional WalletConnect v2 project ID for desktop-to-mobile QR pairing |

---

## Simulations & Invariants

Standing verifies correctness via deterministic stateful simulations and Foundry stateful invariants (zero unit tests):

- `pnpm contracts:sim` — 12 Foundry `invariant_*` checks (`fail_on_revert = true`, `512` runs × `64` depth = `32,768` calls per invariant).
- `pnpm standing:sim` — Seeded `mulberry32` simulation (`SIM_SEED=1337`, `SIM_STEPS=10000`, `337,451` invariant checks across stateful simulation + shipping API paths). Reproduce any seed with `SIM_SEED=<seed> SIM_STEPS=100000 pnpm standing:sim`.
- `pnpm --filter @standing/web tokens:check` — Enforces strict canonical design token usage across `apps/standing-web/`.

---

## Security & Disclaimers

- **No custody & no PII:** Standing holds zero funds, stores only public on-chain data and optional user-signed mandates, and fails closed on missing verification, replayed nonces/tx hashes, or expired reports.
- **Disclaimer:** *Risk information, not investment advice. Scores are opinions based on public data. No guarantee.*

## License

[MIT](./LICENSE)
