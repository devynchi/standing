import {
  REPORT_TTL_SECONDS,
  STANDING_CREDENTIAL_VERSION,
  STANDING_PREFLIGHT_VERSION,
  STANDING_REPORT_VERSION,
} from "./constants.js";
import { canonicalizeJson } from "./jcs.js";
import {
  PreflightReceiptSchema,
  ReportV1Schema,
  StandingCredentialSchema,
  StandingKeysDocumentSchema,
  type ReportV1,
  type ReportVerifyResult,
  type StandingKeysDocument,
  type UnsignedReportV1,
} from "./schemas.js";

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i];
    if (b !== undefined) {
      out += b.toString(16).padStart(2, "0");
    }
  }
  return out;
}

function base64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const binary = globalThis.atob(base64);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function extractSignablePayload(report: UnsignedReportV1 | ReportV1): UnsignedReportV1 {
  return {
    version: report.version,
    reportId: report.reportId,
    subject: report.subject,
    issuedAt: report.issuedAt,
    expiresAt: report.expiresAt,
    methodologyVersion: report.methodologyVersion,
    score: report.score,
    grade: report.grade,
    confidence: report.confidence,
    exposureLimit: report.exposureLimit,
    subscores: report.subscores,
    reasonCodes: report.reasonCodes,
    evidence: report.evidence,
    dataFreshness: report.dataFreshness,
    disclaimer: report.disclaimer,
  };
}

export async function sha256HexAsync(data: string | Uint8Array): Promise<string> {
  const input =
    typeof data === "string"
      ? new TextEncoder().encode(data)
      : new Uint8Array(data);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", input);
  return bytesToHex(new Uint8Array(digest));
}

export async function sha256PrefixedAsync(data: string | Uint8Array): Promise<string> {
  return "sha256:" + (await sha256HexAsync(data));
}

export async function computeReportHashAsync(report: UnsignedReportV1 | ReportV1): Promise<{
  canonicalJson: string;
  reportHash: string;
  reportHashBytes32: `0x${string}`;
}> {
  const canonicalJson = canonicalizeJson(extractSignablePayload(report));
  const hex = await sha256HexAsync(canonicalJson);
  return {
    canonicalJson,
    reportHash: "sha256:" + hex,
    reportHashBytes32: ("0x" + hex) as `0x${string}`,
  };
}

export async function verifyReportOffline(
  rawReport: unknown,
  keysDoc: StandingKeysDocument,
  options: { nowMs?: number; enforceTtl?: boolean } = {}
): Promise<ReportVerifyResult> {
  const nowMs = options.nowMs ?? Date.now();
  const enforceTtl = options.enforceTtl ?? true;
  const verifiedAt = new Date(nowMs).toISOString();

  const parsed = ReportV1Schema.safeParse(rawReport);
  if (!parsed.success) {
    return { valid: false, reason: "INVALID_REPORT_SCHEMA", verifiedAt };
  }
  const report = parsed.data;

  const issuedMs = Date.parse(report.issuedAt);
  const expiresMs = Date.parse(report.expiresAt);
  if (!Number.isFinite(issuedMs) || !Number.isFinite(expiresMs) || expiresMs <= issuedMs) {
    return {
      valid: false,
      reason: "INVALID_REPORT_TIMESTAMPS",
      reportHash: report.reportHash,
      verifiedAt,
    };
  }
  if (expiresMs - issuedMs > REPORT_TTL_SECONDS * 1000) {
    return {
      valid: false,
      reason: "REPORT_TTL_EXCEEDED",
      reportHash: report.reportHash,
      verifiedAt,
    };
  }
  if (enforceTtl && nowMs > expiresMs) {
    return {
      valid: false,
      reason: "REPORT_EXPIRED",
      reportHash: report.reportHash,
      verifiedAt,
    };
  }

  const { reportHash: computedHash } = await computeReportHashAsync(report);
  if (computedHash !== report.reportHash) {
    return {
      valid: false,
      reason: "REPORT_HASH_MISMATCH",
      reportHash: computedHash,
      verifiedAt,
    };
  }

  const parsedKeys = StandingKeysDocumentSchema.safeParse(keysDoc);
  if (!parsedKeys.success) {
    return {
      valid: false,
      reason: "INVALID_KEYS_DOCUMENT",
      reportHash: report.reportHash,
      verifiedAt,
    };
  }

  const keyEntry = parsedKeys.data.keys.find((k) => k.kid === report.signature.kid);
  if (keyEntry === undefined) {
    return {
      valid: false,
      reason: "UNKNOWN_SIGNING_KEY",
      reportHash: report.reportHash,
      verifiedAt,
    };
  }

  const keyValidFromMs = Date.parse(keyEntry.validFrom);
  const keyValidUntilMs = Date.parse(keyEntry.validUntil);
  if (issuedMs < keyValidFromMs || issuedMs > keyValidUntilMs) {
    return {
      valid: false,
      reason: "SIGNING_KEY_OUTSIDE_VALIDITY_WINDOW",
      reportHash: report.reportHash,
      verifiedAt,
    };
  }

  try {
    const spkiBytes = base64ToUint8Array(keyEntry.publicKeyBase64);
    const cryptoKey = await globalThis.crypto.subtle.importKey(
      "spki",
      spkiBytes,
      { name: "Ed25519" },
      false,
      ["verify"]
    );
    const sigBytes = base64ToUint8Array(report.signature.value);
    const messageBytes = new TextEncoder().encode(report.reportHash);
    const ok = await globalThis.crypto.subtle.verify(
      "Ed25519",
      cryptoKey,
      sigBytes,
      messageBytes
    );
    if (!ok) {
      return {
        valid: false,
        reason: "INVALID_SIGNATURE",
        reportHash: report.reportHash,
        verifiedAt,
      };
    }
  } catch {
    return {
      valid: false,
      reason: "SIGNATURE_VERIFICATION_ERROR",
      reportHash: report.reportHash,
      verifiedAt,
    };
  }

  return {
    valid: true,
    reportHash: report.reportHash,
    verifiedAt,
  };
}

async function verifyCanonicalEd25519WebCrypto(
  body: unknown,
  signature: { alg: string; kid: string; value: string },
  keysDoc: StandingKeysDocument
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const parsedKeys = StandingKeysDocumentSchema.safeParse(keysDoc);
  if (!parsedKeys.success) {
    return { ok: false, reason: "INVALID_KEYS_DOCUMENT" };
  }
  const keyEntry = parsedKeys.data.keys.find((k) => k.kid === signature.kid);
  if (keyEntry === undefined) {
    return { ok: false, reason: "UNKNOWN_SIGNING_KEY" };
  }
  if (signature.alg !== "Ed25519" || signature.value.length === 0) {
    return { ok: false, reason: "INVALID_SIGNATURE" };
  }
  try {
    const canonical = canonicalizeJson(body);
    const spkiBytes = base64ToUint8Array(keyEntry.publicKeyBase64);
    const cryptoKey = await globalThis.crypto.subtle.importKey(
      "spki",
      spkiBytes,
      { name: "Ed25519" },
      false,
      ["verify"]
    );
    const sigBytes = base64ToUint8Array(signature.value);
    const messageBytes = new TextEncoder().encode(canonical);
    const ok = await globalThis.crypto.subtle.verify(
      "Ed25519",
      cryptoKey,
      sigBytes,
      messageBytes
    );
    if (!ok) {
      return { ok: false, reason: "INVALID_SIGNATURE" };
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: "SIGNATURE_VERIFICATION_ERROR" };
  }
}

export async function verifyPreflightReceiptOffline(
  rawInput: unknown,
  keysDoc: StandingKeysDocument,
  options: { nowMs?: number; enforceTtl?: boolean } = {}
): Promise<ReportVerifyResult> {
  const nowMs = options.nowMs ?? Date.now();
  const enforceTtl = options.enforceTtl ?? true;
  const verifiedAt = new Date(nowMs).toISOString();

  const candidate =
    typeof rawInput === "object" && rawInput !== null && "receipt" in rawInput
      ? (rawInput as { receipt: unknown }).receipt
      : rawInput;

  const parsed = PreflightReceiptSchema.safeParse(candidate);
  if (!parsed.success) {
    return { valid: false, reason: "INVALID_RECEIPT_SCHEMA", verifiedAt };
  }
  const receipt = parsed.data;
  const { signature, ...body } = receipt;
  const sigRes = await verifyCanonicalEd25519WebCrypto(body, signature, keysDoc);
  if (!sigRes.ok) {
    return {
      valid: false,
      reason: sigRes.reason,
      reportHash: receipt.reportHash,
      verifiedAt,
    };
  }
  const expiresMs = Date.parse(receipt.expiresAt);
  if (!Number.isFinite(expiresMs) || (enforceTtl && nowMs > expiresMs)) {
    return {
      valid: false,
      reason: "RECEIPT_EXPIRED",
      reportHash: receipt.reportHash,
      verifiedAt,
    };
  }
  return {
    valid: true,
    reportHash: receipt.reportHash,
    verifiedAt,
  };
}

export async function verifyCredentialOffline(
  rawInput: unknown,
  keysDoc: StandingKeysDocument,
  options: { nowMs?: number; enforceTtl?: boolean } = {}
): Promise<ReportVerifyResult> {
  const nowMs = options.nowMs ?? Date.now();
  const enforceTtl = options.enforceTtl ?? true;
  const verifiedAt = new Date(nowMs).toISOString();

  const parsed = StandingCredentialSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { valid: false, reason: "INVALID_CREDENTIAL_SCHEMA", verifiedAt };
  }
  const cred = parsed.data;
  const { signature, ...body } = cred;
  const sigRes = await verifyCanonicalEd25519WebCrypto(body, signature, keysDoc);
  if (!sigRes.ok) {
    return {
      valid: false,
      reason: sigRes.reason,
      reportHash: cred.reportHash,
      verifiedAt,
    };
  }
  const expiresMs = Date.parse(cred.expiresAt);
  if (!Number.isFinite(expiresMs) || (enforceTtl && nowMs > expiresMs)) {
    return {
      valid: false,
      reason: "CREDENTIAL_EXPIRED",
      reportHash: cred.reportHash,
      verifiedAt,
    };
  }
  return {
    valid: true,
    reportHash: cred.reportHash,
    verifiedAt,
  };
}

export type StandingArtifactKind = "report" | "preflight" | "credential" | "unknown";

export function detectArtifactKind(rawInput: unknown): StandingArtifactKind {
  if (typeof rawInput !== "object" || rawInput === null) {
    return "unknown";
  }
  const obj = rawInput as Record<string, unknown>;
  if ("receipt" in obj && typeof obj["receipt"] === "object" && obj["receipt"] !== null) {
    const inner = obj["receipt"] as Record<string, unknown>;
    if (inner["version"] === STANDING_PREFLIGHT_VERSION) {
      return "preflight";
    }
  }
  if (obj["version"] === STANDING_REPORT_VERSION) {
    return "report";
  }
  if (obj["version"] === STANDING_PREFLIGHT_VERSION) {
    return "preflight";
  }
  if (obj["version"] === STANDING_CREDENTIAL_VERSION) {
    return "credential";
  }
  return "unknown";
}

export async function verifyArtifactOffline(
  rawInput: unknown,
  keysDoc: StandingKeysDocument,
  options: { nowMs?: number; enforceTtl?: boolean } = {}
): Promise<{ kind: StandingArtifactKind; result: ReportVerifyResult }> {
  const kind = detectArtifactKind(rawInput);
  if (kind === "report") {
    return { kind, result: await verifyReportOffline(rawInput, keysDoc, options) };
  }
  if (kind === "preflight") {
    return {
      kind,
      result: await verifyPreflightReceiptOffline(rawInput, keysDoc, options),
    };
  }
  if (kind === "credential") {
    return {
      kind,
      result: await verifyCredentialOffline(rawInput, keysDoc, options),
    };
  }
  return {
    kind: "unknown",
    result: {
      valid: false,
      reason: "UNRECOGNIZED_ARTIFACT_VERSION",
      verifiedAt: new Date(options.nowMs ?? Date.now()).toISOString(),
    },
  };
}
