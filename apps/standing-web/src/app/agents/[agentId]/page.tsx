import Link from "next/link";
import { BINANCE_AGENT_ID_CONTRACT } from "@standing/core/browser";
import { getAgentProfile } from "@/lib/api";
import { ScoreGauge } from "@/components/ScoreGauge";
import { GradeBadge } from "@/components/GradeBadge";
import { ExposureLimitCard } from "@/components/ExposureLimitCard";
import { SubscoreBars } from "@/components/SubscoreBars";
import { ReasonCodeList } from "@/components/ReasonCodeList";
import { EvidenceTimeline } from "@/components/EvidenceTimeline";
import { BadgePreview } from "@/components/BadgePreview";
import { AgentProfileActions } from "@/components/AgentProfileActions";
import { AgentIntegrationPanel } from "@/components/AgentIntegrationPanel";
import {
  bscScanAddressUrl,
  bscScanTxUrl,
  computeFreshnessStatus,
  extractExecutorAddress,
  formatUtcTimestamp,
  truncateAgentId,
  truncateHex,
} from "@/lib/format";
import { AgentIdDisplay } from "@/components/AgentIdDisplay";

export const dynamic = "force-dynamic";

interface AgentProfilePageProps {
  params: Promise<{ agentId: string }>;
}

export default async function AgentProfilePage({ params }: AgentProfilePageProps) {
  const { agentId } = await params;
  const decodedId = decodeURIComponent(agentId);
  const res = await getAgentProfile(decodedId);

  if (!res.ok || !res.data) {
    return (
      <div className="stack-md">
        <div className="page-header">
          <div className="page-eyebrow">AGENT CREDIT FILE</div>
          <h1 className="page-title">Agent #{decodedId}</h1>
        </div>
        <div className="banner-offline" role="alert">
          <strong>Profile Unavailable:</strong>{" "}
          {res.error?.message ?? "Agent credit file could not be loaded."}
        </div>
        <div className="row-gap">
          <Link href="/agents" className="btn">
            ← Back to Directory
          </Link>
          <Link href="/claim" className="btn btn-primary">
            Claim Agent ID
          </Link>
        </div>
      </div>
    );
  }

  const profile = res.data;
  const { agent, scoreSummary, subscores, evidence, dataFreshness, fleetAgents, onchainAnchor } =
    profile;
  const freshness = computeFreshnessStatus(dataFreshness.lastIndexedAt);

  return (
    <div className="stack-lg">
      {profile.demoMode && (
        <div className="banner-demo" role="status">
          <span>
            <strong>DEMO PROFILE:</strong> Seeded demonstration credit file served by local API.
          </span>
          <Link href="/stats" style={{ color: "inherit", fontWeight: 700 }}>
            Stats Proof →
          </Link>
        </div>
      )}

      <div className="page-header">
        <div className="row-between">
          <div>
            <div className="page-eyebrow">
              AGENT CREDIT FILE · BSC AGENT ID #{truncateAgentId(scoreSummary.agentId)}
            </div>
            <div className="row-gap" style={{ marginBottom: "8px" }}>
              <h1 className="page-title" style={{ margin: 0 }}>
                {scoreSummary.agentName ??
                  agent.agentName ??
                  `Agent #${truncateAgentId(scoreSummary.agentId)}`}
              </h1>
              <GradeBadge grade={scoreSummary.grade} size="lg" />
              <span className={`pill pill-${freshness.tier}`}>{freshness.label}</span>
            </div>
            <div className="mono" style={{ fontSize: "0.82rem", color: "var(--ink-secondary)" }}>
              Principal:{" "}
              <a href={bscScanAddressUrl(scoreSummary.address)} target="_blank" rel="noreferrer">
                {scoreSummary.address} ↗
              </a>
            </div>
          </div>

          <AgentProfileActions
            agentId={scoreSummary.agentId}
            latestReportId={profile.latestReportId}
          />
        </div>
      </div>

      <div className="grid-profile">
        <div className="stack-md">
          <ScoreGauge
            score={scoreSummary.score}
            grade={scoreSummary.grade}
            confidence={scoreSummary.confidence}
            lastIndexedAt={dataFreshness.lastIndexedAt}
            lastIndexedBlock={dataFreshness.lastIndexedBlock}
          />

          <section className="card" aria-label="Identity verification details">
            <div className="card-header">
              <h2 className="card-title">Identity Root</h2>
              <span className="pill pill-green">ERC-721 VERIFIED</span>
            </div>
            <div className="stack-sm">
              <div className="kv-item">
                <div className="kv-label">Agent ID Token</div>
                <div className="kv-value">
                  <AgentIdDisplay agentId={scoreSummary.agentId} copyable />
                </div>
              </div>
              <div className="kv-item">
                <div className="kv-label">Status</div>
                <div className="kv-value" style={{ textTransform: "uppercase" }}>
                  {agent.status ?? "claimed"}
                </div>
              </div>
              <div className="kv-item">
                <div className="kv-label">Claimed At</div>
                <div className="kv-value">{formatUtcTimestamp(agent.claimedAt)}</div>
              </div>
              <div className="kv-item">
                <div className="kv-label">Agent ID Contract (BSC)</div>
                <div className="kv-value">
                  <a
                    href={bscScanAddressUrl(BINANCE_AGENT_ID_CONTRACT)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {truncateHex(BINANCE_AGENT_ID_CONTRACT, 10, 8)} ↗
                  </a>
                </div>
              </div>
              <div className="kv-item">
                <div className="kv-label">Data Freshness</div>
                <div className="kv-value">
                  Block #{dataFreshness.lastIndexedBlock.toLocaleString("en-US")} ·{" "}
                  {formatUtcTimestamp(dataFreshness.lastIndexedAt)}
                </div>
              </div>
            </div>
          </section>

          <section className="card" aria-label="On-chain BSC anchor status">
            <div className="card-header">
              <h2 className="card-title">Anchored on BSC</h2>
              <span className={`pill ${onchainAnchor ? "pill-green" : "pill-amber"}`}>
                {onchainAnchor ? "ANCHORED" : "OFF-CHAIN ONLY"}
              </span>
            </div>
            {onchainAnchor ? (
              <div className="stack-sm">
                <div className="kv-item">
                  <div className="kv-label">StandingRegistry Contract</div>
                  <div className="kv-value">
                    <a
                      href={bscScanAddressUrl(onchainAnchor.contract)}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {truncateHex(onchainAnchor.contract, 10, 8)} ↗
                    </a>
                  </div>
                </div>
                <div className="kv-item">
                  <div className="kv-label">Anchor Transaction</div>
                  <div className="kv-value">
                    <a href={bscScanTxUrl(onchainAnchor.txHash)} target="_blank" rel="noreferrer">
                      {truncateHex(onchainAnchor.txHash, 12, 10)} ↗
                    </a>
                  </div>
                </div>
                <div className="kv-item">
                  <div className="kv-label">Agent Key (bytes32)</div>
                  <div className="kv-value">{truncateHex(onchainAnchor.agentKey, 12, 10)}</div>
                </div>
                <div className="kv-item">
                  <div className="kv-label">Anchor Block</div>
                  <div className="kv-value">#{onchainAnchor.blockNumber.toLocaleString("en-US")}</div>
                </div>
              </div>
            ) : (
              <p style={{ margin: 0, fontSize: "0.84rem", color: "var(--ink-secondary)" }}>
                This agent has not yet anchored a report hash to{" "}
                <code className="mono">StandingRegistry</code>. Register a fleet agent from{" "}
                <Link href="/claim" className="inline-link">/claim</Link> or{" "}
                <Link href="/dashboard" className="inline-link">/dashboard</Link> to enable
                on-chain report anchoring.
              </p>
            )}
          </section>

          <BadgePreview
            agentId={scoreSummary.agentId}
            score={scoreSummary.score}
            grade={scoreSummary.grade}
          />
        </div>

        <div className="stack-md">
          <ExposureLimitCard
            perJobUsd={scoreSummary.exposureLimit.perJobUsd}
            monthlyUsd={scoreSummary.exposureLimit.monthlyUsd}
            confidence={scoreSummary.confidence}
            reasonCodes={scoreSummary.reasonCodes}
          />

          <SubscoreBars
            subscores={subscores}
            performanceVerified={scoreSummary.reasonCodes.includes("PERF_VERIFIED")}
          />

          <ReasonCodeList reasonCodes={scoreSummary.reasonCodes} />

          <section className="card" aria-label="Registered fleet agents">
            <div className="card-header">
              <h2 className="card-title">Fleet Agents Under Principal</h2>
              <span className="pill">{fleetAgents.length} fleet agents</span>
            </div>
            {fleetAgents.length === 0 ? (
              <p style={{ margin: 0, fontSize: "0.86rem", color: "var(--ink-muted)" }}>
                No fleet agents registered under this principal yet.
              </p>
            ) : (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Fleet Name</th>
                      <th>Agent Key</th>
                      <th>Executor</th>
                      <th>Profile Hash</th>
                      <th>Status</th>
                      <th>Register Tx</th>
                    </tr>
                  </thead>
                  <tbody>
                    {fleetAgents.map((fleet) => {
                      const executorAddress = extractExecutorAddress(fleet.profileJson);
                      return (
                        <tr key={fleet.agentKey}>
                          <td>
                            <strong>{fleet.name}</strong>
                            {fleet.description && (
                              <div style={{ fontSize: "0.78rem", color: "var(--ink-muted)" }}>
                                {fleet.description}
                              </div>
                            )}
                          </td>
                          <td className="mono" style={{ fontSize: "0.78rem" }}>
                            {truncateHex(fleet.agentKey, 10, 8)}
                          </td>
                          <td className="mono" style={{ fontSize: "0.78rem", whiteSpace: "nowrap" }}>
                            {executorAddress ? (
                              <a
                                href={bscScanAddressUrl(executorAddress)}
                                target="_blank"
                                rel="noreferrer"
                                className="nowrap-link"
                              >
                                {truncateHex(executorAddress, 8, 6)} ↗
                              </a>
                            ) : (
                              "—"
                            )}
                          </td>
                          <td className="mono" style={{ fontSize: "0.78rem" }}>
                            {truncateHex(fleet.profileHash, 10, 8)}
                          </td>
                          <td>
                            <span
                              className={`pill ${fleet.status === "active" ? "pill-green" : "pill-amber"}`}
                            >
                              {fleet.status}
                            </span>
                          </td>
                          <td className="mono" style={{ fontSize: "0.78rem", whiteSpace: "nowrap" }}>
                            {fleet.registerTxHash ? (
                              <a
                                href={bscScanTxUrl(fleet.registerTxHash)}
                                target="_blank"
                                rel="noreferrer"
                                className="nowrap-link"
                              >
                                {truncateHex(fleet.registerTxHash, 8, 6)} ↗
                              </a>
                            ) : (
                              "—"
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <AgentIntegrationPanel
            agentId={scoreSummary.agentId}
            agentName={
              scoreSummary.agentName ??
              agent.agentName ??
              `Agent #${truncateAgentId(scoreSummary.agentId)}`
            }
            principalAddress={scoreSummary.address}
            defaultPerJobUsd={scoreSummary.exposureLimit.perJobUsd}
          />

          <EvidenceTimeline evidence={evidence} />
        </div>
      </div>
    </div>
  );
}
