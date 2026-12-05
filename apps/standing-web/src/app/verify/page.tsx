"use client";

import { useEffect, useState, type ChangeEvent } from "react";
import {
  STANDING_KEYS_VERSION,
  computeReportHashAsync,
  detectArtifactKind,
  verifyArtifactOffline,
  type Grade,
  type PreflightReceipt,
  type ReportV1,
  type ReportVerifyResult,
  type StandingArtifactKind,
  type StandingCredential,
  type StandingKeysDocument,
} from "@standing/core/browser";
import {
  getStandingKeys,
  verifyCredentialOnline,
  verifyPreflightOnline,
  verifyReportOnline,
} from "@/lib/api";
import { GradeBadge } from "@/components/GradeBadge";
import { formatUtcTimestamp, truncateAgentId } from "@/lib/format";

interface ArtifactPreview {
  kind: StandingArtifactKind;
  agentId: string;
  score?: number;
  grade?: Grade;
  decision?: string;
  approvedUsd?: number;
  purpose?: string;
  mandateStatus?: string;
}

const ARTIFACT_LABELS: Readonly<Record<StandingArtifactKind, string>> = {
  report: "standing.report.v1",
  preflight: "standing.preflight.v1",
  credential: "standing.credential.v1",
  unknown: "unrecognized",
};

function extractPreview(raw: unknown, kind: StandingArtifactKind): ArtifactPreview | null {
  if (typeof raw !== "object" || raw === null) {
    return null;
  }
  if (kind === "report") {
    const r = raw as Partial<ReportV1>;
    return {
      kind,
      agentId: r.subject?.agentId ?? "",
      score: r.score,
      grade: r.grade,
    };
  }
  if (kind === "credential") {
    const c = raw as Partial<StandingCredential>;
    return {
      kind,
      agentId: c.subject?.agentId ?? "",
      score: c.score,
      grade: c.grade,
    };
  }
  if (kind === "preflight") {
    const inner = (
      "receipt" in (raw as Record<string, unknown>)
        ? (raw as { receipt: Partial<PreflightReceipt> }).receipt
        : (raw as Partial<PreflightReceipt>)
    );
    return {
      kind,
      agentId: inner.subject?.agentId ?? "",
      decision: inner.decision,
      approvedUsd: inner.approvedUsd,
      purpose: inner.purpose,
      mandateStatus: inner.mandateStatus,
    };
  }
  return null;
}

export default function VerifyPage() {
  const [reportText, setReportText] = useState("");
  const [keysText, setKeysText] = useState("");
  const [singleKid, setSingleKid] = useState("");
  const [singlePubKeyBase64, setSinglePubKeyBase64] = useState("");
  const [enforceTtl, setEnforceTtl] = useState(true);
  const [keysStatus, setKeysStatus] = useState<string>("Loading /.well-known/standing-keys.json...");

  const [detectedKind, setDetectedKind] = useState<StandingArtifactKind>("unknown");
  const [offlineResult, setOfflineResult] = useState<ReportVerifyResult | null>(null);
  const [computedHash, setComputedHash] = useState<string | null>(null);
  const [parsedPreview, setParsedPreview] = useState<ArtifactPreview | null>(null);
  const [onlineResult, setOnlineResult] = useState<{
    valid: boolean;
    reason?: string;
    endpoint: string;
    verifiedAt: string;
  } | null>(null);
  const [onlineError, setOnlineError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function fetchWellKnownKeys() {
    setKeysStatus("Fetching /.well-known/standing-keys.json...");
    const res = await getStandingKeys();
    if (res.ok && res.data) {
      setKeysText(JSON.stringify(res.data, null, 2));
      setKeysStatus(`Loaded ${res.data.keys.length} signing key(s) from /.well-known/standing-keys.json.`);
    } else {
      setKeysStatus(
        "API keys endpoint offline — paste a standing.keys.v1 JSON document or single Ed25519 SPKI base64 public key below to verify completely offline."
      );
    }
  }

  useEffect(() => {
    try {
      const staged = window.sessionStorage.getItem("standing_verify_draft");
      if (staged) {
        setReportText(staged);
      }
    } catch {
    }
    void fetchWellKnownKeys();
  }, []);

  async function handleFileUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setReportText(text);
    setOfflineResult(null);
    setOnlineResult(null);
  }

  function resolveKeysDocument(): StandingKeysDocument | null {
    if (singlePubKeyBase64.trim().length > 0 && singleKid.trim().length > 0) {
      const now = new Date();
      const validFrom = new Date(now.getTime() - 365 * 86_400_000).toISOString();
      const validUntil = new Date(now.getTime() + 365 * 86_400_000).toISOString();
      const b64 = singlePubKeyBase64.trim();
      return {
        version: STANDING_KEYS_VERSION,
        updatedAt: now.toISOString(),
        keys: [
          {
            kid: singleKid.trim(),
            alg: "Ed25519",
            publicKeyBase64: b64,
            publicKeyPem: `-----BEGIN PUBLIC KEY-----\n${b64}\n-----END PUBLIC KEY-----`,
            validFrom,
            validUntil,
            status: "active",
          },
        ],
      };
    }

    if (keysText.trim().length > 0) {
      try {
        return JSON.parse(keysText) as StandingKeysDocument;
      } catch {
        return null;
      }
    }
    return null;
  }

  async function handleVerifyOffline() {
    setBusy(true);
    setOfflineResult(null);
    setOnlineResult(null);
    setOnlineError(null);
    setComputedHash(null);
    setParsedPreview(null);

    let rawInput: unknown;
    try {
      rawInput = JSON.parse(reportText);
    } catch {
      setDetectedKind("unknown");
      setOfflineResult({
        valid: false,
        reason: "INVALID_JSON_INPUT",
        verifiedAt: new Date().toISOString(),
      });
      setBusy(false);
      return;
    }

    const kind = detectArtifactKind(rawInput);
    setDetectedKind(kind);
    setParsedPreview(extractPreview(rawInput, kind));

    if (kind === "report") {
      try {
        const hashInfo = await computeReportHashAsync(rawInput as ReportV1);
        setComputedHash(hashInfo.reportHash);
      } catch {
        setComputedHash(null);
      }
    }

    const keysDoc = resolveKeysDocument();
    if (!keysDoc) {
      setOfflineResult({
        valid: false,
        reason: "MISSING_OR_INVALID_KEYS_DOCUMENT",
        verifiedAt: new Date().toISOString(),
      });
      setBusy(false);
      return;
    }

    const { result } = await verifyArtifactOffline(rawInput, keysDoc, { enforceTtl });
    setOfflineResult(result);
    setBusy(false);
  }

  async function handleVerifyOnline() {
    setOnlineError(null);
    setOnlineResult(null);
    let rawInput: unknown;
    try {
      rawInput = JSON.parse(reportText);
    } catch {
      setOnlineError("Artifact JSON is malformed.");
      return;
    }

    const kind = detectArtifactKind(rawInput);
    setDetectedKind(kind);
    setParsedPreview(extractPreview(rawInput, kind));
    setBusy(true);

    if (kind === "preflight") {
      const res = await verifyPreflightOnline(rawInput);
      setBusy(false);
      if (!res.ok || !res.data) {
        setOnlineError(res.error?.message ?? "Online preflight verification failed.");
        return;
      }
      setOnlineResult({
        valid: res.data.valid,
        reason: res.data.reason,
        endpoint: "/v1/preflight/verify",
        verifiedAt: new Date().toISOString(),
      });
      return;
    }

    if (kind === "credential") {
      const res = await verifyCredentialOnline(rawInput);
      setBusy(false);
      if (!res.ok || !res.data) {
        setOnlineError(res.error?.message ?? "Online credential verification failed.");
        return;
      }
      setOnlineResult({
        valid: res.data.valid,
        reason: res.data.reason,
        endpoint: "/v1/credential/verify",
        verifiedAt: new Date().toISOString(),
      });
      return;
    }

    const res = await verifyReportOnline(rawInput as ReportV1);
    setBusy(false);
    if (!res.ok || !res.data) {
      setOnlineError(res.error?.message ?? "Online verification endpoint failed.");
      return;
    }
    setOnlineResult({
      valid: res.data.valid,
      reason: res.data.reason,
      endpoint: "/v1/reports/verify",
      verifiedAt: res.data.verifiedAt,
    });
  }

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div className="page-eyebrow">CRYPTOGRAPHIC VERIFICATION · WEBCRYPTO Ed25519 + RFC 8785 JCS</div>
        <h1 className="page-title">Offline Artifact Verifier</h1>
        <p className="page-subtitle">
          Verify any <code className="mono">standing.report.v1</code> report,{" "}
          <code className="mono">standing.preflight.v1</code> receipt (or full preflight response),
          or <code className="mono">standing.credential.v1</code> AgentCard credential locally in
          your browser using WebCrypto Ed25519 — zero server trust required.
        </p>
      </div>

      <div className="grid-2">
        <section className="card stack-md" aria-label="Artifact JSON input">
          <div className="card-header" style={{ marginBottom: 0 }}>
            <div className="row-gap">
              <h2 className="card-title">1. Signed Artifact JSON</h2>
              {detectedKind !== "unknown" && (
                <span className="pill">{ARTIFACT_LABELS[detectedKind]}</span>
              )}
            </div>
            <label className="btn btn-sm" style={{ cursor: "pointer" }}>
              Upload .json
              <input
                type="file"
                accept=".json,application/json"
                onChange={handleFileUpload}
                className="sr-only"
              />
            </label>
          </div>

          <label htmlFor="verify-report-json" className="sr-only">
            Paste standing.report.v1, standing.preflight.v1, or standing.credential.v1 JSON
          </label>
          <textarea
            id="verify-report-json"
            className="textarea"
            rows={15}
            placeholder='Paste standing.report.v1, standing.preflight.v1 (or {decision, receipt}), or standing.credential.v1 JSON...'
            value={reportText}
            onChange={(e) => setReportText(e.target.value)}
          />

          <div className="row-between">
            <label style={{ display: "inline-flex", alignItems: "center", gap: "8px", fontSize: "0.84rem" }}>
              <input
                type="checkbox"
                checked={enforceTtl}
                onChange={(e) => setEnforceTtl(e.target.checked)}
              />
              Enforce artifact TTL expiry
            </label>

            <div className="row-gap">
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleVerifyOffline}
                disabled={busy || !reportText.trim()}
              >
                {busy ? "Verifying..." : "Verify Offline (Browser)"}
              </button>
              <button
                type="button"
                className="btn"
                onClick={handleVerifyOnline}
                disabled={busy || !reportText.trim()}
              >
                Cross-Check via API
              </button>
            </div>
          </div>
        </section>

        <section className="card stack-md" aria-label="Public signing keys">
          <div className="card-header" style={{ marginBottom: 0 }}>
            <h2 className="card-title">2. Bureau Public Keys (JWKS)</h2>
            <button type="button" className="btn btn-sm" onClick={fetchWellKnownKeys}>
              Refresh /.well-known
            </button>
          </div>

          <div style={{ fontSize: "0.82rem", color: "var(--ink-secondary)" }}>{keysStatus}</div>

          <div>
            <label htmlFor="verify-keys-json" className="field-label">
              standing.keys.v1 Document JSON
            </label>
            <textarea
              id="verify-keys-json"
              className="textarea"
              rows={10}
              placeholder='{"version":"standing.keys.v1","updatedAt":"...","keys":[...]}'
              value={keysText}
              onChange={(e) => setKeysText(e.target.value)}
            />
          </div>

          <div
            style={{ borderTop: "1px solid var(--border-hairline)", paddingTop: "12px" }}
            className="stack-sm"
          >
            <div style={{ fontSize: "0.8rem", color: "var(--ink-muted)" }}>
              Or override with a single pasted Ed25519 SPKI public key:
            </div>
            <div className="grid-2">
              <div>
                <label htmlFor="single-kid" className="field-label">
                  Key ID (kid)
                </label>
                <input
                  id="single-kid"
                  className="input mono"
                  type="text"
                  placeholder="standing-2026-12"
                  value={singleKid}
                  onChange={(e) => setSingleKid(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="single-pubkey" className="field-label">
                  SPKI Public Key (base64)
                </label>
                <input
                  id="single-pubkey"
                  className="input mono"
                  type="text"
                  placeholder="MCowBQYDK2VwAyEA..."
                  value={singlePubKeyBase64}
                  onChange={(e) => setSinglePubKeyBase64(e.target.value)}
                />
              </div>
            </div>
          </div>
        </section>
      </div>

      {offlineResult && (
        <section className="card-elevated stack-md" aria-label="Offline verification result">
          <div className={offlineResult.valid ? "banner-success" : "banner-danger"} role="status">
            <strong>
              {offlineResult.valid
                ? "OFFLINE SIGNATURE VERIFIED:"
                : "OFFLINE VERIFICATION FAILED:"}
            </strong>{" "}
            {offlineResult.valid
              ? `Canonical RFC 8785 JCS payload and Ed25519 signature for ${ARTIFACT_LABELS[detectedKind]} verified locally in WebCrypto.`
              : `Reason: ${offlineResult.reason ?? "UNKNOWN_ERROR"}`}
          </div>

          <div className="kv-grid">
            <div className="kv-item">
              <div className="kv-label">Artifact Type</div>
              <div className="kv-value mono">{ARTIFACT_LABELS[detectedKind]}</div>
            </div>
            <div className="kv-item">
              <div className="kv-label">Verified At</div>
              <div className="kv-value">{formatUtcTimestamp(offlineResult.verifiedAt)}</div>
            </div>
            <div className="kv-item">
              <div className="kv-label">Bound Report Hash</div>
              <div className="kv-value">{computedHash ?? offlineResult.reportHash ?? "N/A"}</div>
            </div>
            {parsedPreview && parsedPreview.kind === "preflight" && (
              <div className="kv-item">
                <div className="kv-label">Preflight Decision</div>
                <div className="kv-value mono">
                  {(parsedPreview.decision ?? "").toUpperCase()} · ${parsedPreview.approvedUsd ?? 0} USD · {parsedPreview.purpose ?? ""} ({parsedPreview.mandateStatus ?? "none"})
                </div>
              </div>
            )}
            {parsedPreview && parsedPreview.kind !== "preflight" && (
              <div className="kv-item">
                <div className="kv-label">Subject &amp; Score</div>
                <div className="row-gap" style={{ marginTop: "4px" }}>
                  <span className="mono">
                    Agent #{truncateAgentId(parsedPreview.agentId)} · {parsedPreview.score ?? "—"}
                  </span>
                  {parsedPreview.grade && <GradeBadge grade={parsedPreview.grade} size="sm" />}
                </div>
              </div>
            )}
          </div>
        </section>
      )}

      {onlineResult && (
        <section className="card" aria-label="Online API verification result">
          <div className={onlineResult.valid ? "banner-success" : "banner-danger"} role="status">
            <strong>API Cross-Check ({onlineResult.valid ? "VALID" : "INVALID"}):</strong>{" "}
            {onlineResult.valid
              ? `Confirmed by ${onlineResult.endpoint} at ${formatUtcTimestamp(onlineResult.verifiedAt)}.`
              : `Rejected by ${onlineResult.endpoint} with reason: ${onlineResult.reason ?? "UNKNOWN"}`}
          </div>
        </section>
      )}

      {onlineError && (
        <div className="banner-offline" role="alert">
          <strong>API Cross-Check Unavailable:</strong> {onlineError}
        </div>
      )}
    </div>
  );
}
