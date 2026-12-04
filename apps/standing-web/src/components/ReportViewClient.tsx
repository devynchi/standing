"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import type { PaymentProof, ReportV1, X402Challenge } from "@standing/core/browser";
import { getPaidReport, type ReportPreviewResponse } from "@/lib/api";
import { ScoreGauge } from "./ScoreGauge";
import { GradeBadge } from "./GradeBadge";
import { ExposureLimitCard } from "./ExposureLimitCard";
import { SubscoreBars } from "./SubscoreBars";
import { ReasonCodeList } from "./ReasonCodeList";
import { EvidenceTimeline } from "./EvidenceTimeline";
import { PaymentModal } from "./PaymentModal";
import {
  bscScanAddressUrl,
  bscScanTxUrl,
  formatUtcTimestamp,
  truncateAgentId,
  truncateHex,
} from "@/lib/format";

interface ReportViewClientProps {
  reportId: string;
  preview: ReportPreviewResponse | null;
  initialChallenge: X402Challenge | null;
  demoMode: boolean;
  offlineError: string | null;
}

export function ReportViewClient({
  reportId,
  preview,
  initialChallenge,
  demoMode,
  offlineError,
}: ReportViewClientProps) {
  const [signedReport, setSignedReport] = useState<ReportV1 | null>(null);
  const [challenge, setChallenge] = useState<X402Challenge | null>(
    initialChallenge ?? preview?.challenge ?? null
  );
  const [modalOpen, setModalOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    try {
      const cached = window.sessionStorage.getItem(`standing_report_${reportId}`);
      if (cached) {
        const parsed = JSON.parse(cached) as ReportV1;
        if (parsed && parsed.version === "standing.report.v1" && parsed.reportId === reportId) {
          setSignedReport(parsed);
        }
      }
    } catch {
    }
  }, [reportId]);

  async function handleUnlockClick() {
    setError(null);
    if (!challenge) {
      setSubmitting(true);
      const res = await getPaidReport(reportId);
      setSubmitting(false);
      if (res.ok && res.data) {
        setSignedReport(res.data);
        return;
      }
      if (res.status === 402 && res.challenge) {
        setChallenge(res.challenge);
      } else if (res.error) {
        setError(res.error.message);
      }
    }
    setModalOpen(true);
  }

  async function handleSubmitProof(proof: PaymentProof) {
    setSubmitting(true);
    setError(null);
    const res = await getPaidReport(reportId, proof);
    setSubmitting(false);

    if (res.ok && res.data) {
      setSignedReport(res.data);
      setModalOpen(false);
      try {
        window.sessionStorage.setItem(
          `standing_report_${res.data.reportId}`,
          JSON.stringify(res.data)
        );
      } catch {
      }
      return;
    }

    if (res.status === 402 && res.challenge) {
      setChallenge(res.challenge);
    }
    setError(res.error?.message ?? "Payment verification failed.");
  }

  function handleDownloadJson() {
    if (!signedReport) return;
    const blob = new Blob([JSON.stringify(signedReport, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${signedReport.reportId}.standing.report.v1.json`;
    link.click();
    URL.revokeObjectURL(url);
  }

  function handleStageForVerifier() {
    if (!signedReport) return;
    try {
      window.sessionStorage.setItem("standing_verify_draft", JSON.stringify(signedReport, null, 2));
    } catch {
    }
  }

  function handlePrintPdf() {
    window.print();
  }

  if (!preview && !signedReport) {
    return (
      <div className="stack-md">
        <div className="banner-offline" role="alert">
          <strong>Report Preview Unavailable:</strong>{" "}
          {offlineError ?? "Report could not be retrieved from the Standing API."}
        </div>
        <div className="row-gap">
          <Link href="/agents" className="btn">
            Browse Directory
          </Link>
          <Link href="/verify" className="btn btn-primary">
            Verify Local Report JSON
          </Link>
        </div>
      </div>
    );
  }

  if (signedReport) {
    return (
      <div className="stack-lg">
        {demoMode && (
          <div className="banner-demo no-print" role="status">
            <span>
              <strong>DEMO REPORT:</strong> Issued from local demo environment. Verify Ed25519
              signature offline on <Link href="/verify">/verify</Link>.
            </span>
          </div>
        )}

        <div className="page-header">
          <div className="row-between">
            <div>
              <div className="page-eyebrow">
                STANDING SIGNED CREDIT REPORT · {signedReport.version}
              </div>
              <div className="row-gap" style={{ marginBottom: "6px" }}>
                <h1 className="page-title" style={{ margin: 0 }}>
                  {signedReport.subject.agentName ?? `Agent #${truncateAgentId(signedReport.subject.agentId)}`}
                </h1>
                <GradeBadge grade={signedReport.grade} size="lg" />
                <span className="pill pill-green">SIGNED Ed25519</span>
              </div>
              <div className="mono" style={{ fontSize: "0.8rem", color: "var(--ink-secondary)" }}>
                Report ID: {signedReport.reportId} · Issued{" "}
                {formatUtcTimestamp(signedReport.issuedAt)} · Expires{" "}
                {formatUtcTimestamp(signedReport.expiresAt)}
              </div>
            </div>

            <div className="row-gap no-print">
              <button type="button" className="btn btn-primary" onClick={handleDownloadJson}>
                Download JSON
              </button>
              <button type="button" className="btn" onClick={handlePrintPdf}>
                Print / Save PDF
              </button>
              <Link
                href="/verify"
                className="btn"
                onClick={handleStageForVerifier}
              >
                Verify Offline →
              </Link>
            </div>
          </div>
        </div>

        <div className="grid-profile">
          <div className="stack-md">
            <ScoreGauge
              score={signedReport.score}
              grade={signedReport.grade}
              confidence={signedReport.confidence}
              lastIndexedAt={signedReport.dataFreshness.lastIndexedAt}
              lastIndexedBlock={signedReport.dataFreshness.lastIndexedBlock}
            />

            <section className="card" aria-label="Cryptographic attestation">
              <div className="card-header">
                <h2 className="card-title">Cryptographic Attestation</h2>
                <span className="pill pill-green">{signedReport.signature.alg}</span>
              </div>
              <div className="stack-sm">
                <div className="kv-item">
                  <div className="kv-label">Report Hash (RFC 8785 JCS SHA-256)</div>
                  <div className="kv-value">{signedReport.reportHash}</div>
                </div>
                <div className="kv-item">
                  <div className="kv-label">Key ID (kid)</div>
                  <div className="kv-value">{signedReport.signature.kid}</div>
                </div>
                <div className="kv-item">
                  <div className="kv-label">Ed25519 Signature (base64)</div>
                  <div className="kv-value">{signedReport.signature.value}</div>
                </div>
                <div className="kv-item">
                  <div className="kv-label">Methodology Version</div>
                  <div className="kv-value">{signedReport.methodologyVersion}</div>
                </div>
              </div>
            </section>

            {signedReport.onchainAnchor && (
              <section className="card" aria-label="On-chain BSC anchor">
                <div className="card-header">
                  <h2 className="card-title">Anchored on BSC</h2>
                  <span className="pill pill-green">VERIFIED</span>
                </div>
                <div className="stack-sm">
                  <div className="kv-item">
                    <div className="kv-label">Registry Contract</div>
                    <div className="kv-value">
                      <a
                        href={bscScanAddressUrl(signedReport.onchainAnchor.contract)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {signedReport.onchainAnchor.contract} ↗
                      </a>
                    </div>
                  </div>
                  <div className="kv-item">
                    <div className="kv-label">Anchor Tx</div>
                    <div className="kv-value">
                      <a
                        href={bscScanTxUrl(signedReport.onchainAnchor.txHash)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {truncateHex(signedReport.onchainAnchor.txHash, 14, 10)} ↗
                      </a>
                    </div>
                  </div>
                  <div className="kv-item">
                    <div className="kv-label">Agent Key</div>
                    <div className="kv-value">{signedReport.onchainAnchor.agentKey}</div>
                  </div>
                </div>
              </section>
            )}
          </div>

          <div className="stack-md">
            <ExposureLimitCard
              perJobUsd={signedReport.exposureLimit.perJobUsd}
              monthlyUsd={signedReport.exposureLimit.monthlyUsd}
              confidence={signedReport.confidence}
              reasonCodes={signedReport.reasonCodes}
            />

            <SubscoreBars
              subscores={signedReport.subscores}
              performanceVerified={signedReport.reasonCodes.includes("PERF_VERIFIED")}
            />

            <ReasonCodeList reasonCodes={signedReport.reasonCodes} />

            <EvidenceTimeline evidence={signedReport.evidence} />

            <section className="card">
              <div className="card-header">
                <h2 className="card-title">Signed Report JSON</h2>
                <span className="pill">{signedReport.version}</span>
              </div>
              <pre className="code-block">{JSON.stringify(signedReport, null, 2)}</pre>
            </section>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="stack-lg">
      {demoMode && (
        <div className="banner-demo" role="status">
          <span>
            <strong>DEMO PREVIEW:</strong> Seeded demonstration report preview served by local API.
          </span>
        </div>
      )}

      <div className="page-header">
        <div className="row-between">
          <div>
            <div className="page-eyebrow">REPORT PREVIEW · x402 PAYWALL ($0.25 USDT)</div>
            <div className="row-gap" style={{ marginBottom: "6px" }}>
              <h1 className="page-title" style={{ margin: 0 }}>
                {preview?.agentName ?? `Agent #${truncateAgentId(preview?.agentId ?? "")}`}
              </h1>
              {preview && <GradeBadge grade={preview.grade} size="lg" />}
              <span className="pill pill-amber">PREVIEW · SIGNATURE LOCKED</span>
            </div>
            <div className="mono" style={{ fontSize: "0.8rem", color: "var(--ink-secondary)" }}>
              Report ID: {reportId} · Principal: {preview?.address}
            </div>
          </div>

          <div className="row-gap no-print">
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleUnlockClick}
              disabled={submitting}
            >
              {submitting ? "Loading Challenge..." : "Pay $0.25 via x402 to Unlock"}
            </button>
            {preview && (
              <Link href={`/agents/${encodeURIComponent(preview.agentId)}`} className="btn">
                Agent Profile
              </Link>
            )}
          </div>
        </div>
      </div>

      {error && !modalOpen && (
        <div className="banner-danger" role="alert">
          {error}
        </div>
      )}

      {preview && (
        <div className="grid-profile">
          <div className="stack-md">
            <ScoreGauge
              score={preview.score}
              grade={preview.grade}
              confidence={preview.confidence}
              lastIndexedAt={preview.dataFreshness.lastIndexedAt}
              lastIndexedBlock={preview.dataFreshness.lastIndexedBlock}
            />

            <section className="card-elevated stack-sm">
              <h2 className="card-title">What Unlocks After On-Chain x402 Payment</h2>
              <p style={{ margin: 0, fontSize: "0.86rem", color: "var(--ink-secondary)" }}>
                Unlocking yields the complete <code className="mono">standing.report.v1</code>{" "}
                document with full 5-dimension subscores, timestamped BSC &amp; payment evidence
                items, RFC 8785 JCS SHA-256 report hash, Ed25519 cryptographic signature, JSON
                download, print-to-PDF view, and offline verification.
              </p>
              <div style={{ marginTop: "4px" }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ width: "100%" }}
                  onClick={handleUnlockClick}
                >
                  Open x402 Payment Instructions
                </button>
              </div>
            </section>
          </div>

          <div className="stack-md">
            <ExposureLimitCard
              perJobUsd={preview.exposureLimit.perJobUsd}
              monthlyUsd={preview.exposureLimit.monthlyUsd}
              confidence={preview.confidence}
              reasonCodes={preview.reasonCodes}
            />

            <ReasonCodeList reasonCodes={preview.reasonCodes} />
          </div>
        </div>
      )}

      <PaymentModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        challenge={challenge}
        resourceLabel={`/v1/reports/${reportId}`}
        onSubmitProof={handleSubmitProof}
        submitting={submitting}
        errorMessage={error}
      />
    </div>
  );
}
