import { getMethodologySpec } from "@standing/core/browser";
import { getMethodology } from "@/lib/api";
import { GradeBadge } from "@/components/GradeBadge";
import { formatUsd } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function MethodologyPage() {
  const apiRes = await getMethodology();
  const spec = apiRes.ok && apiRes.data ? apiRes.data : getMethodologySpec();

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div className="page-eyebrow">TRANSPARENT SCORING SPECIFICATION · {spec.version}</div>
        <h1 className="page-title">Standing Scoring Methodology v0</h1>
        <p className="page-subtitle">
          Every Standing score is computed by a deterministic, open formula from stored public BSC
          evidence. No black-box ML, no custody, no paid score boosts.
        </p>
      </div>

      <div className="grid-2">
        <section className="card stack-md" aria-label="Core dimension weights">
          <div className="card-header" style={{ marginBottom: 0 }}>
            <h2 className="card-title">Core Dimension Weights</h2>
            <span className="pill">Scale {spec.scoreRange.min}–{spec.scoreRange.max}</span>
          </div>

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Dimension</th>
                  <th>Weight</th>
                  <th>Primary Inputs</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td><strong>Identity</strong></td>
                  <td className="mono">{Math.round(spec.weights.identity * 100)}%</td>
                  <td>Verified Binance Agent ID, Agent ID age, wallet age, linked addresses</td>
                </tr>
                <tr>
                  <td><strong>Authority</strong></td>
                  <td className="mono">{Math.round(spec.weights.authority * 100)}%</td>
                  <td>ERC-20 approval hygiene, signed EIP-712 mandate, scoped executor</td>
                </tr>
                <tr>
                  <td><strong>Conduct</strong></td>
                  <td className="mono">{Math.round(spec.weights.conduct * 100)}%</td>
                  <td>Completed interactions, clean days, active disputes, slashes, refunds</td>
                </tr>
                <tr>
                  <td><strong>Payment</strong></td>
                  <td className="mono">{Math.round(spec.weights.payment * 100)}%</td>
                  <td>x402 volume, count, unique counterparties, recency, failure rate</td>
                </tr>
                <tr>
                  <td><strong>Performance Bonus</strong></td>
                  <td className="mono">
                    {spec.performanceBonusRange.min} to +{spec.performanceBonusRange.max} pts
                  </td>
                  <td>Optional verified return/drawdown bonus; neutral when absent</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section className="card stack-md" aria-label="Grade bands and base exposure">
          <div className="card-header" style={{ marginBottom: 0 }}>
            <h2 className="card-title">Grade Thresholds &amp; Base Exposure</h2>
            <span className="pill">Monthly = 4x Per-Job</span>
          </div>

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Grade</th>
                  <th>Min Score</th>
                  <th>Base Per-Job USD</th>
                  <th>Max Monthly USD</th>
                </tr>
              </thead>
              <tbody>
                {spec.gradeThresholds.map((row) => (
                  <tr key={row.grade}>
                    <td>
                      <GradeBadge grade={row.grade} size="sm" />
                    </td>
                    <td className="mono">{row.minScore}</td>
                    <td className="mono">{formatUsd(row.baseExposureUsd)}</td>
                    <td className="mono">{formatUsd(row.baseExposureUsd * 4)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      <section className="card stack-md" aria-label="Exact deterministic formulas">
        <div className="card-header" style={{ marginBottom: 0 }}>
          <h2 className="card-title">Exact Subscore &amp; Composite Formulas</h2>
          <span className="pill">Pure deterministic math</span>
        </div>

        <pre className="code-block">{`weighted = 0.25 * identity + 0.25 * authority + 0.30 * conduct + 0.20 * payment
perfBonus = performance.verified ? clamp((performance - 50) * 0.4, -20, 20) : 0
score = clamp(round(300 + 5.5 * weighted + perfBonus), 300, 850)

confidenceFactor = 0.25 + 0.75 * (confidence / 100)
performanceFactor = performance.verified ? 0.75 + 0.25 * (performance / 100) : 1.0
perJobUsd = floor((baseExposure * confidenceFactor * performanceFactor) / 5) * 5
if (confidence < 40 || hardStop) perJobUsd = 0
monthlyUsd = perJobUsd * 4`}</pre>

        <div className="grid-2">
          <div className="kv-item">
            <div className="kv-label">Identity (0–100)</div>
            <div style={{ fontSize: "0.82rem", color: "var(--ink-secondary)" }}>
              Base 40 if Agent ID verified (0 otherwise). +20 if Agent ID &ge;30d, +10 if &ge;90d,
              +15 if wallet &ge;30d, +10 if &ge;180d, +5 if linked addresses &ge;1.
            </div>
          </div>

          <div className="kv-item">
            <div className="kv-label">Authority (0–100)</div>
            <div style={{ fontSize: "0.82rem", color: "var(--ink-secondary)" }}>
              Base 70. Subtract min(40, unlimitedApprovals * 20) and min(30, unknownSpenders * 10),
              or -10 if approval data unavailable. +10 signed mandate, +10 scoped executor, +10
              clean revocation.
            </div>
          </div>

          <div className="kv-item">
            <div className="kv-label">Conduct (0–100)</div>
            <div style={{ fontSize: "0.82rem", color: "var(--ink-secondary)" }}>
              Base 75. +10 for &ge;10 interactions, +5 for &ge;50, +10 for &ge;180 clean days.
              Subtract min(40, activeDisputes * 40), min(60, slashes90d * 60), min(30, refunds90d
              * 10), min(20, failures90d * 5).
            </div>
          </div>

          <div className="kv-item">
            <div className="kv-label">Payment (0–100)</div>
            <div style={{ fontSize: "0.82rem", color: "var(--ink-secondary)" }}>
              min(40, log10(1 + volumeUsd) * 10) + min(30, sqrt(count) * 5) + min(20,
              uniqueCounterparties * 2) + (lastPayment &le;30d ? 10 : 0) - min(40, failureRate *
              100). Capped at 40 if SYBIL_SUSPECTED.
            </div>
          </div>
        </div>
      </section>

      <div className="grid-2">
        <section className="card stack-md" aria-label="Hard stops and freshness policy">
          <div className="card-header" style={{ marginBottom: 0 }}>
            <h2 className="card-title">Hard Stops &amp; Freshness Policy</h2>
            <span className="pill pill-red">Fail Closed</span>
          </div>

          <ul style={{ margin: 0, paddingLeft: "18px", color: "var(--ink-secondary)", fontSize: "0.86rem" }}>
            {spec.hardStops.map((rule) => (
              <li key={rule} style={{ marginBottom: "6px" }}>
                {rule}
              </li>
            ))}
          </ul>

          <div className="kv-grid">
            <div className="kv-item">
              <div className="kv-label">Stale Penalty</div>
              <div className="kv-value">
                &gt;{spec.freshnessPolicy.staleAfterDays}d &rarr; -
                {spec.freshnessPolicy.staleConfidencePenalty} confidence
              </div>
            </div>
            <div className="kv-item">
              <div className="kv-label">Expired Cutoff</div>
              <div className="kv-value">
                &gt;{spec.freshnessPolicy.expiredAfterDays}d &rarr; $0 limit
              </div>
            </div>
            <div className="kv-item">
              <div className="kv-label">Signed Report TTL</div>
              <div className="kv-value">
                {Math.round(spec.freshnessPolicy.reportTtlSeconds / 3600)} hours
              </div>
            </div>
          </div>
        </section>

        <section className="card stack-md" aria-label="Anti-gaming and Sybil heuristics">
          <div className="card-header" style={{ marginBottom: 0 }}>
            <h2 className="card-title">Anti-Gaming &amp; Sybil Heuristics</h2>
            <span className="pill pill-amber">Payment Cap 40 + $0 Limit</span>
          </div>

          <ul style={{ margin: 0, paddingLeft: "18px", color: "var(--ink-secondary)", fontSize: "0.86rem" }}>
            {spec.antiGamingRules.map((rule) => (
              <li key={rule} style={{ marginBottom: "6px" }}>
                {rule}
              </li>
            ))}
          </ul>

          <div className="kv-item">
            <div className="kv-label">Worked Reference Example (atlas.ai)</div>
            <div style={{ fontSize: "0.82rem", color: "var(--ink-secondary)" }}>
              Identity 100 (120d Agent ID, 400d wallet, 2 linked) + Authority 100 (0 unlimited,
              verified mandate, scoped executor) + Conduct 100 (60 interactions, 200 clean days) +
              Payment 95 (120 payments, $4,000, 25 counterparties, 1% failure) &rarr; weighted 99
              &rarr; <strong className="mono">Score 845 · AAA · $1,000/job · $4,000/mo</strong>.
            </div>
          </div>
        </section>
      </div>

      <section className="card" aria-label="Complete reason code reference">
        <div className="card-header">
          <h2 className="card-title">Reason Codes Reference ({spec.reasonCodes.length})</h2>
          <span className="pill">Exhaustive catalog</span>
        </div>

        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Reason Code</th>
                <th>Description</th>
              </tr>
            </thead>
            <tbody>
              {spec.reasonCodes.map((entry) => (
                <tr key={entry.code}>
                  <td className="mono" style={{ fontWeight: 700, whiteSpace: "nowrap" }}>
                    {entry.code}
                  </td>
                  <td style={{ color: "var(--ink-secondary)" }}>{entry.description}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
