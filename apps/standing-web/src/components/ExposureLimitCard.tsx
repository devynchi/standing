import { MIN_EXPOSURE_CONFIDENCE, type ReasonCode } from "@standing/core/browser";
import { formatUsd } from "@/lib/format";
import { MathFormula } from "./MathFormula";

interface ExposureLimitCardProps {
  perJobUsd: number;
  monthlyUsd: number;
  confidence: number;
  reasonCodes?: ReasonCode[];
}

const HARD_STOP_SET = new Set<string>([
  "CONDUCT_ACTIVE_DISPUTE",
  "CONDUCT_SLASH_EVENT",
  "SYBIL_SUSPECTED",
  "SANCTIONS_HIT",
  "LIMIT_ZERO_INSUFFICIENT_CONFIDENCE",
]);

export function ExposureLimitCard({
  perJobUsd,
  monthlyUsd,
  confidence,
  reasonCodes = [],
}: ExposureLimitCardProps) {
  const activeHardStops = reasonCodes.filter((code) => HARD_STOP_SET.has(code));
  const isZeroLimit = perJobUsd === 0;

  return (
    <section className="card" aria-label="Recommended exposure limit">
      <div className="card-header">
        <h2 className="card-title">Recommended Exposure Limit</h2>
        <span className={`pill ${isZeroLimit ? "pill-red" : "pill-green"}`}>
          {isZeroLimit ? "HARD STOP / ZERO LIMIT" : "ACTIVE LIMIT (USD)"}
        </span>
      </div>

      <div className="grid-2">
        <div className="metric-card">
          <div className="metric-label">Per-Job Max Exposure</div>
          <div
            className="metric-value"
            style={{ color: isZeroLimit ? "var(--grade-red-text)" : "var(--ink-primary)" }}
          >
            {formatUsd(perJobUsd)}
          </div>
          <div className="metric-sub">Rounded down to $5 step</div>
        </div>

        <div className="metric-card">
          <div className="metric-label">Monthly Aggregate Cap</div>
          <div
            className="metric-value"
            style={{ color: isZeroLimit ? "var(--grade-red-text)" : "var(--ink-primary)" }}
          >
            {formatUsd(monthlyUsd)}
          </div>
          <div className="metric-sub">4x per-job exposure ceiling</div>
        </div>
      </div>

      {isZeroLimit ? (
        <div className="banner-danger" style={{ marginTop: "14px" }} role="alert">
          <strong>Zero Exposure Recommended:</strong>{" "}
          {activeHardStops.length > 0
            ? `Hard stop triggered (${activeHardStops.join(", ")}). Do not extend unsecured counterparty exposure until cleared.`
            : confidence < MIN_EXPOSURE_CONFIDENCE
              ? `Data confidence (${confidence}%) is below the ${MIN_EXPOSURE_CONFIDENCE}% minimum threshold.`
              : "Score tier or stale evidence sets recommended exposure to $0."}
        </div>
      ) : (
        <div className="stack-sm" style={{ marginTop: "12px" }}>
          <MathFormula
            display
            className="math-block-compact"
            ariaLabel="Confidence factor and monthly cap formula"
            latex={String.raw`f_c = 0.25 + 0.75 \cdot \frac{${confidence}}{100} = ${(0.25 + 0.75 * (confidence / 100)).toFixed(2)}, \qquad \text{Monthly} = 4 \times \text{PerJob}`}
          />
          <p style={{ margin: 0, fontSize: "0.82rem", color: "var(--ink-secondary)" }}>
            Scaled by confidence ({confidence}%) and grade band. Marketplaces and escrows may apply
            stricter risk policies.
          </p>
        </div>
      )}
    </section>
  );
}
