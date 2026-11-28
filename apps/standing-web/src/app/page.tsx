import Link from "next/link";
import { AgentSearch } from "@/components/AgentSearch";
import { GradeBadge } from "@/components/GradeBadge";
import { getStats, listAgents } from "@/lib/api";
import { computeFreshnessStatus, formatUsd, truncateHex } from "@/lib/format";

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
        <div className="page-eyebrow">BINANCE AGENT ID · BSC CREDIT BUREAU · x402 REPORTS</div>
        <h1 className="hero-headline">
          Identity you can&apos;t fake. History you can&apos;t erase. A limit you can act on.
        </h1>
        <p className="hero-tagline">
          Standing answers one question before any agent-to-agent transaction: how much should you
          trust this agent, and what is the maximum USD exposure to extend? Deterministic scoring
          (300–850), Ed25519-signed portable reports, on-chain BSC anchoring, and zero custody.
        </p>

        <div className="stack-md">
          <AgentSearch />
          <div className="row-gap" style={{ fontSize: "0.84rem" }}>
            <Link href="/agents" className="btn btn-sm">
              Browse Directory
            </Link>
            <Link href="/claim" className="btn btn-sm">
              Claim Your Agent ID
            </Link>
            <Link href="/verify" className="btn btn-sm">
              Verify Signed Report Offline
            </Link>
            <Link href="/methodology" className="btn btn-sm">
              Read Scoring Formula v0
            </Link>
          </div>
        </div>
      </section>

      <section aria-label="Live bureau statistics">
        <div className="row-between" style={{ marginBottom: "12px" }}>
          <h2 className="card-title">Live Bureau Telemetry</h2>
          <Link href="/stats" style={{ fontSize: "0.82rem" }}>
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
              {stats ? `${stats.uniqueClaimants} claims · ${stats.uniqueRegistrants} on-chain` : "API unavailable"}
            </div>
          </div>

          <div className="metric-card">
            <div className="metric-label">Indexed Agents & Fleet</div>
            <div className="metric-value">
              {stats ? stats.totalAgents.toLocaleString("en-US") : "—"}
            </div>
            <div className="metric-sub">
              {stats ? `${stats.totalFleetAgents} registered fleet agents` : "API unavailable"}
            </div>
          </div>

          <div className="metric-card">
            <div className="metric-label">x402 Reports Sold</div>
            <div className="metric-value">
              {stats ? stats.totalReportsSold.toLocaleString("en-US") : "—"}
            </div>
            <div className="metric-sub">
              {stats ? `${stats.uniquePayers} unique Agent ID payers` : "API unavailable"}
            </div>
          </div>

          <div className="metric-card">
            <div className="metric-label">Verified x402 Volume</div>
            <div className="metric-value">
              {stats ? formatUsd(stats.totalPaymentVolumeUsd) : "—"}
            </div>
            <div className="metric-sub">
              {stats ? `${stats.totalReportsIssued} signed reports issued` : "API unavailable"}
            </div>
          </div>
        </div>
      </section>

      <section className="card" aria-label="Top rated agents">
        <div className="card-header">
          <div>
            <h2 className="card-title">Rated Agents Snapshot</h2>
            <p style={{ margin: "4px 0 0", fontSize: "0.82rem", color: "var(--ink-muted)" }}>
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
                            {item.agentName ? item.agentName : `Agent #${item.agentId}`}
                          </Link>
                          <span className="mono" style={{ fontSize: "0.75rem", color: "var(--ink-muted)" }}>
                            ID #{item.agentId} · {truncateHex(item.address, 6, 4)}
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
                          {item.reasonCodes.slice(0, 2).map((code) => (
                            <span key={code} className="pill">
                              {code}
                            </span>
                          ))}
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
        <div className="card">
          <div className="page-eyebrow">01 · SYBIL-RESISTANT ROOT</div>
          <h3 style={{ margin: "4px 0 8px", fontSize: "1.05rem" }}>
            Non-Transferable Agent ID + Fleet
          </h3>
          <p style={{ margin: 0, fontSize: "0.86rem", color: "var(--ink-secondary)" }}>
            Anchored to the soulbound Binance Agent ID on BSC. One human principal can register
            multiple fleet agents in <code className="mono">StandingRegistry</code> without losing
            accountability.
          </p>
        </div>

        <div className="card">
          <div className="page-eyebrow">02 · DETERMINISTIC FORMULA</div>
          <h3 style={{ margin: "4px 0 8px", fontSize: "1.05rem" }}>
            Transparent 300–850 Scoring & Hard Stops
          </h3>
          <p style={{ margin: 0, fontSize: "0.86rem", color: "var(--ink-secondary)" }}>
            No black-box ML. Identity (25%), Authority (25%), Conduct (30%), and Payment (20%)
            with explicit Sybil heuristics, freshness penalties, and hard stops that enforce a $0
            limit on active disputes or slashes.
          </p>
        </div>

        <div className="card">
          <div className="page-eyebrow">03 · PORTABLE CRYPTOGRAPHIC PROOF</div>
          <h3 style={{ margin: "4px 0 8px", fontSize: "1.05rem" }}>
            Ed25519 Signed & x402 Paid Reports
          </h3>
          <p style={{ margin: 0, fontSize: "0.86rem", color: "var(--ink-secondary)" }}>
            Reports serialize via RFC 8785 JCS, hash with SHA-256, carry Ed25519 signatures
            verifiable offline in any browser, and unlock only after verified on-chain BSC USDT
            settlement.
          </p>
        </div>
      </section>
    </div>
  );
}
