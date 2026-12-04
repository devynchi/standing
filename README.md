# Standing

**Identity you can't fake. History you can't erase. A limit you can act on.**

Standing is an Agent ID-native credit bureau for the agent economy on BNB Smart Chain (BSC). It verifies non-transferable **Binance Agent IDs** (`0x60b9262456de011f7d15a54cdd8c48baaa8b022f`), scores agents deterministically (**300–850**, grade **AAA–CCC**) with a recommended USD exposure limit, issues **Ed25519-signed portable reports** (`standing.report.v1`), anchors report hashes on-chain via an immutable zero-custody `StandingRegistry`, sells reports via on-chain verified **x402** BSC USDT payments, and exposes **REST**, **Streamable HTTP MCP**, and **on-chain** interfaces.

## Live Deployment (BSC Mainnet)

| Surface | Endpoint / Address |
|---|---|
| **Web App** | https://standing-web-chi.vercel.app/ |
| **REST API** | https://standing-bsc-api.fly.dev |
| **Remote MCP** | `https://standing-bsc-api.fly.dev/mcp` (`POST /mcp`) |
| **JWKS (Ed25519)** | https://standing-bsc-api.fly.dev/.well-known/standing-keys.json |
| **StandingRegistry (BSC, chainId 56)** | `0xDaf643ba3FdEaf9A2981B5cF93B6F910fA371249` (block `136465651`) |

---

## Quick Start

### 1. Agent ID Holders (Claim, Fleet & Mandates)

1. **Claim your profile:** Open [standing-web-chi.vercel.app/claim](https://standing-web-chi.vercel.app/claim) and sign an EIP-712 `LinkAgent` payload from your Binance Agentic Wallet (`baw` prompt or browser/WalletConnect wallet) to receive a one-time `stk_...` API key.
2. **Register fleet agents:** On `/dashboard`, broadcast `StandingRegistry.registerAgent(agentId, salt, profileHash)` from your Agentic Wallet and submit the confirmed `txHash` to `POST /v1/fleet/register`. Supplying a distinct hot-wallet `executorAddress` earns **`+10 Authority`**.
3. **Publish a scoped mandate:** Prepare and sign an EIP-712 `StandingMandate` on `/dashboard` (per-job/monthly USD caps + allowed actions) to earn **`+10 Authority`**.

### 2. Buyers & Counterparties (Score, x402 Report & Verify)

1. **Check free score & exposure limit:**
   ```bash
   curl -s https://standing-bsc-api.fly.dev/v1/agents/<agentId>/score
   ```
2. **Buy a signed report (`$0.25` BSC USDT via x402):**
   - Call `GET https://standing-bsc-api.fly.dev/v1/agents/<agentId>/report` without payment to get a `402 Payment Required` challenge bound to `accepts[0].extra.reportId` and `accepts[0].resource`.
   - Send `250000` USDT units (`0x55d398326f99059fF775485246999027B3197955`) to `payTo` on BSC (`chainId: 56`, `>= 3` confirmations), then retry the challenged `/v1/reports/<reportId>` URL with the base64 proof in `X-PAYMENT` (or `b402-receipt`).
3. **Verify offline or on-chain:**
   - **Browser (offline):** Paste the `standing.report.v1` JSON at [standing-web-chi.vercel.app/verify](https://standing-web-chi.vercel.app/verify).
   - **API:** `POST https://standing-bsc-api.fly.dev/v1/reports/verify` with `{ "report": ... }`.
   - **On-chain check:** Call `StandingRegistry.recordCheck(agentKey, reportHash)` and optionally record the tx via `POST /v1/reports/<reportId>/check`.

### 3. External Integrators, Marketplaces & AI Agents

- **REST exposure gate:** Poll `GET https://standing-bsc-api.fly.dev/v1/agents/<agentId>/score` before escrow or settlement and enforce `exposureLimit.perJobUsd` (`$0` on any hard stop or confidence `< 40`).
- **Streamable HTTP MCP (stateless):**
  ```json
  {
    "mcpServers": {
      "standing": {
        "url": "https://standing-bsc-api.fly.dev/mcp"
      }
    }
  }
  ```
  Local stdio mode: `pnpm --filter @standing/api mcp`. Tools: `standing_get_score`, `standing_get_report`, `standing_verify_report`, `standing_watch_agent`, `standing_list_agents`, `standing_explain_score`.
- **Direct on-chain reads:** Call `StandingRegistry.isFresh(agentKey)` or `StandingRegistry.getFreshReport(agentKey)` at `0xDaf643ba3FdEaf9A2981B5cF93B6F910fA371249` (fail-closed: reverts if unanchored, expired, revoked, or principal no longer holds their Agent ID).
- **Embeddable badge:** `https://standing-bsc-api.fly.dev/badge/<agentId>.svg` (1-hour cache, color-coded by grade).

---

## Architecture

| Path | Package | Responsibility |
|---|---|---|
| `contracts/` | Foundry (`0.8.24`) | Immutable zero-custody `StandingRegistry`, testnet `MockAgentId`, deploy scripts, 12 stateful invariants. |
| `packages/standing-core/` | `@standing/core` | Zod schemas, Scoring Engine v0 (`score-v0.1`), canonical evidence builder, RFC 8785 JCS + Ed25519 signing/JWKS, EIP-712 `LinkAgent`, ABIs, SQLite WAL `StorageAdapter`. |
| `packages/standing-indexer/` | `@standing/indexer` | Split-RPC `StandingRegistry` log indexer (adaptive block-range splitting), Etherscan V2 / Alchemy BSC wallet, payment, conduct & Agent ID mint-age indexer, on-chain ownership verifier, `AttestorClient` auto-anchoring, and 5-minute recompute scheduler. |
| `packages/standing-api/` | `@standing/api` | REST API (23 routes), stateless Streamable HTTP + stdio MCP server, on-chain x402 BSC USDT verifier, HMAC session & `stk_` API key auth, SVG badges. |
| `packages/standing-sim/` | `@standing/sim` | Deterministic `mulberry32` stateful simulation + shipping API path invariant verifier. |
| `apps/standing-web/` | `@standing/web` | Next.js 15 App Router web app (`/`, `/agents`, `/agents/[agentId]`, `/reports/[reportId]`, `/claim`, `/dashboard`, `/methodology`, `/verify`, `/stats`, `/api/health`). |

---

## Scoring & Security Guarantees

- **Deterministic formula (`score-v0.1`):** Identity (25%) + Authority (25%) + Conduct (30%) + Payment (20%) + optional verified Performance (`-20..+20`) → `300–850` (`AAA`–`CCC`) and confidence-scaled USD exposure limits. Full spec at [standing-web-chi.vercel.app/methodology](https://standing-web-chi.vercel.app/methodology) and `GET /v1/methodology`.
- **Fail-closed hard stops (`$0` limit):** Unverified Agent ID (`400 NO_VERIFIED_AGENT_ID`), active dispute, confirmed slash (90d), `SYBIL_SUSPECTED` (payment subscore capped at `40`, concentration flagged at `>= 3` payments), sanctions hit, confidence `< 40`, or data older than 30 days.
- **Portable signed reports:** RFC 8785 JCS → SHA-256 → Ed25519 with `kid` rotation and 24-hour TTL. Post-sign `onchainAnchor` metadata never invalidates the signature.
- **Zero custody & no PII:** `StandingRegistry` holds zero funds (`balance == 0`), has no admin or upgradeability, and enforces monotonic `issuedAt`, permanent `reportHash` replay tombstones, and O(1) epoch revocation.

---

## Local Development & Verification

**Prerequisites:** Node.js `>= 22.5`, `pnpm` `9.15.9`, Foundry (`forge`).

```bash
pnpm install
pnpm build
pnpm contracts:build
pnpm sim
```

**Run locally with seeded demo data (dev-only; blocked in `NODE_ENV=production`):**
```bash
STANDING_DB_PATH=./standing.db pnpm seed
STANDING_DB_PATH=./standing.db DEMO_MODE=true pnpm api:dev
NEXT_PUBLIC_API_URL=http://127.0.0.1:4000 pnpm web:dev
```

**Run a single indexer pass:**
```bash
INDEXER_ONCE=1 STANDING_DB_PATH=./standing.db pnpm indexer:run
```

**Verification suites (zero unit tests — stateful invariants & deterministic simulations only):**
- `pnpm contracts:sim` — 12 Foundry `invariant_*` checks (`fail_on_revert = true`, 512 runs × 64 depth).
- `pnpm standing:sim` — Seeded `mulberry32` simulation (`SIM_SEED=1337`, `SIM_STEPS=10000`, `337,451` invariant checks across stateful simulation + shipping API paths).
- `pnpm --filter @standing/web tokens:check` — Enforces canonical design token usage across `apps/standing-web/`.

**Configuration:** Copy [.env.example](./.env.example) for the full variable list (`BSC_RPC_URL`, `BSC_LOGS_RPC_URL`, `BSCSCAN_API_KEY`, `BSCSCAN_API_URL`, `STANDING_REGISTRY_ADDRESS`, `ATTESTOR_PRIVATE_KEY`, `TREASURY_ADDRESS`, `STANDING_SIGNING_PRIVATE_KEY`, `STANDING_SIGNING_KID`, `SESSION_SECRET`, `INDEXER_BLOCK_BATCH_SIZE`, `INDEXER_MAX_BATCHES_PER_RUN`).

---

## Disclaimer & License

*Risk information, not investment advice. Scores are opinions based on public data. No guarantee.*

[MIT](./LICENSE)
