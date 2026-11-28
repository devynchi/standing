"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { PaymentProof, ReportV1, X402Challenge } from "@standing/core/browser";
import { getAgentReport } from "@/lib/api";
import { PaymentModal } from "./PaymentModal";
import { WatchButton } from "./WatchButton";

interface AgentProfileActionsProps {
  agentId: string;
  latestReportId?: string;
}

export function AgentProfileActions({ agentId, latestReportId }: AgentProfileActionsProps) {
  const router = useRouter();
  const [modalOpen, setModalOpen] = useState(false);
  const [challenge, setChallenge] = useState<X402Challenge | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unlockedReport, setUnlockedReport] = useState<ReportV1 | null>(null);

  async function handleRequestPaidReport() {
    setLoading(true);
    setError(null);
    const res = await getAgentReport(agentId);
    setLoading(false);

    if (res.ok && res.data) {
      setUnlockedReport(res.data);
      router.push(`/reports/${encodeURIComponent(res.data.reportId)}`);
      return;
    }

    if (res.status === 402) {
      setChallenge(res.challenge ?? null);
      setModalOpen(true);
      return;
    }

    setError(res.error?.message ?? "Unable to fetch paid report challenge.");
  }

  async function handleSubmitProof(proof: PaymentProof) {
    setLoading(true);
    setError(null);
    const res = await getAgentReport(agentId, proof);
    setLoading(false);

    if (res.ok && res.data) {
      setUnlockedReport(res.data);
      setModalOpen(false);
      try {
        window.sessionStorage.setItem(
          `standing_report_${res.data.reportId}`,
          JSON.stringify(res.data)
        );
      } catch {
      }
      router.push(`/reports/${encodeURIComponent(res.data.reportId)}`);
      return;
    }

    setError(res.error?.message ?? "Payment verification failed.");
  }

  return (
    <div className="stack-sm no-print">
      <div className="row-gap">
        <button
          type="button"
          className="btn btn-primary"
          onClick={handleRequestPaidReport}
          disabled={loading}
        >
          {loading ? "Requesting x402..." : "Buy Full Signed Report ($0.25)"}
        </button>

        {latestReportId && (
          <Link href={`/reports/${encodeURIComponent(latestReportId)}`} className="btn">
            Report Preview
          </Link>
        )}

        <WatchButton agentId={agentId} />
      </div>

      {error && !modalOpen && (
        <div className="banner-danger" role="alert">
          {error}
        </div>
      )}

      {unlockedReport && (
        <div className="banner-success" role="status">
          Report <span className="mono">{unlockedReport.reportId}</span> unlocked.{" "}
          <Link href={`/reports/${encodeURIComponent(unlockedReport.reportId)}`}>
            Open signed report →
          </Link>
        </div>
      )}

      <PaymentModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        challenge={challenge}
        resourceLabel={`/v1/agents/${agentId}/report`}
        onSubmitProof={handleSubmitProof}
        submitting={loading}
        errorMessage={error}
      />
    </div>
  );
}
