import { SCORE_MAX, SCORE_MIN, type Grade } from "@standing/core/browser";
import { computeFreshnessStatus, gradeColorHex } from "@/lib/format";
import { GradeBadge } from "./GradeBadge";

interface ScoreGaugeProps {
  score: number;
  grade: Grade;
  confidence: number;
  lastIndexedAt?: string | null;
  lastIndexedBlock?: number;
}

export function ScoreGauge({
  score,
  grade,
  confidence,
  lastIndexedAt,
  lastIndexedBlock,
}: ScoreGaugeProps) {
  const clamped = Math.max(SCORE_MIN, Math.min(SCORE_MAX, Math.round(score)));
  const ratio = (clamped - SCORE_MIN) / (SCORE_MAX - SCORE_MIN);

  const radius = 84;
  const cx = 110;
  const cy = 104;
  const startAngleDeg = 180;
  const sweepDeg = 180;
  const currentAngleDeg = startAngleDeg + ratio * sweepDeg;

  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const arcPoint = (deg: number) => ({
    x: cx + radius * Math.cos(toRad(deg)),
    y: cy + radius * Math.sin(toRad(deg)),
  });

  const startPt = arcPoint(startAngleDeg);
  const endPt = arcPoint(startAngleDeg + sweepDeg);
  const valPt = arcPoint(currentAngleDeg);

  const bgPath = `M ${startPt.x.toFixed(2)} ${startPt.y.toFixed(2)} A ${radius} ${radius} 0 0 1 ${endPt.x.toFixed(2)} ${endPt.y.toFixed(2)}`;
  const valPath = `M ${startPt.x.toFixed(2)} ${startPt.y.toFixed(2)} A ${radius} ${radius} 0 0 1 ${valPt.x.toFixed(2)} ${valPt.y.toFixed(2)}`;
  const activeColor = gradeColorHex(grade);
  const freshness = computeFreshnessStatus(lastIndexedAt);

  return (
    <section className="card" aria-label="Standing credit score gauge">
      <div className="card-header">
        <h2 className="card-title">Standing Credit Score</h2>
        <GradeBadge grade={grade} size="md" />
      </div>

      <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
        <svg
          viewBox="0 0 220 132"
          width="220"
          height="132"
          role="img"
          aria-label={`Standing score ${clamped} out of ${SCORE_MAX}, grade ${grade}, confidence ${confidence} percent`}
        >
          <path
            d={bgPath}
            fill="none"
            stroke="var(--border-hairline)"
            strokeWidth="14"
            strokeLinecap="round"
          />
          {ratio > 0.002 && (
            <path
              d={valPath}
              fill="none"
              stroke={activeColor}
              strokeWidth="14"
              strokeLinecap="round"
            />
          )}
          <circle
            cx={valPt.x}
            cy={valPt.y}
            r="5.5"
            fill={activeColor}
            stroke="var(--bg-surface)"
            strokeWidth="2.5"
          />
          <text
            x={cx}
            y="84"
            textAnchor="middle"
            fill="var(--ink-primary)"
            fontSize="36"
            fontWeight="700"
            fontFamily="var(--font-mono)"
          >
            {clamped}
          </text>
          <text
            x={cx}
            y="104"
            textAnchor="middle"
            fill="var(--ink-muted)"
            fontSize="11"
            fontFamily="var(--font-mono)"
          >
            SCALE 300 - 850
          </text>
          <text
            x="24"
            y="124"
            textAnchor="middle"
            fill="var(--ink-muted)"
            fontSize="10"
            fontFamily="var(--font-mono)"
          >
            300
          </text>
          <text
            x="196"
            y="124"
            textAnchor="middle"
            fill="var(--ink-muted)"
            fontSize="10"
            fontFamily="var(--font-mono)"
          >
            850
          </text>
        </svg>

        <div className="row-gap" style={{ justifyContent: "center", marginTop: "8px" }}>
          <span
            className={`pill ${confidence >= 70 ? "pill-green" : confidence >= 40 ? "pill-amber" : "pill-red"}`}
          >
            Confidence: {confidence}%
          </span>
          <span className={`pill pill-${freshness.tier}`}>{freshness.label}</span>
        </div>

        {typeof lastIndexedBlock === "number" && lastIndexedBlock > 0 && (
          <div
            className="mono"
            style={{
              marginTop: "10px",
              fontSize: "0.74rem",
              color: "var(--ink-muted)",
              textAlign: "center",
            }}
          >
            BSC Block #{lastIndexedBlock.toLocaleString("en-US")}
          </div>
        )}
      </div>
    </section>
  );
}
