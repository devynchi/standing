import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign as cryptoSign,
  verify as cryptoVerify,
  type KeyObject,
} from "node:crypto";
import { canonicalizeJson, sha256Bytes32, sha256Prefixed } from "./canonical.js";
import {
  MAX_KEYRING_KEYS,
  REPORT_TTL_SECONDS,
  STANDING_KEYS_VERSION,
} from "./constants.js";
import { StandingError, assertPostcondition, assertPrecondition } from "./errors.js";
import {
  ReportV1Schema,
  StandingKeysDocumentSchema,
  UnsignedReportV1Schema,
  type ReportV1,
  type ReportVerifyResult,
  type StandingKeysDocument,
  type StandingPublicKeyEntry,
  type UnsignedReportV1,
} from "./schemas.js";
import { timingSafeEqualStrings } from "./security.js";

const DEFAULT_KEY_VALIDITY_DAYS = 90;

export interface SigningKeyEntry {
  kid: string;
  privateKeyPem: string;
  publicKeyPem: string;
  publicKeyBase64: string;
  validFrom: string;
  validUntil: string;
  status: "active" | "retired";
}

export function generateEd25519KeyPair(
  kid: string,
  validFromIso?: string,
  validUntilIso?: string
): SigningKeyEntry {
  assertPrecondition(kid.length >= 1 && kid.length <= 128, "Invalid kid");
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const privateKeyPem = privateKey
    .export({ type: "pkcs8", format: "pem" })
    .toString();
  const publicKeyPem = publicKey
    .export({ type: "spki", format: "pem" })
    .toString();
  const publicKeyDer = publicKey.export({ type: "spki", format: "der" });
  const nowMs = validFromIso !== undefined ? Date.parse(validFromIso) : Date.now();
  assertPrecondition(Number.isFinite(nowMs), "Invalid validFrom timestamp");
  const validFrom = new Date(nowMs).toISOString();
  const validUntil =
    validUntilIso ??
    new Date(nowMs + DEFAULT_KEY_VALIDITY_DAYS * 86_400_000).toISOString();
  assertPrecondition(
    Date.parse(validUntil) > Date.parse(validFrom),
    "Key validUntil must be after validFrom"
  );

  return {
    kid,
    privateKeyPem,
    publicKeyPem,
    publicKeyBase64: Buffer.from(publicKeyDer).toString("base64"),
    validFrom,
    validUntil,
    status: "active",
  };
}

export function importEd25519SigningKey(params: {
  kid: string;
  privateKeyPem: string;
  validFrom: string;
  validUntil: string;
  status?: "active" | "retired";
}): SigningKeyEntry {
  assertPrecondition(params.kid.length >= 1 && params.kid.length <= 128, "Invalid kid");
  const privateKey = createPrivateKey(params.privateKeyPem);
  assertPrecondition(
    privateKey.asymmetricKeyType === "ed25519",
    "Signing key must be Ed25519"
  );
  const publicKey = createPublicKey(privateKey);
  const publicKeyPem = publicKey
    .export({ type: "spki", format: "pem" })
    .toString();
  const publicKeyDer = publicKey.export({ type: "spki", format: "der" });
  return {
    kid: params.kid,
    privateKeyPem: params.privateKeyPem,
    publicKeyPem,
    publicKeyBase64: Buffer.from(publicKeyDer).toString("base64"),
    validFrom: params.validFrom,
    validUntil: params.validUntil,
    status: params.status ?? "active",
  };
}

export class KeyRing {
  private readonly signingKeys = new Map<string, SigningKeyEntry>();
  private readonly publicKeys = new Map<string, StandingPublicKeyEntry>();
  private activeKid: string | null = null;
  private updatedAt: string;

  public constructor(initialKeys: readonly SigningKeyEntry[] = []) {
    this.updatedAt = new Date().toISOString();
    assertPrecondition(
      initialKeys.length <= MAX_KEYRING_KEYS,
      "Initial keyring exceeds maximum bound"
    );
    for (let i = 0; i < initialKeys.length; i += 1) {
      const entry = initialKeys[i];
      if (entry !== undefined) {
        this.addSigningKey(entry);
      }
    }
  }

  public addSigningKey(entry: SigningKeyEntry): void {
    assertPrecondition(
      this.publicKeys.size < MAX_KEYRING_KEYS || this.publicKeys.has(entry.kid),
      "KeyRing capacity exceeded"
    );
    this.signingKeys.set(entry.kid, entry);
    this.publicKeys.set(entry.kid, {
      kid: entry.kid,
      alg: "Ed25519",
      publicKeyPem: entry.publicKeyPem,
      publicKeyBase64: entry.publicKeyBase64,
      validFrom: entry.validFrom,
      validUntil: entry.validUntil,
      status: entry.status,
    });
    if (entry.status === "active") {
      this.activeKid = entry.kid;
    }
    this.updatedAt = new Date().toISOString();
  }

  public addPublicKey(entry: StandingPublicKeyEntry): void {
    assertPrecondition(
      this.publicKeys.size < MAX_KEYRING_KEYS || this.publicKeys.has(entry.kid),
      "KeyRing capacity exceeded"
    );
    this.publicKeys.set(entry.kid, entry);
    this.updatedAt = new Date().toISOString();
  }

  public rotateKey(newEntry: SigningKeyEntry, nowIso?: string): void {
    assertPrecondition(newEntry.status === "active", "Rotated key must be active");
    if (this.activeKid !== null) {
      const prevSigning = this.signingKeys.get(this.activeKid);
      if (prevSigning !== undefined) {
        this.signingKeys.set(this.activeKid, { ...prevSigning, status: "retired" });
      }
      const prevPublic = this.publicKeys.get(this.activeKid);
      if (prevPublic !== undefined) {
        this.publicKeys.set(this.activeKid, { ...prevPublic, status: "retired" });
      }
    }
    this.addSigningKey(newEntry);
    this.activeKid = newEntry.kid;
    this.updatedAt = nowIso ?? new Date().toISOString();
  }

  public getActiveSigningKey(nowMs?: number): SigningKeyEntry {
    if (this.activeKid === null) {
      throw new StandingError("INTERNAL_ERROR", "No active signing key configured");
    }
    const key = this.signingKeys.get(this.activeKid);
    if (key === undefined) {
      throw new StandingError("INTERNAL_ERROR", "Active signing key missing from keyring");
    }
    const checkMs = nowMs ?? Date.now();
    const validFromMs = Date.parse(key.validFrom);
    const validUntilMs = Date.parse(key.validUntil);
    if (checkMs < validFromMs || checkMs > validUntilMs) {
      throw new StandingError(
        "INTERNAL_ERROR",
        "Active signing key is outside its validity window",
        { kid: key.kid }
      );
    }
    return key;
  }

  public getPublicKey(kid: string): StandingPublicKeyEntry | undefined {
    return this.publicKeys.get(kid);
  }

  public toWellKnownDocument(nowIso?: string): StandingKeysDocument {
    const keys = Array.from(this.publicKeys.values());
    assertPrecondition(keys.length > 0, "KeyRing contains no public keys");
    return {
      version: STANDING_KEYS_VERSION,
      updatedAt: nowIso ?? this.updatedAt,
      keys,
    };
  }
}

export function extractSignableReportPayload(
  report: UnsignedReportV1 | ReportV1
): UnsignedReportV1 {
  const {
    version,
    reportId,
    subject,
    issuedAt,
    expiresAt,
    methodologyVersion,
    score,
    grade,
    confidence,
    exposureLimit,
    subscores,
    reasonCodes,
    evidence,
    dataFreshness,
    disclaimer,
  } = report;

  return {
    version,
    reportId,
    subject,
    issuedAt,
    expiresAt,
    methodologyVersion,
    score,
    grade,
    confidence,
    exposureLimit,
    subscores,
    reasonCodes,
    evidence,
    dataFreshness,
    disclaimer,
  };
}

export function computeReportHash(report: UnsignedReportV1 | ReportV1): {
  canonicalJson: string;
  reportHash: string;
  reportHashBytes32: `0x${string}`;
} {
  const signable = extractSignableReportPayload(report);
  const canonicalJson = canonicalizeJson(signable);
  const reportHash = sha256Prefixed(canonicalJson);
  const reportHashBytes32 = sha256Bytes32(canonicalJson);
  return { canonicalJson, reportHash, reportHashBytes32 };
}

export function signReport(
  unsignedReport: UnsignedReportV1,
  signingKey: SigningKeyEntry
): ReportV1 {
  const parsed = UnsignedReportV1Schema.safeParse(unsignedReport);
  if (!parsed.success) {
    throw new StandingError("INVALID_INPUT", "Invalid unsigned report payload", {
      issues: parsed.error.issues,
    });
  }
  const cleanReport = parsed.data;
  const issuedMs = Date.parse(cleanReport.issuedAt);
  const expiresMs = Date.parse(cleanReport.expiresAt);
  assertPrecondition(
    expiresMs > issuedMs && expiresMs - issuedMs <= REPORT_TTL_SECONDS * 1000,
    "Report TTL must be positive and at most 24 hours",
    { issuedAt: cleanReport.issuedAt, expiresAt: cleanReport.expiresAt }
  );

  const { reportHash } = computeReportHash(cleanReport);
  const privateKey = createPrivateKey(signingKey.privateKeyPem);
  assertPrecondition(
    privateKey.asymmetricKeyType === "ed25519",
    "Signing key must be Ed25519"
  );
  const signatureBytes = cryptoSign(
    null,
    Buffer.from(reportHash, "utf8"),
    privateKey
  );
  const signed: ReportV1 = {
    ...cleanReport,
    reportHash,
    signature: {
      alg: "Ed25519",
      kid: signingKey.kid,
      value: signatureBytes.toString("base64"),
    },
  };

  const validated = ReportV1Schema.safeParse(signed);
  assertPostcondition(validated.success, "Signed report failed schema validation");
  return validated.data;
}

function loadPublicKeyObject(entry: StandingPublicKeyEntry): KeyObject {
  const keyObj = createPublicKey(entry.publicKeyPem);
  assertPrecondition(
    keyObj.asymmetricKeyType === "ed25519",
    "Public key must be Ed25519"
  );
  return keyObj;
}

export interface VerifyReportOptions {
  nowMs?: number;
  enforceTtl?: boolean;
}

export function verifyReport(
  rawReport: unknown,
  keysSource: KeyRing | StandingKeysDocument,
  options: VerifyReportOptions = {}
): ReportVerifyResult {
  const nowMs = options.nowMs ?? Date.now();
  const enforceTtl = options.enforceTtl ?? true;
  const verifiedAt = new Date(nowMs).toISOString();

  const parsed = ReportV1Schema.safeParse(rawReport);
  if (!parsed.success) {
    return {
      valid: false,
      reason: "INVALID_REPORT_SCHEMA",
      verifiedAt,
    };
  }
  const report = parsed.data;

  if (report.signature.alg !== "Ed25519") {
    return {
      valid: false,
      reason: "UNSUPPORTED_SIGNATURE_ALGORITHM",
      reportHash: report.reportHash,
      verifiedAt,
    };
  }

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

  const { reportHash: computedHash } = computeReportHash(report);
  if (!timingSafeEqualStrings(computedHash, report.reportHash)) {
    return {
      valid: false,
      reason: "REPORT_HASH_MISMATCH",
      reportHash: computedHash,
      verifiedAt,
    };
  }

  let keyEntry: StandingPublicKeyEntry | undefined;
  if (keysSource instanceof KeyRing) {
    keyEntry = keysSource.getPublicKey(report.signature.kid);
  } else {
    const parsedDoc = StandingKeysDocumentSchema.safeParse(keysSource);
    if (!parsedDoc.success) {
      return {
        valid: false,
        reason: "INVALID_KEYS_DOCUMENT",
        reportHash: report.reportHash,
        verifiedAt,
      };
    }
    keyEntry = parsedDoc.data.keys.find((k) => k.kid === report.signature.kid);
  }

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
    const publicKeyObj = loadPublicKeyObject(keyEntry);
    const sigBuffer = Buffer.from(report.signature.value, "base64");
    const ok = cryptoVerify(
      null,
      Buffer.from(report.reportHash, "utf8"),
      publicKeyObj,
      sigBuffer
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

export interface SignedEnvelope {
  canonicalJson: string;
  hash: string;
  signature: { alg: "Ed25519"; kid: string; value: string };
}

export function signCanonicalPayload(
  payload: unknown,
  signingKey: SigningKeyEntry
): SignedEnvelope {
  assertPrecondition(
    payload !== undefined,
    "Payload must be defined and JSON-serializable"
  );
  const canonicalJson = canonicalizeJson(payload);
  const hash = sha256Prefixed(canonicalJson);
  const privateKey = createPrivateKey(signingKey.privateKeyPem);
  assertPrecondition(
    privateKey.asymmetricKeyType === "ed25519",
    "Signing key must be Ed25519"
  );
  const signatureBytes = cryptoSign(
    null,
    Buffer.from(canonicalJson, "utf8"),
    privateKey
  );
  const signatureValue = signatureBytes.toString("base64");
  assertPostcondition(signatureValue.length > 0, "Empty Ed25519 signature");
  return {
    canonicalJson,
    hash,
    signature: {
      alg: "Ed25519",
      kid: signingKey.kid,
      value: signatureValue,
    },
  };
}

export function verifyCanonicalPayload(
  payload: unknown,
  signature: { alg: string; kid: string; value: string },
  publicKeyPem: string
): boolean {
  try {
    if (signature.alg !== "Ed25519" || signature.value.length === 0) {
      return false;
    }
    const canonicalJson = canonicalizeJson(payload);
    const publicKeyObj = createPublicKey(publicKeyPem);
    if (publicKeyObj.asymmetricKeyType !== "ed25519") {
      return false;
    }
    const sigBuffer = Buffer.from(signature.value, "base64");
    return cryptoVerify(
      null,
      Buffer.from(canonicalJson, "utf8"),
      publicKeyObj,
      sigBuffer
    );
  } catch {
    return false;
  }
}
