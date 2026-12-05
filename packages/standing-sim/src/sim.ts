import { verifyShippingApiPaths } from "./prod-paths.js";
import {
  BINANCE_AGENT_ID_CONTRACT,
  BSC_CHAIN_ID,
  BSC_USDT_CONTRACT,
  CLAIM_NONCE_TTL_SECONDS,
  CONFIDENCE_MAX,
  CONFIDENCE_MIN,
  DEFAULT_DISCLAIMER,
  EXPIRED_DATA_DAYS,
  EXPOSURE_STEP_USD,
  KeyRing,
  MAX_ANCHOR_TTL_SECONDS,
  MAX_FLEET_AGENTS_PER_PRINCIPAL,
  MAX_KEYRING_KEYS,
  MAX_LINKED_ADDRESSES,
  METHODOLOGY_VERSION,
  MIN_EXPOSURE_CONFIDENCE,
  MIN_PAYMENT_CONFIRMATIONS,
  MONTHLY_EXPOSURE_MULTIPLIER,
  PAYMENT_MAX_AGE_SECONDS,
  PREFLIGHT_RECEIPT_TTL_SECONDS,
  REPORT_PRICE_USDT_UNITS,
  REPORT_TTL_SECONDS,
  SCORE_MAX,
  SCORE_MIN,
  SCORE_WEIGHTS,
  STALE_DATA_CONFIDENCE_PENALTY,
  STALE_DATA_DAYS,
  STANDING_POLICY_VERSION,
  STANDING_PREFLIGHT_VERSION,
  STANDING_REPORT_VERSION,
  SUBSCORE_MAX,
  SUBSCORE_MIN,
  SYBIL_PAYMENT_SUBSCORE_CAP,
  SqliteStorageAdapter,
  ZERO_BYTES32,
  aggregatePrincipalCredit,
  assertPrecondition,
  buildCredentialBody,
  buildLinkAgentTypedData,
  canonicalizeJson,
  clamp,
  computeAgentKey,
  computeCompositeScore,
  computeConfidence,
  computeCoverage,
  computeExposureLimit,
  computeLinkAgentTypedDataHash,
  computeProfileHash,
  computeReportHash,
  daysBetweenIso,
  decidePreflight,
  evaluateStandingScore,
  evaluateWalletPolicy,
  extractSignableReportPayload,
  generateEd25519KeyPair,
  gradeForScore,
  gradeToUint8,
  hashApiKey,
  isStandingError,
  reportHashToBytes32,
  sha256Prefixed,
  signCanonicalPayload,
  signReport,
  uint8ToGrade,
  verifyCanonicalPayload,
  verifyCredentialSignature,
  verifyLinkAgentSignature,
  verifyReport,
  type AuthorityStats,
  type Bytes32,
  type ConductStats,
  type EthereumAddress,
  type FleetProfilePayload,
  type IdentityStats,
  type PaymentStats,
  type PerformanceStats,
  type PrincipalCreditMember,
  type ReportV1,
  type ScoringEvaluationResult,
  type ScoringEvidenceInput,
  type SybilPaymentSample,
  type TxHash,
  type UnsignedReportV1,
} from "@standing/core";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { Mulberry32Prng, createPrng } from "./prng.js";

const MS_PER_SECOND = 1_000;
const MS_PER_DAY = 86_400_000;
const NINETY_DAYS_MS = 90 * MS_PER_DAY;
const KEY_VALIDITY_MS = 36_500 * MS_PER_DAY;
const SIM_START_MS = Date.parse("2026-11-28T00:00:00.000Z");
const INITIAL_BLOCK_NUMBER = 44_000_000;

const MAX_SIM_STEPS = 1_000_000;
const MAX_SIM_ACTORS = 500;
const MIN_SIM_ACTORS = 4;
const NUM_BUYERS = 100;
const NUM_BUYERS_WITH_AGENT_ID = 60;
const NUM_NON_HOLDER_ACTORS = 10;
const RING_BUFFER_SIZE = 50;
const MAX_PAYMENT_SAMPLES_PER_ACTOR = 220;
const MAX_STORED_REPORTS_RING = 256;
const MAX_LINKED_PER_ACTOR = 6;
const MAX_FLEET_PER_ACTOR = 8;

const MONOTONICITY_PROBE_SCORES: readonly number[] = [
  300, 549, 550, 599, 600, 649, 650, 699, 700, 749, 750, 799, 800, 850,
];

export interface SimConfig {
  seed: number;
  steps: number;
  actors: number;
}

export interface SimActionLogEntry {
  step: number;
  action: string;
  actor: string;
  outcome: string;
  detail: string;
}

export interface SimMetrics {
  seed: number;
  steps: number;
  actors: number;
  claims: number;
  fleetAgents: number;
  reportsIssued: number;
  reportsVerified: number;
  x402Payments: number;
  replaysRejected: number;
  keyRotations: number;
  sybilFlags: number;
  invariantsChecked: number;
  elapsedMs: number;
}

export interface SimStateSnapshot {
  seed: number;
  step: number;
  simNowIso: string;
  currentBlock: number;
  prngState: number;
  metrics: Omit<SimMetrics, "elapsedMs">;
  activeKeyCount: number;
  claimedAgents: number;
  registeredFleetAgents: number;
  uniqueAgentIdPayers: number;
  sanctionedAgents: number;
}

export class SimFailureError extends Error {
  public readonly seed: number;
  public readonly step: number;
  public readonly invariantName: string;
  public readonly actionLog: readonly SimActionLogEntry[];
  public readonly snapshot: SimStateSnapshot;

  public constructor(
    invariantName: string,
    message: string,
    seed: number,
    step: number,
    actionLog: readonly SimActionLogEntry[],
    snapshot: SimStateSnapshot
  ) {
    super(message);
    this.name = "SimFailureError";
    this.seed = seed;
    this.step = step;
    this.invariantName = invariantName;
    this.actionLog = actionLog;
    this.snapshot = snapshot;
  }
}

type AgentProfileKind = "clean" | "new" | "breached" | "sybil";

interface LastClaimArtifact {
  nonce: string;
  issuedAtSec: number;
  expiresAtSec: number;
  signature: `0x${string}`;
  agentId: string;
}

interface SimAgentActor {
  idx: number;
  profile: AgentProfileKind;
  hasAgentId: boolean;
  agentId: string | null;
  address: EthereumAddress;
  account: PrivateKeyAccount;
  claimed: boolean;
  claimCount: number;
  activeApiKeyHash: string | null;
  lastClaim: LastClaimArtifact | null;
  linkedAddresses: EthereumAddress[];
  agentIdMintedAtMs: number;
  walletFirstTxAtMs: number;
  multipleAgentIds: boolean;
  authority: AuthorityStats;
  completedInteractions: number;
  activeDisputes: number;
  slashTimestampsMs: number[];
  refundTimestampsMs: number[];
  failureTimestampsMs: number[];
  lastIncidentAtMs: number | null;
  paymentSamples: SybilPaymentSample[];
  performance: PerformanceStats;
  sanctioned: boolean;
  lastIndexedAtMs: number;
  lastIndexedBlock: number;
  lastEvaluation: ScoringEvaluationResult | null;
  lastInput: ScoringEvidenceInput | null;
  fleetKeys: Bytes32[];
}

interface SimBuyerActor {
  idx: number;
  address: EthereumAddress;
  hasAgentId: boolean;
  agentId: string | null;
  watchedAgentIds: Set<string>;
}

interface SimChainTx {
  txHash: TxHash;
  chainId: number;
  status: 0 | 1;
  blockNumber: number;
  timestampSec: number;
  asset: EthereumAddress;
  from: EthereumAddress;
  to: EthereumAddress;
  amount: string;
}

interface SimRegistryProfile {
  agentId: string;
  agentKey: Bytes32;
  principal: EthereumAddress;
  salt: Bytes32;
  profile: FleetProfilePayload;
  profileHash: Bytes32;
  registeredAtSec: number;
  updatedAtSec: number;
}

interface SimRegistryReport {
  reportHashBytes32: Bytes32;
  score: number;
  gradeUint8: number;
  confidence: number;
  issuedAtSec: number;
  expiresAtSec: number;
}

interface SimRegistryState {
  contractAddress: EthereumAddress;
  attestorAddress: EthereumAddress;
  profiles: Map<Bytes32, SimRegistryProfile>;
  principalOf: Map<Bytes32, EthereumAddress>;
  reports: Map<Bytes32, SimRegistryReport>;
  principalAgentCount: Map<EthereumAddress, number>;
  totalAgents: number;
  totalReports: number;
  totalChecks: number;
}

interface StoredReportMeta {
  report: ReportV1;
  actorIdx: number;
  paid: boolean;
  txHash: TxHash | null;
  agentKey: Bytes32 | null;
}

class ActionRingBuffer {
  private readonly items: Array<SimActionLogEntry | undefined>;
  private head = 0;
  private count = 0;

  public constructor(private readonly capacity: number) {
    assertPrecondition(capacity >= 1 && capacity <= 512, "Invalid ring buffer capacity");
    this.items = new Array<SimActionLogEntry | undefined>(capacity);
  }

  public push(entry: SimActionLogEntry): void {
    this.items[this.head] = entry;
    this.head = (this.head + 1) % this.capacity;
    if (this.count < this.capacity) {
      this.count += 1;
    }
  }

  public toArray(): SimActionLogEntry[] {
    const out: SimActionLogEntry[] = [];
    const start = this.count < this.capacity ? 0 : this.head;
    for (let i = 0; i < this.count; i += 1) {
      const idx = (start + i) % this.capacity;
      const item = this.items[idx];
      if (item !== undefined) {
        out.push(item);
      }
    }
    return out;
  }
}

type SimActionKind =
  | "claim"
  | "register_fleet"
  | "link_address"
  | "pay_x402"
  | "create_dispute"
  | "resolve_dispute"
  | "slash"
  | "refund"
  | "fail_payment"
  | "update_wallet_stats"
  | "request_free_score"
  | "request_paid_report"
  | "verify_report"
  | "watch_unwatch"
  | "advance_clock"
  | "rotate_key"
  | "sanction_unsanction"
  | "record_check";

interface WeightedAction {
  kind: SimActionKind;
  weight: number;
}

const ACTION_WEIGHTS: readonly WeightedAction[] = [
  { kind: "claim", weight: 5 },
  { kind: "register_fleet", weight: 5 },
  { kind: "link_address", weight: 3 },
  { kind: "pay_x402", weight: 14 },
  { kind: "create_dispute", weight: 4 },
  { kind: "resolve_dispute", weight: 4 },
  { kind: "slash", weight: 3 },
  { kind: "refund", weight: 4 },
  { kind: "fail_payment", weight: 4 },
  { kind: "update_wallet_stats", weight: 10 },
  { kind: "request_free_score", weight: 9 },
  { kind: "request_paid_report", weight: 11 },
  { kind: "verify_report", weight: 7 },
  { kind: "watch_unwatch", weight: 4 },
  { kind: "advance_clock", weight: 6 },
  { kind: "rotate_key", weight: 1 },
  { kind: "sanction_unsanction", weight: 3 },
  { kind: "record_check", weight: 3 },
];

const TOTAL_ACTION_WEIGHT = ACTION_WEIGHTS.reduce((acc, item) => acc + item.weight, 0);

function pickWeightedAction(prng: Mulberry32Prng): SimActionKind {
  let roll = prng.nextInt(1, TOTAL_ACTION_WEIGHT);
  for (let i = 0; i < ACTION_WEIGHTS.length; i += 1) {
    const entry = ACTION_WEIGHTS[i];
    if (entry === undefined) {
      continue;
    }
    roll -= entry.weight;
    if (roll <= 0) {
      return entry.kind;
    }
  }
  return "request_free_score";
}

function countWithinWindow(
  timestampsMs: readonly number[],
  nowMs: number,
  windowMs: number
): number {
  let count = 0;
  for (let i = 0; i < timestampsMs.length; i += 1) {
    const ts = timestampsMs[i];
    if (ts !== undefined && ts <= nowMs && nowMs - ts <= windowMs) {
      count += 1;
    }
  }
  return count;
}

function pushBounded<T>(arr: T[], item: T, maxLen: number): void {
  if (arr.length >= maxLen) {
    arr.shift();
  }
  arr.push(item);
}

function computeRawPaymentStats(samples: readonly SybilPaymentSample[]): PaymentStats {
  let volumeUsd = 0;
  let failedCount = 0;
  let lastTsSec = -1;
  const counterparties = new Set<string>();
  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i];
    if (s === undefined) {
      continue;
    }
    volumeUsd += s.amountUsd;
    if (s.failed) {
      failedCount += 1;
    }
    if (s.timestampSec > lastTsSec) {
      lastTsSec = s.timestampSec;
    }
    counterparties.add(s.fromAddress.toLowerCase());
  }
  return {
    volumeUsd,
    paymentCount: samples.length,
    uniqueCounterparties: counterparties.size,
    lastPaymentAt:
      lastTsSec >= 0 ? new Date(lastTsSec * MS_PER_SECOND).toISOString() : null,
    failureRate: samples.length > 0 ? failedCount / samples.length : 0,
  };
}

function buildScoringEvidenceInput(
  actor: SimAgentActor,
  nowMs: number
): ScoringEvidenceInput {
  const nowIso = new Date(nowMs).toISOString();
  const agentIdAgeDays = actor.hasAgentId
    ? Math.max(0, (nowMs - actor.agentIdMintedAtMs) / MS_PER_DAY)
    : 0;
  const walletAgeDays = Math.max(0, (nowMs - actor.walletFirstTxAtMs) / MS_PER_DAY);
  const identity: IdentityStats = {
    agentIdVerified: actor.hasAgentId,
    agentIdAgeDays,
    walletAgeDays,
    linkedAddresses: actor.linkedAddresses.length,
    multipleAgentIds: actor.multipleAgentIds,
  };

  const confirmedSlashes90d = countWithinWindow(
    actor.slashTimestampsMs,
    nowMs,
    NINETY_DAYS_MS
  );
  const refunds90d = countWithinWindow(
    actor.refundTimestampsMs,
    nowMs,
    NINETY_DAYS_MS
  );
  const failures90d = countWithinWindow(
    actor.failureTimestampsMs,
    nowMs,
    NINETY_DAYS_MS
  );
  const cleanDays =
    actor.activeDisputes > 0
      ? 0
      : actor.lastIncidentAtMs !== null
        ? Math.max(0, (nowMs - actor.lastIncidentAtMs) / MS_PER_DAY)
        : walletAgeDays;

  const conduct: ConductStats = {
    completedInteractions: actor.completedInteractions,
    activeDisputes: actor.activeDisputes,
    confirmedSlashes90d,
    refunds90d,
    failures90d,
    cleanDays,
  };

  const payment = computeRawPaymentStats(actor.paymentSamples);

  return {
    subjectAddress: actor.address,
    linkedAddresses: actor.linkedAddresses,
    identity,
    authority: { ...actor.authority },
    conduct,
    payment,
    paymentSamples: actor.paymentSamples.slice(),
    performance: { ...actor.performance },
    sanctionsHit: actor.sanctioned,
    lastIndexedAt: new Date(actor.lastIndexedAtMs).toISOString(),
    evaluatedAt: nowIso,
  };
}

function seedActorPaymentHistory(
  prng: Mulberry32Prng,
  actor: SimAgentActor,
  buyers: readonly SimBuyerActor[],
  nowMs: number
): void {
  const nowSec = Math.floor(nowMs / MS_PER_SECOND);
  if (actor.profile === "clean") {
    const count = prng.nextInt(22, 40);
    for (let i = 0; i < count; i += 1) {
      const buyer = buyers[i % buyers.length];
      if (buyer === undefined) {
        continue;
      }
      const tsSec = nowSec - prng.nextInt(1, 25) * 86_400 + i * 720;
      actor.paymentSamples.push({
        fromAddress: buyer.address,
        toAddress: actor.address,
        amountUsd: prng.nextInt(25, 250),
        timestampSec: Math.max(1, tsSec),
        failed: false,
      });
    }
    return;
  }

  if (actor.profile === "new") {
    const count = prng.nextInt(0, 3);
    for (let i = 0; i < count; i += 1) {
      const buyer = prng.pick(buyers);
      actor.paymentSamples.push({
        fromAddress: buyer.address,
        toAddress: actor.address,
        amountUsd: prng.nextInt(5, 30),
        timestampSec: Math.max(1, nowSec - prng.nextInt(1, 10) * 86_400),
        failed: false,
      });
    }
    return;
  }

  if (actor.profile === "breached") {
    const count = prng.nextInt(8, 16);
    for (let i = 0; i < count; i += 1) {
      const buyer = buyers[(i * 3) % buyers.length];
      if (buyer === undefined) {
        continue;
      }
      actor.paymentSamples.push({
        fromAddress: buyer.address,
        toAddress: actor.address,
        amountUsd: prng.nextInt(10, 120),
        timestampSec: Math.max(1, nowSec - prng.nextInt(1, 40) * 86_400),
        failed: i % 4 === 0,
      });
    }
    return;
  }

  const sybilPattern = actor.idx % 3;
  if (sybilPattern === 0) {
    const b0 = buyers[0];
    const b1 = buyers[1];
    if (b0 !== undefined && b1 !== undefined) {
      for (let i = 0; i < 12; i += 1) {
        actor.paymentSamples.push({
          fromAddress: i % 2 === 0 ? b0.address : b1.address,
          toAddress: actor.address,
          amountUsd: 100,
          timestampSec: Math.max(1, nowSec - (i + 1) * 7200),
          failed: false,
        });
      }
    }
    actor.paymentSamples.push({
      fromAddress: actor.address,
      toAddress: actor.address,
      amountUsd: 500,
      timestampSec: Math.max(1, nowSec - 1800),
      failed: false,
    });
  } else if (sybilPattern === 1) {
    for (let i = 0; i < 105; i += 1) {
      const buyer = buyers[i % 25];
      if (buyer === undefined) {
        continue;
      }
      actor.paymentSamples.push({
        fromAddress: buyer.address,
        toAddress: actor.address,
        amountUsd: 0.002,
        timestampSec: Math.max(1, nowSec - (i + 1) * 3600),
        failed: false,
      });
    }
  } else {
    const burstBaseA = nowSec - 7200;
    const burstBaseB = nowSec - 3600;
    for (let i = 0; i < 5; i += 1) {
      const buyerA = buyers[(i + 5) % buyers.length];
      const buyerB = buyers[(i + 15) % buyers.length];
      if (buyerA !== undefined) {
        actor.paymentSamples.push({
          fromAddress: buyerA.address,
          toAddress: actor.address,
          amountUsd: 50,
          timestampSec: Math.max(1, burstBaseA + i * 30),
          failed: false,
        });
      }
      if (buyerB !== undefined) {
        actor.paymentSamples.push({
          fromAddress: buyerB.address,
          toAddress: actor.address,
          amountUsd: 50,
          timestampSec: Math.max(1, burstBaseB + i * 30),
          failed: false,
        });
      }
    }
  }
}

export async function runSimulation(
  partialConfig: Partial<SimConfig> = {}
): Promise<SimMetrics> {
  const startedAtMs = Date.now();
  const seed = partialConfig.seed ?? 1337;
  const steps = partialConfig.steps ?? 10_000;
  const actorCount = partialConfig.actors ?? 50;

  assertPrecondition(
    Number.isInteger(seed),
    "SIM_SEED must be an integer",
    { seed }
  );
  assertPrecondition(
    Number.isInteger(steps) && steps >= 1 && steps <= MAX_SIM_STEPS,
    "SIM_STEPS out of bounds",
    { steps, max: MAX_SIM_STEPS }
  );
  assertPrecondition(
    Number.isInteger(actorCount) &&
      actorCount >= MIN_SIM_ACTORS &&
      actorCount <= MAX_SIM_ACTORS,
    "SIM_ACTORS out of bounds",
    { actorCount, min: MIN_SIM_ACTORS, max: MAX_SIM_ACTORS }
  );

  const prng = createPrng(seed);
  const storage = new SqliteStorageAdapter(":memory:");
  const actionLog = new ActionRingBuffer(RING_BUFFER_SIZE);

  let simNowMs = SIM_START_MS;
  let currentBlock = INITIAL_BLOCK_NUMBER;
  let idSeq = 0;
  const nextDetId = (prefix: string): string => {
    idSeq += 1;
    return `${prefix}_${seed.toString(36)}_${idSeq.toString(36).padStart(7, "0")}`;
  };

  const treasuryAddress = prng.nextHex(20).toLowerCase() as EthereumAddress;
  const attestorAddress = prng.nextHex(20).toLowerCase() as EthereumAddress;
  const registryContractAddress = prng.nextHex(20).toLowerCase() as EthereumAddress;

  const initialKey = generateEd25519KeyPair(
    "standing-sim-k0",
    new Date(simNowMs - MS_PER_DAY).toISOString(),
    new Date(simNowMs + KEY_VALIDITY_MS).toISOString()
  );
  const keyRing = new KeyRing([initialKey]);
  let keyRingKeyCount = 1;
  let rotatedKeyCounter = 0;

  const altKey = generateEd25519KeyPair(
    "standing-rogue-k0",
    new Date(simNowMs - MS_PER_DAY).toISOString(),
    new Date(simNowMs + KEY_VALIDITY_MS).toISOString()
  );
  const altKeyRing = new KeyRing([altKey]);

  const ownerOfAgentId = new Map<string, EthereumAddress>();
  const agentIdOfAddress = new Map<EthereumAddress, string>();
  const addressBalance = new Map<EthereumAddress, number>();

  const buyers: SimBuyerActor[] = [];
  for (let i = 0; i < NUM_BUYERS; i += 1) {
    const address = prng.nextHex(20).toLowerCase() as EthereumAddress;
    const hasAgentId = i < NUM_BUYERS_WITH_AGENT_ID;
    const agentId = hasAgentId ? String(10_001 + i) : null;
    if (agentId !== null) {
      ownerOfAgentId.set(agentId, address);
      agentIdOfAddress.set(address, agentId);
      addressBalance.set(address, 1);
    } else {
      addressBalance.set(address, 0);
    }
    buyers.push({
      idx: i,
      address,
      hasAgentId,
      agentId,
      watchedAgentIds: new Set<string>(),
    });
  }

  const agents: SimAgentActor[] = [];
  for (let i = 0; i < actorCount; i += 1) {
    const pk = prng.nextPrivateKey();
    const account = privateKeyToAccount(pk);
    const address = account.address.toLowerCase() as EthereumAddress;
    const agentId = String(1_001 + i);
    ownerOfAgentId.set(agentId, address);
    agentIdOfAddress.set(address, agentId);
    const multipleAgentIds = i % 17 === 0;
    addressBalance.set(address, multipleAgentIds ? 2 : 1);

    const bucket = i % 10;
    const profile: AgentProfileKind =
      bucket < 4
        ? "clean"
        : bucket < 6
          ? "new"
          : bucket < 8
            ? "breached"
            : "sybil";

    const agentIdAgeDays =
      profile === "clean"
        ? prng.nextInt(100, 220)
        : profile === "new"
          ? prng.nextInt(1, 20)
          : profile === "breached"
            ? prng.nextInt(40, 120)
            : prng.nextInt(5, 60);

    const walletAgeDays =
      profile === "clean"
        ? prng.nextInt(200, 500)
        : profile === "new"
          ? prng.nextInt(2, 25)
          : prng.nextInt(30, 180);

    const authority: AuthorityStats =
      profile === "clean"
        ? {
            approvalDataAvailable: true,
            unlimitedApprovals: 0,
            unknownSpenderApprovals: 0,
            mandatePublished: true,
            mandateSignatureValid: true,
            scopedExecutorDelegation: true,
            revokedExecutorCleanly: prng.chance(0.7),
          }
        : profile === "new"
          ? {
              approvalDataAvailable: prng.chance(0.4),
              unlimitedApprovals: 0,
              unknownSpenderApprovals: 0,
              mandatePublished: false,
              mandateSignatureValid: false,
              scopedExecutorDelegation: false,
              revokedExecutorCleanly: false,
            }
          : profile === "breached"
            ? {
                approvalDataAvailable: true,
                unlimitedApprovals: prng.nextInt(1, 3),
                unknownSpenderApprovals: prng.nextInt(0, 2),
                mandatePublished: false,
                mandateSignatureValid: false,
                scopedExecutorDelegation: false,
                revokedExecutorCleanly: false,
              }
            : {
                approvalDataAvailable: true,
                unlimitedApprovals: prng.nextInt(0, 1),
                unknownSpenderApprovals: prng.nextInt(0, 1),
                mandatePublished: true,
                mandateSignatureValid: true,
                scopedExecutorDelegation: true,
                revokedExecutorCleanly: false,
              };

    const linkedAddresses: EthereumAddress[] =
      profile === "clean"
        ? [prng.nextHex(20).toLowerCase() as EthereumAddress]
        : [];

    const performance: PerformanceStats =
      profile === "clean" && prng.chance(0.5)
        ? {
            verified: true,
            annualizedReturnPct: prng.nextInt(5, 60),
            maxDrawdownPct: prng.nextInt(2, 18),
            profitableMonths: prng.nextInt(2, 8),
          }
        : {
            verified: false,
            annualizedReturnPct: 0,
            maxDrawdownPct: 0,
            profitableMonths: 0,
          };

    const actor: SimAgentActor = {
      idx: i,
      profile,
      hasAgentId: true,
      agentId,
      address,
      account,
      claimed: false,
      claimCount: 0,
      activeApiKeyHash: null,
      lastClaim: null,
      linkedAddresses,
      agentIdMintedAtMs: simNowMs - agentIdAgeDays * MS_PER_DAY,
      walletFirstTxAtMs: simNowMs - walletAgeDays * MS_PER_DAY,
      multipleAgentIds,
      authority,
      completedInteractions:
        profile === "clean"
          ? prng.nextInt(20, 80)
          : profile === "new"
            ? prng.nextInt(0, 2)
            : prng.nextInt(5, 25),
      activeDisputes: profile === "breached" && prng.chance(0.5) ? 1 : 0,
      slashTimestampsMs:
        profile === "breached" && prng.chance(0.4)
          ? [simNowMs - prng.nextInt(1, 30) * MS_PER_DAY]
          : [],
      refundTimestampsMs:
        profile === "breached"
          ? [simNowMs - prng.nextInt(1, 20) * MS_PER_DAY]
          : [],
      failureTimestampsMs: [],
      lastIncidentAtMs:
        profile === "breached" ? simNowMs - prng.nextInt(1, 15) * MS_PER_DAY : null,
      paymentSamples: [],
      performance,
      sanctioned: false,
      lastIndexedAtMs:
        profile === "new" && prng.chance(0.25)
          ? simNowMs - prng.nextInt(8, 12) * MS_PER_DAY
          : simNowMs - prng.nextInt(0, 2) * MS_PER_DAY,
      lastIndexedBlock: currentBlock,
      lastEvaluation: null,
      lastInput: null,
      fleetKeys: [],
    };

    seedActorPaymentHistory(prng, actor, buyers, simNowMs);
    agents.push(actor);
  }

  const nonHolders: SimAgentActor[] = [];
  for (let i = 0; i < NUM_NON_HOLDER_ACTORS; i += 1) {
    const pk = prng.nextPrivateKey();
    const account = privateKeyToAccount(pk);
    const address = account.address.toLowerCase() as EthereumAddress;
    addressBalance.set(address, 0);
    nonHolders.push({
      idx: actorCount + i,
      profile: "new",
      hasAgentId: false,
      agentId: null,
      address,
      account,
      claimed: false,
      claimCount: 0,
      activeApiKeyHash: null,
      lastClaim: null,
      linkedAddresses: [],
      agentIdMintedAtMs: simNowMs,
      walletFirstTxAtMs: simNowMs - 10 * MS_PER_DAY,
      multipleAgentIds: false,
      authority: {
        approvalDataAvailable: false,
        unlimitedApprovals: 0,
        unknownSpenderApprovals: 0,
        mandatePublished: false,
        mandateSignatureValid: false,
        scopedExecutorDelegation: false,
        revokedExecutorCleanly: false,
      },
      completedInteractions: 0,
      activeDisputes: 0,
      slashTimestampsMs: [],
      refundTimestampsMs: [],
      failureTimestampsMs: [],
      lastIncidentAtMs: null,
      paymentSamples: [],
      performance: {
        verified: false,
        annualizedReturnPct: 0,
        maxDrawdownPct: 0,
        profitableMonths: 0,
      },
      sanctioned: false,
      lastIndexedAtMs: simNowMs,
      lastIndexedBlock: currentBlock,
      lastEvaluation: null,
      lastInput: null,
      fleetKeys: [],
    });
  }

  const registry: SimRegistryState = {
    contractAddress: registryContractAddress,
    attestorAddress,
    profiles: new Map<Bytes32, SimRegistryProfile>(),
    principalOf: new Map<Bytes32, EthereumAddress>(),
    reports: new Map<Bytes32, SimRegistryReport>(),
    principalAgentCount: new Map<EthereumAddress, number>(),
    totalAgents: 0,
    totalReports: 0,
    totalChecks: 0,
  };

  const claimedByAddress = new Map<EthereumAddress, string>();
  const claimedByAgentId = new Map<string, EthereumAddress>();
  const issuedReportIds = new Set<string>();
  const recentReports: StoredReportMeta[] = [];
  const rotatedKidReports: StoredReportMeta[] = [];
  const x402Ledger = new Map<TxHash, SimChainTx>();
  const usedPaymentTxHashes = new Set<TxHash>();
  const usedPaymentTxList: TxHash[] = [];
  const verifiedAgentIdPayers = new Set<EthereumAddress>();
  const sanctionedAddresses = new Set<EthereumAddress>();

  let claimsCount = 0;
  let reportsIssuedCount = 0;
  let paidReportsCount = 0;
  let reportsVerifiedCount = 0;
  let x402PaymentsCount = 0;
  let replaysRejectedCount = 0;
  let keyRotationsCount = 0;
  let sybilFlagsCount = 0;
  let invariantsCheckedCount = 0;
  let unverifiedReportsIssued = 0;
  let currentStep = 0;

  const buildSnapshot = (): SimStateSnapshot => ({
    seed,
    step: currentStep,
    simNowIso: new Date(simNowMs).toISOString(),
    currentBlock,
    prngState: prng.getState(),
    metrics: {
      seed,
      steps,
      actors: actorCount,
      claims: claimsCount,
      fleetAgents: registry.totalAgents,
      reportsIssued: reportsIssuedCount,
      reportsVerified: reportsVerifiedCount,
      x402Payments: x402PaymentsCount,
      replaysRejected: replaysRejectedCount,
      keyRotations: keyRotationsCount,
      sybilFlags: sybilFlagsCount,
      invariantsChecked: invariantsCheckedCount,
    },
    activeKeyCount: keyRingKeyCount,
    claimedAgents: claimedByAddress.size,
    registeredFleetAgents: registry.totalAgents,
    uniqueAgentIdPayers: verifiedAgentIdPayers.size,
    sanctionedAgents: sanctionedAddresses.size,
  });

  const check = (
    invariantName: string,
    condition: boolean,
    detail: string
  ): void => {
    invariantsCheckedCount += 1;
    if (!condition) {
      throw new SimFailureError(
        invariantName,
        `${invariantName}: ${detail}`,
        seed,
        currentStep,
        actionLog.toArray(),
        buildSnapshot()
      );
    }
  };

  const verifyScoringInvariants = (
    actor: SimAgentActor,
    input: ScoringEvidenceInput,
    result: ScoringEvaluationResult
  ): void => {
    check(
      "INV1_VERIFIED_AGENT_ID",
      actor.hasAgentId &&
        actor.agentId !== null &&
        ownerOfAgentId.get(actor.agentId) === actor.address,
      `Scored unverified actor ${actor.address}`
    );

    check(
      "INV2_BOUNDS_AND_EXPOSURE_SHAPE",
      Number.isInteger(result.score) &&
        result.score >= SCORE_MIN &&
        result.score <= SCORE_MAX &&
        Number.isInteger(result.confidence) &&
        result.confidence >= CONFIDENCE_MIN &&
        result.confidence <= CONFIDENCE_MAX &&
        result.exposureLimit.perJobUsd >= 0 &&
        result.exposureLimit.perJobUsd % EXPOSURE_STEP_USD === 0 &&
        result.exposureLimit.monthlyUsd ===
          result.exposureLimit.perJobUsd * MONTHLY_EXPOSURE_MULTIPLIER &&
        result.grade === gradeForScore(result.score),
      `score=${result.score} grade=${result.grade} conf=${result.confidence} perJob=${result.exposureLimit.perJobUsd} monthly=${result.exposureLimit.monthlyUsd}`
    );

    if (result.confidence < MIN_EXPOSURE_CONFIDENCE) {
      check(
        "INV3_LOW_CONFIDENCE_ZERO_LIMIT",
        result.exposureLimit.perJobUsd === 0 &&
          result.exposureLimit.monthlyUsd === 0 &&
          result.reasonCodes.includes("LIMIT_ZERO_INSUFFICIENT_CONFIDENCE"),
        `confidence=${result.confidence} perJob=${result.exposureLimit.perJobUsd}`
      );
    }

    const expectedDataAgeDays = daysBetweenIso(input.lastIndexedAt, input.evaluatedAt);
    const expectedHardStop =
      input.conduct.activeDisputes > 0 ||
      input.conduct.confirmedSlashes90d > 0 ||
      result.sybilAnalysis.sybilSuspected ||
      input.sanctionsHit ||
      result.confidence < MIN_EXPOSURE_CONFIDENCE ||
      expectedDataAgeDays > EXPIRED_DATA_DAYS;

    if (expectedHardStop) {
      check(
        "INV4_HARD_STOP_ZERO_LIMIT",
        result.exposureLimit.perJobUsd === 0 &&
          result.exposureLimit.monthlyUsd === 0 &&
          result.hardStops.length > 0,
        `expectedHardStop=true perJob=${result.exposureLimit.perJobUsd} hardStops=${result.hardStops.join(",")}`
      );
    }

    const weightSum =
      SCORE_WEIGHTS.identity +
      SCORE_WEIGHTS.authority +
      SCORE_WEIGHTS.conduct +
      SCORE_WEIGHTS.payment;
    const sub = result.subscores;
    const subInBounds =
      Number.isInteger(sub.identity) &&
      sub.identity >= SUBSCORE_MIN &&
      sub.identity <= SUBSCORE_MAX &&
      Number.isInteger(sub.authority) &&
      sub.authority >= SUBSCORE_MIN &&
      sub.authority <= SUBSCORE_MAX &&
      Number.isInteger(sub.conduct) &&
      sub.conduct >= SUBSCORE_MIN &&
      sub.conduct <= SUBSCORE_MAX &&
      Number.isInteger(sub.payment) &&
      sub.payment >= SUBSCORE_MIN &&
      sub.payment <= SUBSCORE_MAX &&
      Number.isInteger(sub.performance) &&
      sub.performance >= SUBSCORE_MIN &&
      sub.performance <= SUBSCORE_MAX;
    const manualWeighted =
      SCORE_WEIGHTS.identity * sub.identity +
      SCORE_WEIGHTS.authority * sub.authority +
      SCORE_WEIGHTS.conduct * sub.conduct +
      SCORE_WEIGHTS.payment * sub.payment;
    const manualPerfBonus = input.performance.verified
      ? clamp((sub.performance - 50) * 0.4, -20, 20)
      : 0;
    const manualScore = clamp(
      Math.round(300 + 5.5 * manualWeighted + manualPerfBonus),
      SCORE_MIN,
      SCORE_MAX
    );

    check(
      "INV8_SUBSCORES_WEIGHTS_COMPOSITE",
      subInBounds &&
        Math.abs(weightSum - 1) < 1e-9 &&
        result.score === manualScore &&
        computeCompositeScore(sub, input.performance.verified) === result.score,
      `score=${result.score} manualScore=${manualScore} weightSum=${weightSum}`
    );

    if (
      result.sybilAnalysis.sybilSuspected ||
      result.reasonCodes.includes("SYBIL_SUSPECTED")
    ) {
      check(
        "INV9_SYBIL_CAP_AND_ZERO_LIMIT",
        result.subscores.payment <= SYBIL_PAYMENT_SUBSCORE_CAP &&
          result.exposureLimit.perJobUsd === 0 &&
          result.exposureLimit.monthlyUsd === 0 &&
          result.reasonCodes.includes("SYBIL_SUSPECTED"),
        `paymentSubscore=${result.subscores.payment} perJob=${result.exposureLimit.perJobUsd}`
      );
    }

    const expectedCoverage = computeCoverage(
      input.identity,
      input.authority,
      input.conduct,
      result.sybilAnalysis.effectivePaymentStats
    );
    const rawConfNoPenalty = Math.round(
      SCORE_WEIGHTS.identity * expectedCoverage.identity +
        SCORE_WEIGHTS.authority * expectedCoverage.authority +
        SCORE_WEIGHTS.conduct * expectedCoverage.conduct +
        SCORE_WEIGHTS.payment * expectedCoverage.payment
    );
    if (expectedDataAgeDays > STALE_DATA_DAYS) {
      const expectedStaleConf = Math.max(
        CONFIDENCE_MIN,
        rawConfNoPenalty - STALE_DATA_CONFIDENCE_PENALTY
      );
      check(
        "INV10_STALE_DATA_PENALTY",
        result.confidence === expectedStaleConf &&
          result.reasonCodes.includes("DATA_STALE"),
        `dataAgeDays=${expectedDataAgeDays} conf=${result.confidence} expected=${expectedStaleConf}`
      );
    } else {
      check(
        "INV10_FRESH_DATA_CONFIDENCE",
        result.confidence === computeConfidence(expectedCoverage, expectedDataAgeDays),
        `dataAgeDays=${expectedDataAgeDays} conf=${result.confidence}`
      );
    }
    if (expectedDataAgeDays > EXPIRED_DATA_DAYS) {
      check(
        "INV10_EXPIRED_DATA_ZERO_LIMIT",
        result.exposureLimit.perJobUsd === 0 && result.exposureLimit.monthlyUsd === 0,
        `dataAgeDays=${expectedDataAgeDays} perJob=${result.exposureLimit.perJobUsd}`
      );
    }

    let prevPerJob = -1;
    let prevMonthly = -1;
    const isHardStop = result.hardStops.length > 0;
    for (let i = 0; i < MONOTONICITY_PROBE_SCORES.length; i += 1) {
      const probeScore = MONOTONICITY_PROBE_SCORES[i];
      if (probeScore === undefined) {
        continue;
      }
      const lim = computeExposureLimit({
        score: probeScore,
        confidence: result.confidence,
        performanceVerified: input.performance.verified,
        performanceSubscore: result.subscores.performance,
        hardStop: isHardStop,
      });
      check(
        "INV12_EXPOSURE_MONOTONIC",
        lim.perJobUsd >= prevPerJob &&
          lim.monthlyUsd >= prevMonthly &&
          lim.monthlyUsd === lim.perJobUsd * MONTHLY_EXPOSURE_MULTIPLIER &&
          lim.perJobUsd % EXPOSURE_STEP_USD === 0,
        `probeScore=${probeScore} prevPerJob=${prevPerJob} curPerJob=${lim.perJobUsd}`
      );
      prevPerJob = lim.perJobUsd;
      prevMonthly = lim.monthlyUsd;
    }
  };

  const verifyReportCryptoInvariants = (
    report: ReportV1,
    verifyAtMs: number
  ): void => {
    const signable = extractSignableReportPayload(report);
    const manualCanonical = canonicalizeJson(signable);
    const manualHash = sha256Prefixed(manualCanonical);
    const { reportHash: computedHash } = computeReportHash(report);
    const verifyRes = verifyReport(report, keyRing, {
      nowMs: verifyAtMs,
      enforceTtl: true,
    });
    const expiredMs = Date.parse(report.expiresAt) + 1_000;
    const expiredRes = verifyReport(report, keyRing, {
      nowMs: expiredMs,
      enforceTtl: true,
    });

    check(
      "INV5_REPORT_HASH_AND_SIGNATURE",
      manualHash === report.reportHash &&
        computedHash === report.reportHash &&
        verifyRes.valid === true,
      `reportId=${report.reportId} verifyReason=${verifyRes.reason ?? "none"}`
    );
    check(
      "INV10_EXPIRED_REPORT_REJECTED",
      expiredRes.valid === false && expiredRes.reason === "REPORT_EXPIRED",
      `reportId=${report.reportId} expiredReason=${expiredRes.reason ?? "none"}`
    );
  };

  const verifyIntegrationInvariants = (
    report: ReportV1,
    verifyAtMs: number
  ): void => {
    const perJobUsd = report.exposureLimit.perJobUsd;
    const monthlyUsd = report.exposureLimit.monthlyUsd;
    const requestedUsd = prng.nextInt(0, Math.max(25, perJobUsd * 2 + 10));
    const baseDecision = decidePreflight({
      amountUsd: requestedUsd,
      purpose: "data_purchase",
      nowMs: verifyAtMs,
      report,
    });

    check(
      "INV14_PREFLIGHT_NEVER_EXCEEDS_LIMIT",
      baseDecision.approvedUsd <= perJobUsd,
      `approved=${baseDecision.approvedUsd} perJob=${perJobUsd}`
    );
    check(
      "INV14_PREFLIGHT_NEVER_EXCEEDS_REQUEST",
      baseDecision.approvedUsd <= requestedUsd,
      `approved=${baseDecision.approvedUsd} requested=${requestedUsd}`
    );
    if (perJobUsd === 0) {
      check(
        "INV14_PREFLIGHT_ZERO_LIMIT_DENIES",
        baseDecision.decision === "deny" && baseDecision.approvedUsd === 0,
        `perJob=0 decision=${baseDecision.decision} approved=${baseDecision.approvedUsd}`
      );
    } else {
      const withinUsd = prng.nextInt(0, perJobUsd);
      const allowDecision = decidePreflight({
        amountUsd: withinUsd,
        purpose: "data_purchase",
        nowMs: verifyAtMs,
        report,
      });
      check(
        "INV14_PREFLIGHT_ALLOW_WITHIN_LIMIT",
        allowDecision.decision === "allow" && allowDecision.approvedUsd === withinUsd,
        `within=${withinUsd} perJob=${perJobUsd} decision=${allowDecision.decision}`
      );
    }

    const expiredDecision = decidePreflight({
      amountUsd: Math.min(1, perJobUsd),
      purpose: "data_purchase",
      nowMs: Date.parse(report.expiresAt) + 1_000,
      report,
    });
    check(
      "INV14_PREFLIGHT_EXPIRED_DENIES",
      expiredDecision.decision === "deny" && expiredDecision.approvedUsd === 0,
      `expired decision=${expiredDecision.decision} approved=${expiredDecision.approvedUsd}`
    );

    const mandateHash = prng.nextNonZeroBytes32();
    const mandateExpiresSec = Math.floor((verifyAtMs + 86_400_000) / MS_PER_SECOND);
    const deniedActionDecision = decidePreflight({
      amountUsd: Math.min(1, perJobUsd),
      purpose: "unauthorized_action",
      nowMs: verifyAtMs,
      report,
      mandate: {
        mandateHash,
        maxPerJobUsd: Math.max(1, perJobUsd),
        allowedActions: ["data_purchase"],
        expiresAtSec: mandateExpiresSec,
      },
    });
    check(
      "INV14_PREFLIGHT_MANDATE_ACTION_DENIES",
      deniedActionDecision.decision === "deny" &&
        deniedActionDecision.approvedUsd === 0 &&
        deniedActionDecision.mandateStatus === "denied_action",
      `mandate action decision=${deniedActionDecision.decision} status=${deniedActionDecision.mandateStatus}`
    );

    const tighterCap = perJobUsd > 1 ? Math.floor(perJobUsd / 2) : 0;
    const cappedDecision = decidePreflight({
      amountUsd: Math.max(1, perJobUsd),
      purpose: "data_purchase",
      nowMs: verifyAtMs,
      report,
      mandate: {
        mandateHash,
        maxPerJobUsd: tighterCap,
        allowedActions: ["data_purchase"],
        expiresAtSec: mandateExpiresSec,
      },
    });
    check(
      "INV14_PREFLIGHT_MANDATE_CAP_RESPECTED",
      cappedDecision.approvedUsd <= tighterCap,
      `approved=${cappedDecision.approvedUsd} tighterCap=${tighterCap}`
    );

    const signingKey = keyRing.getActiveSigningKey(verifyAtMs);
    const receiptBody = {
      version: STANDING_PREFLIGHT_VERSION,
      receiptId: nextDetId("pf"),
      nonce: prng.nextNonZeroBytes32().slice(2, 34),
      requester: null,
      subject: {
        agentId: report.subject.agentId,
        address: report.subject.address,
      },
      decision: baseDecision.decision,
      amountUsd: requestedUsd,
      approvedUsd: baseDecision.approvedUsd,
      perJobUsd: baseDecision.perJobUsd,
      monthlyUsd: baseDecision.monthlyUsd,
      confidence: baseDecision.confidence,
      coldStart: baseDecision.coldStart,
      mandateStatus: baseDecision.mandateStatus,
      mandateHash: baseDecision.mandateHash,
      purpose: "data_purchase",
      reportId: report.reportId,
      reportHash: report.reportHash,
      reasons: baseDecision.reasons,
      issuedAt: new Date(verifyAtMs).toISOString(),
      expiresAt: new Date(
        verifyAtMs + PREFLIGHT_RECEIPT_TTL_SECONDS * MS_PER_SECOND
      ).toISOString(),
    };
    const receiptEnvelope = signCanonicalPayload(receiptBody, signingKey);
    const receiptValid = verifyCanonicalPayload(
      receiptBody,
      receiptEnvelope.signature,
      signingKey.publicKeyPem
    );
    check(
      "INV14_RECEIPT_VERIFIES",
      receiptValid === true,
      `receiptId=${receiptBody.receiptId}`
    );
    const tamperedReceiptBody = {
      ...receiptBody,
      approvedUsd: receiptBody.approvedUsd + 1,
    };
    const receiptTamperValid = verifyCanonicalPayload(
      tamperedReceiptBody,
      receiptEnvelope.signature,
      signingKey.publicKeyPem
    );
    check(
      "INV14_RECEIPT_TAMPER_REJECTED",
      receiptTamperValid === false,
      `receiptId=${receiptBody.receiptId}`
    );

    const credBody = buildCredentialBody(report);
    const credEnvelope = signCanonicalPayload(credBody, signingKey);
    const signedCred = { ...credBody, signature: credEnvelope.signature };
    check(
      "INV15_CREDENTIAL_HASH_MATCHES",
      credBody.reportHash === report.reportHash &&
        verifyCredentialSignature(signedCred, signingKey.publicKeyPem) === true,
      `reportId=${report.reportId}`
    );
    const tamperedCred = {
      ...signedCred,
      score: signedCred.score === SCORE_MAX ? SCORE_MAX - 1 : signedCred.score + 1,
    };
    check(
      "INV15_CREDENTIAL_TAMPER_REJECTED",
      verifyCredentialSignature(tamperedCred, signingKey.publicKeyPem) === false,
      `reportId=${report.reportId}`
    );
    check(
      "INV15_CREDENTIAL_EXPIRY_BOUNDED",
      Date.parse(credBody.expiresAt) <= Date.parse(report.expiresAt),
      `credExp=${credBody.expiresAt} reportExp=${report.expiresAt}`
    );

    const fleetCountSample = prng.nextInt(2, 6);
    const fleetMembers: PrincipalCreditMember[] = [];
    let expectedSum = 0;
    let expectedMax = 0;
    for (let k = 0; k < fleetCountSample; k += 1) {
      const salt = prng.nextNonZeroBytes32();
      const memberKey = computeAgentKey(
        report.subject.agentId,
        report.subject.address,
        salt
      );
      fleetMembers.push({
        agentKey: memberKey,
        name: `fleet-${k}`,
        reportBinding: k === 0 ? "agent_key" : "principal",
        perJobUsd,
        monthlyUsd,
        score: report.score,
        grade: report.grade,
        confidence: report.confidence,
        reportId: report.reportId,
        reportHash: report.reportHash,
        anchorTxHash: report.onchainAnchor?.txHash ?? null,
      });
      expectedSum += monthlyUsd;
      if (perJobUsd > expectedMax) {
        expectedMax = perJobUsd;
      }
    }
    const activeFleetCount = fleetMembers.length + prng.nextInt(0, 2);
    const creditSummary = aggregatePrincipalCredit({
      principal: report.subject.address,
      agentId: report.subject.agentId,
      activeFleetCount,
      principalPerJobUsd: perJobUsd,
      principalMonthlyUsd: monthlyUsd,
      members: fleetMembers,
      nowIso: new Date(verifyAtMs).toISOString(),
    });
    check(
      "INV15_PRINCIPAL_AGGREGATE_EXACT",
      creditSummary.fleetCount === fleetMembers.length &&
        creditSummary.activeFleetCount >= creditSummary.fleetCount &&
        creditSummary.allocatedMonthlySumUsd === expectedSum &&
        creditSummary.allocatedPerJobMaxUsd === expectedMax &&
        creditSummary.aggregateMonthlyUsd === Math.min(monthlyUsd, expectedSum) &&
        creditSummary.aggregatePerJobUsd === Math.min(perJobUsd, expectedMax) &&
        creditSummary.aggregateMonthlyUsd <= monthlyUsd,
      `fleet=${creditSummary.fleetCount} aggMonthly=${creditSummary.aggregateMonthlyUsd} principalMonthly=${monthlyUsd}`
    );

    const signedReceipt = {
      ...receiptBody,
      signature: receiptEnvelope.signature,
    };
    const basePolicy = {
      version: STANDING_POLICY_VERSION,
      policyId: "sim-policy-1",
      maxTxUsd: Math.max(10, perJobUsd * 2),
      minConfidence: 40,
      allowedPurposes: ["data_purchase"],
      blockedAddresses: [] as EthereumAddress[],
      requireMandateMatch: false,
      maxReceiptAgeSeconds: PREFLIGHT_RECEIPT_TTL_SECONDS,
      allowedChainIds: [BSC_CHAIN_ID],
    };

    if (
      baseDecision.decision !== "deny" &&
      baseDecision.approvedUsd > 0 &&
      report.confidence >= 40
    ) {
      const validPolicyRes = evaluateWalletPolicy({
        policy: basePolicy,
        intent: {
          to: report.subject.address,
          amountUsd: baseDecision.approvedUsd,
          purpose: "data_purchase",
          chainId: BSC_CHAIN_ID,
          asset: BSC_USDT_CONTRACT.toLowerCase() as EthereumAddress,
        },
        receipt: signedReceipt,
        keysSource: keyRing,
        nowMs: verifyAtMs,
      });
      check(
        "INV16_POLICY_APPROVES_VALID_INTENT",
        validPolicyRes.allowed === true &&
          validPolicyRes.decision === "approve" &&
          validPolicyRes.approvedUsd === baseDecision.approvedUsd,
        `reason=${validPolicyRes.reason} approved=${validPolicyRes.approvedUsd}`
      );
    }

    const tamperedPolicyRes = evaluateWalletPolicy({
      policy: basePolicy,
      intent: {
        to: report.subject.address,
        amountUsd: Math.min(1, basePolicy.maxTxUsd),
        purpose: "data_purchase",
        chainId: BSC_CHAIN_ID,
        asset: BSC_USDT_CONTRACT.toLowerCase() as EthereumAddress,
      },
      receipt: {
        ...tamperedReceiptBody,
        signature: receiptEnvelope.signature,
      },
      keysSource: keyRing,
      nowMs: verifyAtMs,
    });
    check(
      "INV16_POLICY_DENIES_INVALID_RECEIPT",
      tamperedPolicyRes.allowed === false &&
        tamperedPolicyRes.approvedUsd === 0 &&
        tamperedPolicyRes.reason === "INVALID_RECEIPT_SIGNATURE",
      `reason=${tamperedPolicyRes.reason}`
    );

    const expiredPolicyRes = evaluateWalletPolicy({
      policy: basePolicy,
      intent: {
        to: report.subject.address,
        amountUsd: Math.min(1, basePolicy.maxTxUsd),
        purpose: "data_purchase",
        chainId: BSC_CHAIN_ID,
        asset: BSC_USDT_CONTRACT.toLowerCase() as EthereumAddress,
      },
      receipt: signedReceipt,
      keysSource: keyRing,
      nowMs: Date.parse(signedReceipt.expiresAt) + 1_000,
    });
    check(
      "INV16_POLICY_DENIES_EXPIRED_RECEIPT",
      expiredPolicyRes.allowed === false &&
        expiredPolicyRes.approvedUsd === 0 &&
        expiredPolicyRes.reason === "RECEIPT_EXPIRED",
      `reason=${expiredPolicyRes.reason}`
    );

    const wrongRecipient: EthereumAddress =
      report.subject.address === "0x0000000000000000000000000000000000000001"
        ? "0x0000000000000000000000000000000000000002"
        : "0x0000000000000000000000000000000000000001";
    const mismatchPolicyRes = evaluateWalletPolicy({
      policy: basePolicy,
      intent: {
        to: wrongRecipient,
        amountUsd: Math.min(1, basePolicy.maxTxUsd),
        purpose: "data_purchase",
        chainId: BSC_CHAIN_ID,
        asset: BSC_USDT_CONTRACT.toLowerCase() as EthereumAddress,
      },
      receipt: signedReceipt,
      keysSource: keyRing,
      nowMs: verifyAtMs,
    });
    check(
      "INV16_POLICY_DENIES_RECIPIENT_MISMATCH",
      mismatchPolicyRes.allowed === false &&
        mismatchPolicyRes.approvedUsd === 0 &&
        mismatchPolicyRes.reason === "RECIPIENT_MISMATCH",
      `reason=${mismatchPolicyRes.reason}`
    );

    const overApprovedAmount = baseDecision.approvedUsd + 1;
    const overApprovedPolicyRes = evaluateWalletPolicy({
      policy: {
        ...basePolicy,
        maxTxUsd: Math.max(basePolicy.maxTxUsd, overApprovedAmount + 10),
      },
      intent: {
        to: report.subject.address,
        amountUsd: overApprovedAmount,
        purpose: "data_purchase",
        chainId: BSC_CHAIN_ID,
        asset: BSC_USDT_CONTRACT.toLowerCase() as EthereumAddress,
      },
      receipt: signedReceipt,
      keysSource: keyRing,
      nowMs: verifyAtMs,
    });
    check(
      "INV16_POLICY_DENIES_AMOUNT_ABOVE_APPROVED",
      overApprovedPolicyRes.allowed === false &&
        overApprovedPolicyRes.approvedUsd === 0,
      `reason=${overApprovedPolicyRes.reason}`
    );

    if (baseDecision.decision !== "deny" && report.confidence < 100) {
      const lowConfPolicyRes = evaluateWalletPolicy({
        policy: {
          ...basePolicy,
          minConfidence: report.confidence + 1,
        },
        intent: {
          to: report.subject.address,
          amountUsd: Math.min(baseDecision.approvedUsd, basePolicy.maxTxUsd),
          purpose: "data_purchase",
          chainId: BSC_CHAIN_ID,
          asset: BSC_USDT_CONTRACT.toLowerCase() as EthereumAddress,
        },
        receipt: signedReceipt,
        keysSource: keyRing,
        nowMs: verifyAtMs,
      });
      check(
        "INV16_POLICY_DENIES_LOW_CONFIDENCE",
        lowConfPolicyRes.allowed === false &&
          lowConfPolicyRes.approvedUsd === 0 &&
          lowConfPolicyRes.reason === "INSUFFICIENT_CONFIDENCE",
        `reason=${lowConfPolicyRes.reason}`
      );
    }
  };

  const verifyX402Tx = (
    txHash: TxHash,
    expectedPayer: EthereumAddress,
    subjectAddress: EthereumAddress,
    nowSec: number
  ): { ok: true; tx: SimChainTx } | { ok: false; reason: string } => {
    const tx = x402Ledger.get(txHash);
    if (tx === undefined) {
      return { ok: false, reason: "TX_NOT_FOUND" };
    }
    if (tx.chainId !== BSC_CHAIN_ID) {
      return { ok: false, reason: "WRONG_CHAIN_ID" };
    }
    if (tx.status !== 1) {
      return { ok: false, reason: "TX_FAILED" };
    }
    if (currentBlock - tx.blockNumber < MIN_PAYMENT_CONFIRMATIONS) {
      return { ok: false, reason: "INSUFFICIENT_CONFIRMATIONS" };
    }
    if (tx.asset !== BSC_USDT_CONTRACT.toLowerCase()) {
      return { ok: false, reason: "WRONG_ASSET" };
    }
    if (tx.to !== treasuryAddress) {
      return { ok: false, reason: "WRONG_RECIPIENT" };
    }
    if (tx.from !== expectedPayer) {
      return { ok: false, reason: "PAYER_MISMATCH" };
    }
    if (BigInt(tx.amount) < BigInt(REPORT_PRICE_USDT_UNITS)) {
      return { ok: false, reason: "UNDERPAID" };
    }
    if (expectedPayer === subjectAddress) {
      return { ok: false, reason: "SELF_PAY_FORBIDDEN" };
    }
    if (nowSec < tx.timestampSec || nowSec - tx.timestampSec > PAYMENT_MAX_AGE_SECONDS) {
      return { ok: false, reason: "STALE_TX" };
    }
    if (usedPaymentTxHashes.has(txHash)) {
      return { ok: false, reason: "REPLAY_TX" };
    }
    return { ok: true, tx };
  };

  const registerFleetInRegistry = (
    caller: EthereumAddress,
    agentId: string,
    salt: Bytes32,
    profile: FleetProfilePayload
  ): { ok: true; entry: SimRegistryProfile } | { ok: false; reason: string } => {
    if (ownerOfAgentId.get(agentId) !== caller) {
      return { ok: false, reason: "NOT_AGENT_ID_OWNER" };
    }
    if (salt === ZERO_BYTES32) {
      return { ok: false, reason: "ZERO_SALT" };
    }
    const profileHash = computeProfileHash(profile);
    if (profileHash === ZERO_BYTES32) {
      return { ok: false, reason: "ZERO_PROFILE_HASH" };
    }
    const agentKey = computeAgentKey(agentId, caller, salt);
    if (registry.principalOf.has(agentKey)) {
      return { ok: false, reason: "AGENT_KEY_TAKEN" };
    }
    const existingCount = registry.principalAgentCount.get(caller) ?? 0;
    if (existingCount >= MAX_FLEET_AGENTS_PER_PRINCIPAL) {
      return { ok: false, reason: "FLEET_LIMIT_REACHED" };
    }
    const nowSec = Math.floor(simNowMs / MS_PER_SECOND);
    const entry: SimRegistryProfile = {
      agentId,
      agentKey,
      principal: caller,
      salt,
      profile,
      profileHash,
      registeredAtSec: nowSec,
      updatedAtSec: nowSec,
    };
    registry.profiles.set(agentKey, entry);
    registry.principalOf.set(agentKey, caller);
    registry.principalAgentCount.set(caller, existingCount + 1);
    registry.totalAgents += 1;
    return { ok: true, entry };
  };

  const anchorReportInRegistry = (
    caller: EthereumAddress,
    agentKey: Bytes32,
    report: ReportV1
  ): { ok: true; anchored: SimRegistryReport } | { ok: false; reason: string } => {
    if (caller !== registry.attestorAddress) {
      return { ok: false, reason: "NOT_ATTESTOR" };
    }
    if (!registry.principalOf.has(agentKey)) {
      return { ok: false, reason: "UNKNOWN_AGENT_KEY" };
    }
    const reportHashBytes32 = reportHashToBytes32(report.reportHash);
    if (reportHashBytes32 === ZERO_BYTES32) {
      return { ok: false, reason: "ZERO_REPORT_HASH" };
    }
    if (report.score < SCORE_MIN || report.score > SCORE_MAX) {
      return { ok: false, reason: "SCORE_OUT_OF_RANGE" };
    }
    const gradeUint8 = gradeToUint8(report.grade);
    if (uint8ToGrade(gradeUint8) !== gradeForScore(report.score)) {
      return { ok: false, reason: "GRADE_MISMATCH" };
    }
    if (report.confidence < 0 || report.confidence > 100) {
      return { ok: false, reason: "CONFIDENCE_OUT_OF_RANGE" };
    }
    const nowSec = Math.floor(simNowMs / MS_PER_SECOND);
    const issuedAtSec = Math.floor(Date.parse(report.issuedAt) / MS_PER_SECOND);
    const expiresAtSec = Math.floor(Date.parse(report.expiresAt) / MS_PER_SECOND);
    if (issuedAtSec > nowSec || expiresAtSec <= nowSec) {
      return { ok: false, reason: "INVALID_TIMESTAMPS" };
    }
    if (expiresAtSec - issuedAtSec > MAX_ANCHOR_TTL_SECONDS) {
      return { ok: false, reason: "TTL_EXCEEDS_7_DAYS" };
    }
    const anchored: SimRegistryReport = {
      reportHashBytes32,
      score: report.score,
      gradeUint8,
      confidence: report.confidence,
      issuedAtSec,
      expiresAtSec,
    };
    registry.reports.set(agentKey, anchored);
    registry.totalReports += 1;
    return { ok: true, anchored };
  };

  const recordCheckInRegistry = (
    caller: EthereumAddress,
    agentKey: Bytes32,
    reportHashBytes32: Bytes32
  ): { ok: true } | { ok: false; reason: string } => {
    const anchored = registry.reports.get(agentKey);
    if (anchored === undefined || anchored.reportHashBytes32 !== reportHashBytes32) {
      return { ok: false, reason: "REPORT_HASH_MISMATCH" };
    }
    const nowSec = Math.floor(simNowMs / MS_PER_SECOND);
    if (anchored.expiresAtSec < nowSec) {
      return { ok: false, reason: "REPORT_EXPIRED" };
    }
    if ((addressBalance.get(caller) ?? 0) === 0) {
      return { ok: false, reason: "NOT_AGENT_ID_HOLDER" };
    }
    if (registry.principalOf.get(agentKey) === caller) {
      return { ok: false, reason: "SELF_CHECK_FORBIDDEN" };
    }
    registry.totalChecks += 1;
    return { ok: true };
  };

  const issuePaidReportForActor = (
    actor: SimAgentActor,
    buyer: SimBuyerActor,
    tx: SimChainTx
  ): ReportV1 => {
    const nowIso = new Date(simNowMs).toISOString();
    const input = buildScoringEvidenceInput(actor, simNowMs);
    const evaluation = evaluateStandingScore(input);
    actor.lastInput = input;
    actor.lastEvaluation = evaluation;
    if (evaluation.sybilAnalysis.sybilSuspected) {
      sybilFlagsCount += 1;
    }
    verifyScoringInvariants(actor, input, evaluation);

    const reportId = nextDetId("rpt");
    check(
      "INV5_REPORT_ID_UNIQUE",
      !issuedReportIds.has(reportId),
      `Duplicate reportId ${reportId}`
    );

    const agentKey =
      actor.fleetKeys.length > 0 ? prng.pick(actor.fleetKeys) : undefined;
    const expiresIso = new Date(simNowMs + REPORT_TTL_SECONDS * MS_PER_SECOND).toISOString();
    const unsignedReport: UnsignedReportV1 = {
      version: STANDING_REPORT_VERSION,
      reportId,
      subject: {
        agentId: actor.agentId as string,
        address: actor.address,
        agentName: `agent-${actor.agentId}.ai`,
        ...(agentKey !== undefined ? { agentKey, principal: actor.address } : {}),
      },
      issuedAt: nowIso,
      expiresAt: expiresIso,
      methodologyVersion: METHODOLOGY_VERSION,
      score: evaluation.score,
      grade: evaluation.grade,
      confidence: evaluation.confidence,
      exposureLimit: evaluation.exposureLimit,
      subscores: evaluation.subscores,
      reasonCodes: evaluation.reasonCodes,
      evidence: [
        {
          type: "agent_id",
          ref: `bsc:${BINANCE_AGENT_ID_CONTRACT}:${actor.agentId}`,
          observedAt: nowIso,
        },
        {
          type: "x402_payment",
          ref: `bsc:${tx.txHash}`,
          observedAt: nowIso,
        },
      ],
      dataFreshness: {
        lastIndexedBlock: actor.lastIndexedBlock,
        lastIndexedAt: input.lastIndexedAt,
      },
      disclaimer: DEFAULT_DISCLAIMER,
    };

    const signingKey = keyRing.getActiveSigningKey(simNowMs);
    const signedReport = signReport(unsignedReport, signingKey);
    verifyReportCryptoInvariants(signedReport, simNowMs);
    verifyIntegrationInvariants(signedReport, simNowMs);

    storage.insertReport(signedReport, agentKey ?? null);
    storage.recordPaymentAndReportPurchase({
      payment: {
        id: nextDetId("pay"),
        txHash: tx.txHash,
        chainId: tx.chainId,
        asset: tx.asset,
        fromAddress: tx.from,
        toAddress: tx.to,
        amount: tx.amount,
        blockNumber: tx.blockNumber,
        timestamp: new Date(tx.timestampSec * MS_PER_SECOND).toISOString(),
        source: "x402",
        agentId: buyer.agentId,
      },
      purchase: {
        id: nextDetId("pur"),
        reportId: signedReport.reportId,
        payerAddress: buyer.address,
        txHash: tx.txHash,
        amount: tx.amount,
        purchasedAt: nowIso,
      },
    });

    usedPaymentTxHashes.add(tx.txHash);
    pushBounded(usedPaymentTxList, tx.txHash, MAX_STORED_REPORTS_RING);
    issuedReportIds.add(signedReport.reportId);
    reportsIssuedCount += 1;
    paidReportsCount += 1;
    x402PaymentsCount += 1;
    if (buyer.hasAgentId && buyer.agentId !== null) {
      verifiedAgentIdPayers.add(buyer.address);
    }

    if (agentKey !== undefined) {
      const nonAttestorAttempt = anchorReportInRegistry(
        buyer.address,
        agentKey,
        signedReport
      );
      check(
        "INV13_ONLY_ATTESTOR_ANCHORS",
        !nonAttestorAttempt.ok && nonAttestorAttempt.reason === "NOT_ATTESTOR",
        `Non-attestor anchor unexpectedly succeeded`
      );

      const anchorRes = anchorReportInRegistry(
        registry.attestorAddress,
        agentKey,
        signedReport
      );
      check(
        "INV13_ATTESTOR_ANCHOR_VALID",
        anchorRes.ok,
        `Attestor anchor failed: ${anchorRes.ok ? "ok" : anchorRes.reason}`
      );
      if (anchorRes.ok) {
        storage.attachReportAnchor(signedReport.reportId, {
          contract: registry.contractAddress,
          txHash: prng.nextNonZeroBytes32(),
          blockNumber: currentBlock,
          agentKey,
        });
      }
    }

    const meta: StoredReportMeta = {
      report: signedReport,
      actorIdx: actor.idx,
      paid: true,
      txHash: tx.txHash,
      agentKey: agentKey ?? null,
    };
    pushBounded(recentReports, meta, MAX_STORED_REPORTS_RING);
    if (rotatedKeyCounter > 0) {
      pushBounded(rotatedKidReports, meta, 64);
    }

    return signedReport;
  };

  const checkPerStepGlobalInvariants = (
    activeActor: SimAgentActor | null,
    checkDbStats: boolean
  ): void => {
    check(
      "INV1_ZERO_UNVERIFIED_REPORTS",
      unverifiedReportsIssued === 0,
      `unverifiedReportsIssued=${unverifiedReportsIssued}`
    );

    check(
      "INV6_PAID_REPORTS_MATCH_UNIQUE_TXS",
      paidReportsCount === usedPaymentTxHashes.size,
      `paidReports=${paidReportsCount} uniqueTxs=${usedPaymentTxHashes.size}`
    );

    check(
      "INV7_ONE_AGENT_ID_PER_ADDRESS_BIJECTION",
      claimedByAddress.size === claimedByAgentId.size,
      `byAddress=${claimedByAddress.size} byAgentId=${claimedByAgentId.size}`
    );

    const probeActor = activeActor ?? prng.pick(agents);
    const probeInput = buildScoringEvidenceInput(probeActor, simNowMs);
    const probeEval = evaluateStandingScore(probeInput);
    probeActor.lastInput = probeInput;
    probeActor.lastEvaluation = probeEval;
    verifyScoringInvariants(probeActor, probeInput, probeEval);

    if (recentReports.length > 0) {
      const sampleMeta = prng.pick(recentReports);
      const issuedMs = Date.parse(sampleMeta.report.issuedAt);
      verifyReportCryptoInvariants(sampleMeta.report, issuedMs);
    }

    let fleetSum = 0;
    for (const count of registry.principalAgentCount.values()) {
      fleetSum += count;
    }
    check(
      "INV13_REGISTRY_TOTALS_CONSISTENT",
      registry.totalAgents === registry.profiles.size &&
        registry.totalAgents === registry.principalOf.size &&
        registry.totalAgents === fleetSum,
      `totalAgents=${registry.totalAgents} profiles=${registry.profiles.size} sum=${fleetSum}`
    );

    if (registry.profiles.size > 0 && activeActor !== null && activeActor.fleetKeys.length > 0) {
      const fk = prng.pick(activeActor.fleetKeys);
      const prof = registry.profiles.get(fk);
      check("INV13_FLEET_PROFILE_EXISTS", prof !== undefined, `Missing fleet profile ${fk}`);
      if (prof !== undefined) {
        const recomputedKey = computeAgentKey(prof.agentId, prof.principal, prof.salt);
        const recomputedProfileHash = computeProfileHash(prof.profile);
        check(
          "INV13_AGENT_KEY_AND_PROFILE_HASH_DETERMINISTIC",
          recomputedKey === prof.agentKey &&
            recomputedProfileHash === prof.profileHash &&
            registry.principalOf.get(fk) === prof.principal &&
            ownerOfAgentId.get(prof.agentId) === prof.principal,
          `agentKey mismatch for ${fk}`
        );
        const anchored = registry.reports.get(fk);
        if (anchored !== undefined) {
          const nowSec = Math.floor(simNowMs / MS_PER_SECOND);
          const isFreshExpected = anchored.issuedAtSec !== 0 && anchored.expiresAtSec >= nowSec;
          check(
            "INV13_ANCHORED_REPORT_VALID",
            anchored.score >= SCORE_MIN &&
              anchored.score <= SCORE_MAX &&
              uint8ToGrade(anchored.gradeUint8) === gradeForScore(anchored.score) &&
              anchored.confidence <= 100 &&
              anchored.expiresAtSec - anchored.issuedAtSec <= MAX_ANCHOR_TTL_SECONDS &&
              typeof isFreshExpected === "boolean",
            `Invalid anchored report for ${fk}`
          );
        }
      }
    }

    if (checkDbStats) {
      const stats = storage.getStatsProof(new Date(simNowMs).toISOString(), 20);
      check(
        "INV11_UNIQUE_AGENT_ID_PAYERS_EXACT",
        stats.uniquePayers === verifiedAgentIdPayers.size,
        `dbUniquePayers=${stats.uniquePayers} expected=${verifiedAgentIdPayers.size}`
      );
      check(
        "INV6_DB_PURCHASE_COUNT_MATCHES",
        stats.totalReportsSold === paidReportsCount,
        `dbSold=${stats.totalReportsSold} expected=${paidReportsCount}`
      );
      check(
        "INV13_DB_FLEET_COUNT_MATCHES",
        stats.totalFleetAgents === registry.totalAgents,
        `dbFleet=${stats.totalFleetAgents} expected=${registry.totalAgents}`
      );
    }
  };

  try {
    for (let step = 1; step <= steps; step += 1) {
      currentStep = step;
      currentBlock += 1;
      simNowMs += 3_000;
      const nowIso = new Date(simNowMs).toISOString();
      const nowSec = Math.floor(simNowMs / MS_PER_SECOND);

      const actionKind = pickWeightedAction(prng);
      let activeActor: SimAgentActor | null = null;
      let checkDbStatsThisStep = step % 100 === 0 || step === steps;

      switch (actionKind) {
        case "claim": {
          const modeRoll = prng.nextInt(1, 100);
          if (modeRoll <= 15) {
            const nonHolder = prng.pick(nonHolders);
            const targetAgent = prng.pick(agents);
            const targetId = targetAgent.agentId as string;
            const nonce = prng.nextHex(24).slice(2);
            const issuedAtSec = nowSec;
            const expiresAtSec = nowSec + CLAIM_NONCE_TTL_SECONDS;
            const typedData = buildLinkAgentTypedData({
              wallet: nonHolder.address,
              agentId: targetId,
              nonce,
              issuedAt: issuedAtSec,
              expiresAt: expiresAtSec,
            });
            const sig = await nonHolder.account.signTypedData(typedData);
            const sigValid = await verifyLinkAgentSignature({
              wallet: nonHolder.address,
              agentId: targetId,
              nonce,
              issuedAt: issuedAtSec,
              expiresAt: expiresAtSec,
              signature: sig,
            });
            check("INV7_EIP712_SIG_CHECK", sigValid, "Self-signed typed data failed");
            const ownsToken =
              (addressBalance.get(nonHolder.address) ?? 0) > 0 &&
              ownerOfAgentId.get(targetId) === nonHolder.address;
            check(
              "INV7_NON_HOLDER_CLAIM_REJECTED",
              !ownsToken,
              `Non-holder ${nonHolder.address} unexpectedly owned ${targetId}`
            );
            actionLog.push({
              step,
              action: "claim:non_holder",
              actor: nonHolder.address,
              outcome: "rejected",
              detail: `targetAgentId=${targetId}`,
            });
          } else if (modeRoll <= 30) {
            const claimedCandidates = agents.filter((a) => a.lastClaim !== null);
            if (claimedCandidates.length > 0) {
              const actor = prng.pick(claimedCandidates);
              activeActor = actor;
              const prev = actor.lastClaim as LastClaimArtifact;
              let replayThrown = false;
              try {
                storage.consumeNonceAndRecordClaim({
                  address: actor.address,
                  agentId: prev.agentId,
                  nonce: prev.nonce,
                  typedDataHash: computeLinkAgentTypedDataHash({
                    wallet: actor.address,
                    agentId: prev.agentId,
                    nonce: prev.nonce,
                    issuedAt: prev.issuedAtSec,
                    expiresAt: prev.expiresAtSec,
                  }),
                  signature: prev.signature,
                  issuedAt: new Date(prev.issuedAtSec * MS_PER_SECOND).toISOString(),
                  expiresAt: new Date(prev.expiresAtSec * MS_PER_SECOND).toISOString(),
                  nowIso,
                  claimId: nextDetId("clm"),
                  agentRecordId: nextDetId("agt"),
                  tokenUri: `standing:agent:${prev.agentId}`,
                  firstSeenBlock: currentBlock,
                });
              } catch (err: unknown) {
                replayThrown = isStandingError(err) && err.code === "REPLAY_DETECTED";
              }
              check(
                "INV7_NONCE_REPLAY_REJECTED",
                replayThrown,
                `Replay nonce accepted for ${actor.address}`
              );
              replaysRejectedCount += 1;
              actionLog.push({
                step,
                action: "claim:replay_nonce",
                actor: actor.address,
                outcome: "rejected",
                detail: `nonce=${prev.nonce.slice(0, 10)}`,
              });
            } else {
              actionLog.push({
                step,
                action: "claim:replay_nonce",
                actor: "none",
                outcome: "skipped",
                detail: "no_prior_claims",
              });
            }
          } else if (modeRoll <= 42) {
            const actor = prng.pick(agents);
            activeActor = actor;
            const agentId = actor.agentId as string;
            const nonce = prng.nextHex(24).slice(2);
            const issuedAtSec = nowSec - CLAIM_NONCE_TTL_SECONDS - 120;
            const expiresAtSec = nowSec - 60;
            storage.createNonce({
              address: actor.address,
              nonce,
              expiresAt: new Date(expiresAtSec * MS_PER_SECOND).toISOString(),
              usedAt: null,
            });
            const typedData = buildLinkAgentTypedData({
              wallet: actor.address,
              agentId,
              nonce,
              issuedAt: issuedAtSec,
              expiresAt: expiresAtSec,
            });
            const sig = await actor.account.signTypedData(typedData);
            let expiredThrown = false;
            try {
              storage.consumeNonceAndRecordClaim({
                address: actor.address,
                agentId,
                nonce,
                typedDataHash: computeLinkAgentTypedDataHash({
                  wallet: actor.address,
                  agentId,
                  nonce,
                  issuedAt: issuedAtSec,
                  expiresAt: expiresAtSec,
                }),
                signature: sig,
                issuedAt: new Date(issuedAtSec * MS_PER_SECOND).toISOString(),
                expiresAt: new Date(expiresAtSec * MS_PER_SECOND).toISOString(),
                nowIso,
                claimId: nextDetId("clm"),
                agentRecordId: nextDetId("agt"),
                tokenUri: `standing:agent:${agentId}`,
                firstSeenBlock: currentBlock,
              });
            } catch (err: unknown) {
              expiredThrown = isStandingError(err) && err.code === "INVALID_INPUT";
            }
            check(
              "INV7_EXPIRED_NONCE_REJECTED",
              expiredThrown,
              `Expired nonce accepted for ${actor.address}`
            );
            actionLog.push({
              step,
              action: "claim:expired_nonce",
              actor: actor.address,
              outcome: "rejected",
              detail: `agentId=${agentId}`,
            });
          } else if (modeRoll <= 52) {
            const actor = prng.pick(agents);
            const wrongSigner = agents[(actor.idx + 1) % agents.length];
            activeActor = actor;
            if (wrongSigner !== undefined) {
              const agentId = actor.agentId as string;
              const nonce = prng.nextHex(24).slice(2);
              const issuedAtSec = nowSec;
              const expiresAtSec = nowSec + CLAIM_NONCE_TTL_SECONDS;
              const typedData = buildLinkAgentTypedData({
                wallet: actor.address,
                agentId,
                nonce,
                issuedAt: issuedAtSec,
                expiresAt: expiresAtSec,
              });
              const badSig = await wrongSigner.account.signTypedData(typedData);
              const ok = await verifyLinkAgentSignature({
                wallet: actor.address,
                agentId,
                nonce,
                issuedAt: issuedAtSec,
                expiresAt: expiresAtSec,
                signature: badSig,
              });
              check(
                "INV7_BAD_EIP712_SIG_REJECTED",
                !ok,
                `Wrong-signer EIP-712 signature verified for ${actor.address}`
              );
              actionLog.push({
                step,
                action: "claim:bad_sig",
                actor: actor.address,
                outcome: "rejected",
                detail: `wrongSigner=${wrongSigner.address}`,
              });
            }
          } else {
            const actor = prng.pick(agents);
            activeActor = actor;
            const agentId = actor.agentId as string;
            const nonce = prng.nextHex(24).slice(2);
            const issuedAtSec = nowSec;
            const expiresAtSec = nowSec + CLAIM_NONCE_TTL_SECONDS;
            storage.createNonce({
              address: actor.address,
              nonce,
              expiresAt: new Date(expiresAtSec * MS_PER_SECOND).toISOString(),
              usedAt: null,
            });
            const typedData = buildLinkAgentTypedData({
              wallet: actor.address,
              agentId,
              nonce,
              issuedAt: issuedAtSec,
              expiresAt: expiresAtSec,
            });
            const sig = await actor.account.signTypedData(typedData);
            const sigValid = await verifyLinkAgentSignature({
              wallet: actor.address,
              agentId,
              nonce,
              issuedAt: issuedAtSec,
              expiresAt: expiresAtSec,
              signature: sig,
            });
            check(
              "INV7_VALID_EIP712_VERIFIED",
              sigValid,
              `Valid EIP-712 claim failed for ${actor.address}`
            );

            const prevKeyHash = actor.activeApiKeyHash;
            const rawApiKey = "stk_" + prng.nextHex(32).slice(2);
            const newKeyHash = hashApiKey(rawApiKey);
            const newKeyPrefix = rawApiKey.slice(0, 12);

            const res = storage.consumeNonceAndRecordClaim({
              address: actor.address,
              agentId,
              nonce,
              typedDataHash: computeLinkAgentTypedDataHash({
                wallet: actor.address,
                agentId,
                nonce,
                issuedAt: issuedAtSec,
                expiresAt: expiresAtSec,
              }),
              signature: sig,
              issuedAt: new Date(issuedAtSec * MS_PER_SECOND).toISOString(),
              expiresAt: new Date(expiresAtSec * MS_PER_SECOND).toISOString(),
              nowIso,
              claimId: nextDetId("clm"),
              agentRecordId: nextDetId("agt"),
              tokenUri: `standing:agent:${agentId}`,
              firstSeenBlock: currentBlock,
              apiKey: {
                id: nextDetId("key"),
                keyHash: newKeyHash,
                keyPrefix: newKeyPrefix,
              },
            });

            if (prevKeyHash !== null) {
              const oldKey = storage.getApiKeyByHash(prevKeyHash);
              check(
                "INV7_RECLAIM_ROTATES_API_KEY",
                oldKey !== null && oldKey.revokedAt !== null,
                `Previous API key not revoked on re-claim for ${actor.address}`
              );
            }
            const storedNewKey = storage.getApiKeyByHash(newKeyHash);
            check(
              "INV7_NEW_API_KEY_ACTIVE",
              storedNewKey !== null &&
                storedNewKey.revokedAt === null &&
                res.apiKeyRecord !== null,
              `New API key missing or inactive for ${actor.address}`
            );

            actor.claimed = true;
            actor.claimCount += 1;
            actor.activeApiKeyHash = newKeyHash;
            actor.lastClaim = {
              nonce,
              issuedAtSec,
              expiresAtSec,
              signature: sig,
              agentId,
            };
            claimedByAddress.set(actor.address, agentId);
            claimedByAgentId.set(agentId, actor.address);
            claimsCount += 1;

            actionLog.push({
              step,
              action: prevKeyHash !== null ? "claim:reclaim_rotate" : "claim:valid",
              actor: actor.address,
              outcome: "ok",
              detail: `agentId=${agentId} count=${actor.claimCount}`,
            });
          }
          break;
        }

        case "register_fleet": {
          const modeRoll = prng.nextInt(1, 100);
          if (modeRoll <= 15) {
            const nonHolder = prng.pick(nonHolders);
            const victim = prng.pick(agents);
            const salt = prng.nextNonZeroBytes32();
            const profile: FleetProfilePayload = {
              name: "rogue-bot",
              description: "unverified fleet attempt",
              capabilities: ["swap"],
              version: "1",
            };
            const regRes = registerFleetInRegistry(
              nonHolder.address,
              victim.agentId as string,
              salt,
              profile
            );
            check(
              "INV13_NON_HOLDER_FLEET_REJECTED",
              !regRes.ok && regRes.reason === "NOT_AGENT_ID_OWNER",
              `Non-holder fleet registration accepted`
            );
            actionLog.push({
              step,
              action: "register_fleet:non_holder",
              actor: nonHolder.address,
              outcome: "rejected",
              detail: `victimId=${victim.agentId}`,
            });
          } else {
            const actor = prng.pick(agents);
            activeActor = actor;
            if (actor.fleetKeys.length >= MAX_FLEET_PER_ACTOR) {
              const existingKey = prng.pick(actor.fleetKeys);
              const existingProf = registry.profiles.get(existingKey);
              if (existingProf !== undefined) {
                const dupAttempt = registerFleetInRegistry(
                  actor.address,
                  existingProf.agentId,
                  existingProf.salt,
                  existingProf.profile
                );
                check(
                  "INV13_DUPLICATE_AGENT_KEY_REJECTED",
                  !dupAttempt.ok && dupAttempt.reason === "AGENT_KEY_TAKEN",
                  `Duplicate agentKey accepted for ${existingKey}`
                );
                const updatedProfile: FleetProfilePayload = {
                  name: `fleet-${actor.agentId}-${actor.fleetKeys.length}-u${step}`,
                  description: `updated executor profile step ${step}`,
                  capabilities: ["trade", "quote"],
                  executorAddress: actor.address,
                  version: "1",
                };
                const newHash = computeProfileHash(updatedProfile);
                existingProf.profile = updatedProfile;
                existingProf.profileHash = newHash;
                existingProf.updatedAtSec = nowSec;
                storage.upsertFleetAgent({
                  agentKey: existingProf.agentKey,
                  agentId: existingProf.agentId,
                  principal: existingProf.principal,
                  salt: existingProf.salt,
                  name: updatedProfile.name,
                  description: updatedProfile.description,
                  profileJson: canonicalizeJson(updatedProfile),
                  profileHash: newHash,
                  registerTxHash: null,
                  registeredAt: new Date(existingProf.registeredAtSec * MS_PER_SECOND).toISOString(),
                  updatedAt: nowIso,
                  status: "active",
                });
                actionLog.push({
                  step,
                  action: "register_fleet:update",
                  actor: actor.address,
                  outcome: "ok",
                  detail: `agentKey=${existingKey.slice(0, 12)}`,
                });
              }
            } else {
              const salt = prng.nextNonZeroBytes32();
              const profile: FleetProfilePayload = {
                name: `fleet-${actor.agentId}-${actor.fleetKeys.length + 1}`,
                description: `executor ${actor.fleetKeys.length + 1} for ${actor.agentId}`,
                capabilities: ["x402", "routing"],
                executorAddress: actor.address,
                version: "1",
              };
              const regRes = registerFleetInRegistry(
                actor.address,
                actor.agentId as string,
                salt,
                profile
              );
              check(
                "INV13_FLEET_REGISTER_SUCCEEDS",
                regRes.ok,
                `Fleet register failed: ${regRes.ok ? "ok" : regRes.reason}`
              );
              if (regRes.ok) {
                const { entry } = regRes;
                const recomputed = computeAgentKey(
                  actor.agentId as string,
                  actor.address,
                  salt
                );
                check(
                  "INV13_AGENT_KEY_EXACT",
                  recomputed === entry.agentKey &&
                    entry.profileHash === computeProfileHash(profile),
                  `Recomputed agentKey mismatch`
                );
                const regTxHash = prng.nextNonZeroBytes32();
                storage.upsertFleetAgent({
                  agentKey: entry.agentKey,
                  agentId: entry.agentId,
                  principal: entry.principal,
                  salt: entry.salt,
                  name: profile.name,
                  description: profile.description,
                  profileJson: canonicalizeJson(profile),
                  profileHash: entry.profileHash,
                  registerTxHash: regTxHash,
                  registeredAt: nowIso,
                  updatedAt: nowIso,
                  status: "active",
                });
                actor.fleetKeys.push(entry.agentKey);
                actionLog.push({
                  step,
                  action: "register_fleet:valid",
                  actor: actor.address,
                  outcome: "ok",
                  detail: `agentKey=${entry.agentKey.slice(0, 12)}`,
                });
              }
            }
          }
          break;
        }

        case "link_address": {
          const actor = prng.pick(agents);
          activeActor = actor;
          if (
            actor.linkedAddresses.length < MAX_LINKED_PER_ACTOR &&
            actor.linkedAddresses.length < MAX_LINKED_ADDRESSES
          ) {
            const linked = prng.nextHex(20).toLowerCase() as EthereumAddress;
            actor.linkedAddresses.push(linked);
            storage.upsertAgentAddress({
              address: linked,
              agentId: actor.agentId as string,
              verifiedAt: nowIso,
              isPrimary: false,
            });
            actionLog.push({
              step,
              action: "link_address",
              actor: actor.address,
              outcome: "ok",
              detail: `linked=${linked.slice(0, 12)} total=${actor.linkedAddresses.length}`,
            });
          } else {
            actionLog.push({
              step,
              action: "link_address",
              actor: actor.address,
              outcome: "capped",
              detail: `total=${actor.linkedAddresses.length}`,
            });
          }
          break;
        }

        case "pay_x402": {
          checkDbStatsThisStep = true;
          const subMode = prng.nextInt(1, 100);
          const actor = prng.pick(agents);
          const buyer = prng.pick(buyers);
          activeActor = actor;
          const prevUniquePayers = verifiedAgentIdPayers.size;
          const prevPaidCount = paidReportsCount;

          if (subMode <= 18 && usedPaymentTxList.length > 0) {
            const replayTxHash = prng.pick(usedPaymentTxList);
            const ver = verifyX402Tx(replayTxHash, buyer.address, actor.address, nowSec);
            check(
              "INV6_REPLAY_TX_REJECTED_VERIFIER",
              !ver.ok,
              `Replay tx ${replayTxHash} passed verifier`
            );
            let dbRejected = false;
            try {
              storage.recordPaymentAndReportPurchase({
                payment: {
                  id: nextDetId("pay"),
                  txHash: replayTxHash,
                  chainId: BSC_CHAIN_ID,
                  asset: BSC_USDT_CONTRACT.toLowerCase() as EthereumAddress,
                  fromAddress: buyer.address,
                  toAddress: treasuryAddress,
                  amount: REPORT_PRICE_USDT_UNITS,
                  blockNumber: currentBlock - 4,
                  timestamp: nowIso,
                  source: "x402",
                  agentId: buyer.agentId,
                },
                purchase: {
                  id: nextDetId("pur"),
                  reportId: nextDetId("rpt"),
                  payerAddress: buyer.address,
                  txHash: replayTxHash,
                  amount: REPORT_PRICE_USDT_UNITS,
                  purchasedAt: nowIso,
                },
              });
            } catch (err: unknown) {
              dbRejected = isStandingError(err) && err.code === "REPLAY_DETECTED";
            }
            check(
              "INV6_REPLAY_TX_REJECTED_DB",
              dbRejected &&
                paidReportsCount === prevPaidCount &&
                verifiedAgentIdPayers.size === prevUniquePayers,
              `Replay tx ${replayTxHash} was not rejected by SQLite`
            );
            replaysRejectedCount += 1;
            actionLog.push({
              step,
              action: "pay_x402:replay",
              actor: buyer.address,
              outcome: "rejected",
              detail: `tx=${replayTxHash.slice(0, 12)}`,
            });
          } else if (subMode <= 48) {
            const fault = prng.nextInt(1, 6);
            const badTxHash = prng.nextNonZeroBytes32();
            const badTx: SimChainTx = {
              txHash: badTxHash,
              chainId: fault === 1 ? 1 : BSC_CHAIN_ID,
              status: fault === 2 ? 0 : 1,
              blockNumber: fault === 3 ? currentBlock - 1 : currentBlock - 5,
              timestampSec: fault === 4 ? nowSec - PAYMENT_MAX_AGE_SECONDS - 120 : nowSec - 30,
              asset: BSC_USDT_CONTRACT.toLowerCase() as EthereumAddress,
              from: fault === 6 ? actor.address : buyer.address,
              to: fault === 5 ? prng.nextHex(20).toLowerCase() as EthereumAddress : treasuryAddress,
              amount: fault === 1 || fault === 2 ? REPORT_PRICE_USDT_UNITS : fault === 5 ? REPORT_PRICE_USDT_UNITS : fault === 6 ? REPORT_PRICE_USDT_UNITS : "100000",
            };
            x402Ledger.set(badTxHash, badTx);
            const payerCheck = fault === 6 ? actor.address : buyer.address;
            const ver = verifyX402Tx(badTxHash, payerCheck, actor.address, nowSec);
            check(
              "INV6_INVALID_X402_REJECTED",
              !ver.ok &&
                paidReportsCount === prevPaidCount &&
                verifiedAgentIdPayers.size === prevUniquePayers,
              `Invalid x402 tx fault=${fault} unexpectedly passed`
            );
            actionLog.push({
              step,
              action: `pay_x402:invalid_${fault}`,
              actor: payerCheck,
              outcome: "rejected",
              detail: ver.ok ? "unexpected_ok" : ver.reason,
            });
          } else if (subMode <= 78) {
            const txHash = prng.nextNonZeroBytes32();
            const tx: SimChainTx = {
              txHash,
              chainId: BSC_CHAIN_ID,
              status: 1,
              blockNumber: currentBlock - prng.nextInt(3, 12),
              timestampSec: nowSec - prng.nextInt(5, 180),
              asset: BSC_USDT_CONTRACT.toLowerCase() as EthereumAddress,
              from: buyer.address,
              to: treasuryAddress,
              amount: REPORT_PRICE_USDT_UNITS,
            };
            x402Ledger.set(txHash, tx);
            const ver = verifyX402Tx(txHash, buyer.address, actor.address, nowSec);
            check(
              "INV6_VALID_X402_ACCEPTED",
              ver.ok,
              `Valid x402 rejected: ${ver.ok ? "ok" : ver.reason}`
            );
            if (ver.ok) {
              const hadBuyerBefore = verifiedAgentIdPayers.has(buyer.address);
              const report = issuePaidReportForActor(actor, buyer, tx);
              if (buyer.hasAgentId) {
                check(
                  "INV11_AGENT_ID_PAYER_TRACKED",
                  verifiedAgentIdPayers.has(buyer.address) &&
                    verifiedAgentIdPayers.size ===
                      (hadBuyerBefore ? prevUniquePayers : prevUniquePayers + 1),
                  `Agent ID payer tracking mismatch`
                );
              } else {
                check(
                  "INV11_NON_AGENT_ID_PAYER_NOT_COUNTED",
                  !verifiedAgentIdPayers.has(buyer.address) &&
                    verifiedAgentIdPayers.size === prevUniquePayers,
                  `Non-Agent-ID payer incremented counter`
                );
              }
              actionLog.push({
                step,
                action: "pay_x402:valid",
                actor: buyer.address,
                outcome: "ok",
                detail: `report=${report.reportId} hasAgentId=${buyer.hasAgentId}`,
              });
            }
          } else {
            if (actor.profile === "sybil") {
              const sybilMode = prng.nextInt(1, 3);
              if (sybilMode === 1) {
                const selfTo =
                  actor.linkedAddresses.length > 0 && prng.chance(0.5)
                    ? prng.pick(actor.linkedAddresses)
                    : actor.address;
                pushBounded(
                  actor.paymentSamples,
                  {
                    fromAddress: actor.address,
                    toAddress: selfTo,
                    amountUsd: prng.nextInt(50, 500),
                    timestampSec: nowSec,
                    failed: false,
                  },
                  MAX_PAYMENT_SAMPLES_PER_ACTOR
                );
              } else if (sybilMode === 2) {
                const b0 = buyers[0];
                if (b0 !== undefined) {
                  pushBounded(
                    actor.paymentSamples,
                    {
                      fromAddress: b0.address,
                      toAddress: actor.address,
                      amountUsd: 150,
                      timestampSec: nowSec,
                      failed: false,
                    },
                    MAX_PAYMENT_SAMPLES_PER_ACTOR
                  );
                }
              } else {
                for (let k = 0; k < 3; k += 1) {
                  const b = prng.pick(buyers);
                  pushBounded(
                    actor.paymentSamples,
                    {
                      fromAddress: b.address,
                      toAddress: actor.address,
                      amountUsd: 0.001,
                      timestampSec: nowSec + k * 5,
                      failed: false,
                    },
                    MAX_PAYMENT_SAMPLES_PER_ACTOR
                  );
                }
              }
            } else {
              pushBounded(
                actor.paymentSamples,
                {
                  fromAddress: buyer.address,
                  toAddress: actor.address,
                  amountUsd: prng.nextInt(10, 200),
                  timestampSec: nowSec,
                  failed: false,
                },
                MAX_PAYMENT_SAMPLES_PER_ACTOR
              );
              actor.completedInteractions += 1;
            }
            actionLog.push({
              step,
              action: "pay_x402:activity",
              actor: actor.address,
              outcome: "ok",
              detail: `profile=${actor.profile} samples=${actor.paymentSamples.length}`,
            });
          }
          break;
        }

        case "create_dispute": {
          const actor = prng.pick(agents);
          activeActor = actor;
          actor.activeDisputes += 1;
          actor.lastIncidentAtMs = simNowMs;
          storage.insertConductEvent({
            id: nextDetId("cev"),
            agentId: actor.agentId as string,
            type: "dispute_opened",
            severity: "high",
            source: "sim_escrow",
            sourceRef: `dispute:${step}`,
            occurredAt: nowIso,
            metadataJson: canonicalizeJson({ step, activeDisputes: actor.activeDisputes }),
          });
          actionLog.push({
            step,
            action: "create_dispute",
            actor: actor.address,
            outcome: "ok",
            detail: `activeDisputes=${actor.activeDisputes}`,
          });
          break;
        }

        case "resolve_dispute": {
          const disputed = agents.filter((a) => a.activeDisputes > 0);
          if (disputed.length > 0) {
            const actor = prng.pick(disputed);
            activeActor = actor;
            actor.activeDisputes -= 1;
            storage.insertConductEvent({
              id: nextDetId("cev"),
              agentId: actor.agentId as string,
              type: "dispute_resolved",
              severity: "low",
              source: "sim_escrow",
              sourceRef: `resolve:${step}`,
              occurredAt: nowIso,
              metadataJson: canonicalizeJson({ step, remaining: actor.activeDisputes }),
            });
            actionLog.push({
              step,
              action: "resolve_dispute",
              actor: actor.address,
              outcome: "ok",
              detail: `remaining=${actor.activeDisputes}`,
            });
          } else {
            actionLog.push({
              step,
              action: "resolve_dispute",
              actor: "none",
              outcome: "noop",
              detail: "no_active_disputes",
            });
          }
          break;
        }

        case "slash": {
          const actor = prng.pick(agents);
          activeActor = actor;
          pushBounded(actor.slashTimestampsMs, simNowMs, 32);
          actor.lastIncidentAtMs = simNowMs;
          storage.insertConductEvent({
            id: nextDetId("cev"),
            agentId: actor.agentId as string,
            type: "slash",
            severity: "critical",
            source: "sim_escrow",
            sourceRef: `slash:${step}`,
            occurredAt: nowIso,
            metadataJson: canonicalizeJson({ step }),
          });
          actionLog.push({
            step,
            action: "slash",
            actor: actor.address,
            outcome: "ok",
            detail: `slashes90d=${countWithinWindow(actor.slashTimestampsMs, simNowMs, NINETY_DAYS_MS)}`,
          });
          break;
        }

        case "refund": {
          const actor = prng.pick(agents);
          activeActor = actor;
          pushBounded(actor.refundTimestampsMs, simNowMs, 32);
          actor.lastIncidentAtMs = simNowMs;
          storage.insertConductEvent({
            id: nextDetId("cev"),
            agentId: actor.agentId as string,
            type: "refund",
            severity: "medium",
            source: "sim_x402",
            sourceRef: `refund:${step}`,
            occurredAt: nowIso,
            metadataJson: canonicalizeJson({ step }),
          });
          actionLog.push({
            step,
            action: "refund",
            actor: actor.address,
            outcome: "ok",
            detail: `refunds90d=${countWithinWindow(actor.refundTimestampsMs, simNowMs, NINETY_DAYS_MS)}`,
          });
          break;
        }

        case "fail_payment": {
          const actor = prng.pick(agents);
          const buyer = prng.pick(buyers);
          activeActor = actor;
          pushBounded(actor.failureTimestampsMs, simNowMs, 64);
          actor.lastIncidentAtMs = simNowMs;
          pushBounded(
            actor.paymentSamples,
            {
              fromAddress: buyer.address,
              toAddress: actor.address,
              amountUsd: prng.nextInt(5, 50),
              timestampSec: nowSec,
              failed: true,
            },
            MAX_PAYMENT_SAMPLES_PER_ACTOR
          );
          storage.insertConductEvent({
            id: nextDetId("cev"),
            agentId: actor.agentId as string,
            type: "failure",
            severity: "low",
            source: "sim_x402",
            sourceRef: `fail:${step}`,
            occurredAt: nowIso,
            metadataJson: canonicalizeJson({ step }),
          });
          actionLog.push({
            step,
            action: "fail_payment",
            actor: actor.address,
            outcome: "ok",
            detail: `failures90d=${countWithinWindow(actor.failureTimestampsMs, simNowMs, NINETY_DAYS_MS)}`,
          });
          break;
        }

        case "update_wallet_stats": {
          const actor = prng.pick(agents);
          activeActor = actor;
          actor.lastIndexedAtMs = simNowMs;
          actor.lastIndexedBlock = currentBlock;
          if (actor.profile === "clean") {
            actor.authority.approvalDataAvailable = true;
            actor.authority.unlimitedApprovals = 0;
            actor.authority.mandatePublished = true;
            actor.authority.mandateSignatureValid = true;
            actor.authority.scopedExecutorDelegation = true;
            actor.completedInteractions += prng.nextInt(1, 3);
          } else if (actor.profile === "breached") {
            actor.authority.approvalDataAvailable = true;
            actor.authority.unlimitedApprovals = prng.nextInt(0, 3);
            actor.authority.unknownSpenderApprovals = prng.nextInt(0, 3);
          } else {
            actor.authority.approvalDataAvailable = prng.chance(0.7);
            if (prng.chance(0.3)) {
              actor.authority.mandatePublished = true;
              actor.authority.mandateSignatureValid = true;
            }
          }

          if (prng.chance(0.25)) {
            actor.performance = {
              verified: prng.chance(0.6),
              annualizedReturnPct: prng.nextInt(-30, 80),
              maxDrawdownPct: prng.nextInt(1, 45),
              profitableMonths: prng.nextInt(0, 12),
            };
            storage.upsertPerformanceSnapshot({
              id: nextDetId("prf"),
              agentId: actor.agentId as string,
              source: "sim_exchange",
              windowStart: new Date(simNowMs - 30 * MS_PER_DAY).toISOString(),
              windowEnd: nowIso,
              pnlUsd: actor.performance.annualizedReturnPct * 10,
              volumeUsd: 5000,
              maxDrawdownBps: Math.round(actor.performance.maxDrawdownPct * 100),
              trades: prng.nextInt(10, 200),
              verified: actor.performance.verified,
              updatedAt: nowIso,
            });
          }

          storage.upsertWalletStats({
            address: actor.address,
            txCount: actor.completedInteractions + actor.paymentSamples.length,
            firstTxAt: new Date(actor.walletFirstTxAtMs).toISOString(),
            lastTxAt: nowIso,
            uniqueCounterparties: computeRawPaymentStats(actor.paymentSamples).uniqueCounterparties,
            inboundUsd: computeRawPaymentStats(actor.paymentSamples).volumeUsd,
            outboundUsd: prng.nextInt(0, 500),
            approvalCount:
              actor.authority.unlimitedApprovals + actor.authority.unknownSpenderApprovals,
            unlimitedApprovals: actor.authority.unlimitedApprovals,
            unknownSpenderApprovals: actor.authority.unknownSpenderApprovals,
            updatedAt: nowIso,
          });
          storage.upsertIndexerCheckpoint({
            name: "sim_bsc_indexer",
            lastBlock: currentBlock,
            lastAt: nowIso,
          });

          actionLog.push({
            step,
            action: "update_wallet_stats",
            actor: actor.address,
            outcome: "ok",
            detail: `block=${currentBlock}`,
          });
          break;
        }

        case "request_free_score": {
          if (prng.chance(0.2)) {
            const nonHolder = prng.pick(nonHolders);
            const badInput = buildScoringEvidenceInput(nonHolder, simNowMs);
            let rejected = false;
            try {
              evaluateStandingScore(badInput);
              unverifiedReportsIssued += 1;
            } catch (err: unknown) {
              rejected =
                isStandingError(err) &&
                err.code === "NO_VERIFIED_AGENT_ID" &&
                err.statusCode === 400;
            }
            check(
              "INV1_UNVERIFIED_FREE_SCORE_REJECTED",
              rejected,
              `Unverified actor ${nonHolder.address} received free score`
            );
            actionLog.push({
              step,
              action: "request_free_score:unverified",
              actor: nonHolder.address,
              outcome: "rejected",
              detail: "NO_VERIFIED_AGENT_ID",
            });
          } else {
            const actor = prng.pick(agents);
            activeActor = actor;
            const input = buildScoringEvidenceInput(actor, simNowMs);
            const evalRes = evaluateStandingScore(input);
            actor.lastInput = input;
            actor.lastEvaluation = evalRes;
            if (evalRes.sybilAnalysis.sybilSuspected) {
              sybilFlagsCount += 1;
            }
            verifyScoringInvariants(actor, input, evalRes);
            actionLog.push({
              step,
              action: "request_free_score:valid",
              actor: actor.address,
              outcome: "ok",
              detail: `score=${evalRes.score} grade=${evalRes.grade} limit=${evalRes.exposureLimit.perJobUsd}`,
            });
          }
          break;
        }

        case "request_paid_report": {
          checkDbStatsThisStep = true;
          if (prng.chance(0.15)) {
            const nonHolder = prng.pick(nonHolders);
            const badInput = buildScoringEvidenceInput(nonHolder, simNowMs);
            let rejected = false;
            try {
              evaluateStandingScore(badInput);
              unverifiedReportsIssued += 1;
            } catch (err: unknown) {
              rejected = isStandingError(err) && err.code === "NO_VERIFIED_AGENT_ID";
            }
            check(
              "INV1_UNVERIFIED_PAID_REPORT_REJECTED",
              rejected,
              `Unverified actor ${nonHolder.address} issued paid report`
            );
            actionLog.push({
              step,
              action: "request_paid_report:unverified",
              actor: nonHolder.address,
              outcome: "rejected",
              detail: "NO_VERIFIED_AGENT_ID",
            });
          } else {
            const actor = prng.pick(agents);
            const buyer = prng.pick(buyers);
            activeActor = actor;
            const txHash = prng.nextNonZeroBytes32();
            const tx: SimChainTx = {
              txHash,
              chainId: BSC_CHAIN_ID,
              status: 1,
              blockNumber: currentBlock - prng.nextInt(3, 10),
              timestampSec: nowSec - prng.nextInt(3, 120),
              asset: BSC_USDT_CONTRACT.toLowerCase() as EthereumAddress,
              from: buyer.address,
              to: treasuryAddress,
              amount: REPORT_PRICE_USDT_UNITS,
            };
            x402Ledger.set(txHash, tx);
            const ver = verifyX402Tx(txHash, buyer.address, actor.address, nowSec);
            check("INV6_PAID_REPORT_TX_VALID", ver.ok, "Fresh valid x402 tx failed");
            if (ver.ok) {
              const report = issuePaidReportForActor(actor, buyer, tx);
              actionLog.push({
                step,
                action: "request_paid_report:valid",
                actor: actor.address,
                outcome: "ok",
                detail: `reportId=${report.reportId} score=${report.score} kid=${report.signature.kid}`,
              });
            }
          }
          break;
        }

        case "verify_report": {
          if (recentReports.length === 0) {
            actionLog.push({
              step,
              action: "verify_report",
              actor: "none",
              outcome: "skipped",
              detail: "no_reports_yet",
            });
            break;
          }
          const meta = prng.pick(recentReports);
          const verifyMode = prng.nextInt(1, 100);
          if (verifyMode <= 30) {
            const res = verifyReport(meta.report, keyRing, {
              nowMs: simNowMs,
              enforceTtl: true,
            });
            const isExpired = simNowMs > Date.parse(meta.report.expiresAt);
            if (isExpired) {
              check(
                "INV10_VERIFY_EXPIRED_REJECTED",
                !res.valid && res.reason === "REPORT_EXPIRED",
                `Expired report ${meta.report.reportId} verified at ${nowIso}`
              );
            } else {
              check(
                "INV5_VERIFY_LIVE_VALID",
                res.valid,
                `Live report ${meta.report.reportId} failed verify: ${res.reason ?? "unknown"}`
              );
            }
            reportsVerifiedCount += 1;
            actionLog.push({
              step,
              action: isExpired ? "verify_report:expired_live" : "verify_report:valid",
              actor: meta.report.subject.address,
              outcome: isExpired ? "rejected" : "ok",
              detail: `reportId=${meta.report.reportId}`,
            });
          } else if (verifyMode <= 52) {
            const tamperedScore =
              meta.report.score === SCORE_MAX ? SCORE_MAX - 1 : meta.report.score + 1;
            const tampered: ReportV1 = {
              ...meta.report,
              score: tamperedScore,
            };
            const res = verifyReport(tampered, keyRing, {
              nowMs: Date.parse(meta.report.issuedAt),
              enforceTtl: true,
            });
            check(
              "INV5_TAMPERED_SCORE_REJECTED",
              !res.valid && res.reason === "REPORT_HASH_MISMATCH",
              `Tampered report ${meta.report.reportId} accepted: ${res.reason ?? "none"}`
            );
            reportsVerifiedCount += 1;
            actionLog.push({
              step,
              action: "verify_report:tampered_score",
              actor: meta.report.subject.address,
              outcome: "rejected",
              detail: `reason=${res.reason ?? "none"}`,
            });
          } else if (verifyMode <= 70) {
            const sigBytes = Buffer.from(meta.report.signature.value, "base64");
            if (sigBytes.length > 0 && sigBytes[0] !== undefined) {
              sigBytes[0] = sigBytes[0] ^ 0xff;
            }
            const badSigReport: ReportV1 = {
              ...meta.report,
              signature: {
                ...meta.report.signature,
                value: sigBytes.toString("base64"),
              },
            };
            const res = verifyReport(badSigReport, keyRing, {
              nowMs: Date.parse(meta.report.issuedAt),
              enforceTtl: true,
            });
            check(
              "INV5_TAMPERED_SIG_REJECTED",
              !res.valid && res.reason === "INVALID_SIGNATURE",
              `Tampered signature accepted for ${meta.report.reportId}`
            );
            reportsVerifiedCount += 1;
            actionLog.push({
              step,
              action: "verify_report:tampered_sig",
              actor: meta.report.subject.address,
              outcome: "rejected",
              detail: `reason=${res.reason ?? "none"}`,
            });
          } else if (verifyMode <= 85) {
            const afterExpiryMs = Date.parse(meta.report.expiresAt) + prng.nextInt(1, 86_400) * MS_PER_SECOND;
            const res = verifyReport(meta.report, keyRing, {
              nowMs: afterExpiryMs,
              enforceTtl: true,
            });
            check(
              "INV10_FORCE_EXPIRED_REJECTED",
              !res.valid && res.reason === "REPORT_EXPIRED",
              `Report past 24h TTL accepted: ${res.reason ?? "none"}`
            );
            reportsVerifiedCount += 1;
            actionLog.push({
              step,
              action: "verify_report:expired",
              actor: meta.report.subject.address,
              outcome: "rejected",
              detail: `reportId=${meta.report.reportId}`,
            });
          } else if (verifyMode <= 95 && rotatedKidReports.length > 0) {
            const oldMeta = prng.pick(rotatedKidReports);
            const withinTtlMs = Date.parse(oldMeta.report.issuedAt) + 60_000;
            const res = verifyReport(
              oldMeta.report,
              keyRing.toWellKnownDocument(nowIso),
              {
                nowMs: withinTtlMs,
                enforceTtl: true,
              }
            );
            check(
              "INV5_ROTATED_KEY_VERIFY_VALID",
              res.valid,
              `Rotated key report ${oldMeta.report.reportId} failed: ${res.reason ?? "none"}`
            );
            reportsVerifiedCount += 1;
            actionLog.push({
              step,
              action: "verify_report:rotated_key",
              actor: oldMeta.report.subject.address,
              outcome: "ok",
              detail: `kid=${oldMeta.report.signature.kid}`,
            });
          } else {
            const unknownRes = verifyReport(
              meta.report,
              altKeyRing.toWellKnownDocument(nowIso),
              {
                nowMs: Date.parse(meta.report.issuedAt),
                enforceTtl: true,
              }
            );
            check(
              "INV5_UNKNOWN_KEY_REJECTED",
              !unknownRes.valid && unknownRes.reason === "UNKNOWN_SIGNING_KEY",
              `Unknown signing key report accepted`
            );
            reportsVerifiedCount += 1;
            actionLog.push({
              step,
              action: "verify_report:unknown_key",
              actor: meta.report.subject.address,
              outcome: "rejected",
              detail: `reason=${unknownRes.reason ?? "none"}`,
            });
          }
          break;
        }

        case "watch_unwatch": {
          const buyer = prng.pick(buyers);
          const actor = prng.pick(agents);
          const agentId = actor.agentId as string;
          if (buyer.watchedAgentIds.has(agentId) && prng.chance(0.45)) {
            storage.removeWatchEntry(buyer.address, agentId);
            buyer.watchedAgentIds.delete(agentId);
            actionLog.push({
              step,
              action: "watch_unwatch:remove",
              actor: buyer.address,
              outcome: "ok",
              detail: `agentId=${agentId}`,
            });
          } else {
            const threshold = prng.nextInt(550, 780);
            storage.upsertWatchEntry({
              id: nextDetId("wtc"),
              agentId,
              watcherAddress: buyer.address,
              createdAt: nowIso,
              alertThreshold: threshold,
            });
            buyer.watchedAgentIds.add(agentId);
            actionLog.push({
              step,
              action: "watch_unwatch:add",
              actor: buyer.address,
              outcome: "ok",
              detail: `agentId=${agentId} threshold=${threshold}`,
            });
          }
          break;
        }

        case "advance_clock": {
          const deltaSeconds = prng.chance(0.1)
            ? prng.nextInt(8 * 86_400, 35 * 86_400)
            : prng.nextInt(300, 18 * 3_600);
          simNowMs += deltaSeconds * MS_PER_SECOND;
          currentBlock += Math.max(1, Math.floor(deltaSeconds / 3));
          actionLog.push({
            step,
            action: "advance_clock",
            actor: "clock",
            outcome: "ok",
            detail: `deltaSec=${deltaSeconds} now=${new Date(simNowMs).toISOString()}`,
          });
          break;
        }

        case "rotate_key": {
          if (keyRingKeyCount < MAX_KEYRING_KEYS) {
            rotatedKeyCounter += 1;
            const newKid = `standing-sim-k${rotatedKeyCounter}`;
            const newKey = generateEd25519KeyPair(
              newKid,
              new Date(simNowMs - 1_000).toISOString(),
              new Date(simNowMs + KEY_VALIDITY_MS).toISOString()
            );
            keyRing.rotateKey(newKey, nowIso);
            keyRingKeyCount += 1;
            keyRotationsCount += 1;
            const wellKnown = keyRing.toWellKnownDocument(nowIso);
            const activeEntries = wellKnown.keys.filter((k) => k.status === "active");
            check(
              "INV5_SINGLE_ACTIVE_KEY_AFTER_ROTATION",
              activeEntries.length === 1 && activeEntries[0]?.kid === newKid,
              `Expected single active key ${newKid}, found ${activeEntries.length}`
            );
            storage.insertAuditLog({
              id: nextDetId("aud"),
              actor: "sim_admin",
              action: "rotate_signing_key",
              targetType: "keyring",
              targetId: newKid,
              metadataJson: canonicalizeJson({ keyRingKeyCount }),
              createdAt: nowIso,
            });
            actionLog.push({
              step,
              action: "rotate_key",
              actor: "keyring",
              outcome: "ok",
              detail: `kid=${newKid} totalKeys=${keyRingKeyCount}`,
            });
          } else {
            actionLog.push({
              step,
              action: "rotate_key",
              actor: "keyring",
              outcome: "at_capacity",
              detail: `maxKeys=${MAX_KEYRING_KEYS}`,
            });
          }
          break;
        }

        case "sanction_unsanction": {
          const actor = prng.pick(agents);
          activeActor = actor;
          if (actor.sanctioned) {
            actor.sanctioned = false;
            sanctionedAddresses.delete(actor.address);
            storage.removeSanction(actor.address);
            actionLog.push({
              step,
              action: "sanction_unsanction:remove",
              actor: actor.address,
              outcome: "ok",
              detail: `sanctionedCount=${sanctionedAddresses.size}`,
            });
          } else {
            actor.sanctioned = true;
            sanctionedAddresses.add(actor.address);
            storage.upsertSanction({
              address: actor.address,
              reason: `sim_sanction_step_${step}`,
              addedAt: nowIso,
            });
            actionLog.push({
              step,
              action: "sanction_unsanction:add",
              actor: actor.address,
              outcome: "ok",
              detail: `sanctionedCount=${sanctionedAddresses.size}`,
            });
          }
          break;
        }

        case "record_check": {
          const anchoredKeys = Array.from(registry.reports.keys());
          if (anchoredKeys.length === 0) {
            actionLog.push({
              step,
              action: "record_check",
              actor: "none",
              outcome: "skipped",
              detail: "no_anchored_reports",
            });
            break;
          }
          const agentKey = prng.pick(anchoredKeys);
          const anchored = registry.reports.get(agentKey);
          const principal = registry.principalOf.get(agentKey);
          if (anchored === undefined || principal === undefined) {
            break;
          }

          const checkMode = prng.nextInt(1, 100);
          if (checkMode <= 25) {
            const selfAttempt = recordCheckInRegistry(
              principal,
              agentKey,
              anchored.reportHashBytes32
            );
            check(
              "INV13_SELF_CHECK_REJECTED",
              !selfAttempt.ok &&
                (selfAttempt.reason === "SELF_CHECK_FORBIDDEN" ||
                  selfAttempt.reason === "REPORT_EXPIRED"),
              `Principal self-check accepted for ${agentKey}`
            );
            actionLog.push({
              step,
              action: "record_check:self_check",
              actor: principal,
              outcome: "rejected",
              detail: selfAttempt.ok ? "unexpected_ok" : selfAttempt.reason,
            });
          } else if (checkMode <= 50) {
            const nonHolderBuyer = buyers[NUM_BUYERS_WITH_AGENT_ID];
            if (nonHolderBuyer !== undefined) {
              const nonHolderAttempt = recordCheckInRegistry(
                nonHolderBuyer.address,
                agentKey,
                anchored.reportHashBytes32
              );
              check(
                "INV13_NON_HOLDER_CHECK_REJECTED",
                !nonHolderAttempt.ok &&
                  (nonHolderAttempt.reason === "NOT_AGENT_ID_HOLDER" ||
                    nonHolderAttempt.reason === "REPORT_EXPIRED"),
                `Non-Agent-ID check accepted for ${agentKey}`
              );
              actionLog.push({
                step,
                action: "record_check:non_holder",
                actor: nonHolderBuyer.address,
                outcome: "rejected",
                detail: nonHolderAttempt.ok ? "unexpected_ok" : nonHolderAttempt.reason,
              });
            }
          } else {
            const holderBuyer = buyers[prng.nextInt(0, NUM_BUYERS_WITH_AGENT_ID - 1)];
            if (holderBuyer !== undefined) {
              const attempt = recordCheckInRegistry(
                holderBuyer.address,
                agentKey,
                anchored.reportHashBytes32
              );
              const isFresh = anchored.expiresAtSec >= nowSec;
              if (isFresh) {
                check(
                  "INV13_VALID_CHECK_SUCCEEDS",
                  attempt.ok,
                  `Valid recordCheck failed: ${attempt.ok ? "ok" : attempt.reason}`
                );
                if (attempt.ok) {
                  storage.insertReportCheck({
                    id: nextDetId("chk"),
                    agentKey,
                    reportHash: anchored.reportHashBytes32,
                    checkerAddress: holderBuyer.address,
                    txHash: prng.nextNonZeroBytes32(),
                    blockNumber: currentBlock,
                    checkedAt: nowIso,
                  });
                }
              } else {
                check(
                  "INV13_EXPIRED_ANCHOR_CHECK_REJECTED",
                  !attempt.ok && attempt.reason === "REPORT_EXPIRED",
                  `Expired anchored report check accepted`
                );
              }
              actionLog.push({
                step,
                action: isFresh ? "record_check:valid" : "record_check:expired",
                actor: holderBuyer.address,
                outcome: isFresh ? "ok" : "rejected",
                detail: `agentKey=${agentKey.slice(0, 12)}`,
              });
            }
          }
          break;
        }
      }

      checkPerStepGlobalInvariants(activeActor, checkDbStatsThisStep);
    }

    for (let i = 0; i < agents.length; i += 1) {
      const actor = agents[i];
      if (actor === undefined) {
        continue;
      }
      const input = buildScoringEvidenceInput(actor, simNowMs);
      const evalRes = evaluateStandingScore(input);
      verifyScoringInvariants(actor, input, evalRes);

      if (actor.claimed && actor.agentId !== null) {
        const dbByAddr = storage.getAgentByAddress(actor.address);
        const dbById = storage.getAgentByAgentId(actor.agentId);
        check(
          "INV7_FINAL_DB_CLAIM_BIJECTION",
          dbByAddr !== null &&
            dbById !== null &&
            dbByAddr.agentId === actor.agentId &&
            dbById.address === actor.address,
          `DB claim mismatch for ${actor.address}`
        );
      }
    }

    for (const [agentKey, prof] of registry.profiles.entries()) {
      const recomputedKey = computeAgentKey(prof.agentId, prof.principal, prof.salt);
      const recomputedHash = computeProfileHash(prof.profile);
      const dbFleet = storage.getFleetAgentByKey(agentKey);
      check(
        "INV13_FINAL_FLEET_RECOMPUTATION",
        recomputedKey === agentKey &&
          recomputedHash === prof.profileHash &&
          registry.principalOf.get(agentKey) === prof.principal &&
          dbFleet !== null &&
          dbFleet.principal === prof.principal &&
          dbFleet.profileHash === prof.profileHash,
        `Final fleet check failed for ${agentKey}`
      );
    }

    const finalStats = storage.getStatsProof(new Date(simNowMs).toISOString(), 50);
    check(
      "INV11_FINAL_STATS_PROOF",
      finalStats.uniquePayers === verifiedAgentIdPayers.size &&
        finalStats.totalReportsSold === paidReportsCount &&
        finalStats.totalReportsIssued === reportsIssuedCount &&
        finalStats.totalFleetAgents === registry.totalAgents,
      `Final stats mismatch: dbPayers=${finalStats.uniquePayers} expected=${verifiedAgentIdPayers.size}`
    );

    const prodChecks = await verifyShippingApiPaths(seed);
    invariantsCheckedCount += prodChecks;

    return {
      seed,
      steps,
      actors: actorCount,
      claims: claimsCount,
      fleetAgents: registry.totalAgents,
      reportsIssued: reportsIssuedCount,
      reportsVerified: reportsVerifiedCount,
      x402Payments: x402PaymentsCount,
      replaysRejected: replaysRejectedCount,
      keyRotations: keyRotationsCount,
      sybilFlags: sybilFlagsCount,
      invariantsChecked: invariantsCheckedCount,
      elapsedMs: Date.now() - startedAtMs,
    };
  } finally {
    storage.close();
  }
}
