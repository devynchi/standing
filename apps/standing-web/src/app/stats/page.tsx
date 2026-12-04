import Link from "next/link";
import { getStats } from "@/lib/api";
import {
  bscScanAddressUrl,
  bscScanTxUrl,
  formatUsd,
  formatUtcTimestamp,
  pluralize,
  truncateHex,
} from "@/lib/format";
import { AgentIdDisplay } from "@/components/AgentIdDisplay";

export const dynamic = "force-dynamic";

export default async function StatsPage() {
  const res = await getStats();
  const stats = res.ok ? res.data : null;
  const demoMode = Boolean(res.demoMode || stats?.demoMode || stats?.isDemo);

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div className="page-eyebrow">PUBLIC VERIFIABLE PROOF · BSC AGENT ID INTERACTIONS</div>
        <h1 className="page-title">Public Proof &amp; Bureau Statistics</h1>
        <p className="page-subtitle">
          Auditable count of distinct Binance Agent ID holders interacting with Standing via
          EIP-712 claims, <code className="mono">StandingRegistry.registerAgent</code>, on-chain
          x402 USDT report purchases, and <code className="mono">recordCheck</code> transactions.
        </p>
      </div>

      {demoMode && (
        <div className="banner-demo" role="status">
          <span>
            <strong>DEMO DATA NOTICE:</strong> These counters and proof rows come from a local
            seeded demo database. Production proof tables contain only live mainnet BSC
            transactions and verified Agent ID holders.
          </span>
        </div>
      )}

      {!stats ? (
        <div className="banner-offline" role="alert">
          <strong>Stats Endpoint Unavailable:</strong>{" "}
          {res.error?.message ?? "Could not reach /v1/stats."}
        </div>
      ) : (
        <div className="stack-lg">
          <div className="grid-4">
            <div className="metric-card">
              <div className="metric-label">Unique Agent ID Holders</div>
              <div className="metric-value">
                {stats.uniqueAgentIdHolders.toLocaleString("en-US")}
              </div>
              <div className="metric-sub">Distinct verified addresses</div>
            </div>

            <div className="metric-card">
              <div className="metric-label">Unique Agent ID Claims</div>
              <div className="metric-value">
                {stats.uniqueClaimants.toLocaleString("en-US")}
              </div>
              <div className="metric-sub">EIP-712 LinkAgent verified</div>
            </div>

            <div className="metric-card">
              <div className="metric-label">Unique On-Chain Registrants</div>
              <div className="metric-value">
                {stats.uniqueRegistrants.toLocaleString("en-US")}
              </div>
              <div className="metric-sub">{pluralize(stats.totalFleetAgents, "total fleet agent")}</div>
            </div>

            <div className="metric-card">
              <div className="metric-label">Unique x402 Payers</div>
              <div className="metric-value">
                {stats.uniquePayers.toLocaleString("en-US")}
              </div>
              <div className="metric-sub">{pluralize(stats.uniqueCheckers, "on-chain checker")}</div>
            </div>
          </div>

          <div className="grid-3">
            <div className="metric-card">
              <div className="metric-label">Signed Reports Sold (x402)</div>
              <div className="metric-value">
                {stats.totalReportsSold.toLocaleString("en-US")}
              </div>
              <div className="metric-sub">
                {stats.totalReportsIssued.toLocaleString("en-US")} total reports issued
              </div>
            </div>

            <div className="metric-card">
              <div className="metric-label">Verified x402 Payment Volume</div>
              <div className="metric-value">{formatUsd(stats.totalPaymentVolumeUsd)}</div>
              <div className="metric-sub">Settled in BSC USDT</div>
            </div>

            <div className="metric-card">
              <div className="metric-label">Snapshot Generated At</div>
              <div className="metric-value" style={{ fontSize: "1.05rem" }}>
                {formatUtcTimestamp(stats.generatedAt)}
              </div>
              <div className="metric-sub">
                {stats.totalAgents.toLocaleString("en-US")} indexed principal agents
              </div>
            </div>
          </div>

          <section className="card" aria-label="Public interaction proof table">
            <div className="card-header">
              <div>
                <h2 className="card-title">Public Verification Proof Table</h2>
                <p style={{ margin: "4px 0 0", fontSize: "0.82rem", color: "var(--ink-muted)" }}>
                  Every row links a verified Binance Agent ID address to its interaction type and
                  BSC transaction hash (where applicable).
                </p>
              </div>
              <span className="pill">{stats.proofs.length} proof entries</span>
            </div>

            {stats.proofs.length === 0 ? (
              <p style={{ margin: 0, color: "var(--ink-secondary)" }}>
                No public interaction proofs recorded yet.
              </p>
            ) : (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Agent ID</th>
                      <th>Principal / Payer Address</th>
                      <th>Interaction Type</th>
                      <th>BSC Transaction Proof</th>
                      <th>Observed (UTC)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {stats.proofs.map((entry, idx) => (
                      <tr key={`${entry.address}-${entry.interactionType}-${idx}`}>
                        <td className="mono">
                          {entry.agentId !== null ? (
                            <Link
                              href={`/agents/${encodeURIComponent(entry.agentId)}`}
                              className="inline-link"
                            >
                              <AgentIdDisplay agentId={entry.agentId} />
                            </Link>
                          ) : (
                            <span style={{ color: "var(--ink-muted)" }}>Unindexed</span>
                          )}
                        </td>
                        <td className="mono" style={{ fontSize: "0.8rem", whiteSpace: "nowrap" }}>
                          <a
                            href={bscScanAddressUrl(entry.address)}
                            target="_blank"
                            rel="noreferrer"
                            className="nowrap-link"
                          >
                            {truncateHex(entry.address, 10, 8)} ↗
                          </a>
                        </td>
                        <td>
                          <span className="pill" style={{ textTransform: "uppercase" }}>
                            {entry.interactionType.replaceAll("_", " ")}
                          </span>
                        </td>
                        <td className="mono" style={{ fontSize: "0.8rem", whiteSpace: "nowrap" }}>
                          {entry.txHash ? (
                            <a
                              href={bscScanTxUrl(entry.txHash)}
                              target="_blank"
                              rel="noreferrer"
                              className="nowrap-link"
                            >
                              {truncateHex(entry.txHash, 12, 10)} ↗
                            </a>
                          ) : (
                            <span style={{ color: "var(--ink-muted)" }}>EIP-712 off-chain</span>
                          )}
                        </td>
                        <td className="mono" style={{ fontSize: "0.78rem", color: "var(--ink-secondary)" }}>
                          {formatUtcTimestamp(entry.observedAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
