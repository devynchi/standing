"use client";

import { useEffect, useState } from "react";
import type { Grade } from "@standing/core/browser";
import { COLOR_TOKENS } from "@/design/tokens";
import { getBadgeUrl } from "@/lib/api";
import { gradeColorHex } from "@/lib/format";

interface BadgePreviewProps {
  agentId: string;
  score: number;
  grade: Grade;
}

export function BadgePreview({ agentId, score, grade }: BadgePreviewProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const [copied, setCopied] = useState<"html" | "md" | null>(null);
  const [origin, setOrigin] = useState(
    process.env.NEXT_PUBLIC_SITE_URL ?? "https://standing.credit"
  );

  useEffect(() => {
    if (typeof window !== "undefined" && window.location.origin) {
      setOrigin(window.location.origin);
    }
  }, []);

  const badgeUrl = getBadgeUrl(agentId);
  const profileUrl = `${origin}/agents/${encodeURIComponent(agentId)}`;
  const htmlSnippet = `<a href="${profileUrl}"><img src="${badgeUrl}" alt="Standing Credit Score ${score} (${grade}) for Agent #${agentId}" /></a>`;
  const markdownSnippet = `[![Standing Score ${score} ${grade}](${badgeUrl})](${profileUrl})`;
  const colorHex = gradeColorHex(grade);

  async function copySnippet(kind: "html" | "md", content: string) {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(kind);
      setTimeout(() => setCopied(null), 1800);
    } catch {
      setCopied(null);
    }
  }

  return (
    <section className="card no-print" aria-label="Embeddable Standing credit badge">
      <div className="card-header">
        <h2 className="card-title">Embeddable Credit Badge</h2>
        <span className="pill">SVG · 1h cache</span>
      </div>

      <div
        style={{
          backgroundColor: "var(--bg-canvas)",
          border: "1px solid var(--border-hairline)",
          borderRadius: "var(--radius-md)",
          padding: "16px",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          marginBottom: "14px",
        }}
      >
        {!imgFailed ? (
          <img
            src={badgeUrl}
            alt={`Standing Credit Score ${score} Grade ${grade} for Agent ${agentId}`}
            height={28}
            onError={() => setImgFailed(true)}
          />
        ) : (
          <svg
            width="236"
            height="28"
            viewBox="0 0 236 28"
            role="img"
            aria-label={`Standing Credit Score ${score} Grade ${grade}`}
          >
            <rect width="122" height="28" rx="4" fill={COLOR_TOKENS.badgeLabelBg} />
            <rect x="118" width="118" height="28" rx="4" fill={colorHex} />
            <rect x="118" width="6" height="28" fill={colorHex} />
            <text
              x="60"
              y="18"
              textAnchor="middle"
              fill={COLOR_TOKENS.badgeLabelInk}
              fontSize="11"
              fontWeight="700"
              fontFamily="var(--font-mono)"
            >
              STANDING
            </text>
            <text
              x="177"
              y="18"
              textAnchor="middle"
              fill={COLOR_TOKENS.badgeValueInk}
              fontSize="11"
              fontWeight="700"
              fontFamily="var(--font-mono)"
            >
              {score} · {grade}
            </text>
          </svg>
        )}
      </div>

      <div className="stack-sm">
        <div>
          <div className="row-between" style={{ marginBottom: "4px" }}>
            <span className="field-label" style={{ margin: 0 }}>
              HTML Embed
            </span>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => copySnippet("html", htmlSnippet)}
            >
              {copied === "html" ? "Copied" : "Copy HTML"}
            </button>
          </div>
          <pre className="code-block-wrap">{htmlSnippet}</pre>
        </div>

        <div>
          <div className="row-between" style={{ marginBottom: "4px" }}>
            <span className="field-label" style={{ margin: 0 }}>
              Markdown Embed
            </span>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => copySnippet("md", markdownSnippet)}
            >
              {copied === "md" ? "Copied" : "Copy Markdown"}
            </button>
          </div>
          <pre className="code-block-wrap">{markdownSnippet}</pre>
        </div>
      </div>
    </section>
  );
}
