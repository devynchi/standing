import type { EvidenceItem } from "@standing/core/browser";
import { bscScanEvidenceUrl, formatUtcTimestamp, truncateHex } from "@/lib/format";

interface EvidenceTimelineProps {
  evidence: EvidenceItem[];
}

export function EvidenceTimeline({ evidence }: EvidenceTimelineProps) {
  return (
    <section className="card" aria-label="On-chain and protocol evidence timeline">
      <div className="card-header">
        <h2 className="card-title">Evidence Timeline</h2>
        <span className="pill">{evidence.length} observations</span>
      </div>

      {evidence.length === 0 ? (
        <p style={{ margin: 0, color: "var(--ink-muted)", fontSize: "0.88rem" }}>
          No public evidence observations recorded yet. Full payment and conduct evidence appears
          in signed credit reports.
        </p>
      ) : (
        <ol className="timeline-list">
          {evidence.map((item, idx) => {
            const link = bscScanEvidenceUrl(item.ref);
            return (
              <li key={`${item.type}-${item.ref}-${idx}`} className="timeline-item">
                <span className="timeline-dot" aria-hidden="true" />
                <div className="row-between" style={{ marginBottom: "3px" }}>
                  <span className="pill" style={{ textTransform: "uppercase" }}>
                    {item.type.replaceAll("_", " ")}
                  </span>
                  <time
                    dateTime={item.observedAt}
                    className="mono"
                    style={{ fontSize: "0.74rem", color: "var(--ink-muted)" }}
                  >
                    {formatUtcTimestamp(item.observedAt)}
                  </time>
                </div>
                <div className="mono" style={{ fontSize: "0.8rem", wordBreak: "break-all" }}>
                  {link ? (
                    <a href={link} target="_blank" rel="noreferrer">
                      {truncateHex(item.ref, 22, 10)} ↗
                    </a>
                  ) : (
                    <span>{item.ref}</span>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
