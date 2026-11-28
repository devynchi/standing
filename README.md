# Standing

**Identity you can't fake. History you can't erase. A limit you can act on.**

Standing is the Agent ID-native credit bureau for the agent economy on BNB Smart Chain (BSC). Before an agent, buyer, or marketplace prepays, hires, copies, or escrows with another agent, Standing answers a single actionable question:

> *"How much should I trust this agent, and what is the maximum I should expose to it?"*

Standing verifies a principal's non-transferable **Binance Agent ID**, supports fleet agents rooted in that principal identity, ingests public BSC wallet and payment history, computes a transparent deterministic credit score (**300–850**, grade **AAA–CCC**) with a recommended USD exposure limit, issues **Ed25519-signed portable reports** (`standing.report.v1`), anchors report hashes on-chain via an immutable zero-custody `StandingRegistry`, sells reports via on-chain verified **x402** USDT payments, and exposes both **REST** and **MCP** interfaces.

---

## Why Standing

Autonomous agents increasingly transact with strangers across marketplaces, escrows, and tool networks. Screenshots, self-reported PnL, and disposable EOAs are trivial to fake or abandon after a breach.

- **Non-transferable root identity:** Binance Agent ID (`0x60b9262456de011f7d15a54cdd8c48baaa8b022f` on BSC, ERC-721 symbol `AI`) ties credit history to a KYC-backed, non-transferable identity that cannot be bought, sold, or cheaply reset.
- **Fleet-aware credit files:** One verified principal can register multiple fleet agents (`agentKey`) with distinct profiles, scores, and anchored reports, all rooted in one sybil-resistant principal.
- **Transparent, offline-verifiable output:** Every report is canonicalized (RFC 8785 JCS), SHA-256 hashed, Ed25519 signed, and verifiable completely offline against `/.well-known/standing-keys.json`.
- **Zero custody, zero token, zero upgradeability:** Standing never holds user funds, never issues a token, and never promises returns.

---

## Architecture

```text
Agent ID holder / buyer / marketplace / AI agent
        |                                  |
        v                                  v
apps/standing-web (Next.js 15)    packages/standing-api (REST + MCP + x402)
  - Directory, profiles, fleet      - 23 REST endpoints + SVG badges
  - Claim & owner dashboard         - 6 MCP tools (stdio JSON-RPC)
  - Offline browser verifier        - On-chain x402 BSC USDT verifier
  - Public /stats proof             - Ed25519 report signer & key ring
        |                                  |
        +----------------+-----------------+
                         |
                         v
            packages/standing-core (@standing/core)
              - Zod schemas & TigerStyle invariants
              - Pure Scoring Engine v0 (score-v0.1)
              - RFC 8785 JCS + Ed25519 + EIP-712 + ABIs
              - Browser-safe @standing/core/browser subpath
              - SQLite storage adapter (17 tables, atomic txs)
                         ^
                         |
            packages/standing-indexer (@standing/indexer)
              - BSC RPC Agent ID ownership resolver
              - Bounded BscScan wallet & approval indexer
              - StandingRegistry event indexer & AttestorClient
                         |
                         v
            contracts/ (Solidity 0.8.24 + Foundry)
              - Immutable zero-custody StandingRegistry
              - Non-transferable MockAgentId (local/testnet only)
              - Stateful Foundry invariant test suite
```

### Monorepo Layout

| Path | Package | Responsibility |
|---|---|---|
| `contracts/` | Foundry project | Immutable `StandingRegistry` (Solidity 0.8.24), testnet `MockAgentId`, deploy script, and 11 stateful invariants. |
| `packages/standing-core/` | `@standing/core` | Domain Zod schemas, Scoring Engine v0, RFC 8785 JCS canonicalization, Ed25519 signing/verification & key ring, EIP-712 `LinkAgent`, contract ABIs & key helpers, `@standing/core/browser` offline verifier, SQLite storage adapter, and security utilities. |
| `packages/standing-indexer/` | `@standing/indexer` | Bounded BSC RPC Agent ID resolver, BscScan history/approval parser, `StandingRegistry` event sync & checkpointing, `AttestorClient`, and non-blocking score recomputation scheduler. |
| `packages/standing-api/` | `@standing/api` | HTTP REST server, x402 on-chain payment verifier, HMAC session & `stk_` API key auth, rate limiter, SVG badge renderer, MCP server (`@modelcontextprotocol/sdk`), and deterministic demo seeder. |
| `packages/standing-sim/` | `@standing/sim` | Deterministic `mulberry32` seeded stateful simulation exercising multi-actor claims, fleet registration, x402 payments, replays, key rotation, and Sybil attacks across 13 invariants. |
| `apps/standing-web/` | `@standing/web` | Next.js 15 App Router web terminal with 9 routes (`/`, `/agents`, `/agents/[agentId]`, `/reports/[reportId]`, `/claim`, `/dashboard`, `/methodology`, `/verify`, `/stats`). |

---

## Agent ID Integration & Fleet Model

### Principal Verification (BSC)

- **Binance Agent ID contract:** `0x60b9262456de011f7d15a54cdd8c48baaa8b022f` (BSC `chainId = 56`, non-transferable ERC-721, symbol `AI`).
- **Token resolution:** Queries `tokenOfOwnerByIndex(address, 0)` first, falling back to bounded (`<= 500` blocks/batch) `Transfer` mint log scans (`from = 0x0`). At scoring and report time, Standing verifies `balanceOf(address) > 0` and `ownerOf(agentId) == address`. Addresses holding more than one token take the earliest token and receive `IDENTITY_MULTIPLE`.
- **EIP-712 Claim Flow (never `personal_sign`):**
  1. `POST /v1/claim/nonce` issues a single-use nonce (10-minute TTL) and EIP-712 `LinkAgent` typed data (`domain: { name: "Standing", version: "1", chainId: 56, verifyingContract: "0x60b9262456de011f7d15a54cdd8c48baaa8b022f" }`).
  2. The Agent ID holder signs the typed data with their wallet.
  3. `POST /v1/claim/verify` atomically checks nonce validity and single-use, verifies on-chain Agent ID ownership, verifies the signature with `viem.verifyTypedData`, persists the claim, and issues a 7-day `HttpOnly` session cookie plus a one-time bearer API key (`stk_...`, stored as SHA-256 hash). Re-claiming rotates the session and API key.

### Principal + Fleet Identity

A verified principal can register multiple logical fleet agents under one Binance Agent ID:

- `agentKey = keccak256(abi.encodePacked(agentId, principal, salt))`
- `profileHash = keccak256(canonicalProfileJson)`
- Each fleet agent has its own profile, credit score, signed report, and on-chain anchor, while sharing the non-transferable principal root.

---

## StandingRegistry Contract Overview

`contracts/src/standing/StandingRegistry.sol` is an immutable, zero-custody Solidity `0.8.24` registry designed to anchor profiles and report hashes on BSC without holding funds or introducing governance risk.

- **No custody (`address(registry).balance == 0`):** No `payable` functions, no fees, no token, no staking, no slashing, no jury.
- **No upgradeability and no admin:** Only two immutable constructor addresses (`agentIdContract` and `attestor`).
- **On-chain surface:**
  - `registerAgent(uint256 agentId, bytes32 salt, bytes32 profileHash)` — callable only by the verified `ownerOf(agentId)` directly (no gasless relayer).
  - `updateAgent(bytes32 agentKey, bytes32 profileHash)` — callable only by `principalOf[agentKey]`.
  - `anchorReport(bytes32 agentKey, bytes32 reportHash, uint16 score, uint8 grade, uint8 confidence, uint64 issuedAt, uint64 expiresAt)` — callable only by the immutable `attestor`; validates score bounds (`300–850`), exact grade match (`AAA=0..CCC=6`), confidence (`<= 100`), non-future `issuedAt`, future `expiresAt`, and TTL `<= 7 days`.
  - `recordCheck(bytes32 agentKey, bytes32 reportHash)` — callable by verified Agent ID holders (`balanceOf(msg.sender) > 0`) against a fresh anchored report; rejects self-checks by `principalOf[agentKey]`.
  - View reads: `getProfile(agentKey)`, `getReport(agentKey)`, `isFresh(agentKey)` — lets marketplaces verify anchored scores directly on-chain without calling the REST API.

> **Deployment notice:** No mainnet `StandingRegistry` deployment address is claimed in this repository. Use `contracts/script/DeployStandingRegistry.s.sol` (`runLocal()` for local/testnet with `MockAgentId`, or `run()` with explicit `AGENT_ID_ADDRESS` and `ATTESTOR_ADDRESS` env vars) to deploy and verify an instance. Never deploy `MockAgentId` on mainnet.

---

## x402 Payment Pricing & Verification

Paid report endpoints (`GET /v1/agents/:agentId/report`, `GET /v1/reports/:reportId`, and MCP `standing_get_report`) enforce an HTTP `402 Payment Required` x402 challenge:

| Item | Default Price | Settlement Asset |
|---|---|---|
| Full Signed Agent Credit Report (`standing.report.v1`) | `$0.25` (`250000` base units) | BSC USDT (`0x55d398326f99059fF775485246999027B3197955`, 6 decimals) |
| Watch Alert (optional) | `$0.10` (`100000` base units) | BSC USDT |

**Fail-closed on-chain verification (`X-PAYMENT` or `b402-receipt`):**
1. Base64-decode and Zod-validate the payment proof header.
2. Fetch the transaction receipt via BSC RPC (`chainId == 56`, status `success`, `>= 3` confirmations).
3. Verify an ERC-20 `Transfer` log for the required asset with `from == payer`, `to == treasury`, `value >= price`, and block timestamp within 10 minutes.
4. Atomically insert the payment and report purchase in a single SQLite transaction with `UNIQUE(tx_hash)` replay protection. Reused transaction hashes return `409 Conflict` (`REPLAY_DETECTED`).

Standing never trusts a payment header without on-chain receipt verification in production mode.

---

## Scoring Methodology v0 (`score-v0.1`)

All scores are computed by a pure, deterministic function (`evaluateStandingScore`) over stored public evidence.

### Core Weights & Composite Formula

| Dimension | Weight | Key Inputs |
|---|---:|---|
| Identity | 25% | Verified Agent ID, Agent ID age (`>=30d`, `>=90d`), wallet age (`>=30d`, `>=180d`), linked addresses |
| Authority | 25% | Approval history availability, unlimited approvals (`>= 2^255`), unknown-spender approvals, EIP-712 verified mandate, scoped executor, clean revocation |
| Conduct | 30% | Completed interactions (`>=10`, `>=50`), clean days (`>=180`), active disputes, confirmed slashes (90d), refunds (90d), failures (90d) |
| Payment | 20% | Verified x402 USD volume, payment count, unique counterparties, 30-day recency, failure rate |
| Performance (optional bonus) | `-20..+20` pts | Verified return, max drawdown, profitable months (neutral `50` / `0` bonus if unavailable) |

- **Composite score:** `clamp(round(300 + 5.5 * weighted + perfBonus), 300, 850)`
- **Confidence (`0–100`):** Weighted data coverage across all four dimensions; `-10` penalty and `DATA_STALE` if evidence is older than 7 days.
- **Exposure limit:**
  - `perJobUsd = floor((base * (0.25 + 0.75 * confidence/100) * performanceFactor) / 5) * 5`
  - `monthlyUsd = perJobUsd * 4`

### Grades & Base Exposure

| Grade | Score Range | Base Per-Job Exposure |
|---|---|---:|
| `AAA` | `800–850` | `$1,000` |
| `AA` | `750–799` | `$500` |
| `A` | `700–749` | `$250` |
| `BBB` | `650–699` | `$100` |
| `BB` | `600–649` | `$50` |
| `B` | `550–599` | `$25` |
| `CCC` | `300–549` | `$0` |

### Hard Stops (Fail Closed)

1. **No verified Agent ID** — no score or report issued (`400 NO_VERIFIED_AGENT_ID`).
2. **Active dispute** — exposure limit `$0` (`CONDUCT_ACTIVE_DISPUTE`).
3. **Confirmed slash in last 90 days** — exposure limit `$0` (`CONDUCT_SLASH_EVENT`).
4. **Sybil suspected** — payment subscore capped at `40`, exposure limit `$0` (`SYBIL_SUSPECTED`).
5. **Sanctions / watchlist hit** — exposure limit `$0` (`SANCTIONS_HIT`).
6. **Confidence `< 40`** — exposure limit `$0` (`LIMIT_ZERO_INSUFFICIENT_CONFIDENCE`).
7. **Data older than 30 days** — exposure limit `$0` (`DATA_STALE`).

### Anti-Gaming Heuristics

- Self-payments and linked-address transfers are excluded before scoring.
- Top-2 counterparties exceeding `60%` of payment volume or count (`>= 4` payments) trigger `SYBIL_SUSPECTED`.
- More than `100` payments with average value `< $0.01` trigger `SYBIL_SUSPECTED`.
- Over `50%` of payments concentrated in repeated 10-minute bursts trigger `SYBIL_SUSPECTED`.

### Reason Codes (21)

`IDENTITY_VERIFIED`, `IDENTITY_NEW`, `IDENTITY_AGED`, `IDENTITY_MULTIPLE`, `AUTHORITY_SCOPED`, `AUTHORITY_NO_APPROVAL_DATA`, `AUTHORITY_UNLIMITED_APPROVALS`, `AUTHORITY_MANDATE_VERIFIED`, `CONDUCT_CLEAN`, `CONDUCT_ACTIVE_DISPUTE`, `CONDUCT_SLASH_EVENT`, `CONDUCT_REFUNDS`, `PAY_RELIABLE`, `PAY_NEW`, `PAY_FAILURES`, `PERF_VERIFIED`, `PERF_INSUFFICIENT`, `DATA_STALE`, `SYBIL_SUSPECTED`, `SANCTIONS_HIT`, `LIMIT_ZERO_INSUFFICIENT_CONFIDENCE`.

### Portable Signed Reports (`standing.report.v1`)

- Canonicalized using RFC 8785 JCS deterministic key sorting (`canonicalizeJson`), hashed with SHA-256 (`reportHash: "sha256:..."`), and signed with Ed25519 (`signature: { alg: "Ed25519", kid, value }`).
- Public verification keys and validity windows are published at `GET /.well-known/standing-keys.json`.
- Post-sign `onchainAnchor` metadata is excluded from the signable payload so anchoring on BSC never invalidates the cryptographic signature.
- Reports carry a strict **24-hour TTL**; expired reports are rejected by both offline (`verifyReport` / `verifyReportOffline`) and API (`POST /v1/reports/verify`) verifiers.

---

## API & MCP Reference

### REST Endpoints (`@standing/api`)

| Method | Path | Auth / Paywall | Description |
|---|---|---|---|
| `GET` | `/health` | none | Health check & demo-mode status |
| `GET` | `/.well-known/standing-keys.json` | none | Active and retired Ed25519 verification keys |
| `GET` | `/v1/agents` | none | Filterable agent directory (`minScore`, `maxScore`, `grade`, `status`, `search`, `limit`, `offset`) |
| `GET` | `/v1/agents/:agentId` | none | Agent profile, fleet list, evidence, and latest summary |
| `GET` | `/v1/agents/:agentId/score` | none | Free score summary + recommended exposure limit |
| `GET` | `/v1/agents/:agentId/report` | **x402 ($0.25)** | Full signed `standing.report.v1` report |
| `GET` | `/v1/reports/:reportId/preview` | none | Redacted preview + x402 payment details |
| `GET` | `/v1/reports/:reportId` | **x402 ($0.25)** | Full signed report by ID |
| `POST` | `/v1/reports/verify` | none | Recompute canonical hash, TTL, and Ed25519 signature |
| `POST` | `/v1/reports/:reportId/verify` | none | Verify stored or supplied report by ID |
| `POST` | `/v1/claim/nonce` | none | Issue single-use EIP-712 `LinkAgent` challenge |
| `POST` | `/v1/claim/verify` | none | Verify EIP-712 claim, set session cookie, issue `stk_` API key |
| `POST` | `/v1/fleet/register` | session / API key | Register fleet agent profile and `agentKey` |
| `GET` | `/v1/principals/:address/fleet` | none | List fleet agents under a principal |
| `GET` | `/v1/fleet/:agentKey` | none | Fleet agent profile, latest report, and checks |
| `POST` | `/v1/watch` | session / API key | Subscribe to score threshold alerts |
| `DELETE` | `/v1/watch/:agentId` | session / API key | Remove watch entry |
| `GET` | `/v1/watchlist` | session / API key | List watched agents |
| `GET` | `/v1/dashboard` | session / API key | Owner dashboard, improvement checklist, fleet, and alerts |
| `POST` | `/v1/mandate` | session / API key | Upload EIP-712 signed `StandingMandate` |
| `GET` | `/v1/methodology` | none | Structured `score-v0.1` methodology spec |
| `GET` | `/v1/stats` | none | Public proof counters & Agent ID interaction proof table |
| `GET` | `/badge/:agentId.svg` | none | Embeddable SVG credit badge (1h cache) |

All errors return structured JSON `{ "error": { "code": "...", "message": "..." } }` across HTTP `400`, `401`, `402`, `404`, `409`, `429`, and `500`.

### MCP Server Tools (`@standing/api` via stdio)

Run with `pnpm --filter @standing/api mcp`. Every tool uses Zod input validation and returns both `content` and `structuredContent`:

| Tool | Paid | Description |
|---|---|---|
| `standing_get_score` | no | Free score summary and recommended exposure limit |
| `standing_get_report` | **yes (x402)** | Full signed `standing.report.v1`; returns structured `PaymentRequired` 402 challenge when unpaid |
| `standing_verify_report` | no | Offline-compatible hash, TTL, and Ed25519 signature verification |
| `standing_watch_agent` | no | Add an agent to the caller's watchlist |
| `standing_list_agents` | no | Query rated agents with score, grade, and search filters |
| `standing_explain_score` | no | Explain reason codes and return the `score-v0.1` methodology |

---

## Local Setup & Commands

### Prerequisites

- Node.js `>= 22` (tested on Node `v24.18.1`)
- `pnpm` `9.15.9`
- Foundry (`forge`) for Solidity compilation and stateful invariants

### Install & Build

```bash
pnpm install
pnpm build
pnpm contracts:build
```

### Seed Demo Data & Run Locally

```bash
STANDING_DB_PATH=./standing.db pnpm seed
```

Start the API server (`http://127.0.0.1:4000`) and web terminal (`http://127.0.0.1:3000`):

```bash
STANDING_DB_PATH=./standing.db DEMO_MODE=true pnpm api:dev
NEXT_PUBLIC_API_URL=http://127.0.0.1:4000 pnpm web:dev
```

Run a single bounded indexer pass:

```bash
INDEXER_ONCE=1 STANDING_DB_PATH=./standing.db pnpm indexer:run
```

### Environment Variables

| Variable | Package | Default / Purpose |
|---|---|---|
| `PORT` / `HOST` | `@standing/api` | `4000` / `127.0.0.1` |
| `STANDING_DB_PATH` | `@standing/api`, `@standing/indexer` | `./standing.db` (SQLite path) |
| `PUBLIC_BASE_URL` | `@standing/api` | `http://localhost:4000` |
| `CORS_ORIGINS` | `@standing/api` | `http://localhost:3000` |
| `TREASURY_ADDRESS` | `@standing/api` | BSC treasury address receiving x402 USDT payments |
| `BSC_RPC_URL` | `@standing/api`, `@standing/indexer` | BSC JSON-RPC endpoint |
| `BSCSCAN_API_KEY` | `@standing/indexer` | BscScan API key for wallet/approval history |
| `STANDING_REGISTRY_ADDRESS` | `@standing/api`, `@standing/indexer` | Deployed `StandingRegistry` address (optional) |
| `STANDING_SIGNING_PRIVATE_KEY` | `@standing/api` | Ed25519 PKCS#8 PEM private key (ephemeral dev key generated with warning if unset) |
| `SESSION_SECRET` | `@standing/api` | HMAC-SHA256 secret for session cookies |
| `REPORT_PRICE_USDT_UNITS` | `@standing/api` | `250000` (`$0.25` USDT, 6 decimals) |
| `DEMO_MODE` | `@standing/api` | Enables clearly labeled demo-mode indicators & local demo helpers |
| `NEXT_PUBLIC_API_URL` | `@standing/web` | Standing API origin |

---

## Simulations & Invariant Verification

Standing uses **deterministic stateful simulations and Foundry stateful invariants** rather than unit tests:

```bash
pnpm sim
```

Individual suites:

- **Foundry stateful invariants (`contracts/`):**
  ```bash
  pnpm contracts:sim
  ```
  Runs 11 `invariant_*` checks (`512` runs x `64` depth = `32,768` calls per invariant) across multi-actor principals, buyers, non-holders, attestor, token burn/remint toggling, and time warping — verifying zero contract balance, Agent ID gating, attestor exclusivity, score/grade consistency, report freshness, and self-check rejection.
- **Deterministic TypeScript simulation (`packages/standing-sim/`):**
  ```bash
  pnpm standing:sim
  SIM_SEED=42 SIM_STEPS=10000 pnpm standing:sim
  SIM_SEED=9999 SIM_STEPS=100000 pnpm standing:sim
  ```
  Uses a seeded `mulberry32` PRNG across 50 agents (clean, new, breached, sybil) and 100 buyers exercising 18 actions and checking 13 invariants on every step (score/subscore bounds, exposure monotonicity, hard-stop zero limits, Sybil cap, canonical hash & Ed25519 verification, key rotation, TTL expiry, single-use nonces, x402 replay rejection, and verified payer accounting).

---

## Demo Walkthrough

After seeding with `pnpm seed` and launching the API and web app:

1. **High-trust agent (`atlas.ai`, Agent ID `1001`):** Open `/agents/1001` — score `845`, grade `AAA`, confidence `100`, exposure limit `$1,000/job` (`$4,000/month`), anchored report badge, and x402 `$0.25` full report flow.
2. **Hard-stopped breached agent (`rogue.ai`, Agent ID `1003`):** Open `/agents/1003` — active dispute hard stop (`CONDUCT_ACTIVE_DISPUTE`), score `417`, grade `CCC`, red badge, `$0` exposure limit.
3. **Anti-gaming Sybil rejection (`sybil-farm.ai`, Agent ID `1007`):** Open `/agents/1007` — `SYBIL_SUSPECTED`, payment subscore capped at `40`, `$0` exposure limit.
4. **Fleet-aware principal (`yield.ai`, Agent ID `1002`):** Inspect multiple registered fleet agents rooted in one Binance Agent ID.
5. **Claim & Owner Dashboard:** Visit `/claim` to complete EIP-712 `LinkAgent` verification and `/dashboard` to view the score improvement checklist and publish an EIP-712 `StandingMandate`.
6. **Offline Report Verification & Public Proof:** Visit `/verify` to verify a downloaded `standing.report.v1` JSON completely offline in the browser, and `/stats` to inspect public Agent ID interaction proofs.

---

## Security, Privacy & Disclaimers

- **No custody & no PII:** Standing stores only public on-chain data, optional user-submitted signed mandates, and optional AES-256-GCM encrypted read-only keys. Binance Agent ID is pseudonymous.
- **Fail closed:** Missing verification, malformed Zod inputs, expired reports (`>24h`), unverified x402 headers, replayed nonces, or replayed payment transaction hashes are always rejected.
- **Rate limits & headers:** Sliding-window rate limits (`100 req/min/IP`, `1 claim/address/day`, `10 reports/payer/day`), parameterized SQLite queries, timing-safe secret comparisons, CORS allowlist, CSP, HSTS, and `X-Content-Type-Options: nosniff`.
- **Disclaimer:** *Risk information, not investment advice. Scores are opinions based on public data. No guarantee.*

---

## License

[MIT](./LICENSE)
