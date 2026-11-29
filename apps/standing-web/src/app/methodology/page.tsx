import { getMethodologySpec } from "@standing/core/browser";
import { getMethodology } from "@/lib/api";
import { CopyableMcpConfig } from "@/components/CopyableMcpConfig";
import { GradeBadge } from "@/components/GradeBadge";
import { MathFormula } from "@/components/MathFormula";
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
                  <td className="mono" style={{ whiteSpace: "nowrap" }}>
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

        <div className="grid-2">
          <MathFormula
            display
            label="Composite Credit Score (300–850)"
            ariaLabel="Composite credit score formula"
            latex={String.raw`\begin{aligned}
W &= 0.25\,I + 0.25\,A + 0.30\,C + 0.20\,P \\[6pt]
\Delta_{\text{perf}} &= \begin{cases} \operatorname{clamp}\!\big(0.4\,(R - 50),\,-20,\,20\big) & \text{if verified} \\ 0 & \text{otherwise} \end{cases} \\[6pt]
\text{Score} &= \operatorname{clamp}\!\big(\operatorname{round}(300 + 5.5\,W + \Delta_{\text{perf}}),\,300,\,850\big)
\end{aligned}`}
          />

          <MathFormula
            display
            label="Recommended Exposure Limit (USD)"
            ariaLabel="Recommended exposure limit formula"
            latex={String.raw`\begin{aligned}
f_c &= 0.25 + 0.75\,\frac{\text{conf}}{100}, \qquad f_p = \begin{cases} 0.75 + 0.25\,\frac{R}{100} & \text{if verified} \\ 1.0 & \text{otherwise} \end{cases} \\[6pt]
\text{PerJob} &= \begin{cases} 0 & \text{if } \text{conf} < 40 \text{ or hard stop} \\ 5 \cdot \left\lfloor \dfrac{\text{Base} \cdot f_c \cdot f_p}{5} \right\rfloor & \text{otherwise} \end{cases} \\[6pt]
\text{Monthly} &= 4 \cdot \text{PerJob}
\end{aligned}`}
          />
        </div>

        <div className="grid-2">
          <div className="kv-item stack-sm">
            <div className="kv-label">Identity Subscore I (0–100)</div>
            <MathFormula
              display
              className="math-block-compact"
              ariaLabel="Identity subscore formula"
              latex={String.raw`I = 40\,\mathbf{1}_{\text{id}} + 20\,\mathbf{1}_{\text{id}\ge 30\text{d}} + 10\,\mathbf{1}_{\text{id}\ge 90\text{d}} + 15\,\mathbf{1}_{w\ge 30\text{d}} + 10\,\mathbf{1}_{w\ge 180\text{d}} + 5\,\mathbf{1}_{\text{linked}\ge 1}`}
            />
            <div className="math-caption">
              Base 40 if Binance Agent ID verified (0 otherwise), plus tenure milestones for Agent
              ID age, wallet age, and linked addresses.
            </div>
          </div>

          <div className="kv-item stack-sm">
            <div className="kv-label">Authority Subscore A (0–100)</div>
            <MathFormula
              display
              className="math-block-compact"
              ariaLabel="Authority subscore formula"
              latex={String.raw`A = 70 - \min(40,\,20\,n_{\text{unlim}}) - \min(30,\,10\,n_{\text{unk}}) + 10\,(\mathbf{1}_{\text{mandate}} + \mathbf{1}_{\text{scoped}} + \mathbf{1}_{\text{revoke}})`}
            />
            <div className="math-caption">
              Base 70 (or −10 if approval telemetry is unavailable). Rewards signed EIP-712
              mandates, scoped executors, and clean revocation hygiene.
            </div>
          </div>

          <div className="kv-item stack-sm">
            <div className="kv-label">Conduct Subscore C (0–100)</div>
            <MathFormula
              display
              className="math-block-compact"
              ariaLabel="Conduct subscore formula"
              latex={String.raw`C = 75 + 10\,\mathbf{1}_{n\ge 10} + 5\,\mathbf{1}_{n\ge 50} + 10\,\mathbf{1}_{d\ge 180} - \min(40,\,40\,n_{\text{disp}}) - \min(60,\,60\,n_{\text{slash}}) - \min(30,\,10\,n_{\text{ref}}) - \min(20,\,5\,n_{\text{fail}})`}
            />
            <div className="math-caption">
              Rewards completed interactions and 180+ clean operating days; penalizes active
              disputes, 90-day slashes, refunds, and execution failures.
            </div>
          </div>

          <div className="kv-item stack-sm">
            <div className="kv-label">Payment Subscore P (0–100)</div>
            <MathFormula
              display
              className="math-block-compact"
              ariaLabel="Payment subscore formula"
              latex={String.raw`P = \min\!\big(40,\,10\log_{10}(1 + V_{\text{USD}})\big) + \min\!\big(30,\,5\sqrt{N}\big) + \min(20,\,2\,U) + 10\,\mathbf{1}_{t\le 30\text{d}} - \min(40,\,100\,r_{\text{fail}})`}
            />
            <div className="math-caption">
              Log-scaled x402 USD volume, root-scaled count, unique counterparties, and 30-day
              recency. Hard-capped at <MathFormula latex={String.raw`P \le 40`} /> when{" "}
              <code className="mono">SYBIL_SUSPECTED</code> triggers.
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

          <div className="kv-grid-3">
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

          <div className="kv-item stack-sm">
            <div className="kv-label">Worked Reference Example (atlas.ai)</div>
            <MathFormula
              display
              className="math-block-compact"
              ariaLabel="Worked reference example calculation for atlas.ai"
              latex={String.raw`W = 0.25(100) + 0.25(100) + 0.30(100) + 0.20(95) = 99 \;\Longrightarrow\; 300 + 5.5(99) = 845`}
            />
            <div className="math-caption">
              Identity 100 (120d Agent ID, 400d wallet, 2 linked) + Authority 100 (verified
              mandate, scoped executor) + Conduct 100 (60 interactions, 200 clean days) + Payment
              95 ($4,000 across 25 counterparties) &rarr;{" "}
              <strong className="mono">845 · AAA · $1,000/job · $4,000/mo</strong>.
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

      <CopyableMcpConfig />
    </div>
  );
}
