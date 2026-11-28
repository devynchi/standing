import type { ChecklistItem } from "@/lib/api";

interface ClaimChecklistProps {
  items: ChecklistItem[];
}

export function ClaimChecklist({ items }: ClaimChecklistProps) {
  const completedCount = items.filter((item) => item.completed).length;

  return (
    <section className="card" aria-label="Score improvement checklist">
      <div className="card-header">
        <h2 className="card-title">Score Improvement Checklist</h2>
        <span className="pill">
          {completedCount} / {items.length} complete
        </span>
      </div>

      {items.length === 0 ? (
        <p style={{ margin: 0, color: "var(--ink-muted)", fontSize: "0.88rem" }}>
          Checklist items will populate after claiming an Agent ID.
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
          {items.map((item) => (
            <li
              key={item.id}
              style={{
                backgroundColor: "var(--bg-canvas)",
                border: `1px solid ${item.completed ? "var(--grade-green-border)" : "var(--border-hairline)"}`,
                borderRadius: "var(--radius-sm)",
                padding: "11px 13px",
              }}
            >
              <div className="row-between" style={{ marginBottom: "4px" }}>
                <div className="row-gap" style={{ gap: "8px" }}>
                  <span
                    className={`pill ${item.completed ? "pill-green" : "pill-amber"}`}
                    aria-label={item.completed ? "Completed" : "Action pending"}
                  >
                    {item.completed ? "DONE" : "TODO"}
                  </span>
                  <strong style={{ fontSize: "0.9rem" }}>{item.label}</strong>
                </div>
                <span className="mono" style={{ fontSize: "0.78rem", color: "var(--accent-gold)" }}>
                  {item.impact}
                </span>
              </div>
              {item.actionHint && (
                <div style={{ fontSize: "0.8rem", color: "var(--ink-secondary)" }}>
                  {item.actionHint}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
