import {
  MAX_PREFLIGHT_AMOUNT_USD,
  MAX_PREFLIGHT_REASONS,
  type ReasonCode,
} from "./constants.js";
import { StandingError, assertPostcondition, assertPrecondition } from "./errors.js";
import {
  ReportV1Schema,
  type Bytes32,
  type PreflightDecision,
  type PreflightMandateStatus,
  type ReportV1,
} from "./schemas.js";

export interface PreflightMandateInput {
  mandateHash: Bytes32;
  maxPerJobUsd: number;
  allowedActions: readonly string[];
  expiresAtSec: number;
}

export interface PreflightDecisionInput {
  amountUsd: number;
  purpose: string;
  nowMs: number;
  report: ReportV1;
  mandate?: PreflightMandateInput | null;
}

export interface PreflightDecisionResult {
  decision: PreflightDecision;
  approvedUsd: number;
  perJobUsd: number;
  monthlyUsd: number;
  confidence: number;
  coldStart: boolean;
  mandateStatus: PreflightMandateStatus;
  mandateHash: Bytes32 | null;
  reasons: ReasonCode[];
}

export function decidePreflight(
  input: PreflightDecisionInput
): PreflightDecisionResult {
  const { amountUsd, purpose, nowMs, mandate } = input;
  assertPrecondition(
    Number.isFinite(amountUsd) &&
      amountUsd >= 0 &&
      amountUsd <= MAX_PREFLIGHT_AMOUNT_USD,
    "amountUsd out of bounds"
  );
  assertPrecondition(Number.isFinite(nowMs), "nowMs must be finite");

  const parsedReport = ReportV1Schema.safeParse(input.report);
  if (!parsedReport.success) {
    throw new StandingError("INVALID_INPUT", "Invalid report for preflight", {
      issues: parsedReport.error.issues,
    });
  }
  const report = parsedReport.data;

  const perJobUsd = report.exposureLimit.perJobUsd;
  const monthlyUsd = report.exposureLimit.monthlyUsd;
  const confidence = report.confidence;
  const expired = nowMs > Date.parse(report.expiresAt);
  const coldStart =
    report.reasonCodes.includes("PAY_NEW") ||
    report.reasonCodes.includes("IDENTITY_NEW");

  let mandateStatus: PreflightMandateStatus = "none";
  let mandateHash: Bytes32 | null = null;
  let effectivePerJobUsd = perJobUsd;

  if (mandate !== undefined && mandate !== null) {
    mandateHash = mandate.mandateHash;
    if (nowMs > mandate.expiresAtSec * 1000) {
      mandateStatus = "expired";
    } else if (
      mandate.allowedActions.length > 0 &&
      !mandate.allowedActions.includes(purpose)
    ) {
      mandateStatus = "denied_action";
      effectivePerJobUsd = 0;
    } else {
      const clampedMandatePerJob = Math.max(0, mandate.maxPerJobUsd);
      effectivePerJobUsd = Math.min(perJobUsd, clampedMandatePerJob);
      mandateStatus = clampedMandatePerJob < perJobUsd ? "capped" : "matched";
    }
  }

  let decision: PreflightDecision;
  let approvedUsd: number;

  if (expired) {
    decision = "deny";
    approvedUsd = 0;
  } else if (mandateStatus === "denied_action") {
    decision = "deny";
    approvedUsd = 0;
  } else if (effectivePerJobUsd <= 0) {
    decision = "deny";
    approvedUsd = 0;
  } else if (amountUsd <= effectivePerJobUsd) {
    decision = "allow";
    approvedUsd = amountUsd;
  } else {
    decision = "cap";
    approvedUsd = effectivePerJobUsd;
  }

  const reasons = report.reasonCodes.slice(0, MAX_PREFLIGHT_REASONS);

  assertPostcondition(
    approvedUsd <= amountUsd &&
      approvedUsd <= perJobUsd &&
      approvedUsd <= effectivePerJobUsd,
    "Preflight approvedUsd exceeds bounds"
  );
  assertPostcondition(
    decision !== "deny" || approvedUsd === 0,
    "Denied preflight must approve 0 USD"
  );

  return {
    decision,
    approvedUsd,
    perJobUsd,
    monthlyUsd,
    confidence,
    coldStart,
    mandateStatus,
    mandateHash,
    reasons,
  };
}
