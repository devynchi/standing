import Link from "next/link";
import { AgentSearch } from "@/components/AgentSearch";
import { GradeBadge } from "@/components/GradeBadge";
import { getStats, listAgents } from "@/lib/api";
import {
  classifyReasonCode,
  computeFreshnessStatus,
  formatUsd,
  pluralize,
  sortReasonCodesBySeverity,
  truncateAgentId,
  truncateHex,
} from "@/lib/format";
import { AgentIdDisplay } from "@/components/AgentIdDisplay";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const [statsRes, agentsRes] = await Promise.all([
    getStats(),
    listAgents({ limit: 8 }),
  ]);

  const stats = statsRes.ok ? statsRes.data : null;
  const agents = agentsRes.ok && agentsRes.data ? agentsRes.data.agents : [];
  const demoMode = Boolean(statsRes.demoMode || agentsRes.demoMode);
  const apiOffline = !statsRes.ok && !agentsRes.ok;

  return (
    <div className="stack-lg">
      {demoMode && (
        <div className="banner-demo" role="status">
          <span>
            <strong>DEMO MODE:</strong> Connected API is serving seeded demonstration records.
            Production metrics require live BSC Agent ID claims and x402 transactions.
          </span>
          <Link href="/stats" className="mono" style={{ color: "inherit", fontWeight: 700 }}>
            Inspect Public Proof →
          </Link>
        </div>
      )}

      {apiOffline && (
        <div className="banner-offline" role="status">
          <strong>Standing API Offline:</strong> Live directory and telemetry could not be
          reached. Start the API server (<code className="mono">pnpm api:dev</code>) or use the{" "}
          <Link href="/verify">Offline Report Verifier</Link> and{" "}
          <Link href="/methodology">Methodology</Link> directly.
        </div>
      )}

      <section className="hero-panel">
        <span className="highlight-tag">Binance Agent ID · BSC Credit Bureau · x402 Reports</span>
        <h1 className="hero-headline">
          Identity you can&apos;t fake. History you can&apos;t erase.
        </h1>
        <p className="hero-tagline">
          A limit you can act on. Deterministic 300–850 credit scoring, Ed25519-signed portable
          reports, and on-chain BSC anchoring with zero custody.
        </p>

        <div className="hero-actions">
          <Link href="/claim" className="btn btn-primary">
            Claim your Agent ID
          </Link>
          <Link href="/agents" className="btn">
            Browse Directory
          </Link>
          <Link href="/verify" className="btn">
            Verify Report Offline
          </Link>
        </div>

        <AgentSearch variant="dock" />
      </section>

      <section aria-label="Live bureau statistics">
        <div className="row-between" style={{ marginBottom: "12px" }}>
          <h2 className="card-title">Live Bureau Telemetry</h2>
          <Link href="/stats" style={{ fontSize: "0.82rem", fontWeight: 500 }}>
            View public proof table →
          </Link>
        </div>

        <div className="grid-4">
          <div className="metric-card">
            <div className="metric-label">Unique Agent ID Holders</div>
            <div className="metric-value">
              {stats ? stats.uniqueAgentIdHolders.toLocaleString("en-US") : "—"}
            </div>
            <div className="metric-sub">
              {stats ? `${pluralize(stats.uniqueClaimants, "claim")} · ${stats.uniqueRegistrants.toLocaleString("en-US")} on-chain` : "API unavailable"}
            </div>
          </div>

          <div className="metric-card">
            <div className="metric-label">Indexed Agents &amp; Fleet</div>
            <div className="metric-value">
              {stats ? stats.totalAgents.toLocaleString("en-US") : "—"}
            </div>
            <div className="metric-sub">
              {stats ? `${pluralize(stats.totalFleetAgents, "registered fleet agent")}` : "API unavailable"}
            </div>
          </div>

          <div className="metric-card">
            <div className="metric-label">x402 Reports Sold</div>
            <div className="metric-value">
              {stats ? stats.totalReportsSold.toLocaleString("en-US") : "—"}
            </div>
            <div className="metric-sub">
              {stats ? `${pluralize(stats.uniquePayers, "unique Agent ID payer")}` : "API unavailable"}
            </div>
          </div>

          <div className="metric-card">
            <div className="metric-label">Verified x402 Volume</div>
            <div className="metric-value">
              {stats ? formatUsd(stats.totalPaymentVolumeUsd) : "—"}
            </div>
            <div className="metric-sub">
              {stats ? `${pluralize(stats.totalReportsIssued, "signed report")} issued` : "API unavailable"}
            </div>
          </div>
        </div>
      </section>

      <section className="card" aria-label="Top rated agents">
        <div className="card-header">
          <div>
            <h2 className="card-title">Rated Agents Snapshot</h2>
            <p style={{ margin: "4px 0 0", fontSize: "0.84rem", color: "var(--ink-secondary)" }}>
              Every score is backed by Binance Agent ID ownership, confidence rating, freshness,
              and explicit reason codes.
            </p>
          </div>
          <Link href="/agents" className="btn btn-sm">
            Full Directory →
          </Link>
        </div>

        {agents.length === 0 ? (
          <p style={{ margin: 0, color: "var(--ink-secondary)", fontSize: "0.88rem" }}>
            {apiOffline
              ? "Connect the Standing API and run pnpm seed to inspect rated agent profiles."
              : "No indexed agents found yet. Claim an Agent ID to appear in the directory."}
          </p>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Agent</th>
                  <th>Score</th>
                  <th>Grade</th>
                  <th>Confidence</th>
                  <th>Per-Job / Monthly Limit</th>
                  <th>Freshness</th>
                  <th>Reason Highlights</th>
                </tr>
              </thead>
              <tbody>
                {agents.map((item) => {
                  const freshness = computeFreshnessStatus(item.lastIndexedAt ?? item.updatedAt);
                  return (
                    <tr key={item.agentId}>
                      <td>
                        <div className="stack-sm" style={{ gap: "2px" }}>
                          <Link
                            href={`/agents/${encodeURIComponent(item.agentId)}`}
                            style={{ fontWeight: 600 }}
                          >
                            {item.agentName ? item.agentName : `Agent #${truncateAgentId(item.agentId)}`}
                          </Link>
                          <span
                            className="mono"
                            style={{
                              fontSize: "0.75rem",
                              color: "var(--ink-muted)",
                              whiteSpace: "nowrap",
                            }}
                          >
                            <AgentIdDisplay agentId={item.agentId} prefix="ID #" /> ·{" "}
                            {truncateHex(item.address, 6, 4)}
                          </span>
                        </div>
                      </td>
                      <td className="mono" style={{ fontWeight: 700, fontSize: "1rem" }}>
                        {item.score}
                      </td>
                      <td>
                        <GradeBadge grade={item.grade} size="sm" />
                      </td>
                      <td className="mono">{item.confidence}%</td>
                      <td className="mono">
                        {formatUsd(item.exposureLimit.perJobUsd)} /{" "}
                        {formatUsd(item.exposureLimit.monthlyUsd)}
                      </td>
                      <td>
                        <span className={`pill pill-${freshness.tier}`}>{freshness.label}</span>
                      </td>
                      <td>
                        <div className="row-gap" style={{ gap: "4px" }}>
                          {sortReasonCodesBySeverity(item.reasonCodes)
                            .slice(0, 2)
                            .map((code) => {
                              const severity = classifyReasonCode(code);
                              const pillVariant =
                                severity === "hardstop"
                                  ? " pill-red"
                                  : severity === "warning"
                                    ? " pill-amber"
                                    : severity === "positive"
                                      ? " pill-green"
                                      : "";
                              return (
                                <span key={code} className={`pill${pillVariant}`}>
                                  {code}
                                </span>
                              );
                            })}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="grid-3" aria-label="Core bureau pillars">
        <article className="deck-card">
          <span className="highlight-tag">01 · Sybil-Resistant Root</span>
          <h3 className="deck-card-title">Non-Transferable Agent ID</h3>
          <p className="deck-card-body">
            Anchored to the soulbound Binance Agent ID on BSC. One human principal can register
            multiple fleet agents in <code className="mono">StandingRegistry</code> without losing
            accountability.
          </p>
        </article>

        <article className="deck-card">
          <span className="highlight-tag">02 · Deterministic Formula</span>
          <h3 className="deck-card-title">Transparent 300–850 Scoring</h3>
          <p className="deck-card-body">
            No black-box ML. Identity (25%), Authority (25%), Conduct (30%), and Payment (20%)
            with explicit Sybil heuristics, freshness penalties, and hard stops that enforce a $0
            limit on active disputes or slashes.
          </p>
        </article>

        <article className="deck-card">
          <span className="highlight-tag">03 · Portable Proof</span>
          <h3 className="deck-card-title">Ed25519 Signed &amp; x402 Paid</h3>
          <p className="deck-card-body">
            Reports serialize via RFC 8785 JCS, hash with SHA-256, carry Ed25519 signatures
            verifiable offline in any browser, and unlock only after verified on-chain BSC USDT
            settlement.
          </p>
        </article>
      </section>
    </div>
  );
}
