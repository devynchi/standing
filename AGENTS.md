# Standing Agent Operating Guide

## Mission

Standing is the Agent ID-native credit bureau for the agent economy on BSC. It verifies a principal's non-transferable Binance Agent ID (`0x60b9262456de011f7d15a54cdd8c48baaa8b022f`), supports fleet agents rooted in that principal identity, ingests public BSC wallet and payment behavior, computes a deterministic transparent credit score (300-850, grade AAA-CCC) with a recommended USD exposure limit, issues Ed25519-signed portable reports (`standing.report.v1`), anchors report hashes on-chain via `StandingRegistry`, sells reports via on-chain verified x402 payments, and exposes REST and MCP interfaces.

## Non-Negotiable Rules

1. **Zero comments in source code.** Do not write `//`, `/* */`, or `#` comments in TypeScript, JavaScript, CSS, or shell scripts. In Solidity files, the only permitted comment is `// SPDX-License-Identifier: MIT` on line 1.
2. **Zero unit tests.** Do not create `.test.ts`, `.spec.ts`, Jest/Vitest suites, or Foundry unit test functions. Use deterministic seeded simulations (`pnpm standing:sim`) and Foundry stateful invariant tests (`pnpm contracts:sim`) exclusively.
3. **No prohibited directories.** Do not create `.skills/`, `docs/`, or `.github/` directories. Do not commit internal strategy or audit files to public history.
4. **TigerStyle engineering.**
   - Use explicit state machines and flat control flow.
   - Bound every loop, array, batch, retry, recursion depth, and user input.
   - Assert preconditions, postconditions, and invariants at runtime.
   - Fail closed on missing verification, malformed inputs, stale/expired artifacts, or replay attempts.
5. **TypeScript strict mode on Node 22+.** Validate all external inputs with `zod`, use `viem` for BSC reads and EIP-712 verification, and use Node `crypto` for Ed25519 signing and SHA-256 hashing.
6. **Zero custody and zero unverified claims.**
   - `StandingRegistry` holds zero funds (`address(registry).balance == 0`), has no upgradeability, no admin, and no token.
   - Agent ID claims require EIP-712 `LinkAgent` typed data signatures; never accept `personal_sign`.
   - Paid endpoints must verify on-chain ERC-20 `Transfer` receipts (`chainId == 56`, status 1, >= 3 confirmations, unique `txHash`); never trust request headers.
   - Never fabricate IPFS CIDs or production metrics.
7. **Strict Design Token Adherence.**
   - All UI styling in `apps/standing-web/` MUST strictly reference the canonical design tokens in `apps/standing-web/src/design/tokens.json`, `apps/standing-web/src/design/tokens.css`, and `apps/standing-web/src/design/tokens.ts`.
   - Never hardcode hex colors, `rgb()`/`rgba()`/`hsl()`/`oklch()` functions, raw `font-family` stacks, or raw `box-shadow` values outside `apps/standing-web/src/design/tokens.*`.
   - Any new color, font, radius, spacing, or shadow MUST be added to `tokens.json`, `tokens.css`, and `tokens.ts` first, and verified via `pnpm tokens:check` (which also runs automatically on `pnpm build`).

## Monorepo Layout

- `contracts/` — Immutable `StandingRegistry` Solidity 0.8.24 contract, mock Agent ID for testnet, deployment script, and Foundry stateful invariant suite.
- `packages/standing-core/` (`@standing/core`) — Shared Zod schemas, Scoring Engine v0, RFC 8785 JCS canonicalization, Ed25519 signing/verification & key ring, EIP-712 claim typed data & verification, contract ABIs & key/hash helpers, SQLite storage adapter, and security utilities.
- `packages/standing-indexer/` (`@standing/indexer`) — Bounded BSC RPC / BscScan / `StandingRegistry` event indexer with checkpointing.
- `packages/standing-api/` (`@standing/api`) — REST API, x402 payment verifier middleware, SVG badge generator, and MCP server (`@modelcontextprotocol/sdk`).
- `packages/standing-sim/` (`@standing/sim`) — Deterministic seeded `mulberry32` stateful simulation checking all scoring, signing, claim, x402, and sybil invariants.
- `apps/standing-web/` (`@standing/web`) — Next.js App Router web application (directory, agent/fleet profiles, reports, claim flow, dashboard, methodology, offline verifier, stats proof).

## Commands

- `pnpm build` — Build all workspace packages and apps.
- `pnpm contracts:build` — Compile Solidity contracts with Foundry.
- `pnpm contracts:sim` — Run Foundry stateful invariant tests.
- `pnpm standing:sim` — Run deterministic TypeScript stateful simulation.
- `pnpm sim` — Run both Foundry invariant suite and TypeScript simulation.
- `pnpm api:dev` — Start Standing API server.
- `pnpm web:dev` — Start Standing Next.js web application.
- `pnpm indexer:run` — Run bounded BSC/registry indexer.
- `pnpm seed` — Seed local demo data into storage.

## Verification Ritual

Run `pnpm build && pnpm sim` before committing changes. Keep commits small, scoped, and descriptive.
