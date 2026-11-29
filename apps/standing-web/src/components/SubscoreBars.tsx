import { SCORE_WEIGHTS, type Subscores } from "@standing/core/browser";
import { MathFormula } from "./MathFormula";

interface SubscoreBarsProps {
  subscores: Subscores;
  performanceVerified?: boolean;
}

function barColor(value: number): string {
  if (value >= 75) return "var(--grade-green)";
  if (value >= 50) return "var(--grade-amber)";
  return "var(--grade-red)";
}

export function SubscoreBars({ subscores, performanceVerified }: SubscoreBarsProps) {
  const rows = [
    {
      key: "identity",
      label: "Identity",
      weight: `${Math.round(SCORE_WEIGHTS.identity * 100)}%`,
      value: subscores.identity,
      detail: "Binance Agent ID verification, tenure, wallet age, linked addresses",
    },
    {
      key: "authority",
      label: "Authority",
      weight: `${Math.round(SCORE_WEIGHTS.authority * 100)}%`,
      value: subscores.authority,
      detail: "Token approval hygiene, EIP-712 mandate, scoped executor controls",
    },
    {
      key: "conduct",
      label: "Conduct",
      weight: `${Math.round(SCORE_WEIGHTS.conduct * 100)}%`,
      value: subscores.conduct,
      detail: "Completed interactions, clean operating days, dispute/slash history",
    },
    {
      key: "payment",
      label: "Payment",
      weight: `${Math.round(SCORE_WEIGHTS.payment * 100)}%`,
      value: subscores.payment,
      detail: "x402 volume, counterparty diversity, recency, anti-Sybil checks",
    },
  ] as const;

  return (
    <section className="card" aria-label="Credit subscore breakdown">
      <div className="card-header">
        <h2 className="card-title">Subscore Breakdown</h2>
        <span className="pill">Weights sum to 100%</span>
      </div>

      <div className="stack-md">
        {rows.map((row) => {
          const pct = Math.max(0, Math.min(100, row.value));
          return (
            <div key={row.key} className="stack-sm" style={{ gap: "6px" }}>
              <div className="row-between">
                <div className="row-gap" style={{ gap: "8px" }}>
                  <strong style={{ fontSize: "0.92rem" }}>{row.label}</strong>
                  <span className="pill">{row.weight} weight</span>
                </div>
                <span className="mono" style={{ fontWeight: 700, fontSize: "0.92rem" }}>
                  {pct} / 100
                </span>
              </div>
              <div
                className="subscore-track"
                role="progressbar"
                aria-label={`${row.label} subscore`}
                aria-valuenow={pct}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div
                  className="subscore-fill"
                  style={{ width: `${pct}%`, backgroundColor: barColor(pct) }}
                />
              </div>
              <div style={{ fontSize: "0.78rem", color: "var(--ink-muted)" }}>{row.detail}</div>
            </div>
          );
        })}

        <div
          style={{
            borderTop: "1px solid var(--border-hairline)",
            paddingTop: "12px",
            marginTop: "2px",
          }}
        >
          <div className="row-between">
            <div className="row-gap" style={{ gap: "8px" }}>
              <strong style={{ fontSize: "0.9rem" }}>Performance Bonus</strong>
              <span className="pill">
                {performanceVerified ? "Verified (±20 pts)" : "Optional · Neutral (50)"}
              </span>
            </div>
            <span className="mono" style={{ fontWeight: 700, fontSize: "0.9rem" }}>
              {subscores.performance} / 100
            </span>
          </div>

          <div style={{ marginTop: "12px" }}>
            <MathFormula
              display
              className="math-block-compact"
              label="Weighted Composite"
              ariaLabel="Live weighted subscore composite formula"
              latex={String.raw`W = 0.25(${subscores.identity}) + 0.25(${subscores.authority}) + 0.30(${subscores.conduct}) + 0.20(${subscores.payment}) = ${(
                SCORE_WEIGHTS.identity * subscores.identity +
                SCORE_WEIGHTS.authority * subscores.authority +
                SCORE_WEIGHTS.conduct * subscores.conduct +
                SCORE_WEIGHTS.payment * subscores.payment
              ).toFixed(1)}`}
            />
          </div>
        </div>
      </div>
    </section>
  );
}
