import { randomBytes } from "node:crypto";
import {
  createPublicClient,
  decodeEventLog,
  encodeFunctionData,
  getAddress,
  http,
  keccak256,
  toBytes,
  verifyTypedData,
  type Hex,
} from "viem";
import { bsc } from "viem/chains";
import { z } from "zod";
import {
  AgentIdSchema,
  BINANCE_AGENT_ID_ABI,
  BINANCE_AGENT_ID_CONTRACT,
  BSC_CHAIN_ID,
  BSC_USDT_CONTRACT,
  Bytes32Schema,
  CLAIM_NONCE_TTL_SECONDS,
  ClaimNonceRequestSchema,
  ClaimVerifyRequestSchema,
  CreateWatchRequestSchema,
  DEFAULT_DISCLAIMER,
  EthereumAddressSchema,
  FleetProfilePayloadSchema,
  GradeSchema,
  HexSignatureSchema,
  MAX_LIST_LIMIT,
  PREFLIGHT_RECEIPT_TTL_SECONDS,
  PRIMARY_AGENT_SALT,
  PreflightReceiptSchema,
  PreflightRequestSchema,
  REASON_CODE_DESCRIPTIONS,
  REPORT_TTL_SECONDS,
  STANDING_CREDENTIAL_VERSION,
  STANDING_EIP712_DOMAIN,
  STANDING_PREFLIGHT_VERSION,
  STANDING_REGISTRY_ABI,
  STANDING_REPORT_VERSION,
  STANDING_SERVICE_DESCRIPTOR_VERSION,
  StandingCredentialSchema,
  StandingError,
  StandingServiceDescriptorSchema,
  TxHashSchema,
  ZERO_ADDRESS,
  aggregatePrincipalCredit,
  assertPostcondition,
  assertPrecondition,
  buildCanonicalScoringEvidence,
  buildCredentialBody,
  buildLinkAgentTypedData,
  buildPrimaryProfilePayload,
  bytes32ToReportHash,
  canonicalizeJson,
  computeAgentKey,
  computeLinkAgentTypedDataHash,
  computeProfileHash,
  daysBetweenIso,
  decidePreflight,
  evaluateStandingScore,
  evaluateWalletPolicy,
  extractAgentNameFromTokenUri,
  extractAuthorityAuditSignals,
  generateApiKey,
  generateId,
  generateNonce,
  getMethodologySpec,
  serializeLinkAgentTypedData,
  sha256Bytes32,
  signCanonicalPayload,
  signReport,
  verifyCanonicalPayload,
  verifyCredentialSignature,
  verifyLinkAgentSignature,
  verifyReport,
  type AgentAddressRecord,
  type AgentRecord,
  type Bytes32,
  type ClaimNonceResponse,
  type ClaimRecord,
  type ClaimVerifyResponse,
  type ConductEventRecord,
  type Coverage,
  type DataFreshness,
  type EthereumAddress,
  type EvidenceItem,
  type FleetAgentRecord,
  type FreeScoreSummary,
  type Grade,
  type KeyRing,
  type MethodologySpec,
  type OnchainAnchor,
  type PaymentRecord,
  type PreflightDecisionResult,
  type PreflightMandateInput,
  type PreflightReceipt,
  type PrincipalCreditMember,
  type PrincipalCreditSummary,
  type ReasonCode,
  type ReportCheckRecord,
  type ReportPurchaseRecord,
  type ReportV1,
  type ReportVerifyResult,
  type ScoringEvidenceInput,
  type StandingCredential,
  type StandingKeysDocument,
  type StandingServiceDescriptor,
  type StatsProof,
  type StorageAdapter,
  type Subscores,
  type SybilPaymentSample,
  type TxHash,
  type UnsignedReportV1,
  type WalletPolicyResult,
  type WalletStats,
  type WatchEntry,
  type X402Challenge,
} from "@standing/core";
import {
  signSessionToken,
  type AuthenticatedPrincipal,
} from "./auth.js";
import type { ApiConfig } from "./config.js";
import { ClaimHandoffStore } from "./handoff.js";
import {
  buildX402Challenge,
  type PaymentVerifier,
} from "./payment-verifier.js";

const REPORT_CACHE_MS = 3_600_000;
const DAY_MS = 86_400_000;
const NINETY_DAYS_MS = 90 * DAY_MS;
const MAX_STORED_EVENTS_READ = 1000;
const MAX_DIRECTORY_SCAN = 500;
const MAX_MANDATE_ACTIONS = 32;

export const STANDING_MANDATE_TYPES = {
  StandingMandate: [
    { name: "wallet", type: "address" },
    { name: "agentId", type: "uint256" },
    { name: "title", type: "string" },
    { name: "maxPerJobUsd", type: "uint256" },
    { name: "maxMonthlyUsd", type: "uint256" },
    { name: "allowedActionsHash", type: "bytes32" },
    { name: "expiresAt", type: "uint256" },
  ],
} as const;

export interface AgentIdOwnershipResult {
  verified: boolean;
  agentId: string | null;
  balance: number;
  multipleAgentIds: boolean;
  tokenUri: string | null;
}

export interface AgentIdVerifier {
  verifyOwnership(
    address: EthereumAddress,
    expectedAgentId?: string
  ): Promise<AgentIdOwnershipResult>;
}

export interface BscAgentIdRpcClient {
  readBalanceOf(owner: EthereumAddress): Promise<bigint>;
  readOwnerOf(tokenId: bigint): Promise<EthereumAddress>;
  readTokenOfOwnerByIndex(owner: EthereumAddress, index: bigint): Promise<bigint>;
  readTokenUri(tokenId: bigint): Promise<string | null>;
}

const MAX_OWNERSHIP_CACHE_ENTRIES = 1024;
const VERIFIED_OWNERSHIP_CACHE_TTL_MS = 300_000;
const NEGATIVE_OWNERSHIP_CACHE_TTL_MS = 60_000;

export class BscAgentIdVerifier implements AgentIdVerifier {
  private readonly rpcClient: BscAgentIdRpcClient;
  private readonly storage?: StorageAdapter;
  private readonly cache = new Map<
    string,
    { result: AgentIdOwnershipResult; expiresAtMs: number }
  >();
  private readonly nowFn: () => number;

  public constructor(params: {
    bscRpcUrl?: string;
    rpcClient?: BscAgentIdRpcClient;
    storage?: StorageAdapter;
    nowFn?: () => number;
  }) {
    this.storage = params.storage;
    this.nowFn = params.nowFn ?? (() => Date.now());
    if (params.rpcClient !== undefined) {
      this.rpcClient = params.rpcClient;
    } else {
      assertPrecondition(
        params.bscRpcUrl !== undefined && params.bscRpcUrl.length > 0,
        "bscRpcUrl or rpcClient is required"
      );
      const client = createPublicClient({
        chain: bsc,
        transport: http(params.bscRpcUrl),
      });
      this.rpcClient = {
        readBalanceOf: async (owner) =>
          (await client.readContract({
            address: BINANCE_AGENT_ID_CONTRACT,
            abi: BINANCE_AGENT_ID_ABI,
            functionName: "balanceOf",
            args: [getAddress(owner)],
          })) as bigint,
        readOwnerOf: async (tokenId) => {
          const owner = (await client.readContract({
            address: BINANCE_AGENT_ID_CONTRACT,
            abi: BINANCE_AGENT_ID_ABI,
            functionName: "ownerOf",
            args: [tokenId],
          })) as `0x${string}`;
          return owner.toLowerCase() as EthereumAddress;
        },
        readTokenOfOwnerByIndex: async (owner, index) =>
          (await client.readContract({
            address: BINANCE_AGENT_ID_CONTRACT,
            abi: BINANCE_AGENT_ID_ABI,
            functionName: "tokenOfOwnerByIndex",
            args: [getAddress(owner), index],
          })) as bigint,
        readTokenUri: async (tokenId) => {
          try {
            return (await client.readContract({
              address: BINANCE_AGENT_ID_CONTRACT,
              abi: BINANCE_AGENT_ID_ABI,
              functionName: "tokenURI",
              args: [tokenId],
            })) as string;
          } catch {
            return null;
          }
        },
      };
    }
  }

  private setCache(
    key: string,
    result: AgentIdOwnershipResult,
    ttlMs: number
  ): void {
    if (this.cache.size >= MAX_OWNERSHIP_CACHE_ENTRIES) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) {
        this.cache.delete(oldestKey);
      }
    }
    this.cache.set(key, {
      result,
      expiresAtMs: this.nowFn() + ttlMs,
    });
  }

  public async verifyOwnership(
    address: EthereumAddress,
    expectedAgentId?: string
  ): Promise<AgentIdOwnershipResult> {
    const normalized = address.toLowerCase() as EthereumAddress;
    const cacheKey = `${normalized}:${expectedAgentId ?? ""}`;
    const cached = this.cache.get(cacheKey);
    if (cached !== undefined) {
      if (this.nowFn() < cached.expiresAtMs) {
        return cached.result;
      }
      this.cache.delete(cacheKey);
    }

    let balanceBig: bigint;
    try {
      balanceBig = await this.rpcClient.readBalanceOf(normalized);
    } catch {
      return {
        verified: false,
        agentId: null,
        balance: 0,
        multipleAgentIds: false,
        tokenUri: null,
      };
    }

    if (balanceBig <= 0n) {
      const emptyResult: AgentIdOwnershipResult = {
        verified: false,
        agentId: null,
        balance: 0,
        multipleAgentIds: false,
        tokenUri: null,
      };
      this.setCache(cacheKey, emptyResult, NEGATIVE_OWNERSHIP_CACHE_TTL_MS);
      return emptyResult;
    }

    const balance = balanceBig > 1000n ? 1000 : Number(balanceBig);
    const multipleAgentIds = balanceBig > 1n;

    let resolvedId: bigint | null = null;
    if (expectedAgentId !== undefined) {
      try {
        const candidateId = BigInt(expectedAgentId);
        const owner = await this.rpcClient.readOwnerOf(candidateId);
        if (owner.toLowerCase() !== normalized) {
          return {
            verified: false,
            agentId: null,
            balance,
            multipleAgentIds,
            tokenUri: null,
          };
        }
        resolvedId = candidateId;
      } catch {
        return {
          verified: false,
          agentId: null,
          balance,
          multipleAgentIds,
          tokenUri: null,
        };
      }
    } else {
      try {
        resolvedId = await this.rpcClient.readTokenOfOwnerByIndex(normalized, 0n);
      } catch {
        const stored = this.storage?.getAgentByAddress(normalized);
        if (stored !== null && stored !== undefined) {
          try {
            const candidateId = BigInt(stored.agentId);
            const owner = await this.rpcClient.readOwnerOf(candidateId);
            if (owner.toLowerCase() === normalized) {
              resolvedId = candidateId;
            }
          } catch {
            resolvedId = null;
          }
        }
      }
    }

    if (resolvedId === null) {
      return {
        verified: false,
        agentId: null,
        balance,
        multipleAgentIds,
        tokenUri: null,
      };
    }

    const tokenUri = await this.rpcClient.readTokenUri(resolvedId);
    const verifiedResult: AgentIdOwnershipResult = {
      verified: true,
      agentId: resolvedId.toString(),
      balance,
      multipleAgentIds,
      tokenUri,
    };
    this.setCache(cacheKey, verifiedResult, VERIFIED_OWNERSHIP_CACHE_TTL_MS);
    return verifiedResult;
  }
}

export class DemoAwareAgentIdVerifier implements AgentIdVerifier {
  private readonly storage: StorageAdapter;
  private readonly primary?: AgentIdVerifier;
  private readonly demoMode: boolean;

  public constructor(params: {
    storage: StorageAdapter;
    primary?: AgentIdVerifier;
    demoMode: boolean;
  }) {
    this.storage = params.storage;
    this.primary = params.primary;
    this.demoMode = params.demoMode;
  }

  public async verifyOwnership(
    address: EthereumAddress,
    expectedAgentId?: string
  ): Promise<AgentIdOwnershipResult> {
    const normalized = address.toLowerCase() as EthereumAddress;
    if (this.demoMode) {
      const existing =
        expectedAgentId !== undefined
          ? this.storage.getAgentByAgentId(expectedAgentId)
          : this.storage.getAgentByAddress(normalized);
      if (
        existing !== null &&
        existing.address.toLowerCase() === normalized &&
        existing.status !== "suspended"
      ) {
        return {
          verified: true,
          agentId: existing.agentId,
          balance: 1,
          multipleAgentIds: false,
          tokenUri: existing.tokenUri,
        };
      }
    }

    if (this.primary !== undefined) {
      return this.primary.verifyOwnership(normalized, expectedAgentId);
    }

    return {
      verified: false,
      agentId: null,
      balance: 0,
      multipleAgentIds: false,
      tokenUri: null,
    };
  }
}

export const DirectoryFilterQuerySchema = z.object({
  q: z.string().max(128).optional(),
  search: z.string().max(128).optional(),
  minScore: z.coerce.number().int().min(300).max(850).optional(),
  maxScore: z.coerce.number().int().min(300).max(850).optional(),
  grade: GradeSchema.optional(),
  status: z.enum(["unclaimed", "claimed", "flagged", "suspended"]).optional(),
  minVolume: z.coerce.number().finite().nonnegative().optional(),
  minAgeDays: z.coerce.number().finite().nonnegative().optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIST_LIMIT).default(25),
  offset: z.coerce.number().int().min(0).max(10000).default(0),
});

export type DirectoryFilterQuery = z.infer<typeof DirectoryFilterQuerySchema>;

export const RegisterFleetRequestSchema = z.object({
  name: z.string().min(1).max(128),
  description: z.string().max(1024).default(""),
  capabilities: z.array(z.string().min(1).max(64)).max(32).default([]),
  endpointUrl: z.string().max(512).optional(),
  executorAddress: EthereumAddressSchema.optional(),
  mandateHash: Bytes32Schema.optional(),
  version: z.string().min(1).max(32).default("1"),
  salt: Bytes32Schema.optional(),
  registerTxHash: TxHashSchema.optional(),
});

export type RegisterFleetRequest = z.infer<typeof RegisterFleetRequestSchema>;

export const PublishMandateRequestSchema = z.object({
  title: z.string().min(1).max(128),
  maxPerJobUsd: z.coerce.number().int().nonnegative().max(10_000_000),
  maxMonthlyUsd: z.coerce.number().int().nonnegative().max(100_000_000),
  allowedActions: z.array(z.string().min(1).max(64)).min(1).max(MAX_MANDATE_ACTIONS),
  executorAddress: EthereumAddressSchema.optional(),
  expiresAt: z.coerce.number().int().positive(),
  signature: HexSignatureSchema,
});

export type PublishMandateRequest = z.infer<typeof PublishMandateRequestSchema>;

export interface ReportPreview {
  reportId: string;
  version: typeof STANDING_REPORT_VERSION;
  subject: ReportV1["subject"];
  issuedAt: string;
  expiresAt: string;
  methodologyVersion: string;
  score: number;
  grade: Grade;
  confidence: number;
  exposureLimit: ReportV1["exposureLimit"];
  reasonCodes: ReasonCode[];
  dataFreshness: DataFreshness;
  disclaimer: string;
  onchainAnchor?: OnchainAnchor;
  paymentRequired: boolean;
  paymentChallenge: X402Challenge;
  demoMode: boolean;
}

export interface AgentDirectoryItem {
  agent: AgentRecord;
  agentName?: string;
  summary: FreeScoreSummary | null;
  walletStats: WalletStats | null;
  fleetCount: number;
  volumeUsd: number;
  ageDays: number;
  isDemo: boolean;
}

export interface AgentProfileResponse {
  agent: AgentRecord;
  agentName?: string;
  summary: FreeScoreSummary;
  subscores: Subscores;
  coverage: Coverage;
  reasonCodes: ReasonCode[];
  dataFreshness: DataFreshness;
  walletStats: WalletStats | null;
  linkedAddresses: AgentAddressRecord[];
  fleetAgents: FleetAgentRecord[];
  conductEvents: ConductEventRecord[];
  evidence: EvidenceItem[];
  onchainAnchor?: OnchainAnchor;
  latestReportId: string;
  isDemo: boolean;
}

export interface WatchlistItemView {
  entry: WatchEntry;
  agentName?: string;
  currentScore: number | null;
  currentGrade: Grade | null;
  alertTriggered: boolean;
}

export interface ChecklistItem {
  id: string;
  title: string;
  completed: boolean;
  impact: string;
  detail: string;
}

export interface DashboardResponse {
  principal: {
    agentId: string;
    address: EthereumAddress;
    authMethod: "session" | "api_key";
  };
  agent: AgentRecord;
  summary: FreeScoreSummary;
  subscores: Subscores;
  walletStats: WalletStats | null;
  fleetAgents: FleetAgentRecord[];
  watchlist: WatchlistItemView[];
  claimsCount: number;
  checklist: ChecklistItem[];
  mandate: {
    published: boolean;
    mandateHash?: Bytes32;
    title?: string;
    publishedAt?: string;
  };
  mandateTypedDataTemplate: {
    domain: typeof STANDING_EIP712_DOMAIN;
    types: typeof STANDING_MANDATE_TYPES;
    primaryType: "StandingMandate";
  };
  standingRegistryAddress: EthereumAddress | null;
  isDemo: boolean;
}

export type PaidReportOutcome =
  | {
    status: "payment_required";
    reportId: string;
    challenge: X402Challenge;
  }
  | {
    status: "paid";
    report: ReportV1;
    payment: PaymentRecord;
    purchase: ReportPurchaseRecord;
    confirmations: number;
  };

function parseJsonSafe(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
  }
  return {};
}

function extractAgentNameFromAgent(
  agent: AgentRecord,
  latestReport: ReportV1 | null,
  fleetAgents: readonly FleetAgentRecord[]
): string | undefined {
  const tokenUriName = extractAgentNameFromTokenUri(agent.tokenUri);
  if (tokenUriName !== undefined) {
    return tokenUriName;
  }
  if (latestReport?.subject.agentName !== undefined) {
    return latestReport.subject.agentName;
  }
  const firstFleet = fleetAgents[0];
  if (firstFleet !== undefined) {
    return firstFleet.name;
  }
  return undefined;
}

function isDemoRecord(agent: AgentRecord, storage: StorageAdapter): boolean {
  if (agent.tokenUri !== null && agent.tokenUri.startsWith("standing-demo://")) {
    return true;
  }
  const checkpoint = storage.getIndexerCheckpoint("demo_mode_seeded");
  return checkpoint !== null;
}

function toFreeScoreSummary(
  report: ReportV1,
  agentName?: string
): FreeScoreSummary {
  const resolvedName = agentName ?? report.subject.agentName;
  return {
    agentId: report.subject.agentId,
    address: report.subject.address,
    ...(report.subject.agentKey !== undefined
      ? { agentKey: report.subject.agentKey }
      : {}),
    ...(resolvedName !== undefined ? { agentName: resolvedName } : {}),
    score: report.score,
    grade: report.grade,
    confidence: report.confidence,
    exposureLimit: {
      perJobUsd: report.exposureLimit.perJobUsd,
      monthlyUsd: report.exposureLimit.monthlyUsd,
    },
    reasonCodes: report.reasonCodes,
    updatedAt: report.issuedAt,
    reportUrl: `/v1/agents/${report.subject.agentId}/report`,
    ...(report.onchainAnchor !== undefined
      ? { onchainAnchor: report.onchainAnchor }
      : {}),
  };
}

export class StandingService {
  public readonly storage: StorageAdapter;
  public readonly keyRing: KeyRing;
  public readonly paymentVerifier: PaymentVerifier;
  public readonly agentIdVerifier: AgentIdVerifier;
  public readonly config: ApiConfig;
  public readonly claimHandoffs: ClaimHandoffStore;

  public constructor(params: {
    storage: StorageAdapter;
    keyRing: KeyRing;
    paymentVerifier: PaymentVerifier;
    agentIdVerifier: AgentIdVerifier;
    config: ApiConfig;
  }) {
    this.storage = params.storage;
    this.keyRing = params.keyRing;
    this.paymentVerifier = params.paymentVerifier;
    this.agentIdVerifier = params.agentIdVerifier;
    this.config = params.config;
    this.claimHandoffs = new ClaimHandoffStore();
  }

  public isDemoMode(): boolean {
    if (this.config.demoMode) {
      return true;
    }
    return this.storage.getIndexerCheckpoint("demo_mode_seeded") !== null;
  }

  public getWellKnownKeys(nowIso?: string): StandingKeysDocument {
    return this.keyRing.toWellKnownDocument(nowIso);
  }

  public getServiceDescriptor(nowIso?: string): StandingServiceDescriptor {
    const baseUrl = this.config.publicBaseUrl.replace(/\/+$/, "");
    const candidate = {
      version: STANDING_SERVICE_DESCRIPTOR_VERSION,
      name: "Standing",
      description:
        "Agent ID-native credit bureau: scores, exposure limits, wallet policies, and signed decisions for agent-to-agent commerce.",
      updatedAt: nowIso ?? new Date().toISOString(),
      chains: [BSC_CHAIN_ID],
      api: {
        baseUrl,
        preflight: "/v1/preflight",
        preflightVerify: "/v1/preflight/verify",
        credential: "/v1/credential/{agentId}",
        credentialVerify: "/v1/credential/verify",
        policyEvaluate: "/v1/policy/evaluate",
        score: "/v1/agents/{agentId}/score",
        report: "/v1/agents/{agentId}/report",
        reportById: "/v1/reports/{reportId}",
        stats: "/v1/stats",
        principalCredit: "/v1/principals/{address}/credit",
        mcp: "/mcp",
        keys: "/.well-known/standing-keys.json",
        llms: "/llms.txt",
      },
      pricing: {
        reportUsdtUnits: this.config.reportPriceUsdtUnits,
        asset: BSC_USDT_CONTRACT.toLowerCase(),
        payTo: this.config.treasuryAddress.toLowerCase(),
      },
      registry: {
        address:
          this.config.standingRegistryAddress !== null
            ? this.config.standingRegistryAddress.toLowerCase()
            : null,
        chainId: BSC_CHAIN_ID,
      },
      auth: {
        reads: "none",
        writes: "session_or_api_key",
        paid: "x402",
      },
    };
    const parsed = StandingServiceDescriptorSchema.parse(candidate);
    assertPostcondition(
      parsed.version === STANDING_SERVICE_DESCRIPTOR_VERSION,
      "Invalid service descriptor version"
    );
    return parsed;
  }

  public getLlmsTxt(): string {
    const base = this.config.publicBaseUrl.replace(/\/+$/, "");
    const lines = [
      "Standing — Agent ID-Native Credit Bureau (BSC Mainnet, chainId 56)",
      "",
      "Standing verifies non-transferable Binance Agent IDs on BNB Smart Chain, computes deterministic 300-850 credit scores (AAA-CCC) with USD exposure limits, issues Ed25519-signed preflight receipts and compact AgentCard credentials, evaluates wallet spending policies (standing.policy.v1), and anchors report hashes on-chain.",
      "",
      "Endpoints:",
      `- Preflight decision + 5m signed receipt (free): curl -s -X POST ${base}/v1/preflight -H 'Content-Type: application/json' -d '{"agentId":"<id>","amountUsd":50,"purpose":"data_purchase"}'`,
      `- Verify preflight receipt (free): curl -s -X POST ${base}/v1/preflight/verify -H 'Content-Type: application/json' -d @receipt.json`,
      `- Evaluate wallet policy (free): curl -s -X POST ${base}/v1/policy/evaluate -H 'Content-Type: application/json' -d '{"policy":{...},"intent":{...},"receipt":{...}}'`,
      `- Compact <2KB AgentCard credential (free): curl -s ${base}/v1/credential/<agentId>`,
      `- Principal-bounded fleet credit (free): curl -s ${base}/v1/principals/<address>/credit`,
      `- Remote MCP server (7 tools including standing_guard): POST ${base}/mcp`,
      "",
      "Pricing: Preflight decisions, compact credentials, policy evaluation, and score lookups are free. Full forensic standing.report.v1 reports (subscores, evidence[], on-chain recordCheck) cost 0.25 USDT on BSC via x402.",
      "",
      `Discovery: ${base}/.well-known/standing.json`,
      `Public Keys (Ed25519 JWKS): ${base}/.well-known/standing-keys.json`,
      `Methodology: ${base}/v1/methodology`,
      "",
    ];
    const text = lines.join("\n");
    assertPostcondition(
      Buffer.byteLength(text, "utf8") < 4096,
      "llms.txt exceeds 4KB limit"
    );
    return text;
  }

  public evaluatePolicy(
    rawInput: unknown,
    nowMs: number = Date.now()
  ): WalletPolicyResult {
    const body =
      typeof rawInput === "object" && rawInput !== null
        ? (rawInput as Record<string, unknown>)
        : {};
    return evaluateWalletPolicy({
      policy: body["policy"],
      intent: body["intent"],
      receipt: body["receipt"],
      keysSource: this.keyRing,
      nowMs,
    });
  }

  public getMethodology(): MethodologySpec {
    return getMethodologySpec();
  }

  public getStatsProof(nowIso?: string): StatsProof & { demoMode: boolean } {
    const demoMode = this.isDemoMode();
    const proof = this.storage.getStatsProof(nowIso, MAX_LIST_LIMIT, {
      excludeDemo: !demoMode,
    });
    return {
      ...proof,
      demoMode,
    };
  }

  public async getVerifiedStatsProof(
    nowIso?: string
  ): Promise<StatsProof & { demoMode: boolean }> {
    const demoMode = this.isDemoMode();
    const raw = this.storage.getStatsProof(nowIso, MAX_LIST_LIMIT, {
      excludeDemo: !demoMode,
    });
    if (demoMode) {
      return { ...raw, demoMode: true };
    }

    const uniqueAddresses = new Set<EthereumAddress>();
    for (let i = 0; i < raw.proofs.length; i += 1) {
      const entry = raw.proofs[i];
      if (entry !== undefined) {
        uniqueAddresses.add(entry.address);
      }
    }

    const verifiedHolders = new Set<string>();
    const boundedAddresses = Array.from(uniqueAddresses).slice(0, MAX_LIST_LIMIT);
    for (let i = 0; i < boundedAddresses.length; i += 1) {
      const addr = boundedAddresses[i];
      if (addr === undefined) {
        continue;
      }
      try {
        const ownership = await this.agentIdVerifier.verifyOwnership(addr);
        if (ownership.verified) {
          verifiedHolders.add(addr.toLowerCase());
        }
      } catch {
      }
    }

    const verifiedProofs = raw.proofs.filter((entry) =>
      verifiedHolders.has(entry.address.toLowerCase())
    );
    const claimants = new Set<string>();
    const payers = new Set<string>();
    const registrants = new Set<string>();
    const checkers = new Set<string>();
    for (let i = 0; i < verifiedProofs.length; i += 1) {
      const p = verifiedProofs[i];
      if (p === undefined) {
        continue;
      }
      const lower = p.address.toLowerCase();
      if (p.interactionType === "claim") claimants.add(lower);
      else if (p.interactionType === "report_purchase") payers.add(lower);
      else if (p.interactionType === "register_agent") registrants.add(lower);
      else if (p.interactionType === "report_check") checkers.add(lower);
    }

    return {
      ...raw,
      uniqueAgentIdHolders: verifiedHolders.size,
      uniqueClaimants: claimants.size,
      uniquePayers: payers.size,
      uniqueRegistrants: registrants.size,
      uniqueCheckers: checkers.size,
      proofs: verifiedProofs,
      demoMode: false,
    };
  }

  public resolveAgent(identifier: string): AgentRecord | null {
    const trimmed = identifier.trim();
    if (trimmed.length === 0 || trimmed.length > 128) {
      return null;
    }
    if (/^\d+$/.test(trimmed)) {
      return this.storage.getAgentByAgentId(trimmed);
    }
    if (/^0x[0-9a-fA-F]{40}$/.test(trimmed)) {
      return this.storage.getAgentByAddress(
        trimmed.toLowerCase() as EthereumAddress
      );
    }
    const needle = trimmed.toLowerCase();
    const entries = this.storage.listAgents({ limit: MAX_LIST_LIMIT, offset: 0 });
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i];
      if (entry === undefined) {
        continue;
      }
      const tokenUriName = extractAgentNameFromTokenUri(
        entry.agent.tokenUri
      )?.toLowerCase();
      if (
        tokenUriName !== undefined &&
        (tokenUriName === needle ||
          (tokenUriName.endsWith(".ai") && tokenUriName.slice(0, -3) === needle))
      ) {
        return entry.agent;
      }
      const reportName = entry.latestReport?.subject.agentName?.toLowerCase();
      if (reportName === needle) {
        return entry.agent;
      }
      if (
        entry.agent.tokenUri !== null &&
        entry.agent.tokenUri.toLowerCase() === `standing-demo://${needle}`
      ) {
        return entry.agent;
      }
      const fleetAgents = this.storage.listFleetAgentsByAgentId(entry.agent.agentId);
      for (let j = 0; j < fleetAgents.length; j += 1) {
        const fleet = fleetAgents[j];
        if (fleet !== undefined && fleet.name.toLowerCase() === needle) {
          return entry.agent;
        }
      }
    }
    return null;
  }

  public listAgents(rawQuery: Record<string, unknown> = {}): {
    agents: AgentDirectoryItem[];
    total: number;
    limit: number;
    offset: number;
    demoMode: boolean;
  } {
    const query = DirectoryFilterQuerySchema.parse(rawQuery);
    const searchTerm = (query.q ?? query.search ?? "").trim().toLowerCase();
    const nowIso = new Date().toISOString();

    const allEntries = this.storage.listAgents({
      status: query.status,
      limit: MAX_LIST_LIMIT,
      offset: 0,
    });
    const scanLimit = Math.min(allEntries.length, MAX_DIRECTORY_SCAN);
    const filtered: AgentDirectoryItem[] = [];

    for (let i = 0; i < scanLimit; i += 1) {
      const entry = allEntries[i];
      if (entry === undefined) {
        continue;
      }
      const fleetAgents = this.storage.listFleetAgentsByAgentId(entry.agent.agentId);
      const agentName = extractAgentNameFromAgent(
        entry.agent,
        entry.latestReport,
        fleetAgents
      );
      const walletStats = this.storage.getWalletStats(entry.agent.address);
      const volumeUsd =
        walletStats !== null
          ? walletStats.inboundUsd + walletStats.outboundUsd
          : 0;
      const ageAnchor = walletStats?.firstTxAt ?? entry.agent.createdAt;
      const ageDays = Math.floor(daysBetweenIso(ageAnchor, nowIso));

      if (searchTerm.length > 0) {
        const matchesId = entry.agent.agentId.toLowerCase().includes(searchTerm);
        const matchesAddr = entry.agent.address.toLowerCase().includes(searchTerm);
        const matchesName =
          agentName !== undefined && agentName.toLowerCase().includes(searchTerm);
        const matchesTokenUri =
          entry.agent.tokenUri !== null &&
          entry.agent.tokenUri.toLowerCase().includes(searchTerm);
        const matchesFleet = fleetAgents.some((fleet) =>
          fleet.name.toLowerCase().includes(searchTerm)
        );
        if (
          !matchesId &&
          !matchesAddr &&
          !matchesName &&
          !matchesTokenUri &&
          !matchesFleet
        ) {
          continue;
        }
      }

      if (query.minScore !== undefined) {
        if (entry.latestReport === null || entry.latestReport.score < query.minScore) {
          continue;
        }
      }
      if (query.maxScore !== undefined) {
        if (entry.latestReport === null || entry.latestReport.score > query.maxScore) {
          continue;
        }
      }
      if (query.grade !== undefined) {
        if (entry.latestReport === null || entry.latestReport.grade !== query.grade) {
          continue;
        }
      }
      if (query.minVolume !== undefined && volumeUsd < query.minVolume) {
        continue;
      }
      if (query.minAgeDays !== undefined && ageDays < query.minAgeDays) {
        continue;
      }

      const summary =
        entry.latestReport !== null
          ? toFreeScoreSummary(entry.latestReport, agentName)
          : null;

      filtered.push({
        agent: entry.agent,
        ...(agentName !== undefined ? { agentName } : {}),
        summary,
        walletStats,
        fleetCount: entry.fleetCount,
        volumeUsd,
        ageDays,
        isDemo: isDemoRecord(entry.agent, this.storage),
      });
    }

    const total = filtered.length;
    const paged = filtered.slice(query.offset, query.offset + query.limit);

    return {
      agents: paged,
      total,
      limit: query.limit,
      offset: query.offset,
      demoMode: this.isDemoMode(),
    };
  }

    private getLatestAuthorityAuditSignals(
      agentId: string,
      principalAddress: string
    ): {
      mandatePublished: boolean;
      mandateSignatureValid: boolean;
      mandateHash?: Bytes32;
      mandateTitle?: string;
      mandatePublishedAt?: string;
      scopedExecutorDelegation: boolean;
      revokedExecutorCleanly: boolean;
    } {
    const normalizedPrincipal = principalAddress.toLowerCase();
    const logs = this.storage.listAuditLogs(MAX_LIST_LIMIT);
    let mandatePublished = false;
    let mandateSignatureValid = false;
    let mandateHash: Bytes32 | undefined;
    let mandateTitle: string | undefined;
    let mandatePublishedAt: string | undefined;
    let scopedExecutorDelegation = false;
    let revokedExecutorCleanly = false;

    for (let i = 0; i < logs.length; i += 1) {
      const log = logs[i];
      if (log === undefined || log.targetId !== agentId) {
        continue;
      }
      const meta = parseJsonSafe(log.metadataJson);
      if (log.action === "mandate_published" && !mandatePublished) {
        mandatePublished = true;
        mandateSignatureValid = meta["signatureValid"] === true;
        if (typeof meta["mandateHash"] === "string") {
          mandateHash = meta["mandateHash"] as Bytes32;
        }
        if (typeof meta["title"] === "string") {
          mandateTitle = meta["title"];
        }
        mandatePublishedAt = log.createdAt;
      } else if (log.action === "authority_signals") {
        if (meta["scopedExecutorDelegation"] === true) {
          scopedExecutorDelegation = true;
        }
        if (meta["revokedExecutorCleanly"] === true) {
          revokedExecutorCleanly = true;
        }
      }
    }

    const fleetAgents = this.storage.listFleetAgentsByAgentId(agentId);
    for (let i = 0; i < fleetAgents.length; i += 1) {
      const fleet = fleetAgents[i];
      if (fleet === undefined) {
        continue;
      }
      const profile = parseJsonSafe(fleet.profileJson);
        const rawExecutor = profile["executorAddress"];
        if (typeof rawExecutor === "string") {
          const parsedExecutor = EthereumAddressSchema.safeParse(rawExecutor);
          if (parsedExecutor.success) {
            const normalizedExecutor = parsedExecutor.data.toLowerCase();
            if (
              normalizedExecutor !== ZERO_ADDRESS &&
              normalizedExecutor !== normalizedPrincipal
            ) {
              scopedExecutorDelegation = true;
            }
          }
        }
      }

      return {
        mandatePublished,
        mandateSignatureValid,
        ...(mandateHash !== undefined ? { mandateHash } : {}),
        ...(mandateTitle !== undefined ? { mandateTitle } : {}),
        ...(mandatePublishedAt !== undefined ? { mandatePublishedAt } : {}),
        scopedExecutorDelegation,
        revokedExecutorCleanly,
      };
    }

  private buildScoringInput(
    agent: AgentRecord,
    ownership: AgentIdOwnershipResult,
    nowMs: number
  ): {
    input: ScoringEvidenceInput;
    evidence: EvidenceItem[];
    lastIndexedBlock: number;
    lastIndexedAt: string;
    walletStats: WalletStats | null;
    linkedAddresses: AgentAddressRecord[];
    conductEvents: ConductEventRecord[];
    fleetAgents: FleetAgentRecord[];
  } {
    const bundle = buildCanonicalScoringEvidence({
      storage: this.storage,
      agent,
      agentIdVerified: ownership.verified && ownership.agentId === agent.agentId,
      multipleAgentIds: ownership.multipleAgentIds,
      nowMs,
    });
    return {
      input: bundle.input,
      evidence: bundle.evidence,
      lastIndexedBlock: bundle.lastIndexedBlock,
      lastIndexedAt: bundle.lastIndexedAt,
      walletStats: bundle.walletStats,
      linkedAddresses: bundle.linkedAddresses,
      conductEvents: bundle.conductEvents,
      fleetAgents: bundle.fleetAgents,
    };
  }

  public async verifyAndRecordReportCheck(
    reportId: string,
    rawInput: unknown,
    nowMs: number = Date.now()
  ): Promise<{ recorded: boolean; txHash: TxHash; agentKey: Bytes32; checkerAddress: EthereumAddress }> {
    const CheckSchema = z.object({
      txHash: TxHashSchema,
      agentKey: Bytes32Schema,
    });
    const parsed = CheckSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new StandingError("INVALID_INPUT", "Invalid report check payload", {
        issues: parsed.error.issues,
      });
    }

    const report = this.storage.getReportById(reportId);
    if (report === null) {
      throw new StandingError("NOT_FOUND", "Report not found", { reportId });
    }
    if (this.config.standingRegistryAddress === null) {
      throw new StandingError(
        "INVALID_INPUT",
        "STANDING_REGISTRY_ADDRESS must be configured to verify on-chain report checks"
      );
    }

    const publicClient = createPublicClient({
      chain: bsc,
      transport: http(this.config.bscRpcUrl),
    });
    const receipt = await publicClient.getTransactionReceipt({
      hash: parsed.data.txHash,
    });
    if (receipt.status !== "success") {
      throw new StandingError("INVALID_INPUT", "recordCheck transaction reverted on BSC");
    }

    const expectedRegistry = this.config.standingRegistryAddress.toLowerCase();
    let matchedAccount: EthereumAddress | null = null;
    let matchedLogIndex = 0;

    for (let i = 0; i < receipt.logs.length; i += 1) {
      const log = receipt.logs[i];
      if (log === undefined || log.address.toLowerCase() !== expectedRegistry) {
        continue;
      }
      try {
        const decoded = decodeEventLog({
          abi: STANDING_REGISTRY_ABI,
          data: log.data,
          topics: log.topics,
        });
        if (decoded.eventName === "ReportChecked") {
          const args = decoded.args as {
            account: string;
            agentKey: string;
            reportHash: string;
          };
          const normalizedHash = bytes32ToReportHash(args.reportHash as Bytes32);
          if (
            args.agentKey.toLowerCase() === parsed.data.agentKey.toLowerCase() &&
            normalizedHash === report.reportHash
          ) {
            matchedAccount = args.account.toLowerCase() as EthereumAddress;
            matchedLogIndex = Number(log.logIndex ?? 0);
            break;
          }
        }
      } catch {
      }
    }

    if (matchedAccount === null) {
      throw new StandingError(
        "INVALID_INPUT",
        "Transaction receipt does not contain matching ReportChecked event"
      );
    }

    this.storage.insertReportCheck({
      id: generateId("chk"),
      agentKey: parsed.data.agentKey,
      reportHash: report.reportHash,
      checkerAddress: matchedAccount,
      txHash: parsed.data.txHash,
      logIndex: matchedLogIndex,
      blockNumber: Number(receipt.blockNumber),
      checkedAt: new Date(nowMs).toISOString(),
    });

    return {
      recorded: true,
      txHash: parsed.data.txHash,
      agentKey: parsed.data.agentKey,
      checkerAddress: matchedAccount,
    };
  }

  public async evaluateAndIssueReport(
    identifier: string,
    options: {
      agentKey?: Bytes32;
      forceRefresh?: boolean;
      nowMs?: number;
    } = {}
  ): Promise<ReportV1> {
    const nowMs = options.nowMs ?? Date.now();
    const agent = this.resolveAgent(identifier);
    if (agent === null) {
      throw new StandingError("NOT_FOUND", "Agent not found", { identifier });
    }

    const ownership = await this.agentIdVerifier.verifyOwnership(
      agent.address,
      agent.agentId
    );
    if (!ownership.verified || ownership.agentId !== agent.agentId) {
      throw new StandingError(
        "NO_VERIFIED_AGENT_ID",
        "Verified Binance Agent ID is required to issue a credit report",
        { agentId: agent.agentId, address: agent.address },
        400
      );
    }

    if (options.forceRefresh !== true) {
      const existing =
        options.agentKey !== undefined
          ? this.storage.getLatestReportByAgentKey(options.agentKey)
          : this.storage.getLatestReportByAgentId(agent.agentId);
      if (existing !== null) {
        const issuedMs = Date.parse(existing.issuedAt);
        const expiresMs = Date.parse(existing.expiresAt);
        if (
          Number.isFinite(issuedMs) &&
          Number.isFinite(expiresMs) &&
          nowMs - issuedMs < REPORT_CACHE_MS &&
          expiresMs > nowMs
        ) {
          return existing;
        }
      }
    }

    const { input, evidence, lastIndexedBlock, lastIndexedAt, fleetAgents } =
      this.buildScoringInput(agent, ownership, nowMs);

    const evaluation = evaluateStandingScore(input);
    const previousReport = this.storage.getLatestReportByAgentId(agent.agentId);
    const agentName = extractAgentNameFromAgent(agent, previousReport, fleetAgents);
    const issuedAt = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + REPORT_TTL_SECONDS * 1000).toISOString();

    const unsignedReport: UnsignedReportV1 = {
      version: STANDING_REPORT_VERSION,
      reportId: generateId("rpt"),
      subject: {
        agentId: agent.agentId,
        address: agent.address,
        ...(agentName !== undefined ? { agentName } : {}),
        ...(options.agentKey !== undefined
          ? { agentKey: options.agentKey, principal: agent.address }
          : {}),
      },
      issuedAt,
      expiresAt,
      methodologyVersion: evaluation.methodologyVersion,
      score: evaluation.score,
      grade: evaluation.grade,
      confidence: evaluation.confidence,
      exposureLimit: evaluation.exposureLimit,
      subscores: evaluation.subscores,
      reasonCodes: evaluation.reasonCodes,
      evidence,
      dataFreshness: {
        lastIndexedBlock,
        lastIndexedAt,
      },
      disclaimer: DEFAULT_DISCLAIMER,
    };

    const signingKey = this.keyRing.getActiveSigningKey(nowMs);
    const signedReport = signReport(unsignedReport, signingKey);
    this.storage.insertReport(signedReport, options.agentKey ?? null);
    return signedReport;
  }

  public async getAgentScore(
    identifier: string,
    nowMs: number = Date.now()
  ): Promise<FreeScoreSummary> {
    const agent = this.resolveAgent(identifier);
    if (agent === null) {
      throw new StandingError("NOT_FOUND", "Agent not found", { identifier });
    }
    const existing = this.storage.getLatestReportByAgentId(agent.agentId);
    if (existing !== null) {
      const issuedMs = Date.parse(existing.issuedAt);
      const expiresMs = Date.parse(existing.expiresAt);
      if (
        Number.isFinite(issuedMs) &&
        Number.isFinite(expiresMs) &&
        nowMs - issuedMs < REPORT_CACHE_MS &&
        nowMs < expiresMs
      ) {
        const cachedFleetAgents = this.storage.listFleetAgentsByAgentId(agent.agentId);
        const cachedName = extractAgentNameFromAgent(agent, existing, cachedFleetAgents);
        return toFreeScoreSummary(existing, cachedName);
      }
    }

    const ownership = await this.agentIdVerifier.verifyOwnership(
      agent.address,
      agent.agentId
    );
    if (!ownership.verified || ownership.agentId !== agent.agentId) {
      throw new StandingError(
        "NO_VERIFIED_AGENT_ID",
        "Verified Binance Agent ID is required to issue a credit report",
        { agentId: agent.agentId, address: agent.address },
        400
      );
    }

    const built = this.buildScoringInput(agent, ownership, nowMs);
    const evaluation = evaluateStandingScore(built.input);
    const agentName = extractAgentNameFromAgent(agent, existing, built.fleetAgents);
    return {
      agentId: agent.agentId,
      address: agent.address,
      ...(agentName !== undefined ? { agentName } : {}),
      score: evaluation.score,
      grade: evaluation.grade,
      confidence: evaluation.confidence,
      exposureLimit: evaluation.exposureLimit,
      reasonCodes: evaluation.reasonCodes,
      updatedAt: new Date(nowMs).toISOString(),
      reportUrl: `/v1/agents/${agent.agentId}/report`,
    };
  }

  private resolveLatestValidMandate(agentId: string): PreflightMandateInput | null {
    const logs = this.storage.listAuditLogs(MAX_LIST_LIMIT);
    for (let i = 0; i < logs.length; i += 1) {
      const log = logs[i];
      if (
        log === undefined ||
        log.targetId !== agentId ||
        log.action !== "mandate_published"
      ) {
        continue;
      }
      const meta = parseJsonSafe(log.metadataJson);
      if (meta["signatureValid"] !== true) {
        continue;
      }
      const parsedHash = Bytes32Schema.safeParse(meta["mandateHash"]);
      if (!parsedHash.success) {
        continue;
      }
      const rawMandate = meta["mandate"];
      if (typeof rawMandate !== "object" || rawMandate === null) {
        continue;
      }
      const mandateObj = rawMandate as Record<string, unknown>;
      const maxPerJobUsd = mandateObj["maxPerJobUsd"];
      const expiresAt = mandateObj["expiresAt"];
      const rawActions = mandateObj["allowedActions"];
      if (
        typeof maxPerJobUsd !== "number" ||
        !Number.isFinite(maxPerJobUsd) ||
        maxPerJobUsd < 0 ||
        typeof expiresAt !== "number" ||
        !Number.isFinite(expiresAt) ||
        !Array.isArray(rawActions)
      ) {
        continue;
      }
      const allowedActions: string[] = [];
      for (let j = 0; j < rawActions.length && j < MAX_MANDATE_ACTIONS; j += 1) {
        const action = rawActions[j];
        if (typeof action === "string" && action.length > 0) {
          allowedActions.push(action);
        }
      }
      return {
        mandateHash: parsedHash.data,
        maxPerJobUsd,
        allowedActions,
        expiresAtSec: Math.floor(expiresAt),
      };
    }
    return null;
  }

  public async preflight(
    rawInput: unknown,
    nowMs: number = Date.now()
  ): Promise<{ decision: PreflightDecisionResult; receipt: PreflightReceipt }> {
    const parsed = PreflightRequestSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new StandingError("INVALID_INPUT", "Invalid preflight request", {
        issues: parsed.error.issues,
      });
    }
    const input = parsed.data;
    const agent = this.resolveAgent(input.agentId);
    if (agent === null) {
      throw new StandingError("NOT_FOUND", "Agent not found", {
        agentId: input.agentId,
      });
    }

    const report = await this.evaluateAndIssueReport(agent.agentId, { nowMs });
    const mandate = this.resolveLatestValidMandate(agent.agentId);
    const decision = decidePreflight({
      amountUsd: input.amountUsd,
      purpose: input.purpose,
      nowMs,
      report,
      mandate,
    });

    const issuedAt = new Date(nowMs).toISOString();
    const expiresAt = new Date(
      nowMs + PREFLIGHT_RECEIPT_TTL_SECONDS * 1000
    ).toISOString();

    const body = {
      version: STANDING_PREFLIGHT_VERSION,
      receiptId: generateId("pf"),
      nonce: randomBytes(16).toString("hex"),
      requester: input.requester ?? null,
      subject: {
        agentId: report.subject.agentId,
        address: report.subject.address,
        ...(report.subject.agentKey !== undefined
          ? { agentKey: report.subject.agentKey }
          : {}),
        ...(report.subject.principal !== undefined
          ? { principal: report.subject.principal }
          : {}),
      },
      decision: decision.decision,
      amountUsd: input.amountUsd,
      approvedUsd: decision.approvedUsd,
      perJobUsd: decision.perJobUsd,
      monthlyUsd: decision.monthlyUsd,
      confidence: decision.confidence,
      coldStart: decision.coldStart,
      mandateStatus: decision.mandateStatus,
      mandateHash: decision.mandateHash,
      purpose: input.purpose,
      reportId: report.reportId,
      reportHash: report.reportHash,
      reasons: decision.reasons,
      issuedAt,
      expiresAt,
    };

    const envelope = signCanonicalPayload(
      body,
      this.keyRing.getActiveSigningKey(nowMs)
    );
    const receipt = PreflightReceiptSchema.parse({
      ...body,
      signature: envelope.signature,
    });

    assertPostcondition(
      receipt.reportHash === report.reportHash,
      "Preflight receipt reportHash mismatch"
    );
    assertPostcondition(
      Date.parse(receipt.expiresAt) > Date.parse(receipt.issuedAt),
      "Preflight receipt expiresAt must be after issuedAt"
    );

    return { decision, receipt };
  }

  public verifyPreflightReceipt(
    rawInput: unknown,
    nowMs: number = Date.now()
  ): { valid: boolean; reason: string } {
    const candidate =
      typeof rawInput === "object" && rawInput !== null && "receipt" in rawInput
        ? (rawInput as { receipt: unknown }).receipt
        : rawInput;
    const parsed = PreflightReceiptSchema.safeParse(candidate);
    if (!parsed.success) {
      return { valid: false, reason: "malformed" };
    }
    const keyEntry = this.keyRing.getPublicKey(parsed.data.signature.kid);
    if (keyEntry === undefined) {
      return { valid: false, reason: "unknown_kid" };
    }
    const { signature, ...body } = parsed.data;
    const signatureOk = verifyCanonicalPayload(
      body,
      signature,
      keyEntry.publicKeyPem
    );
    if (!signatureOk) {
      return { valid: false, reason: "invalid_signature" };
    }
    const expiresMs = Date.parse(parsed.data.expiresAt);
    if (!Number.isFinite(expiresMs) || nowMs > expiresMs) {
      return { valid: false, reason: "expired" };
    }
    return { valid: true, reason: "ok" };
  }

  public async getCredential(
    identifier: string,
    nowMs: number = Date.now()
  ): Promise<StandingCredential> {
    const agent = this.resolveAgent(identifier);
    if (agent === null) {
      throw new StandingError("NOT_FOUND", "Agent not found", { identifier });
    }
    const report = await this.evaluateAndIssueReport(agent.agentId, { nowMs });
    const body = buildCredentialBody(report);
    const envelope = signCanonicalPayload(
      body,
      this.keyRing.getActiveSigningKey(nowMs)
    );
    const credential = StandingCredentialSchema.parse({
      ...body,
      signature: envelope.signature,
    });
    assertPostcondition(
      credential.version === STANDING_CREDENTIAL_VERSION &&
        credential.reportHash === report.reportHash,
      "Credential reportHash mismatch"
    );
    return credential;
  }

  public verifyCredentialPayload(
    rawInput: unknown,
    nowMs: number = Date.now()
  ): { valid: boolean; reason: string } {
    const parsed = StandingCredentialSchema.safeParse(rawInput);
    if (!parsed.success) {
      return { valid: false, reason: "malformed" };
    }
    const keyEntry = this.keyRing.getPublicKey(parsed.data.signature.kid);
    if (keyEntry === undefined) {
      return { valid: false, reason: "unknown_kid" };
    }
    const signatureOk = verifyCredentialSignature(
      parsed.data,
      keyEntry.publicKeyPem
    );
    if (!signatureOk) {
      return { valid: false, reason: "invalid_signature" };
    }
    const expiresMs = Date.parse(parsed.data.expiresAt);
    if (!Number.isFinite(expiresMs) || nowMs > expiresMs) {
      return { valid: false, reason: "expired" };
    }
    return { valid: true, reason: "ok" };
  }

  public async getAgentProfile(
    identifier: string,
    nowMs: number = Date.now()
  ): Promise<AgentProfileResponse> {
    const agent = this.resolveAgent(identifier);
    if (agent === null) {
      throw new StandingError("NOT_FOUND", "Agent not found", { identifier });
    }

    const report = await this.evaluateAndIssueReport(agent.agentId, { nowMs });
    const walletStats = this.storage.getWalletStats(agent.address);
    const linkedAddresses = this.storage.listAgentAddresses(agent.agentId);
    const fleetAgents = this.storage.listFleetAgentsByAgentId(agent.agentId);
    const conductEvents = this.storage.listConductEventsByAgentId(agent.agentId, 50);
    const agentName = extractAgentNameFromAgent(agent, report, fleetAgents);

    const coverage: Coverage = {
      identity: 100,
      authority: walletStats !== null ? 100 : 50,
      conduct:
        conductEvents.length >= 10 ? 100 : conductEvents.length > 0 ? 50 : 0,
      payment:
        this.storage.listPaymentsByAgentId(agent.agentId, 25).length >= 20
          ? 100
          : this.storage.listPaymentsByAgentId(agent.agentId, 5).length > 0
            ? 50
            : 0,
    };

    return {
      agent,
      ...(agentName !== undefined ? { agentName } : {}),
      summary: toFreeScoreSummary(report, agentName),
      subscores: report.subscores,
      coverage,
      reasonCodes: report.reasonCodes,
      dataFreshness: report.dataFreshness,
      walletStats,
      linkedAddresses,
      fleetAgents,
      conductEvents,
      evidence: report.evidence,
      ...(report.onchainAnchor !== undefined
        ? { onchainAnchor: report.onchainAnchor }
        : {}),
      latestReportId: report.reportId,
      isDemo: isDemoRecord(agent, this.storage),
    };
  }

  public getReportPreview(reportId: string): ReportPreview {
    const report = this.storage.getReportById(reportId);
    if (report === null) {
      throw new StandingError("NOT_FOUND", "Report not found", { reportId });
    }
    const resource = `${this.config.publicBaseUrl}/v1/reports/${report.reportId}`;
    const paymentChallenge = buildX402Challenge(
      resource,
      this.config.reportPriceUsdtUnits,
      this.config.treasuryAddress,
      report.reportId
    );

    return {
      reportId: report.reportId,
      version: report.version,
      subject: report.subject,
      issuedAt: report.issuedAt,
      expiresAt: report.expiresAt,
      methodologyVersion: report.methodologyVersion,
      score: report.score,
      grade: report.grade,
      confidence: report.confidence,
      exposureLimit: report.exposureLimit,
      reasonCodes: report.reasonCodes,
      dataFreshness: report.dataFreshness,
      disclaimer: report.disclaimer,
      ...(report.onchainAnchor !== undefined
        ? { onchainAnchor: report.onchainAnchor }
        : {}),
      paymentRequired: true,
      paymentChallenge,
      demoMode: this.isDemoMode(),
    };
  }

  public async getPaidAgentReport(params: {
    identifier: string;
    paymentHeader: string | null;
    resourceUrl: string;
    nowMs?: number;
  }): Promise<PaidReportOutcome> {
    const nowMs = params.nowMs ?? Date.now();
    const report = await this.evaluateAndIssueReport(params.identifier, { nowMs });

    if (params.paymentHeader === null || params.paymentHeader.trim().length === 0) {
      const boundResource = `${this.config.publicBaseUrl}/v1/reports/${report.reportId}`;
      return {
        status: "payment_required",
        reportId: report.reportId,
        challenge: buildX402Challenge(
          boundResource,
          this.config.reportPriceUsdtUnits,
          this.config.treasuryAddress,
          report.reportId
        ),
      };
    }

    const verified = await this.paymentVerifier.verifyAndRecordPayment({
      proofHeader: params.paymentHeader,
      reportId: report.reportId,
      requiredPriceUnits: this.config.reportPriceUsdtUnits,
      payTo: this.config.treasuryAddress,
      nowMs,
    });

    return {
      status: "paid",
      report,
      payment: verified.payment,
      purchase: verified.purchase,
      confirmations: verified.confirmations,
    };
  }

  public async getPaidReportById(params: {
    reportId: string;
    paymentHeader: string | null;
    resourceUrl: string;
    nowMs?: number;
  }): Promise<PaidReportOutcome> {
    const nowMs = params.nowMs ?? Date.now();
    const report = this.storage.getReportById(params.reportId);
    if (report === null) {
      throw new StandingError("NOT_FOUND", "Report not found", {
        reportId: params.reportId,
      });
    }

    if (params.paymentHeader === null || params.paymentHeader.trim().length === 0) {
      const boundResource = `${this.config.publicBaseUrl}/v1/reports/${report.reportId}`;
      return {
        status: "payment_required",
        reportId: report.reportId,
        challenge: buildX402Challenge(
          boundResource,
          this.config.reportPriceUsdtUnits,
          this.config.treasuryAddress,
          report.reportId
        ),
      };
    }

    const verified = await this.paymentVerifier.verifyAndRecordPayment({
      proofHeader: params.paymentHeader,
      reportId: report.reportId,
      requiredPriceUnits: this.config.reportPriceUsdtUnits,
      payTo: this.config.treasuryAddress,
      nowMs,
    });

    return {
      status: "paid",
      report,
      payment: verified.payment,
      purchase: verified.purchase,
      confirmations: verified.confirmations,
    };
  }

  public verifyReportPayload(
    rawReport: unknown,
    expectedReportId?: string,
    nowMs: number = Date.now()
  ): ReportVerifyResult {
    let targetReport = rawReport;
    if (targetReport === undefined && expectedReportId !== undefined) {
      const stored = this.storage.getReportById(expectedReportId);
      if (stored === null) {
        throw new StandingError("NOT_FOUND", "Report not found", {
          reportId: expectedReportId,
        });
      }
      targetReport = stored;
    }

    if (
      expectedReportId !== undefined &&
      typeof targetReport === "object" &&
      targetReport !== null &&
      "reportId" in targetReport &&
      (targetReport as { reportId?: unknown }).reportId !== expectedReportId
    ) {
      return {
        valid: false,
        reason: "REPORT_ID_MISMATCH",
        verifiedAt: new Date(nowMs).toISOString(),
      };
    }

    return verifyReport(targetReport, this.keyRing, { nowMs, enforceTtl: true });
  }

  public async createClaimNonce(
    rawInput: unknown,
    nowMs: number = Date.now()
  ): Promise<ClaimNonceResponse> {
    const parsed = ClaimNonceRequestSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new StandingError("INVALID_INPUT", "Invalid claim nonce request", {
        issues: parsed.error.issues,
      });
    }

    const { address, agentId } = parsed.data;
    const ownership = await this.agentIdVerifier.verifyOwnership(address, agentId);
    if (!ownership.verified || ownership.agentId === null) {
      throw new StandingError(
        "NO_VERIFIED_AGENT_ID",
        "Address does not hold a verified Binance Agent ID",
        { address },
        400
      );
    }

    const nonce = generateNonce();
    const issuedAtSec = Math.floor(nowMs / 1000);
    const expiresAtSec = issuedAtSec + CLAIM_NONCE_TTL_SECONDS;
    const expiresAtIso = new Date(expiresAtSec * 1000).toISOString();

    this.storage.createNonce({
      address,
      nonce,
      expiresAt: expiresAtIso,
      usedAt: null,
    });

    const typedData = serializeLinkAgentTypedData(
      buildLinkAgentTypedData({
        wallet: address,
        agentId: ownership.agentId,
        nonce,
        issuedAt: issuedAtSec,
        expiresAt: expiresAtSec,
      })
    );

    let onchainRegister: ClaimNonceResponse["onchainRegister"];
    if (this.config.standingRegistryAddress !== null && !this.isDemoMode()) {
      const primaryName = extractAgentNameFromTokenUri(ownership.tokenUri);
      const primaryProfile = buildPrimaryProfilePayload(
        ownership.agentId,
        primaryName
      );
      const profileHash = computeProfileHash(primaryProfile);
      const agentKey = computeAgentKey(
        ownership.agentId,
        address,
        PRIMARY_AGENT_SALT
      );
      const alreadyRegistered = await this.isPrimaryRegisteredOnchain(
        agentKey,
        address
      );
      const calldata = encodeFunctionData({
        abi: STANDING_REGISTRY_ABI,
        functionName: "registerAgent",
        args: [BigInt(ownership.agentId), PRIMARY_AGENT_SALT, profileHash],
      }).toLowerCase() as `0x${string}`;
      onchainRegister = {
        required: !alreadyRegistered,
        alreadyRegistered,
        contract: this.config.standingRegistryAddress,
        functionName: "registerAgent",
        agentKey,
        salt: PRIMARY_AGENT_SALT,
        profileHash,
        calldata,
      };
    }

    return {
      address,
      agentId: ownership.agentId,
      nonce,
      issuedAt: issuedAtSec,
      expiresAt: expiresAtSec,
      typedData,
      ...(onchainRegister !== undefined ? { onchainRegister } : {}),
    };
  }

  private async isPrimaryRegisteredOnchain(
    agentKey: Bytes32,
    expectedPrincipal: EthereumAddress
  ): Promise<boolean> {
    const existing = this.storage.getFleetAgentByKey(agentKey);
    if (
      existing !== null &&
      existing.status === "active" &&
      existing.registerTxHash !== null &&
      existing.principal.toLowerCase() === expectedPrincipal.toLowerCase()
    ) {
      return true;
    }
    if (this.config.standingRegistryAddress === null) {
      return false;
    }
    try {
      const publicClient = createPublicClient({
        chain: bsc,
        transport: http(this.config.bscRpcUrl),
      });
      const onchainPrincipal = (await publicClient.readContract({
        address: this.config.standingRegistryAddress,
        abi: STANDING_REGISTRY_ABI,
        functionName: "principalOf",
        args: [agentKey],
      })) as string;
      return (
        onchainPrincipal.toLowerCase() === expectedPrincipal.toLowerCase() &&
        onchainPrincipal.toLowerCase() !== ZERO_ADDRESS
      );
    } catch {
      return false;
    }
  }

  private async verifyAgentRegisteredReceipt(params: {
    txHash: TxHash;
    principal: EthereumAddress;
    agentId: string;
    agentKey: Bytes32;
    profileHash: Bytes32;
  }): Promise<void> {
    if (this.config.standingRegistryAddress === null) {
      return;
    }
    const publicClient = createPublicClient({
      chain: bsc,
      transport: http(this.config.bscRpcUrl),
    });
    const receipt = await publicClient.getTransactionReceipt({
      hash: params.txHash,
    });
    if (receipt.status !== "success") {
      throw new StandingError(
        "INVALID_INPUT",
        "registerAgent transaction reverted on BSC"
      );
    }
    const expectedRegistry = this.config.standingRegistryAddress.toLowerCase();
    for (let i = 0; i < receipt.logs.length; i += 1) {
      const log = receipt.logs[i];
      if (log === undefined || log.address.toLowerCase() !== expectedRegistry) {
        continue;
      }
      try {
        const decoded = decodeEventLog({
          abi: STANDING_REGISTRY_ABI,
          data: log.data,
          topics: log.topics,
        });
        if (decoded.eventName === "AgentRegistered") {
          const args = decoded.args as {
            principal: string;
            agentId: bigint;
            agentKey: string;
            profileHash: string;
          };
          if (
            args.principal.toLowerCase() === params.principal.toLowerCase() &&
            args.agentId.toString() === params.agentId &&
            args.agentKey.toLowerCase() === params.agentKey.toLowerCase() &&
            args.profileHash.toLowerCase() === params.profileHash.toLowerCase()
          ) {
            return;
          }
        }
      } catch {
      }
    }
    throw new StandingError(
      "INVALID_INPUT",
      "Transaction did not emit a matching AgentRegistered event on StandingRegistry"
    );
  }

  public async verifyClaim(
    rawInput: unknown,
    nowMs: number = Date.now()
  ): Promise<{
    response: ClaimVerifyResponse;
    sessionToken: string;
    claim: ClaimRecord;
  }> {
    const parsed = ClaimVerifyRequestSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new StandingError("INVALID_INPUT", "Invalid claim verification payload", {
        issues: parsed.error.issues,
      });
    }

    const input = parsed.data;
    const nowSec = Math.floor(nowMs / 1000);
    const nowIso = new Date(nowMs).toISOString();

    if (input.expiresAt <= input.issuedAt || nowSec > input.expiresAt) {
      throw new StandingError("INVALID_INPUT", "Claim signature timestamps expired or invalid");
    }

    const nonceRecord = this.storage.getNonce(input.address, input.nonce);
    if (nonceRecord === null) {
      throw new StandingError("INVALID_INPUT", "Claim nonce not found");
    }
    if (nonceRecord.usedAt !== null) {
      throw new StandingError("REPLAY_DETECTED", "Claim nonce already consumed");
    }
    if (nowMs > Date.parse(nonceRecord.expiresAt)) {
      throw new StandingError("INVALID_INPUT", "Claim nonce expired");
    }

    const ownership = await this.agentIdVerifier.verifyOwnership(
      input.address,
      input.agentId
    );
    if (!ownership.verified || ownership.agentId !== input.agentId) {
      throw new StandingError(
        "NO_VERIFIED_AGENT_ID",
        "Address is not the verified on-chain owner of this Binance Agent ID",
        { address: input.address, agentId: input.agentId },
        400
      );
    }

    const sigValid = await verifyLinkAgentSignature({
      wallet: input.address,
      agentId: input.agentId,
      nonce: input.nonce,
      issuedAt: input.issuedAt,
      expiresAt: input.expiresAt,
      signature: input.signature,
    });
    if (!sigValid) {
      throw new StandingError(
        "UNAUTHENTICATED",
        "Invalid EIP-712 LinkAgent signature"
      );
    }

    const typedDataHash = computeLinkAgentTypedDataHash({
      wallet: input.address,
      agentId: input.agentId,
      nonce: input.nonce,
      issuedAt: input.issuedAt,
      expiresAt: input.expiresAt,
    });

    let primaryAgentKey: Bytes32 | undefined;
    let verifiedPrimaryTxHash: TxHash | null = null;
    let primaryProfileJson: string | null = null;
    let primaryProfileHash: Bytes32 | null = null;
    let primaryProfileName: string | null = null;

    if (this.config.standingRegistryAddress !== null && !this.isDemoMode()) {
      const primaryName = extractAgentNameFromTokenUri(ownership.tokenUri);
      const primaryProfile = buildPrimaryProfilePayload(
        input.agentId,
        primaryName
      );
      primaryProfileName = primaryProfile.name;
      primaryProfileJson = canonicalizeJson(primaryProfile);
      primaryProfileHash = computeProfileHash(primaryProfile);
      primaryAgentKey = computeAgentKey(
        input.agentId,
        input.address,
        PRIMARY_AGENT_SALT
      );
      const alreadyRegistered = await this.isPrimaryRegisteredOnchain(
        primaryAgentKey,
        input.address
      );
      if (!alreadyRegistered) {
        if (input.registerTxHash === undefined) {
          throw new StandingError(
            "INVALID_INPUT",
            "Initial claim requires on-chain StandingRegistry.registerAgent transaction hash (registerTxHash)"
          );
        }
        await this.verifyAgentRegisteredReceipt({
          txHash: input.registerTxHash,
          principal: input.address,
          agentId: input.agentId,
          agentKey: primaryAgentKey,
          profileHash: primaryProfileHash,
        });
        verifiedPrimaryTxHash = input.registerTxHash;
      } else {
        const existingPrimary = this.storage.getFleetAgentByKey(primaryAgentKey);
        verifiedPrimaryTxHash =
          input.registerTxHash ?? existingPrimary?.registerTxHash ?? null;
      }
    }

    const apiKeyBundle = generateApiKey();
    const existingAgent = this.storage.getAgentByAgentId(input.agentId);

    const { claim } = this.storage.consumeNonceAndRecordClaim({
      address: input.address,
      agentId: input.agentId,
      nonce: input.nonce,
      typedDataHash,
      signature: input.signature,
      issuedAt: new Date(input.issuedAt * 1000).toISOString(),
      expiresAt: new Date(input.expiresAt * 1000).toISOString(),
      nowIso,
      claimId: generateId("clm"),
      agentRecordId: existingAgent?.id ?? generateId("agt"),
      tokenUri: ownership.tokenUri,
      firstSeenBlock: existingAgent?.firstSeenBlock ?? 0,
      apiKey: {
        id: generateId("key"),
        keyHash: apiKeyBundle.keyHash,
        keyPrefix: apiKeyBundle.keyPrefix,
      },
    });

    if (
      primaryAgentKey !== undefined &&
      primaryProfileJson !== null &&
      primaryProfileHash !== null &&
      primaryProfileName !== null
    ) {
      const existingPrimary = this.storage.getFleetAgentByKey(primaryAgentKey);
      this.storage.upsertFleetAgent({
        agentKey: primaryAgentKey,
        agentId: input.agentId,
        principal: input.address,
        salt: PRIMARY_AGENT_SALT,
        name: primaryProfileName,
        description: "Primary Standing Agent ID identity registered on BSC",
        profileJson: primaryProfileJson,
        profileHash: primaryProfileHash,
        registerTxHash:
          verifiedPrimaryTxHash ?? existingPrimary?.registerTxHash ?? null,
        registeredAt: existingPrimary?.registeredAt ?? nowIso,
        updatedAt: nowIso,
        status: "active",
      });
    }

    const session = signSessionToken(
      { address: input.address, agentId: input.agentId },
      this.config.sessionSecret,
      nowMs
    );

    if (input.handoffId !== undefined) {
      this.claimHandoffs.complete(
        input.handoffId,
        {
          agentId: input.agentId,
          address: input.address,
          sessionToken: session.token,
          sessionExpiresAt: session.expiresAt,
        },
        nowMs
      );
    }

    this.storage.insertAuditLog({
      id: generateId("aud"),
      actor: input.address,
      action: "claim_verified",
      targetType: "agent",
      targetId: input.agentId,
      metadataJson: JSON.stringify({
        claimId: claim.id,
        apiKeyPrefix: apiKeyBundle.keyPrefix,
      }),
      createdAt: nowIso,
    });

    try {
      await this.evaluateAndIssueReport(input.agentId, { nowMs });
    } catch {
    }

    return {
      response: {
        claimed: true,
        agentId: input.agentId,
        address: input.address,
        apiKey: apiKeyBundle.rawKey,
        sessionExpiresAt: session.expiresAt,
        ...(primaryAgentKey !== undefined ? { primaryAgentKey } : {}),
        ...(verifiedPrimaryTxHash !== null
          ? { registerTxHash: verifiedPrimaryTxHash }
          : {}),
      },
      sessionToken: session.token,
      claim,
    };
  }

  public async registerFleetAgent(
    principal: AuthenticatedPrincipal,
    rawInput: unknown,
    nowMs: number = Date.now()
  ): Promise<{
    fleetAgent: FleetAgentRecord;
    onchainCall: {
      contract: EthereumAddress | null;
      functionName: "registerAgent";
      args: {
        agentId: string;
        salt: Bytes32;
        profileHash: Bytes32;
      };
    };
    summary?: FreeScoreSummary;
  }> {
    const parsed = RegisterFleetRequestSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new StandingError("INVALID_INPUT", "Invalid fleet agent registration", {
        issues: parsed.error.issues,
      });
    }

    const input = parsed.data;
    const salt =
      input.salt ?? (("0x" + randomBytes(32).toString("hex")) as Bytes32);
    const profilePayload = FleetProfilePayloadSchema.parse({
      name: input.name,
      description: input.description,
      capabilities: input.capabilities,
      ...(input.endpointUrl !== undefined ? { endpointUrl: input.endpointUrl } : {}),
      ...(input.executorAddress !== undefined
        ? { executorAddress: input.executorAddress }
        : {}),
      ...(input.mandateHash !== undefined ? { mandateHash: input.mandateHash } : {}),
      version: input.version,
    });

    const profileJson = canonicalizeJson(profilePayload);
    const profileHash = computeProfileHash(profilePayload);
    const agentKey = computeAgentKey(principal.agentId, principal.address, salt);

    const existing = this.storage.getFleetAgentByKey(agentKey);
    if (
      existing !== null &&
      existing.principal.toLowerCase() !== principal.address.toLowerCase()
    ) {
      throw new StandingError(
        "CONFLICT",
        "Fleet agentKey already registered to another principal"
      );
    }

    let verifiedTxHash: TxHash | null = existing?.registerTxHash ?? null;
    let verifiedStatus: FleetAgentRecord["status"] =
      existing?.status === "active" && existing.registerTxHash !== null
        ? "active"
        : "pending";

    if (input.registerTxHash === undefined) {
      if (this.config.standingRegistryAddress !== null || !this.isDemoMode()) {
        throw new StandingError(
          "INVALID_INPUT",
          "On-chain StandingRegistry.registerAgent transaction hash (registerTxHash) is required"
        );
      }
    } else if (this.config.standingRegistryAddress !== null) {
      const publicClient = createPublicClient({
        chain: bsc,
        transport: http(this.config.bscRpcUrl),
      });
      const receipt = await publicClient.getTransactionReceipt({
        hash: input.registerTxHash,
      });
      if (receipt.status !== "success") {
        throw new StandingError(
          "INVALID_INPUT",
          "registerAgent transaction reverted on BSC"
        );
      }
      const expectedRegistry = this.config.standingRegistryAddress.toLowerCase();
      let matched = false;
      for (let i = 0; i < receipt.logs.length; i += 1) {
        const log = receipt.logs[i];
        if (log === undefined || log.address.toLowerCase() !== expectedRegistry) {
          continue;
        }
        try {
          const decoded = decodeEventLog({
            abi: STANDING_REGISTRY_ABI,
            data: log.data,
            topics: log.topics,
          });
          if (decoded.eventName === "AgentRegistered") {
            const args = decoded.args as {
              principal: string;
              agentId: bigint;
              agentKey: string;
              profileHash: string;
            };
            if (
              args.principal.toLowerCase() === principal.address.toLowerCase() &&
              args.agentId.toString() === principal.agentId &&
              args.agentKey.toLowerCase() === agentKey.toLowerCase() &&
              args.profileHash.toLowerCase() === profileHash.toLowerCase()
            ) {
              matched = true;
              break;
            }
          }
        } catch {
        }
      }
      if (!matched) {
        throw new StandingError(
          "INVALID_INPUT",
          "Transaction receipt does not contain matching AgentRegistered event"
        );
      }
      verifiedTxHash = input.registerTxHash;
      verifiedStatus = "active";
    } else if (this.isDemoMode()) {
      verifiedTxHash = input.registerTxHash;
      verifiedStatus = "active";
    } else {
      throw new StandingError(
        "INVALID_INPUT",
        "STANDING_REGISTRY_ADDRESS must be configured to verify on-chain registerTxHash"
      );
    }

    const nowIso = new Date(nowMs).toISOString();
    const fleetAgent: FleetAgentRecord = {
      agentKey,
      agentId: principal.agentId,
      principal: principal.address,
      salt,
      name: profilePayload.name,
      description: profilePayload.description,
      profileJson,
      profileHash,
      registerTxHash: verifiedTxHash,
      registeredAt: existing?.registeredAt ?? nowIso,
      updatedAt: nowIso,
      status: verifiedStatus,
    };

    this.storage.upsertFleetAgent(fleetAgent);
    this.storage.insertAuditLog({
      id: generateId("aud"),
      actor: principal.address,
      action: "fleet_agent_registered",
      targetType: "fleet_agent",
      targetId: agentKey,
      metadataJson: JSON.stringify({
        agentId: principal.agentId,
        name: fleetAgent.name,
        profileHash,
      }),
      createdAt: nowIso,
    });

    let summary: FreeScoreSummary | undefined;
    try {
      const refreshed = await this.evaluateAndIssueReport(principal.agentId, {
        forceRefresh: true,
        nowMs,
      });
      summary = toFreeScoreSummary(refreshed);
    } catch {
    }

    return {
      fleetAgent,
      onchainCall: {
        contract: this.config.standingRegistryAddress,
        functionName: "registerAgent",
        args: {
          agentId: principal.agentId,
          salt,
          profileHash,
        },
      },
      ...(summary !== undefined ? { summary } : {}),
    };
  }

  public listPrincipalFleet(rawAddress: string): {
    principal: EthereumAddress;
    agent: AgentRecord | null;
    fleetAgents: Array<{
      fleetAgent: FleetAgentRecord;
      latestReport: ReportV1 | null;
    }>;
  } {
    const parsed = EthereumAddressSchema.safeParse(rawAddress);
    if (!parsed.success) {
      throw new StandingError("INVALID_INPUT", "Invalid principal address");
    }
    const principal = parsed.data;
    const agent = this.storage.getAgentByAddress(principal);
    const fleet = this.storage.listFleetAgentsByPrincipal(principal);

    return {
      principal,
      agent,
      fleetAgents: fleet.map((fleetAgent) => ({
        fleetAgent,
        latestReport: this.storage.getLatestReportByAgentKey(fleetAgent.agentKey),
      })),
    };
  }

  public getPrincipalCredit(
    rawAddress: string,
    nowMs: number = Date.now()
  ): PrincipalCreditSummary {
    const fleetView = this.listPrincipalFleet(rawAddress);
    if (fleetView.agent === null) {
      throw new StandingError("NOT_FOUND", "Principal agent not found", {
        address: fleetView.principal,
      });
    }

    const rawPrincipalReport = this.storage.getLatestReportByAgentId(
      fleetView.agent.agentId
    );
    const principalReport =
      rawPrincipalReport !== null &&
      Number.isFinite(Date.parse(rawPrincipalReport.expiresAt)) &&
      nowMs <= Date.parse(rawPrincipalReport.expiresAt)
        ? rawPrincipalReport
        : null;

    const principalPerJobUsd = principalReport?.exposureLimit.perJobUsd ?? 0;
    const principalMonthlyUsd = principalReport?.exposureLimit.monthlyUsd ?? 0;

    const activeFleet = fleetView.fleetAgents.filter(
      (item) => item.fleetAgent.status === "active"
    );
    const activeFleetCount = activeFleet.length;
    const members: PrincipalCreditMember[] = [];

    for (let i = 0; i < activeFleet.length; i += 1) {
      const item = activeFleet[i];
      if (item === undefined) {
        continue;
      }
      const agentKeyReport = item.latestReport;
      const agentKeyValid =
        agentKeyReport !== null &&
        Number.isFinite(Date.parse(agentKeyReport.expiresAt)) &&
        nowMs <= Date.parse(agentKeyReport.expiresAt);

      const resolvedReport = agentKeyValid ? agentKeyReport : principalReport;
      if (resolvedReport === null) {
        continue;
      }
      const expiresMs = Date.parse(resolvedReport.expiresAt);
      if (!Number.isFinite(expiresMs) || nowMs > expiresMs) {
        continue;
      }

      members.push({
        agentKey: item.fleetAgent.agentKey,
        name: item.fleetAgent.name,
        reportBinding: agentKeyValid ? "agent_key" : "principal",
        perJobUsd: resolvedReport.exposureLimit.perJobUsd,
        monthlyUsd: resolvedReport.exposureLimit.monthlyUsd,
        score: resolvedReport.score,
        grade: resolvedReport.grade,
        confidence: resolvedReport.confidence,
        reportId: resolvedReport.reportId,
        reportHash: resolvedReport.reportHash,
        anchorTxHash: resolvedReport.onchainAnchor?.txHash ?? null,
      });
    }

    return aggregatePrincipalCredit({
      principal: fleetView.principal,
      agentId: fleetView.agent.agentId,
      activeFleetCount,
      principalPerJobUsd,
      principalMonthlyUsd,
      members,
      nowIso: new Date(nowMs).toISOString(),
    });
  }

  public getFleetAgent(rawAgentKey: string): {
    fleetAgent: FleetAgentRecord;
    principalAgent: AgentRecord | null;
    latestReport: ReportV1 | null;
    checks: ReportCheckRecord[];
  } {
    const parsed = Bytes32Schema.safeParse(rawAgentKey);
    if (!parsed.success) {
      throw new StandingError("INVALID_INPUT", "Invalid bytes32 agentKey");
    }
    const agentKey = parsed.data;
    const fleetAgent = this.storage.getFleetAgentByKey(agentKey);
    if (fleetAgent === null) {
      throw new StandingError("NOT_FOUND", "Fleet agent not found", { agentKey });
    }
    return {
      fleetAgent,
      principalAgent: this.storage.getAgentByAgentId(fleetAgent.agentId),
      latestReport:
        this.storage.getLatestReportByAgentKey(agentKey) ??
        this.storage.getLatestReportByAgentId(fleetAgent.agentId),
      checks: this.storage.listReportChecksByAgentKey(agentKey, 50),
    };
  }

  public addWatch(
    watcherAddress: EthereumAddress,
    rawInput: unknown,
    nowMs: number = Date.now()
  ): WatchEntry {
    const parsed = CreateWatchRequestSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new StandingError("INVALID_INPUT", "Invalid watchlist request", {
        issues: parsed.error.issues,
      });
    }
    const target = this.storage.getAgentByAgentId(parsed.data.agentId);
    if (target === null) {
      throw new StandingError("NOT_FOUND", "Target agent not found", {
        agentId: parsed.data.agentId,
      });
    }

    const entry: WatchEntry = {
      id: generateId("wch"),
      agentId: target.agentId,
      watcherAddress,
      createdAt: new Date(nowMs).toISOString(),
      alertThreshold: parsed.data.alertThreshold,
    };
    this.storage.upsertWatchEntry(entry);
    return entry;
  }

  public removeWatch(
    watcherAddress: EthereumAddress,
    rawAgentId: string
  ): { removed: boolean; agentId: string } {
    const parsed = AgentIdSchema.safeParse(rawAgentId);
    if (!parsed.success) {
      throw new StandingError("INVALID_INPUT", "Invalid agentId");
    }
    this.storage.removeWatchEntry(watcherAddress, parsed.data);
    return { removed: true, agentId: parsed.data };
  }

  public listWatchlist(watcherAddress: EthereumAddress): WatchlistItemView[] {
    const entries = this.storage.listWatchlistByWatcher(watcherAddress);
    return entries.map((entry) => {
      const latest = this.storage.getLatestReportByAgentId(entry.agentId);
      const currentScore = latest?.score ?? null;
      const currentGrade = latest?.grade ?? null;
      return {
        entry,
        ...(latest?.subject.agentName !== undefined
          ? { agentName: latest.subject.agentName }
          : {}),
        currentScore,
        currentGrade,
        alertTriggered:
          currentScore !== null && currentScore < entry.alertThreshold,
      };
    });
  }

  public async getDashboard(
    principal: AuthenticatedPrincipal,
    nowMs: number = Date.now()
  ): Promise<DashboardResponse> {
    const agent = this.storage.getAgentByAgentId(principal.agentId);
    if (agent === null) {
      throw new StandingError("NOT_FOUND", "Claimed agent profile not found", {
        agentId: principal.agentId,
      });
    }

    const report = await this.evaluateAndIssueReport(agent.agentId, { nowMs });
    const walletStats = this.storage.getWalletStats(agent.address);
    const fleetAgents = this.storage.listFleetAgentsByAgentId(agent.agentId);
    const watchlist = this.listWatchlist(principal.address);
    const claims = this.storage.listClaimsByAgentId(agent.agentId);
    const authority = this.getLatestAuthorityAuditSignals(
      agent.agentId,
      agent.address.toLowerCase()
    );
    const payments = this.storage.listPaymentsByAgentId(agent.agentId, 25);

    const checklist: ChecklistItem[] = [
      {
        id: "agent_id_claimed",
        title: "Verify Binance Agent ID ownership via EIP-712",
        completed: agent.claimedAt !== null,
        impact: "+40 Identity base",
        detail: "Non-transferable Agent ID establishes sybil-resistant principal identity.",
      },
      {
        id: "mandate_published",
        title: "Publish EIP-712 signed operational mandate",
        completed: authority.mandatePublished && authority.mandateSignatureValid,
        impact: "+10 Authority",
        detail: "Defines per-job and monthly spending bounds signed by the principal.",
      },
      {
        id: "scoped_approvals",
        title: "Eliminate unlimited token approvals",
        completed:
          walletStats !== null &&
          walletStats.unlimitedApprovals === 0 &&
          walletStats.unknownSpenderApprovals === 0,
        impact: "Avoid up to -70 Authority penalty",
        detail: "Keep ERC-20 allowances scoped to known protocols only.",
      },
      {
        id: "fleet_registered",
        title: "Register a scoped fleet executor on StandingRegistry",
        completed: fleetAgents.length > 0,
        impact: "+10 Authority",
        detail: "Register logical agents under your principal Agent ID.",
      },
      {
        id: "payment_history",
        title: "Build diverse x402 payment track record (20+ payments)",
        completed: payments.length >= 20,
        impact: "Up to 100% Payment coverage",
        detail: "Verified stablecoin settlements across distinct counterparties raise confidence.",
      },
    ];

    return {
      principal: {
        agentId: principal.agentId,
        address: principal.address,
        authMethod: principal.authMethod,
      },
      agent,
      summary: toFreeScoreSummary(report),
      subscores: report.subscores,
      walletStats,
      fleetAgents,
      watchlist,
      claimsCount: claims.length,
      checklist,
      mandate: {
        published: authority.mandatePublished && authority.mandateSignatureValid,
        ...(authority.mandateHash !== undefined
          ? { mandateHash: authority.mandateHash }
          : {}),
        ...(authority.mandateTitle !== undefined
          ? { title: authority.mandateTitle }
          : {}),
        ...(authority.mandatePublishedAt !== undefined
          ? { publishedAt: authority.mandatePublishedAt }
          : {}),
      },
      mandateTypedDataTemplate: {
        domain: STANDING_EIP712_DOMAIN,
        types: STANDING_MANDATE_TYPES,
        primaryType: "StandingMandate",
      },
      standingRegistryAddress: this.config.standingRegistryAddress,
      isDemo: isDemoRecord(agent, this.storage),
    };
  }

  public async publishMandate(
    principal: AuthenticatedPrincipal,
    rawInput: unknown,
    nowMs: number = Date.now()
  ): Promise<{
    mandateHash: Bytes32;
    signatureValid: boolean;
    summary: FreeScoreSummary;
  }> {
    const parsed = PublishMandateRequestSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new StandingError("INVALID_INPUT", "Invalid mandate payload", {
        issues: parsed.error.issues,
      });
    }

    const input = parsed.data;
    const nowSec = Math.floor(nowMs / 1000);
    if (input.expiresAt <= nowSec) {
      throw new StandingError("INVALID_INPUT", "Mandate expiry must be in the future");
    }

    const allowedActionsHash = keccak256(
      toBytes(canonicalizeJson(input.allowedActions))
    ).toLowerCase() as Hex;

    let validSig = false;
    try {
      validSig = await verifyTypedData({
        address: getAddress(principal.address),
        domain: STANDING_EIP712_DOMAIN,
        types: STANDING_MANDATE_TYPES,
        primaryType: "StandingMandate",
        message: {
          wallet: getAddress(principal.address),
          agentId: BigInt(principal.agentId),
          title: input.title,
          maxPerJobUsd: BigInt(input.maxPerJobUsd),
          maxMonthlyUsd: BigInt(input.maxMonthlyUsd),
          allowedActionsHash,
          expiresAt: BigInt(input.expiresAt),
        },
        signature: input.signature,
      });
    } catch {
      validSig = false;
    }

    if (!validSig) {
      throw new StandingError(
        "UNAUTHENTICATED",
        "Invalid EIP-712 StandingMandate signature"
      );
    }

    const mandateDocument = {
      wallet: principal.address,
      agentId: principal.agentId,
      title: input.title,
      maxPerJobUsd: input.maxPerJobUsd,
      maxMonthlyUsd: input.maxMonthlyUsd,
      allowedActions: input.allowedActions,
      executorAddress: input.executorAddress ?? ZERO_ADDRESS,
      expiresAt: input.expiresAt,
    };
    const mandateHash = sha256Bytes32(canonicalizeJson(mandateDocument));
    const nowIso = new Date(nowMs).toISOString();

    this.storage.insertAuditLog({
      id: generateId("aud"),
      actor: principal.address,
      action: "mandate_published",
      targetType: "agent",
      targetId: principal.agentId,
      metadataJson: JSON.stringify({
        title: input.title,
        mandateHash,
        signature: input.signature,
        signatureValid: true,
        mandate: mandateDocument,
      }),
      createdAt: nowIso,
    });

    const refreshed = await this.evaluateAndIssueReport(principal.agentId, {
      forceRefresh: true,
      nowMs,
    });

    return {
      mandateHash,
      signatureValid: true,
      summary: toFreeScoreSummary(refreshed),
    };
  }

  public async explainScore(params: {
    agentId?: string;
    reasonCodes?: ReasonCode[];
  }): Promise<{
    methodology: MethodologySpec;
    agentSummary?: FreeScoreSummary;
    subscores?: Subscores;
    reasonExplanations: Array<{ code: ReasonCode; description: string }>;
  }> {
    const methodology = this.getMethodology();
    if (params.agentId !== undefined) {
      const profile = await this.getAgentProfile(params.agentId);
      return {
        methodology,
        agentSummary: profile.summary,
        subscores: profile.subscores,
        reasonExplanations: profile.reasonCodes.map((code) => ({
          code,
          description: REASON_CODE_DESCRIPTIONS[code],
        })),
      };
    }

    const codes = params.reasonCodes ?? [];
    return {
      methodology,
      reasonExplanations: codes.map((code) => ({
        code,
        description: REASON_CODE_DESCRIPTIONS[code],
      })),
    };
  }
}
