export const STANDING_REPORT_VERSION = "standing.report.v1" as const;
export const STANDING_KEYS_VERSION = "standing.keys.v1" as const;
export const STANDING_PREFLIGHT_VERSION = "standing.preflight.v1" as const;
export const STANDING_CREDENTIAL_VERSION = "standing.credential.v1" as const;
export const STANDING_SERVICE_DESCRIPTOR_VERSION = "standing.service.v1" as const;
export const STANDING_POLICY_VERSION = "standing.policy.v1" as const;
export const METHODOLOGY_VERSION = "score-v0.1" as const;
export const DEFAULT_DISCLAIMER =
  "Risk information, not investment advice. Scores are opinions based on public data." as const;

export const BSC_CHAIN_ID = 56 as const;
export const BINANCE_AGENT_ID_CONTRACT =
  "0x60b9262456de011f7d15a54cdd8c48baaa8b022f" as const;
export const BSC_USDT_CONTRACT =
  "0x55d398326f99059fF775485246999027B3197955" as const;
export const BSC_USDC_CONTRACT =
  "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d" as const;
export const APPROVE_METHOD_SELECTOR = "0x095ea7b3" as const;
export const ZERO_ADDRESS =
  "0x0000000000000000000000000000000000000000" as const;
export const ZERO_BYTES32 =
  "0x0000000000000000000000000000000000000000000000000000000000000000" as const;

export const REPORT_PRICE_USD = 0.25 as const;
export const REPORT_PRICE_USDT_UNITS = "250000" as const;
export const WATCH_ALERT_PRICE_USD = 0.1 as const;
export const WATCH_ALERT_PRICE_USDT_UNITS = "100000" as const;

export const REPORT_TTL_SECONDS = 86400 as const;
export const MAX_ANCHOR_TTL_SECONDS = 604800 as const;
export const CLAIM_NONCE_TTL_SECONDS = 600 as const;
export const PREFLIGHT_RECEIPT_TTL_SECONDS = 300 as const;
export const PAYMENT_MAX_AGE_SECONDS = 600 as const;
export const MIN_PAYMENT_CONFIRMATIONS = 3 as const;

export const STALE_DATA_DAYS = 7 as const;
export const EXPIRED_DATA_DAYS = 30 as const;
export const STALE_DATA_CONFIDENCE_PENALTY = 10 as const;

export const SCORE_MIN = 300 as const;
export const SCORE_MAX = 850 as const;
export const SUBSCORE_MIN = 0 as const;
export const SUBSCORE_MAX = 100 as const;
export const CONFIDENCE_MIN = 0 as const;
export const CONFIDENCE_MAX = 100 as const;
export const MIN_EXPOSURE_CONFIDENCE = 40 as const;
export const SYBIL_PAYMENT_SUBSCORE_CAP = 40 as const;
export const EXPOSURE_STEP_USD = 5 as const;
export const MONTHLY_EXPOSURE_MULTIPLIER = 4 as const;
export const SYBIL_TOP2_SHARE_THRESHOLD = 0.6 as const;
export const SYBIL_MIN_CONCENTRATION_PAYMENTS = 3 as const;
export const SYBIL_DUST_MIN_COUNT = 100 as const;
export const SYBIL_DUST_MAX_AVG_USD = 0.01 as const;
export const SYBIL_BURST_WINDOW_SECONDS = 600 as const;
export const SYBIL_BURST_MIN_WINDOW_PAYMENTS = 3 as const;
export const SYBIL_BURST_MIN_WINDOWS = 2 as const;
export const SYBIL_BURST_SHARE_THRESHOLD = 0.5 as const;

export const SCORE_WEIGHTS = {
  identity: 0.25,
  authority: 0.25,
  conduct: 0.3,
  payment: 0.2,
} as const;

export const MAX_BATCH_BLOCKS = 500 as const;
export const MAX_API_RECORDS = 100 as const;
export const MAX_BACKFILL_TXS = 5000 as const;
export const MAX_RETRY_ATTEMPTS = 5 as const;
export const MAX_EVIDENCE_ITEMS = 256 as const;
export const MAX_REASON_CODES = 32 as const;
export const MAX_PAYMENTS_PER_SCORE = 10000 as const;
export const MAX_LINKED_ADDRESSES = 64 as const;
export const MAX_LIST_LIMIT = 100 as const;
export const MAX_CANONICAL_DEPTH = 32 as const;
export const MAX_KEYRING_KEYS = 64 as const;
export const MAX_WATCHLIST_PER_USER = 500 as const;
export const MAX_FLEET_AGENTS_PER_PRINCIPAL = 1000 as const;
export const MAX_PREFLIGHT_AMOUNT_USD = 1_000_000 as const;
export const MAX_PREFLIGHT_PURPOSE_LENGTH = 128 as const;
export const MAX_PREFLIGHT_REASONS = 32 as const;
export const MAX_POLICY_ALLOWED_PURPOSES = 32 as const;
export const MAX_POLICY_BLOCKED_ADDRESSES = 256 as const;
export const FLEET_CONCENTRATION_WARNING_THRESHOLD = 5 as const;

export const GRADES = ["AAA", "AA", "A", "BBB", "BB", "B", "CCC"] as const;
export type Grade = (typeof GRADES)[number];

export const GRADE_TO_UINT8: Readonly<Record<Grade, number>> = {
  AAA: 0,
  AA: 1,
  A: 2,
  BBB: 3,
  BB: 4,
  B: 5,
  CCC: 6,
};

export const UINT8_TO_GRADE: Readonly<Record<number, Grade>> = {
  0: "AAA",
  1: "AA",
  2: "A",
  3: "BBB",
  4: "BB",
  5: "B",
  6: "CCC",
};

export const REASON_CODES = [
  "IDENTITY_VERIFIED",
  "IDENTITY_NEW",
  "IDENTITY_AGED",
  "IDENTITY_MULTIPLE",
  "AUTHORITY_SCOPED",
  "AUTHORITY_NO_APPROVAL_DATA",
  "AUTHORITY_UNLIMITED_APPROVALS",
  "AUTHORITY_MANDATE_VERIFIED",
  "CONDUCT_CLEAN",
  "CONDUCT_ACTIVE_DISPUTE",
  "CONDUCT_SLASH_EVENT",
  "CONDUCT_REFUNDS",
  "PAY_RELIABLE",
  "PAY_NEW",
  "PAY_FAILURES",
  "PERF_VERIFIED",
  "PERF_INSUFFICIENT",
  "DATA_STALE",
  "SYBIL_SUSPECTED",
  "SANCTIONS_HIT",
  "LIMIT_ZERO_INSUFFICIENT_CONFIDENCE",
] as const;

export type ReasonCode = (typeof REASON_CODES)[number];

export const REASON_CODE_DESCRIPTIONS: Readonly<Record<ReasonCode, string>> = {
  IDENTITY_VERIFIED: "Binance Agent ID ownership verified on BSC.",
  IDENTITY_NEW: "Agent ID age is under 30 days.",
  IDENTITY_AGED: "Agent ID has at least 90 days of verified history.",
  IDENTITY_MULTIPLE: "Address holds more than one Agent ID token.",
  AUTHORITY_SCOPED: "Delegated execution and token approvals are scoped.",
  AUTHORITY_NO_APPROVAL_DATA: "Token approval history is not yet available.",
  AUTHORITY_UNLIMITED_APPROVALS: "Wallet holds one or more unlimited token approvals.",
  AUTHORITY_MANDATE_VERIFIED: "Published agent mandate passed EIP-712 verification.",
  CONDUCT_CLEAN: "No active disputes, slashes, refunds, or failures in recent window.",
  CONDUCT_ACTIVE_DISPUTE: "Hard stop: agent has an active unresolved dispute.",
  CONDUCT_SLASH_EVENT: "Hard stop: agent has a confirmed slash within the last 90 days.",
  CONDUCT_REFUNDS: "Agent recorded one or more refunds in the last 90 days.",
  PAY_RELIABLE: "Verified x402 payment history with low failure rate.",
  PAY_NEW: "Limited verified x402 payment history.",
  PAY_FAILURES: "Elevated payment failure rate observed.",
  PERF_VERIFIED: "Verified performance snapshot included as score bonus.",
  PERF_INSUFFICIENT: "No verified performance snapshot available; neutral default applied.",
  DATA_STALE: "Indexed evidence exceeds freshness window.",
  SYBIL_SUSPECTED: "Hard stop: anti-gaming heuristics flagged artificial payment patterns.",
  SANCTIONS_HIT: "Hard stop: address matched sanctions or watchlist entry.",
  LIMIT_ZERO_INSUFFICIENT_CONFIDENCE: "Hard stop: confidence below minimum threshold of 40.",
};
