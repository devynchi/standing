import { z } from "zod";
import {
  BSC_CHAIN_ID,
  BSC_USDT_CONTRACT,
  GRADES,
  MAX_EVIDENCE_ITEMS,
  MAX_KEYRING_KEYS,
  MAX_LINKED_ADDRESSES,
  MAX_LIST_LIMIT,
  MAX_PAYMENTS_PER_SCORE,
  MAX_POLICY_ALLOWED_PURPOSES,
  MAX_POLICY_BLOCKED_ADDRESSES,
  MAX_PREFLIGHT_AMOUNT_USD,
  MAX_PREFLIGHT_PURPOSE_LENGTH,
  MAX_PREFLIGHT_REASONS,
  MAX_REASON_CODES,
  METHODOLOGY_VERSION,
  PREFLIGHT_RECEIPT_TTL_SECONDS,
  REASON_CODES,
  STANDING_CREDENTIAL_VERSION,
  STANDING_KEYS_VERSION,
  STANDING_POLICY_VERSION,
  STANDING_PREFLIGHT_VERSION,
  STANDING_REPORT_VERSION,
  STANDING_SERVICE_DESCRIPTOR_VERSION,
} from "./constants.js";
import { STANDING_ERROR_CODES } from "./errors.js";

const ADDRESS_REGEX = /^0x[0-9a-fA-F]{40}$/;
const BYTES32_REGEX = /^0x[0-9a-fA-F]{64}$/;
const HEX_SIGNATURE_REGEX = /^0x[0-9a-fA-F]+$/;
const NUMERIC_ID_REGEX = /^\d+$/;
const SHA256_PREFIXED_REGEX = /^sha256:[0-9a-f]{64}$/;
const REPORT_HASH_FLEX_REGEX = /^(?:sha256:|0x|0X)?([0-9a-fA-F]{64})$/;
const ZERO_HEX_64 = "0".repeat(64);

export const NormalizedReportHashSchema = z
  .string()
  .regex(REPORT_HASH_FLEX_REGEX, "Invalid reportHash")
  .transform((v) => {
    const hex = v.startsWith("sha256:")
      ? v.slice(7)
      : v.startsWith("0x") || v.startsWith("0X")
        ? v.slice(2)
        : v;
    return hex.toLowerCase();
  })
  .refine((hex) => hex !== ZERO_HEX_64, "reportHash must be non-zero")
  .transform((hex) => "sha256:" + hex);

export const EthereumAddressSchema = z
  .string()
  .regex(ADDRESS_REGEX, "Invalid EVM address")
  .transform((v) => v.toLowerCase() as `0x${string}`);

export const Bytes32Schema = z
  .string()
  .regex(BYTES32_REGEX, "Invalid bytes32 hex")
  .transform((v) => v.toLowerCase() as `0x${string}`);

export const TxHashSchema = Bytes32Schema;

export const HexSignatureSchema = z
  .string()
  .min(4)
  .max(514)
  .regex(HEX_SIGNATURE_REGEX, "Invalid hex signature")
  .transform((v) => v as `0x${string}`);

export const AgentIdSchema = z
  .string()
  .min(1)
  .max(78)
  .regex(NUMERIC_ID_REGEX, "Invalid uint256 agentId");

export const IsoTimestampSchema = z
  .string()
  .datetime({ offset: true });

export const GradeSchema = z.enum(GRADES);
export const ReasonCodeSchema = z.enum(REASON_CODES);
export const StandingErrorCodeSchema = z.enum(STANDING_ERROR_CODES);

export const AgentStatusSchema = z.enum([
  "unclaimed",
  "claimed",
  "flagged",
  "suspended",
]);

export const FleetAgentStatusSchema = z.enum([
  "pending",
  "active",
  "paused",
  "flagged",
  "retired",
]);

export const ConductEventTypeSchema = z.enum([
  "interaction",
  "dispute_opened",
  "dispute_resolved",
  "slash",
  "refund",
  "failure",
]);

export const ConductSeveritySchema = z.enum([
  "low",
  "medium",
  "high",
  "critical",
]);

export const AgentRecordSchema = z.object({
  id: z.string().min(1).max(128),
  agentId: AgentIdSchema,
  address: EthereumAddressSchema,
  tokenUri: z.string().max(1024).nullable(),
  claimedAt: IsoTimestampSchema.nullable(),
  firstSeenBlock: z.number().int().nonnegative(),
  status: AgentStatusSchema,
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
});

export const AgentAddressRecordSchema = z.object({
  address: EthereumAddressSchema,
  agentId: AgentIdSchema,
  verifiedAt: IsoTimestampSchema,
  isPrimary: z.boolean(),
});

export const FleetProfilePayloadSchema = z.object({
  name: z.string().min(1).max(128),
  description: z.string().max(1024).default(""),
  capabilities: z.array(z.string().min(1).max(64)).max(32).default([]),
  endpointUrl: z.string().max(512).optional(),
  executorAddress: EthereumAddressSchema.optional(),
  mandateHash: Bytes32Schema.optional(),
  version: z.string().min(1).max(32).default("1"),
});

export const FleetAgentRecordSchema = z.object({
  agentKey: Bytes32Schema,
  agentId: AgentIdSchema,
  principal: EthereumAddressSchema,
  salt: Bytes32Schema,
  name: z.string().min(1).max(128),
  description: z.string().max(1024),
  profileJson: z.string().max(16384),
  profileHash: Bytes32Schema,
  registerTxHash: TxHashSchema.nullable(),
  registeredAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
  status: FleetAgentStatusSchema,
});

export const WalletStatsSchema = z.object({
  address: EthereumAddressSchema,
  txCount: z.number().int().nonnegative(),
  firstTxAt: IsoTimestampSchema.nullable(),
  lastTxAt: IsoTimestampSchema.nullable(),
  uniqueCounterparties: z.number().int().nonnegative(),
  inboundUsd: z.number().finite().nonnegative(),
  outboundUsd: z.number().finite().nonnegative(),
  approvalCount: z.number().int().nonnegative(),
  unlimitedApprovals: z.number().int().nonnegative(),
  unknownSpenderApprovals: z.number().int().nonnegative(),
  updatedAt: IsoTimestampSchema,
});

export const PaymentRecordSchema = z.object({
  id: z.string().min(1).max(128),
  txHash: TxHashSchema,
  chainId: z.number().int().positive(),
  asset: EthereumAddressSchema,
  fromAddress: EthereumAddressSchema,
  toAddress: EthereumAddressSchema,
  amount: z.string().min(1).max(78),
  blockNumber: z.number().int().nonnegative(),
  timestamp: IsoTimestampSchema,
  source: z.string().min(1).max(64),
  agentId: AgentIdSchema.nullable(),
});

export const ConductEventRecordSchema = z.object({
  id: z.string().min(1).max(128),
  agentId: AgentIdSchema,
  type: ConductEventTypeSchema,
  severity: ConductSeveritySchema,
  source: z.string().min(1).max(64),
  sourceRef: z.string().max(256),
  occurredAt: IsoTimestampSchema,
  metadataJson: z.string().max(8192),
});

export const PerformanceSnapshotRecordSchema = z.object({
  id: z.string().min(1).max(128),
  agentId: AgentIdSchema,
  source: z.string().min(1).max(64),
  windowStart: IsoTimestampSchema,
  windowEnd: IsoTimestampSchema,
  pnlUsd: z.number().finite(),
  volumeUsd: z.number().finite().nonnegative(),
  maxDrawdownBps: z.number().int().min(0).max(10000),
  trades: z.number().int().nonnegative(),
  verified: z.boolean(),
  updatedAt: IsoTimestampSchema,
});

export const IdentityStatsSchema = z.object({
  agentIdVerified: z.boolean(),
  agentIdAgeDays: z.number().finite().nonnegative(),
  walletAgeDays: z.number().finite().nonnegative(),
  linkedAddresses: z.number().int().nonnegative().max(MAX_LINKED_ADDRESSES),
  multipleAgentIds: z.boolean().default(false),
});

export const AuthorityStatsSchema = z.object({
  approvalDataAvailable: z.boolean(),
  unlimitedApprovals: z.number().int().nonnegative(),
  unknownSpenderApprovals: z.number().int().nonnegative(),
  mandatePublished: z.boolean(),
  mandateSignatureValid: z.boolean(),
  scopedExecutorDelegation: z.boolean(),
  revokedExecutorCleanly: z.boolean(),
});

export const ConductStatsSchema = z.object({
  completedInteractions: z.number().int().nonnegative(),
  activeDisputes: z.number().int().nonnegative(),
  confirmedSlashes90d: z.number().int().nonnegative(),
  refunds90d: z.number().int().nonnegative(),
  failures90d: z.number().int().nonnegative(),
  cleanDays: z.number().finite().nonnegative(),
});

export const SybilPaymentSampleSchema = z.object({
  fromAddress: EthereumAddressSchema,
  toAddress: EthereumAddressSchema,
  amountUsd: z.number().finite().nonnegative(),
  timestampSec: z.number().int().nonnegative(),
  failed: z.boolean().default(false),
});

export const PaymentStatsSchema = z.object({
  volumeUsd: z.number().finite().nonnegative(),
  paymentCount: z.number().int().nonnegative(),
  uniqueCounterparties: z.number().int().nonnegative(),
  lastPaymentAt: IsoTimestampSchema.nullable(),
  failureRate: z.number().finite().min(0).max(1),
  top2CounterpartyVolumeShare: z.number().finite().min(0).max(1).optional(),
  top2CounterpartyCountShare: z.number().finite().min(0).max(1).optional(),
  burstPaymentShare: z.number().finite().min(0).max(1).optional(),
  sybilSuspected: z.boolean().optional(),
});

export const PerformanceStatsSchema = z.object({
  verified: z.boolean(),
  annualizedReturnPct: z.number().finite(),
  maxDrawdownPct: z.number().finite().min(0).max(100),
  profitableMonths: z.number().int().nonnegative(),
});

export const ScoringEvidenceInputSchema = z.object({
  subjectAddress: EthereumAddressSchema,
  linkedAddresses: z.array(EthereumAddressSchema).max(MAX_LINKED_ADDRESSES).default([]),
  identity: IdentityStatsSchema,
  authority: AuthorityStatsSchema,
  conduct: ConductStatsSchema,
  payment: PaymentStatsSchema,
  paymentSamples: z.array(SybilPaymentSampleSchema).max(MAX_PAYMENTS_PER_SCORE).optional(),
  performance: PerformanceStatsSchema,
  sanctionsHit: z.boolean().default(false),
  lastIndexedAt: IsoTimestampSchema,
  evaluatedAt: IsoTimestampSchema,
});

export const SubscoresSchema = z.object({
  identity: z.number().int().min(0).max(100),
  authority: z.number().int().min(0).max(100),
  conduct: z.number().int().min(0).max(100),
  payment: z.number().int().min(0).max(100),
  performance: z.number().int().min(0).max(100),
});

export const CoverageSchema = z.object({
  identity: z.number().int().min(0).max(100),
  authority: z.number().int().min(0).max(100),
  conduct: z.number().int().min(0).max(100),
  payment: z.number().int().min(0).max(100),
});

export const ExposureLimitSchema = z.object({
  perJobUsd: z.number().int().nonnegative(),
  monthlyUsd: z.number().int().nonnegative(),
  currency: z.literal("USD").default("USD"),
});

export const EvidenceItemSchema = z.object({
  type: z.string().min(1).max(64),
  ref: z.string().min(1).max(256),
  observedAt: IsoTimestampSchema,
});

export const DataFreshnessSchema = z.object({
  lastIndexedBlock: z.number().int().nonnegative(),
  lastIndexedAt: IsoTimestampSchema,
});

export const ReportSignatureSchema = z.object({
  alg: z.literal("Ed25519"),
  kid: z.string().min(1).max(128),
  value: z.string().min(1).max(512),
});

export const OnchainAnchorSchema = z.object({
  contract: EthereumAddressSchema,
  txHash: TxHashSchema,
  blockNumber: z.number().int().nonnegative(),
  agentKey: Bytes32Schema,
});

export const ReportSubjectSchema = z.object({
  agentId: AgentIdSchema,
  address: EthereumAddressSchema,
  agentName: z.string().min(1).max(128).optional(),
  agentKey: Bytes32Schema.optional(),
  principal: EthereumAddressSchema.optional(),
});

export const UnsignedReportV1Schema = z.object({
  version: z.literal(STANDING_REPORT_VERSION),
  reportId: z.string().min(1).max(128),
  subject: ReportSubjectSchema,
  issuedAt: IsoTimestampSchema,
  expiresAt: IsoTimestampSchema,
  methodologyVersion: z.string().min(1).max(64).default(METHODOLOGY_VERSION),
  score: z.number().int().min(300).max(850),
  grade: GradeSchema,
  confidence: z.number().int().min(0).max(100),
  exposureLimit: ExposureLimitSchema,
  subscores: SubscoresSchema,
  reasonCodes: z.array(ReasonCodeSchema).max(MAX_REASON_CODES),
  evidence: z.array(EvidenceItemSchema).max(MAX_EVIDENCE_ITEMS),
  dataFreshness: DataFreshnessSchema,
  disclaimer: z.string().min(1).max(512),
});

export const ReportV1Schema = UnsignedReportV1Schema.extend({
  reportHash: z.string().regex(SHA256_PREFIXED_REGEX, "Invalid sha256 reportHash"),
  signature: ReportSignatureSchema,
  onchainAnchor: OnchainAnchorSchema.optional(),
  ipfsCid: z.string().min(1).max(128).optional(),
});

export const FreeScoreSummarySchema = z.object({
  agentId: AgentIdSchema,
  address: EthereumAddressSchema,
  agentKey: Bytes32Schema.optional(),
  agentName: z.string().min(1).max(128).optional(),
  score: z.number().int().min(300).max(850),
  grade: GradeSchema,
  confidence: z.number().int().min(0).max(100),
  exposureLimit: z.object({
    perJobUsd: z.number().int().nonnegative(),
    monthlyUsd: z.number().int().nonnegative(),
  }),
  reasonCodes: z.array(ReasonCodeSchema).max(MAX_REASON_CODES),
  updatedAt: IsoTimestampSchema,
  reportUrl: z.string().min(1).max(256),
  onchainAnchor: OnchainAnchorSchema.optional(),
});

export const ReportVerifyRequestSchema = z.object({
  report: ReportV1Schema,
});

export const ReportVerifyResultSchema = z.object({
  valid: z.boolean(),
  reason: z.string().max(256).optional(),
  reportHash: z.string().max(128).optional(),
  verifiedAt: IsoTimestampSchema,
});

export const ClaimNonceRequestSchema = z.object({
  address: EthereumAddressSchema,
  agentId: AgentIdSchema.optional(),
});

export const ClaimNonceResponseSchema = z.object({
  address: EthereumAddressSchema,
  agentId: AgentIdSchema,
  nonce: z.string().min(16).max(128),
  issuedAt: z.number().int().positive(),
  expiresAt: z.number().int().positive(),
  typedData: z.object({
    domain: z.object({
      name: z.literal("Standing"),
      version: z.literal("1"),
      chainId: z.literal(56),
      verifyingContract: EthereumAddressSchema,
    }),
    types: z.object({
      LinkAgent: z.array(
        z.object({
          name: z.string(),
          type: z.string(),
        })
      ),
    }),
    primaryType: z.literal("LinkAgent"),
    message: z.object({
      wallet: EthereumAddressSchema,
      agentId: z.string(),
      nonce: z.string(),
      issuedAt: z.string(),
      expiresAt: z.string(),
    }),
  }),
  onchainRegister: z
    .object({
      required: z.boolean(),
      alreadyRegistered: z.boolean(),
      contract: EthereumAddressSchema,
      functionName: z.literal("registerAgent"),
      agentKey: Bytes32Schema,
      salt: Bytes32Schema,
      profileHash: Bytes32Schema,
      calldata: HexSignatureSchema,
    })
    .optional(),
});

export const ClaimVerifyRequestSchema = z.object({
  address: EthereumAddressSchema,
  agentId: AgentIdSchema,
  nonce: z.string().min(16).max(128),
  issuedAt: z.coerce.number().int().positive(),
  expiresAt: z.coerce.number().int().positive(),
  signature: HexSignatureSchema,
  handoffId: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  registerTxHash: TxHashSchema.optional(),
});

export const ClaimVerifyResponseSchema = z.object({
  claimed: z.boolean(),
  agentId: AgentIdSchema,
  address: EthereumAddressSchema,
  apiKey: z.string().min(16).max(256),
  sessionExpiresAt: IsoTimestampSchema,
  primaryAgentKey: Bytes32Schema.optional(),
  registerTxHash: TxHashSchema.nullable().optional(),
});

export const ClaimRecordSchema = z.object({
  id: z.string().min(1).max(128),
  address: EthereumAddressSchema,
  agentId: AgentIdSchema,
  nonce: z.string().min(16).max(128),
  typedDataHash: Bytes32Schema,
  signature: HexSignatureSchema,
  issuedAt: IsoTimestampSchema,
  expiresAt: IsoTimestampSchema,
  usedAt: IsoTimestampSchema,
});

export const NonceRecordSchema = z.object({
  address: EthereumAddressSchema,
  nonce: z.string().min(16).max(128),
  expiresAt: IsoTimestampSchema,
  usedAt: IsoTimestampSchema.nullable(),
});

export const ApiKeyRecordSchema = z.object({
  id: z.string().min(1).max(128),
  agentId: AgentIdSchema,
  address: EthereumAddressSchema,
  keyHash: z.string().length(64),
  keyPrefix: z.string().min(4).max(24),
  createdAt: IsoTimestampSchema,
  revokedAt: IsoTimestampSchema.nullable(),
  lastUsedAt: IsoTimestampSchema.nullable(),
});

export const X402AcceptOptionSchema = z.object({
  scheme: z.literal("exact"),
  network: z.literal("bsc"),
  maxAmountRequired: z.string().regex(NUMERIC_ID_REGEX),
  resource: z.string().min(1).max(512),
  description: z.string().min(1).max(256),
  mimeType: z.string().min(1).max(128),
  payTo: EthereumAddressSchema,
  maxTimeoutSeconds: z.number().int().positive().max(3600),
  asset: EthereumAddressSchema,
  extra: z.object({
    name: z.string().min(1).max(64),
    version: z.string().min(1).max(32),
    reportId: z.string().min(1).max(128).optional(),
  }),
});

export const X402ChallengeSchema = z.object({
  x402Version: z.literal(1),
  accepts: z.array(X402AcceptOptionSchema).min(1).max(8),
});

export const PaymentProofSchema = z.object({
  x402Version: z.literal(1).default(1),
  scheme: z.literal("exact").default("exact"),
  network: z.literal("bsc").default("bsc"),
  txHash: TxHashSchema,
  payer: EthereumAddressSchema,
  asset: EthereumAddressSchema,
  amount: z.string().regex(NUMERIC_ID_REGEX),
  payTo: EthereumAddressSchema.optional(),
  chainId: z.number().int().positive().optional(),
});

export const ReportPurchaseRecordSchema = z.object({
  id: z.string().min(1).max(128),
  reportId: z.string().min(1).max(128),
  payerAddress: EthereumAddressSchema,
  txHash: TxHashSchema,
  amount: z.string().regex(NUMERIC_ID_REGEX),
  purchasedAt: IsoTimestampSchema,
});

export const ReportCheckRecordSchema = z.object({
  id: z.string().min(1).max(128),
  agentKey: Bytes32Schema,
  reportHash: NormalizedReportHashSchema,
  checkerAddress: EthereumAddressSchema,
  txHash: TxHashSchema,
  logIndex: z.number().int().nonnegative().default(0),
  blockNumber: z.number().int().nonnegative(),
  checkedAt: IsoTimestampSchema,
});

export const WatchEntrySchema = z.object({
  id: z.string().min(1).max(128),
  agentId: AgentIdSchema,
  watcherAddress: EthereumAddressSchema,
  createdAt: IsoTimestampSchema,
  alertThreshold: z.number().int().min(300).max(850),
});

export const CreateWatchRequestSchema = z.object({
  agentId: AgentIdSchema,
  alertThreshold: z.number().int().min(300).max(850).default(600),
});

export const StatsProofEntrySchema = z.object({
  address: EthereumAddressSchema,
  agentId: AgentIdSchema.nullable(),
  interactionType: z.enum(["claim", "register_agent", "report_purchase", "report_check"]),
  txHash: TxHashSchema.nullable(),
  observedAt: IsoTimestampSchema,
});

export const StatsProofSchema = z.object({
  generatedAt: IsoTimestampSchema,
  uniqueAgentIdHolders: z.number().int().nonnegative(),
  uniqueClaimants: z.number().int().nonnegative(),
  uniquePayers: z.number().int().nonnegative(),
  uniqueRegistrants: z.number().int().nonnegative(),
  uniqueCheckers: z.number().int().nonnegative(),
  totalAgents: z.number().int().nonnegative(),
  totalFleetAgents: z.number().int().nonnegative(),
  totalReportsIssued: z.number().int().nonnegative(),
  totalReportsSold: z.number().int().nonnegative(),
  totalPaymentVolumeUsd: z.number().finite().nonnegative(),
  proofs: z.array(StatsProofEntrySchema).max(MAX_LIST_LIMIT),
});

export const MethodologySpecSchema = z.object({
  version: z.string().min(1).max(64),
  scoreRange: z.object({
    min: z.number().int(),
    max: z.number().int(),
  }),
  weights: z.object({
    identity: z.number(),
    authority: z.number(),
    conduct: z.number(),
    payment: z.number(),
  }),
  performanceBonusRange: z.object({
    min: z.number(),
    max: z.number(),
  }),
  gradeThresholds: z.array(
    z.object({
      grade: GradeSchema,
      minScore: z.number().int(),
      baseExposureUsd: z.number().int(),
    })
  ),
  hardStops: z.array(z.string()),
  freshnessPolicy: z.object({
    staleAfterDays: z.number().int(),
    staleConfidencePenalty: z.number().int(),
    expiredAfterDays: z.number().int(),
    reportTtlSeconds: z.number().int(),
  }),
  antiGamingRules: z.array(z.string()),
  reasonCodes: z.array(
    z.object({
      code: ReasonCodeSchema,
      description: z.string(),
    })
  ),
  disclaimer: z.string(),
});

export const SanctionRecordSchema = z.object({
  address: EthereumAddressSchema,
  reason: z.string().min(1).max(512),
  addedAt: IsoTimestampSchema,
});

export const IndexerCheckpointSchema = z.object({
  name: z.string().min(1).max(128),
  lastBlock: z.number().int().nonnegative(),
  lastAt: IsoTimestampSchema,
});

export const AuditLogRecordSchema = z.object({
  id: z.string().min(1).max(128),
  actor: z.string().min(1).max(128),
  action: z.string().min(1).max(128),
  targetType: z.string().min(1).max(64),
  targetId: z.string().min(1).max(128),
  metadataJson: z.string().max(8192),
  createdAt: IsoTimestampSchema,
});

export const StandingPublicKeyEntrySchema = z.object({
  kid: z.string().min(1).max(128),
  alg: z.literal("Ed25519"),
  publicKeyPem: z.string().min(1).max(2048),
  publicKeyBase64: z.string().min(1).max(512),
  validFrom: IsoTimestampSchema,
  validUntil: IsoTimestampSchema,
  status: z.enum(["active", "retired"]),
});

export const StandingKeysDocumentSchema = z.object({
  version: z.literal(STANDING_KEYS_VERSION),
  updatedAt: IsoTimestampSchema,
  keys: z.array(StandingPublicKeyEntrySchema).min(1).max(MAX_KEYRING_KEYS),
});

export const StandingErrorSchema = z.object({
  error: z.object({
    code: StandingErrorCodeSchema,
    message: z.string(),
    details: z.record(z.unknown()).optional(),
  }),
});

export const ListAgentsQuerySchema = z.object({
  minScore: z.coerce.number().int().min(300).max(850).optional(),
  maxScore: z.coerce.number().int().min(300).max(850).optional(),
  grade: GradeSchema.optional(),
  status: AgentStatusSchema.optional(),
  search: z.string().max(128).optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIST_LIMIT).default(25),
  offset: z.coerce.number().int().min(0).max(10000).default(0),
});

export const PreflightDecisionSchema = z.enum(["allow", "cap", "deny"]);

export const PreflightMandateStatusSchema = z.enum([
  "none",
  "matched",
  "capped",
  "denied_action",
  "expired",
]);

export const PreflightRequestSchema = z.object({
  agentId: z.string().min(1).max(128),
  amountUsd: z.number().finite().min(0).max(MAX_PREFLIGHT_AMOUNT_USD),
  purpose: z.string().min(1).max(MAX_PREFLIGHT_PURPOSE_LENGTH),
  requester: EthereumAddressSchema.optional(),
});

export const PreflightSubjectSchema = z.object({
  agentId: AgentIdSchema,
  address: EthereumAddressSchema,
  agentKey: Bytes32Schema.optional(),
  principal: EthereumAddressSchema.optional(),
});

export const PreflightReceiptSchema = z.object({
  version: z.literal(STANDING_PREFLIGHT_VERSION),
  receiptId: z.string().min(1).max(128),
  nonce: z.string().min(1).max(128),
  requester: EthereumAddressSchema.nullable(),
  subject: PreflightSubjectSchema,
  decision: PreflightDecisionSchema,
  amountUsd: z.number().finite().min(0).max(MAX_PREFLIGHT_AMOUNT_USD),
  approvedUsd: z.number().finite().min(0).max(MAX_PREFLIGHT_AMOUNT_USD),
  perJobUsd: z.number().finite().min(0),
  monthlyUsd: z.number().finite().min(0),
  confidence: z.number().int().min(0).max(100),
  coldStart: z.boolean(),
  mandateStatus: PreflightMandateStatusSchema,
  mandateHash: Bytes32Schema.nullable(),
  purpose: z.string().min(1).max(MAX_PREFLIGHT_PURPOSE_LENGTH),
  reportId: z.string().min(1).max(128),
  reportHash: z.string().regex(SHA256_PREFIXED_REGEX),
  reasons: z.array(ReasonCodeSchema).max(MAX_PREFLIGHT_REASONS),
  issuedAt: IsoTimestampSchema,
  expiresAt: IsoTimestampSchema,
  signature: ReportSignatureSchema,
});

export const StandingCredentialBodySchema = z.object({
  version: z.literal(STANDING_CREDENTIAL_VERSION),
  subject: PreflightSubjectSchema,
  score: z.number().int().min(300).max(850),
  grade: GradeSchema,
  confidence: z.number().int().min(0).max(100),
  exposureLimit: ExposureLimitSchema,
  methodologyVersion: z.string().min(1).max(64),
  reportId: z.string().min(1).max(128),
  reportHash: z.string().regex(SHA256_PREFIXED_REGEX),
  anchor: OnchainAnchorSchema.nullable(),
  issuedAt: IsoTimestampSchema,
  expiresAt: IsoTimestampSchema,
});

export const StandingCredentialSchema = StandingCredentialBodySchema.extend({
  signature: ReportSignatureSchema,
});

export const StandingServiceDescriptorSchema = z.object({
  version: z.literal(STANDING_SERVICE_DESCRIPTOR_VERSION),
  name: z.string().min(1).max(64),
  description: z.string().min(1).max(512),
  updatedAt: IsoTimestampSchema,
  chains: z.array(z.number().int().positive()).min(1).max(8),
  api: z.object({
    baseUrl: z.string().url().max(512),
    preflight: z.string().min(1).max(128),
    preflightVerify: z.string().min(1).max(128),
    credential: z.string().min(1).max(128),
    credentialVerify: z.string().min(1).max(128),
    policyEvaluate: z.string().min(1).max(128),
    score: z.string().min(1).max(128),
    report: z.string().min(1).max(128),
    reportById: z.string().min(1).max(128),
    stats: z.string().min(1).max(128),
    principalCredit: z.string().min(1).max(128),
    mcp: z.string().min(1).max(128),
    keys: z.string().min(1).max(128),
    llms: z.string().min(1).max(128),
  }),
  pricing: z.object({
    reportUsdtUnits: z.string().min(1).max(64),
    asset: EthereumAddressSchema,
    payTo: EthereumAddressSchema,
  }),
  registry: z.object({
    address: EthereumAddressSchema.nullable(),
    chainId: z.number().int().positive(),
  }),
  auth: z.object({
    reads: z.string().min(1).max(64),
    writes: z.string().min(1).max(64),
    paid: z.string().min(1).max(64),
  }),
});

export const WalletPolicySchema = z.object({
  version: z.literal(STANDING_POLICY_VERSION),
  policyId: z.string().min(1).max(128),
  maxTxUsd: z.number().finite().min(0).max(MAX_PREFLIGHT_AMOUNT_USD),
  minConfidence: z.number().int().min(0).max(100).default(40),
  allowedPurposes: z
    .array(z.string().min(1).max(MAX_PREFLIGHT_PURPOSE_LENGTH))
    .max(MAX_POLICY_ALLOWED_PURPOSES)
    .default([]),
  blockedAddresses: z
    .array(EthereumAddressSchema)
    .max(MAX_POLICY_BLOCKED_ADDRESSES)
    .default([]),
  requireMandateMatch: z.boolean().default(false),
  maxReceiptAgeSeconds: z
    .number()
    .int()
    .min(1)
    .max(PREFLIGHT_RECEIPT_TTL_SECONDS)
    .default(PREFLIGHT_RECEIPT_TTL_SECONDS),
  allowedChainIds: z
    .array(z.number().int().positive())
    .min(1)
    .max(8)
    .default([BSC_CHAIN_ID]),
});

export const WalletTransferIntentSchema = z.object({
  to: EthereumAddressSchema,
  amountUsd: z.number().finite().min(0).max(MAX_PREFLIGHT_AMOUNT_USD),
  purpose: z.string().min(1).max(MAX_PREFLIGHT_PURPOSE_LENGTH),
  chainId: z.number().int().positive().default(BSC_CHAIN_ID),
  asset: EthereumAddressSchema.default(
    BSC_USDT_CONTRACT.toLowerCase() as `0x${string}`
  ),
});

export const WalletPolicyDecisionSchema = z.enum(["approve", "reject"]);

export const WalletPolicyResultSchema = z.object({
  allowed: z.boolean(),
  decision: WalletPolicyDecisionSchema,
  approvedUsd: z.number().finite().min(0).max(MAX_PREFLIGHT_AMOUNT_USD),
  reason: z.string().min(1).max(128),
  policyId: z.string().min(1).max(128),
  receiptId: z.string().min(1).max(128).nullable(),
  reportHash: z.string().regex(SHA256_PREFIXED_REGEX).nullable(),
  evaluatedAt: IsoTimestampSchema,
});

export type AgentId = z.infer<typeof AgentIdSchema>;
export type EthereumAddress = z.infer<typeof EthereumAddressSchema>;
export type Bytes32 = z.infer<typeof Bytes32Schema>;
export type TxHash = z.infer<typeof TxHashSchema>;
export type HexSignature = z.infer<typeof HexSignatureSchema>;
export type AgentStatus = z.infer<typeof AgentStatusSchema>;
export type FleetAgentStatus = z.infer<typeof FleetAgentStatusSchema>;
export type ConductEventType = z.infer<typeof ConductEventTypeSchema>;
export type ConductSeverity = z.infer<typeof ConductSeveritySchema>;
export type AgentRecord = z.infer<typeof AgentRecordSchema>;
export type AgentAddressRecord = z.infer<typeof AgentAddressRecordSchema>;
export type FleetProfilePayload = z.infer<typeof FleetProfilePayloadSchema>;
export type FleetAgentRecord = z.infer<typeof FleetAgentRecordSchema>;
export type WalletStats = z.infer<typeof WalletStatsSchema>;
export type PaymentRecord = z.infer<typeof PaymentRecordSchema>;
export type ConductEventRecord = z.infer<typeof ConductEventRecordSchema>;
export type PerformanceSnapshotRecord = z.infer<typeof PerformanceSnapshotRecordSchema>;
export type IdentityStats = z.infer<typeof IdentityStatsSchema>;
export type AuthorityStats = z.infer<typeof AuthorityStatsSchema>;
export type ConductStats = z.infer<typeof ConductStatsSchema>;
export type SybilPaymentSample = z.infer<typeof SybilPaymentSampleSchema>;
export type PaymentStats = z.infer<typeof PaymentStatsSchema>;
export type PerformanceStats = z.infer<typeof PerformanceStatsSchema>;
export type ScoringEvidenceInput = z.infer<typeof ScoringEvidenceInputSchema>;
export type Subscores = z.infer<typeof SubscoresSchema>;
export type Coverage = z.infer<typeof CoverageSchema>;
export type ExposureLimit = z.infer<typeof ExposureLimitSchema>;
export type EvidenceItem = z.infer<typeof EvidenceItemSchema>;
export type DataFreshness = z.infer<typeof DataFreshnessSchema>;
export type ReportSignature = z.infer<typeof ReportSignatureSchema>;
export type OnchainAnchor = z.infer<typeof OnchainAnchorSchema>;
export type ReportSubject = z.infer<typeof ReportSubjectSchema>;
export type UnsignedReportV1 = z.infer<typeof UnsignedReportV1Schema>;
export type ReportV1 = z.infer<typeof ReportV1Schema>;
export type FreeScoreSummary = z.infer<typeof FreeScoreSummarySchema>;
export type ReportVerifyRequest = z.infer<typeof ReportVerifyRequestSchema>;
export type ReportVerifyResult = z.infer<typeof ReportVerifyResultSchema>;
export type ClaimNonceRequest = z.infer<typeof ClaimNonceRequestSchema>;
export type ClaimNonceResponse = z.infer<typeof ClaimNonceResponseSchema>;
export type ClaimVerifyRequest = z.infer<typeof ClaimVerifyRequestSchema>;
export type ClaimVerifyResponse = z.infer<typeof ClaimVerifyResponseSchema>;
export type ClaimRecord = z.infer<typeof ClaimRecordSchema>;
export type NonceRecord = z.infer<typeof NonceRecordSchema>;
export type ApiKeyRecord = z.infer<typeof ApiKeyRecordSchema>;
export type X402AcceptOption = z.infer<typeof X402AcceptOptionSchema>;
export type X402Challenge = z.infer<typeof X402ChallengeSchema>;
export type PaymentProof = z.infer<typeof PaymentProofSchema>;
export type ReportPurchaseRecord = z.infer<typeof ReportPurchaseRecordSchema>;
export type ReportCheckRecord = z.infer<typeof ReportCheckRecordSchema>;
export type ReportCheckInput = Omit<ReportCheckRecord, "logIndex"> & {
  logIndex?: number;
};
export type WatchEntry = z.infer<typeof WatchEntrySchema>;
export type CreateWatchRequest = z.infer<typeof CreateWatchRequestSchema>;
export type StatsProofEntry = z.infer<typeof StatsProofEntrySchema>;
export type StatsProof = z.infer<typeof StatsProofSchema>;
export type MethodologySpec = z.infer<typeof MethodologySpecSchema>;
export type SanctionRecord = z.infer<typeof SanctionRecordSchema>;
export type IndexerCheckpoint = z.infer<typeof IndexerCheckpointSchema>;
export type AuditLogRecord = z.infer<typeof AuditLogRecordSchema>;
export type StandingPublicKeyEntry = z.infer<typeof StandingPublicKeyEntrySchema>;
export type StandingKeysDocument = z.infer<typeof StandingKeysDocumentSchema>;
export type ListAgentsQuery = z.infer<typeof ListAgentsQuerySchema>;
export type PreflightDecision = z.infer<typeof PreflightDecisionSchema>;
export type PreflightMandateStatus = z.infer<typeof PreflightMandateStatusSchema>;
export type PreflightRequest = z.infer<typeof PreflightRequestSchema>;
export type PreflightSubject = z.infer<typeof PreflightSubjectSchema>;
export type PreflightReceipt = z.infer<typeof PreflightReceiptSchema>;
export type StandingCredentialBody = z.infer<typeof StandingCredentialBodySchema>;
export type StandingCredential = z.infer<typeof StandingCredentialSchema>;
export type StandingServiceDescriptor = z.infer<typeof StandingServiceDescriptorSchema>;
export type WalletPolicy = z.infer<typeof WalletPolicySchema>;
export type WalletTransferIntent = z.infer<typeof WalletTransferIntentSchema>;
export type WalletPolicyDecision = z.infer<typeof WalletPolicyDecisionSchema>;
export type WalletPolicyResult = z.infer<typeof WalletPolicyResultSchema>;
