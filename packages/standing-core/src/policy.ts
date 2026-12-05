import { assertPostcondition, assertPrecondition } from "./errors.js";
import {
  PreflightReceiptSchema,
  StandingKeysDocumentSchema,
  WalletPolicyResultSchema,
  WalletPolicySchema,
  WalletTransferIntentSchema,
  type StandingKeysDocument,
  type StandingPublicKeyEntry,
  type WalletPolicyResult,
} from "./schemas.js";
import { KeyRing, verifyCanonicalPayload } from "./signing.js";

const MAX_CLOCK_SKEW_MS = 5_000;

export interface EvaluateWalletPolicyInput {
  policy: unknown;
  intent: unknown;
  receipt: unknown;
  keysSource: KeyRing | StandingKeysDocument;
  nowMs?: number;
}

function rejectResult(params: {
  reason: string;
  policyId: string;
  receiptId: string | null;
  reportHash: string | null;
  evaluatedAt: string;
}): WalletPolicyResult {
  const res: WalletPolicyResult = {
    allowed: false,
    decision: "reject",
    approvedUsd: 0,
    reason: params.reason,
    policyId: params.policyId,
    receiptId: params.receiptId,
    reportHash: params.reportHash,
    evaluatedAt: params.evaluatedAt,
  };
  return WalletPolicyResultSchema.parse(res);
}

export function evaluateWalletPolicy(
  input: EvaluateWalletPolicyInput
): WalletPolicyResult {
  const nowMs = input.nowMs ?? Date.now();
  assertPrecondition(Number.isFinite(nowMs), "nowMs must be finite");
  const evaluatedAt = new Date(nowMs).toISOString();

  const parsedPolicy = WalletPolicySchema.safeParse(input.policy);
  if (!parsedPolicy.success) {
    return rejectResult({
      reason: "INVALID_POLICY",
      policyId: "unknown",
      receiptId: null,
      reportHash: null,
      evaluatedAt,
    });
  }
  const policy = parsedPolicy.data;

  const parsedIntent = WalletTransferIntentSchema.safeParse(input.intent);
  if (!parsedIntent.success) {
    return rejectResult({
      reason: "INVALID_INTENT",
      policyId: policy.policyId,
      receiptId: null,
      reportHash: null,
      evaluatedAt,
    });
  }
  const intent = parsedIntent.data;

  if (!policy.allowedChainIds.includes(intent.chainId)) {
    return rejectResult({
      reason: "CHAIN_NOT_ALLOWED",
      policyId: policy.policyId,
      receiptId: null,
      reportHash: null,
      evaluatedAt,
    });
  }

  for (let i = 0; i < policy.blockedAddresses.length; i += 1) {
    if (policy.blockedAddresses[i] === intent.to) {
      return rejectResult({
        reason: "RECIPIENT_BLOCKED",
        policyId: policy.policyId,
        receiptId: null,
        reportHash: null,
        evaluatedAt,
      });
    }
  }

  if (
    policy.allowedPurposes.length > 0 &&
    !policy.allowedPurposes.includes(intent.purpose)
  ) {
    return rejectResult({
      reason: "PURPOSE_NOT_ALLOWED",
      policyId: policy.policyId,
      receiptId: null,
      reportHash: null,
      evaluatedAt,
    });
  }

  if (intent.amountUsd > policy.maxTxUsd) {
    return rejectResult({
      reason: "EXCEEDS_POLICY_MAX_TX",
      policyId: policy.policyId,
      receiptId: null,
      reportHash: null,
      evaluatedAt,
    });
  }

  const rawReceipt =
    typeof input.receipt === "object" &&
    input.receipt !== null &&
    "receipt" in input.receipt
      ? (input.receipt as { receipt: unknown }).receipt
      : input.receipt;

  const parsedReceipt = PreflightReceiptSchema.safeParse(rawReceipt);
  if (!parsedReceipt.success) {
    return rejectResult({
      reason: "INVALID_RECEIPT",
      policyId: policy.policyId,
      receiptId: null,
      reportHash: null,
      evaluatedAt,
    });
  }
  const receipt = parsedReceipt.data;

  let keyEntry: StandingPublicKeyEntry | undefined;
  if (input.keysSource instanceof KeyRing) {
    keyEntry = input.keysSource.getPublicKey(receipt.signature.kid);
  } else {
    const parsedDoc = StandingKeysDocumentSchema.safeParse(input.keysSource);
    if (!parsedDoc.success) {
      return rejectResult({
        reason: "INVALID_KEYS_DOCUMENT",
        policyId: policy.policyId,
        receiptId: receipt.receiptId,
        reportHash: receipt.reportHash,
        evaluatedAt,
      });
    }
    keyEntry = parsedDoc.data.keys.find((k) => k.kid === receipt.signature.kid);
  }

  if (keyEntry === undefined) {
    return rejectResult({
      reason: "UNKNOWN_SIGNING_KEY",
      policyId: policy.policyId,
      receiptId: receipt.receiptId,
      reportHash: receipt.reportHash,
      evaluatedAt,
    });
  }

  const { signature, ...receiptBody } = receipt;
  const sigValid = verifyCanonicalPayload(
    receiptBody,
    signature,
    keyEntry.publicKeyPem
  );
  if (!sigValid) {
    return rejectResult({
      reason: "INVALID_RECEIPT_SIGNATURE",
      policyId: policy.policyId,
      receiptId: receipt.receiptId,
      reportHash: receipt.reportHash,
      evaluatedAt,
    });
  }

  const issuedMs = Date.parse(receipt.issuedAt);
  const expiresMs = Date.parse(receipt.expiresAt);
  if (
    !Number.isFinite(issuedMs) ||
    !Number.isFinite(expiresMs) ||
    issuedMs > nowMs + MAX_CLOCK_SKEW_MS ||
    nowMs > expiresMs
  ) {
    return rejectResult({
      reason: "RECEIPT_EXPIRED",
      policyId: policy.policyId,
      receiptId: receipt.receiptId,
      reportHash: receipt.reportHash,
      evaluatedAt,
    });
  }

  if (nowMs - issuedMs > policy.maxReceiptAgeSeconds * 1000) {
    return rejectResult({
      reason: "RECEIPT_TOO_OLD",
      policyId: policy.policyId,
      receiptId: receipt.receiptId,
      reportHash: receipt.reportHash,
      evaluatedAt,
    });
  }

  const recipientMatches =
    intent.to === receipt.subject.address ||
    (receipt.subject.principal !== undefined &&
      intent.to === receipt.subject.principal);
  if (!recipientMatches) {
    return rejectResult({
      reason: "RECIPIENT_MISMATCH",
      policyId: policy.policyId,
      receiptId: receipt.receiptId,
      reportHash: receipt.reportHash,
      evaluatedAt,
    });
  }

  if (receipt.purpose !== intent.purpose) {
    return rejectResult({
      reason: "PURPOSE_MISMATCH",
      policyId: policy.policyId,
      receiptId: receipt.receiptId,
      reportHash: receipt.reportHash,
      evaluatedAt,
    });
  }

  if (receipt.decision === "deny") {
    return rejectResult({
      reason: "PREFLIGHT_DENIED",
      policyId: policy.policyId,
      receiptId: receipt.receiptId,
      reportHash: receipt.reportHash,
      evaluatedAt,
    });
  }

  if (receipt.confidence < policy.minConfidence) {
    return rejectResult({
      reason: "INSUFFICIENT_CONFIDENCE",
      policyId: policy.policyId,
      receiptId: receipt.receiptId,
      reportHash: receipt.reportHash,
      evaluatedAt,
    });
  }

  if (
    policy.requireMandateMatch &&
    receipt.mandateStatus !== "matched" &&
    receipt.mandateStatus !== "capped"
  ) {
    return rejectResult({
      reason: "MANDATE_REQUIRED",
      policyId: policy.policyId,
      receiptId: receipt.receiptId,
      reportHash: receipt.reportHash,
      evaluatedAt,
    });
  }

  if (intent.amountUsd > receipt.approvedUsd) {
    return rejectResult({
      reason: "EXCEEDS_APPROVED_USD",
      policyId: policy.policyId,
      receiptId: receipt.receiptId,
      reportHash: receipt.reportHash,
      evaluatedAt,
    });
  }

  const approvedResult = WalletPolicyResultSchema.parse({
    allowed: true,
    decision: "approve",
    approvedUsd: intent.amountUsd,
    reason: "ok",
    policyId: policy.policyId,
    receiptId: receipt.receiptId,
    reportHash: receipt.reportHash,
    evaluatedAt,
  });

  assertPostcondition(
    approvedResult.approvedUsd <= intent.amountUsd &&
      approvedResult.approvedUsd <= receipt.approvedUsd &&
      approvedResult.approvedUsd <= policy.maxTxUsd,
    "Approved wallet policy amount exceeds bounds"
  );
  assertPostcondition(
    approvedResult.allowed || approvedResult.approvedUsd === 0,
    "Rejected wallet policy must approve 0 USD"
  );

  return approvedResult;
}
