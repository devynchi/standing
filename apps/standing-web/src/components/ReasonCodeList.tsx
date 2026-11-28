import { REASON_CODE_DESCRIPTIONS, type ReasonCode } from "@standing/core/browser";
import { classifyReasonCode } from "@/lib/format";

interface ReasonCodeListProps {
  reasonCodes: ReasonCode[];
}

export function ReasonCodeList({ reasonCodes }: ReasonCodeListProps) {
  return (
    <section className="card" aria-label="Score explanation reason codes">
      <div className="card-header">
        <h2 className="card-title">Score Explanation & Reason Codes</h2>
        <span className="pill">{reasonCodes.length} codes</span>
      </div>

      {reasonCodes.length === 0 ? (
        <p style={{ margin: 0, color: "var(--ink-muted)", fontSize: "0.88rem" }}>
          No reason codes recorded for this snapshot.
        </p>
      ) : (
        <ul
          style={{
            listStyle: "none",
            margin: 0,
            padding: 0,
            display: "flex",
            flexDirection: "column",
            gap: "10px",
          }}
        >
          {reasonCodes.map((code) => {
            const severity = classifyReasonCode(code);
            const pillClass =
              severity === "hardstop"
                ? "pill-red"
                : severity === "warning"
                  ? "pill-amber"
                  : severity === "positive"
                    ? "pill-green"
                    : "";
            const badgeLabel =
              severity === "hardstop"
                ? "HARD STOP"
                : severity === "warning"
                  ? "RISK"
                  : severity === "positive"
                    ? "POSITIVE"
                    : "INFO";
            const description =
              REASON_CODE_DESCRIPTIONS[code] ?? "Standard bureau scoring factor.";

            return (
              <li
                key={code}
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  border: "1px solid var(--border-hairline)",
                  borderRadius: "var(--radius-sm)",
                  padding: "10px 12px",
                }}
              >
                <div className="row-between" style={{ marginBottom: "4px" }}>
                  <span className="mono" style={{ fontSize: "0.82rem", fontWeight: 700 }}>
                    {code}
                  </span>
                  <span className={`pill ${pillClass}`}>{badgeLabel}</span>
                </div>
                <div style={{ fontSize: "0.83rem", color: "var(--ink-secondary)" }}>
                  {description}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
