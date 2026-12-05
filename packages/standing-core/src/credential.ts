import { canonicalizeJson } from "./canonical.js";
import { STANDING_CREDENTIAL_VERSION } from "./constants.js";
import { StandingError, assertPostcondition } from "./errors.js";
import {
  ReportV1Schema,
  StandingCredentialBodySchema,
  StandingCredentialSchema,
  type ReportSignature,
  type ReportV1,
  type StandingCredentialBody,
} from "./schemas.js";
import { verifyCanonicalPayload } from "./signing.js";

const MAX_CREDENTIAL_BYTES = 2048;

export function buildCredentialBody(report: ReportV1): StandingCredentialBody {
  const parsed = ReportV1Schema.safeParse(report);
  if (!parsed.success) {
    throw new StandingError("INVALID_INPUT", "Invalid report for credential", {
      issues: parsed.error.issues,
    });
  }
  const clean = parsed.data;
  const body: StandingCredentialBody = {
    version: STANDING_CREDENTIAL_VERSION,
    subject: {
      agentId: clean.subject.agentId,
      address: clean.subject.address,
      ...(clean.subject.agentKey !== undefined
        ? { agentKey: clean.subject.agentKey }
        : {}),
      ...(clean.subject.principal !== undefined
        ? { principal: clean.subject.principal }
        : {}),
    },
    score: clean.score,
    grade: clean.grade,
    confidence: clean.confidence,
    exposureLimit: clean.exposureLimit,
    methodologyVersion: clean.methodologyVersion,
    reportId: clean.reportId,
    reportHash: clean.reportHash,
    anchor: clean.onchainAnchor ?? null,
    issuedAt: clean.issuedAt,
    expiresAt: clean.expiresAt,
  };

  const validated = StandingCredentialBodySchema.parse(body);
  assertPostcondition(
    Date.parse(validated.expiresAt) <= Date.parse(clean.expiresAt),
    "Credential expiry exceeds report expiry"
  );
  assertPostcondition(
    Buffer.byteLength(canonicalizeJson(validated), "utf8") < MAX_CREDENTIAL_BYTES,
    "Serialized credential body exceeds 2048 bytes"
  );
  return validated;
}

export function verifyCredentialSignature(
  credential: StandingCredentialBody & { signature: ReportSignature },
  publicKeyPem: string
): boolean {
  const parsed = StandingCredentialSchema.safeParse(credential);
  if (!parsed.success) {
    return false;
  }
  const { signature, ...body } = parsed.data;
  return verifyCanonicalPayload(body, signature, publicKeyPem);
}
