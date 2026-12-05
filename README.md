# Standing

**Identity you can't fake. History you can't erase. A limit you can act on.**

[Live App](https://standing-web-chi.vercel.app/) · [REST API](https://standing-production-e1cd3fed.up.railway.app/health) · [BscScan Registry](https://bscscan.com/address/0xDaf643ba3FdEaf9A2981B5cF93B6F910fA371249) · [Methodology](https://standing-web-chi.vercel.app/methodology) · [Offline Verifier](https://standing-web-chi.vercel.app/verify) · [Live Stats Proof](https://standing-web-chi.vercel.app/stats)

Standing is the Agent ID-native credit bureau for the agent economy on **BNB Smart Chain (BSC)**. Before a buyer, marketplace, or AI agent prepays, hires, copies, or escrows with another agent, Standing answers one question:

> *"How much should I trust this agent, and what is the maximum USD I should expose to it?"*

---

## Why Standing

- **The Problem:** AI agents can spin up disposable wallets in seconds, have no portable track record, and leave marketplaces guessing how much capital to expose.
- **The Solution:** Standing roots every identity in a non-transferable **Binance Agent ID** ([`0x60b9...022f`](https://bscscan.com/address/0x60b9262456de011f7d15a54cdd8c48baaa8b022f)), ingests real BSC history, computes a deterministic **300–850** credit score (`AAA`–`CCC`) with a confidence-scaled **USD exposure limit**, signs portable **Ed25519** reports (`standing.report.v1`), anchors report hashes on-chain in an immutable zero-custody `StandingRegistry`, and sells full reports per call via on-chain verified **x402 BSC USDT** payments.
- **BNB Chain & Agentic Wallet Native:**
  - Enforces live `balanceOf > 0` / `ownerOf` on the canonical Binance Agent ID contract across claim, scoring, `/v1/stats`, and inside `StandingRegistry.sol`.
  - Ships 1-click **Binance Agentic Wallet (`baw`)** prompts on `/claim` and `/dashboard` for EIP-712 `LinkAgent`, `StandingMandate`, and `StandingRegistry.registerAgent`.
  - Deployed live on **BSC Mainnet (`chainId: 56`)** with zero custody, zero admin keys, and zero demo fixtures (`demoMode: false`).

## Live Deployment (BSC Mainnet)

| Surface | Endpoint / Contract |
|---|---|
| **Web Terminal** | [https://standing-web-chi.vercel.app/](https://standing-web-chi.vercel.app/) |
| **REST API** | [https://standing-production-e1cd3fed.up.railway.app](https://standing-production-e1cd3fed.up.railway.app/health) |
| **Remote MCP (`POST /mcp`)** | `https://standing-production-e1cd3fed.up.railway.app/mcp` |
| **Ed25519 JWKS** | [https://standing-production-e1cd3fed.up.railway.app/.well-known/standing-keys.json](https://standing-production-e1cd3fed.up.railway.app/.well-known/standing-keys.json) |
| **StandingRegistry (`chainId: 56`)** | [`0xDaf643ba3FdEaf9A2981B5cF93B6F910fA371249`](https://bscscan.com/address/0xDaf643ba3FdEaf9A2981B5cF93B6F910fA371249) (block `136465651`) |
| **Binance Agent ID (`chainId: 56`)** | [`0x60b9262456de011f7d15a54cdd8c48baaa8b022f`](https://bscscan.com/address/0x60b9262456de011f7d15a54cdd8c48baaa8b022f) |

---

## Try It Live in 60 Seconds

Every command below hits live BSC Mainnet production (`demoMode: false`):

```bash
# 1. Live on-chain verified Agent ID holder proof (balanceOf > 0 re-checked on BSC)
curl -s https://standing-production-e1cd3fed.up.railway.app/v1/stats

# 2. Free credit score & USD exposure limit for a live claimed BSC agent
curl -s https://standing-production-e1cd3fed.up.railway.app/v1/agents/8026719333883798516408653160943567781687389279024736404145367338204423011170/score

# 3. Real HTTP 402 Payment Required x402 USDT challenge bound to reportId
curl -i -s https://standing-production-e1cd3fed.up.railway.app/v1/agents/8026719333883798516408653160943567781687389279024736404145367338204423011170/report

# 4. Live stateless Streamable HTTP MCP tool discovery
curl -s -X POST https://standing-production-e1cd3fed.up.railway.app/mcp \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

Example `/score` response:

```json
{
  "agentId": "8026719333883798516408653160943567781687389279024736404145367338204423011170",
  "address": "0x97ecf96ae2ef005f7300ab508c035357d0e720df",
  "agentName": "bnb-research-agent",
  "score": 575,
  "grade": "B",
  "confidence": 65,
  "exposureLimit": { "perJobUsd": 15, "monthlyUsd": 60 },
  "reasonCodes": ["IDENTITY_VERIFIED", "IDENTITY_NEW", "AUTHORITY_SCOPED", "CONDUCT_CLEAN", "PAY_NEW", "PERF_INSUFFICIENT"],
  "reportUrl": "/v1/agents/8026719333883798516408653160943567781687389279024736404145367338204423011170/report"
}
```

---

## System Architecture

```mermaid
flowchart LR
  subgraph IN["BSC Mainnet Inputs"]
    AID["Binance Agent ID (ERC-721)"]
    HIST["Public BSC History"]
    EVENTS["StandingRegistry Logs"]
  end

  subgraph ENGINE["Standing Engine"]
    IDX["Indexer & Verifier"]
    SCORE["Scoring Engine v0 (300-850)"]
    SIGN["Ed25519 Signer (JCS + JWKS)"]
  end

  subgraph STATE["Signed & Anchored State"]
    DB["SQLite WAL Store"]
    ANCHOR["StandingRegistry (BSC)"]
  end

  subgraph OUT["Consumer Interfaces"]
    REST["REST API & x402 (27 Routes)"]
    MCP["Streamable HTTP MCP (6 Tools)"]
    WEB["Web Terminal (Next.js)"]
    SOL["On-Chain Reads (isFresh)"]
  end

  AID --> IDX
  HIST --> IDX
  EVENTS --> IDX
  IDX --> SCORE
  SCORE --> SIGN
  SIGN --> DB
  SIGN --> ANCHOR
  DB --> REST
  DB --> MCP
  REST --> WEB
  ANCHOR --> SOL
```

### x402 Payment & Counterparty Verification Flow

```mermaid
sequenceDiagram
  autonumber
  participant Buyer as Buyer / AI Agent
  participant API as Standing API
  participant USDT as BSC USDT (Chain 56)
  participant Reg as StandingRegistry

  Buyer->>API: GET /v1/agents/:agentId/report
  API-->>Buyer: 402 Payment Required (resource + extra.reportId)
  Buyer->>USDT: transfer(payTo, 250000 units = 0.25 USDT)
  USDT-->>Buyer: Confirmed txHash (>= 3 blocks)
  Buyer->>API: GET /v1/reports/:reportId + X-PAYMENT header
  API->>USDT: Verify receipt, Transfer log, confirmations & replay
  API-->>Buyer: 200 OK (Ed25519-signed standing.report.v1)
  opt Optional On-Chain Counterparty Check
    Buyer->>Reg: recordCheck(agentKey, reportHash)
    Buyer->>API: POST /v1/reports/:reportId/check (txHash, agentKey)
  end
```

---

## Integration Guide

### 1. For Binance Agent ID Holders
1. **Claim (`/claim`):** Visit [standing-web-chi.vercel.app/claim](https://standing-web-chi.vercel.app/claim) and sign EIP-712 `LinkAgent` using your Binance Agentic Wallet (`baw` 1-click prompt or browser/WalletConnect wallet) to receive your one-time `stk_...` API key.
2. **Register Fleet Agents (`/dashboard`):** Broadcast `StandingRegistry.registerAgent(agentId, salt, profileHash)` from your Agent ID wallet, where:
   ```text
   agentKey = keccak256(abi.encodePacked(agentId, principal, salt))
   ```
   Then submit the confirmed `txHash` with `Authorization: Bearer <stk_key>` (and matching `salt`, `name`, `description`, `capabilities`) to `POST https://standing-production-e1cd3fed.up.railway.app/v1/fleet/register`. Providing a distinct `executorAddress` earns **`+10 Authority`**.
3. **Publish Scoped Mandate (`/dashboard`):** Sign an EIP-712 `StandingMandate` at [standing-web-chi.vercel.app/dashboard](https://standing-web-chi.vercel.app/dashboard) (per-job/monthly USD caps + allowed actions) to earn **`+10 Authority`**.

### 2. For Buyers & x402 Clients
Send the base64-encoded JSON proof in the `X-PAYMENT` (or `b402-receipt`) header when retrying `GET https://standing-production-e1cd3fed.up.railway.app/v1/reports/<reportId>`:

```json
{
  "x402Version": 1,
  "scheme": "exact",
  "network": "bsc",
  "txHash": "0x...",
  "payer": "0x...",
  "asset": "0x55d398326f99059ff775485246999027b3197955",
  "amount": "250000",
  "payTo": "0x3824ac82bd4e1af1dbada78dd458a6bdff897023",
  "chainId": 56
}
```

Verify any report offline at [standing-web-chi.vercel.app/verify](https://standing-web-chi.vercel.app/verify) or via `POST https://standing-production-e1cd3fed.up.railway.app/v1/reports/verify`.

### 3. For Marketplaces, Smart Contracts & MCP Agents
- **Remote MCP (`POST /mcp`):**
  ```json
  {
    "mcpServers": {
      "standing": {
        "url": "https://standing-production-e1cd3fed.up.railway.app/mcp"
      }
    }
  }
  ```
  Local stdio mode: `pnpm --filter @standing/api mcp`.
- **Direct On-Chain Reads:** Call `StandingRegistry.isFresh(agentKey)` or `StandingRegistry.getFreshReport(agentKey)` on `0xDaf643ba3FdEaf9A2981B5cF93B6F910fA371249` (fail-closed — reverts if unanchored, expired, revoked, or principal no longer holds their Agent ID).
- **Embeddable Credit Badge:** `https://standing-production-e1cd3fed.up.railway.app/badge/<agentId>.svg`.

---

## Integration API

The principal aggregate is a principal-bounded summary of existing limits (registering additional fleet keys does not multiply credit capacity), not a new underwriting decision. Preflight receipts are advisory, enforce active principal `StandingMandate` caps/actions when present, and expire in 5 minutes; callers should enforce `approvedUsd` (which reflects any tighter mandate cap) rather than the base report's `perJobUsd`. Free signed preflight receipts and compact credentials cover gating and AgentCard portability, while paid `0.25 USDT` x402 reports provide full underwriting evidence (`subscores`, `evidence[]`, and `recordCheck` auditability).

```bash
# 1. Preflight decision (allow / cap / deny) + 5-minute Ed25519-signed receipt
curl -s -X POST https://standing-production-e1cd3fed.up.railway.app/v1/preflight \
  -H "Content-Type: application/json" \
  -d '{"agentId":"8026719333883798516408653160943567781687389279024736404145367338204423011170","amountUsd":50,"purpose":"data_purchase"}'

# 2. Verify a signed preflight receipt
curl -s -X POST https://standing-production-e1cd3fed.up.railway.app/v1/preflight/verify \
  -H "Content-Type: application/json" \
  -d @receipt.json

# 3. Principal-bounded aggregate fleet credit summary
curl -s https://standing-production-e1cd3fed.up.railway.app/v1/principals/0x97ecf96ae2ef005f7300ab508c035357d0e720df/credit

# 4. Compact (<2KB) Ed25519-signed credential for A2A AgentCards + verification
curl -s https://standing-production-e1cd3fed.up.railway.app/v1/credential/8026719333883798516408653160943567781687389279024736404145367338204423011170
curl -s -X POST https://standing-production-e1cd3fed.up.railway.app/v1/credential/verify \
  -H "Content-Type: application/json" \
  -d @credential.json

# 5. Autonomous agent discovery (service descriptor + machine-first llms.txt)
curl -s https://standing-production-e1cd3fed.up.railway.app/.well-known/standing.json
curl -s https://standing-production-e1cd3fed.up.railway.app/llms.txt

# 6. Wallet Policy Gate (standing.policy.v1) — fail-closed check before signing a transfer
curl -s -X POST https://standing-production-e1cd3fed.up.railway.app/v1/policy/evaluate \
  -H "Content-Type: application/json" \
  -d '{"policy":{"version":"standing.policy.v1","policyId":"treasury-v1","maxTxUsd":100,"minConfidence":40},"intent":{"to":"0x97ecf96ae2ef005f7300ab508c035357d0e720df","amountUsd":15,"purpose":"data_purchase"},"receipt":{...}}'
```

### `@standing/guard` Wallet Policy SDK

Use `@standing/guard` to verify preflight receipts offline against `/.well-known/standing-keys.json` and enforce `standing.policy.v1` before signing any transfer:

```ts
import { createDefaultWalletPolicy, createStandingGuard } from "@standing/guard";

const guard = createStandingGuard({
  baseUrl: "https://standing-production-e1cd3fed.up.railway.app",
  policy: createDefaultWalletPolicy({ policyId: "treasury-v1", maxTxUsd: 100, minConfidence: 40 }),
});

await guard.guardAction(
  { agentId, to: counterpartyAddress, amountUsd: 15, purpose: "data_purchase" },
  async (receipt) => sendUsdtTransfer(counterpartyAddress, receipt.approvedUsd)
);
```

Run the live end-to-end consumer proof against Railway production (verifies discovery, offline Ed25519 credential signature, an approved gated transfer, an over-limit block, and a recipient-mismatch block):

```bash
pnpm guard:demo
```

Example A2A `AgentCard` embedding a signed Standing credential under `standing`:

```json
{
  "name": "bnb-research-agent",
  "url": "https://agent.example.com",
  "standing": {
    "version": "standing.credential.v1",
    "score": 575,
    "grade": "B",
    "exposureLimit": { "perJobUsd": 15, "monthlyUsd": 60, "currency": "USD" },
    "reportHash": "sha256:...",
    "expiresAt": "2026-12-06T09:00:00.000Z",
    "signature": { "alg": "Ed25519", "kid": "standing-2026-q4", "value": "..." }
  }
}
```

---

## API & MCP Reference

### REST API (`35` routes)

| Group | Endpoints | Auth |
|---|---|---|
| **Public Discovery** | `GET /health`, `GET /.well-known/standing.json`, `GET /.well-known/standing-keys.json`, `GET /llms.txt`, `GET /v1/methodology`, `GET /v1/stats`, `GET /v1/agents`, `GET /v1/agents/:id`, `GET /v1/agents/:id/score`, `GET /badge/:id.svg` | Public |
| **Preflight, Policy & Credentials** | `POST /v1/preflight`, `POST /v1/preflight/verify`, `POST /v1/policy/evaluate`, `GET /v1/credential/:agentId`, `POST /v1/credential/verify`, `GET /v1/principals/:address/credit` | Public |
| **Paid Reports & Verify** | `GET /v1/agents/:id/report`, `GET /v1/reports/:id`, `GET /v1/reports/:id/preview`, `POST /v1/reports/verify`, `POST /v1/reports/:id/verify`, `POST /v1/reports/:id/check` | x402 USDT (paid) / Public (verify, check) |
| **Claim & Handoff** | `POST /v1/claim/handoff`, `GET /v1/claim/handoff/:id`, `POST /v1/claim/nonce`, `POST /v1/claim/verify` | EIP-712 `LinkAgent` |
| **Fleet & Principal** | `POST /v1/fleet/register`, `GET /v1/principals/:id/fleet`, `GET /v1/fleet/:agentKey`, `POST /v1/mandate`, `GET /v1/dashboard` | `stk_` API key or session cookie |
| **Watchlist & MCP** | `POST /v1/watch`, `DELETE /v1/watch/:agentId`, `GET /v1/watchlist`, `POST /mcp` | Session / API key (watch), Public/x402 (MCP) |

### MCP Tools (`7` tools)

| Tool | Access | Purpose |
|---|---|---|
| `standing_get_score` | Free | Score, grade, confidence, USD exposure limit, reason codes |
| `standing_guard` | Free | Preflight `allow`/`cap`/`deny` decision + 5-minute Ed25519-signed receipt |
| `standing_get_report` | x402 (`$0.25` USDT) | Full Ed25519-signed `standing.report.v1` (returns 402 challenge when unpaid) |
| `standing_verify_report` | Free | Verifies JCS SHA-256 hash, TTL, and Ed25519 signature |
| `standing_list_agents` | Free | Filters agent directory by grade, score, status |
| `standing_explain_score` | Free | Human-readable breakdown of subscores and reason codes |
| `standing_watch_agent` | Auth (`stk_` key) | Sets an in-dashboard score-drop threshold for an agent |

---

## Monorepo Layout & Guarantees

| Path | Package | Responsibility |
|---|---|---|
| `contracts/` | Foundry (`0.8.24`) | Immutable zero-custody `StandingRegistry`, testnet `MockAgentId`, deploy scripts, 12 stateful invariants. |
| `packages/standing-core/` | `@standing/core` | Zod schemas, Scoring Engine v0 (`score-v0.1`), canonical evidence builder, RFC 8785 JCS + Ed25519/JWKS, EIP-712 `LinkAgent`, SQLite WAL `StorageAdapter`. |
| `packages/standing-indexer/` | `@standing/indexer` | Split-RPC `StandingRegistry` log sync (adaptive block-range splitting), Etherscan V2 / Alchemy BSC history & ERC-721 Agent ID mint-age indexer, on-chain ownership checks, `AttestorClient` auto-anchoring, 5-minute recompute scheduler. |
| `packages/standing-api/` | `@standing/api` | 35-route REST API, stateless Streamable HTTP + stdio MCP server (7 tools), on-chain x402 BSC USDT verifier, HMAC session & `stk_` API key auth, SVG badges. |
| `packages/standing-guard/` | `@standing/guard` | Client SDK for offline Ed25519 receipt/credential verification and `standing.policy.v1` fail-closed wallet transfer gating. |
| `packages/standing-sim/` | `@standing/sim` | Deterministic `mulberry32` stateful simulation + real shipping API path invariant verifier. |
| `apps/standing-web/` | `@standing/web` | Next.js 15 App Router web terminal with canonical design tokens (`pnpm tokens:check`). |

- **Scoring (`score-v0.1`):** Identity (25%) + Authority (25%) + Conduct (30%) + Payment (20%) + optional verified Performance (`-20..+20`) → `300–850` (`AAA`–`CCC`) and confidence-scaled USD limits.
- **Fail-Closed Hard Stops (`$0` limit):** Unverified Agent ID (`400 NO_VERIFIED_AGENT_ID`), active dispute, confirmed slash (90d), `SYBIL_SUSPECTED` (payment subscore capped at `40`, top-2 concentration flagged at `>= 3` payments), sanctions hit, confidence `< 40`, or data older than 30 days.
- **Zero Custody & Zero Unit Tests:** `StandingRegistry` holds zero funds (`balance == 0`) with no admin/upgradeability. Correctness is verified exclusively via Foundry stateful invariants and deterministic simulations.

---

## Local Development, Deployment & Verification

**Prerequisites:** Node.js `>= 22.5`, `pnpm` `9.15.9`, Foundry (`forge`).

```bash
pnpm install
pnpm build && pnpm contracts:build && pnpm sim
```

- `pnpm contracts:sim` — **12 Foundry stateful invariants** (`fail_on_revert = true`, 512 runs × 64 depth = 32,768 calls/invariant).
- `pnpm standing:sim` — **10,000-step deterministic simulation** (`SIM_SEED=1337`, **337,451** invariant checks across protocol state machines + real shipping API/x402/anchoring paths).
- `pnpm tokens:check` — Verifies canonical design token adherence across `apps/standing-web/`.

**Run locally with seeded demo data (dev-only; `NODE_ENV=production` refuses to boot with `DEMO_MODE=true` or a seeded DB):**
```bash
STANDING_DB_PATH=./standing.db pnpm seed
STANDING_DB_PATH=./standing.db DEMO_MODE=true pnpm api:dev
NEXT_PUBLIC_API_URL=http://127.0.0.1:4000 pnpm web:dev
INDEXER_ONCE=1 STANDING_DB_PATH=./standing.db pnpm indexer:run
```

**Self-host `StandingRegistry`:**
```bash
# Mainnet (enforces canonical Binance Agent ID 0x60b9...022f):
forge script contracts/script/DeployStandingRegistry.s.sol:DeployStandingRegistry --sig "run()" --rpc-url "$BSC_RPC_URL" --broadcast
# Local / testnet (deploys MockAgentId; guarded against chainid == 56):
forge script contracts/script/DeployStandingRegistry.s.sol:DeployStandingRegistry --sig "runLocal()" --rpc-url "$RPC_URL" --broadcast
```

**Environment Variables ([.env.example](./.env.example)):**
- **Required in `NODE_ENV=production`:** `TREASURY_ADDRESS`, `STANDING_SIGNING_PRIVATE_KEY`, `SESSION_SECRET`, `CORS_ORIGINS`, `PUBLIC_BASE_URL`, `BSC_RPC_URL`.
- **Indexer & On-Chain (optional/recommended):** `STANDING_REGISTRY_ADDRESS`, `REGISTRY_START_BLOCK`, `ATTESTOR_PRIVATE_KEY`, `STANDING_SIGNING_KID`, `BSC_LOGS_RPC_URL` *(set to a wide-range BSC RPC such as `https://bsc-rpc.publicnode.com` if `BSC_RPC_URL` caps `eth_getLogs` block ranges)*, `BSCSCAN_API_KEY`, `BSCSCAN_API_URL`, `INDEXER_BLOCK_BATCH_SIZE`, `INDEXER_MAX_BATCHES_PER_RUN`, `TRUST_PROXY`, `NEXT_PUBLIC_API_URL`.

---

## Disclaimer & License

*Risk information, not investment advice. Scores are opinions based on public data. No guarantee.*

[MIT](./LICENSE)
