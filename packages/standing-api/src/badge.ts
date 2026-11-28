import { assertPrecondition, type Grade } from "@standing/core";

export const BADGE_CACHE_CONTROL = "public, max-age=3600" as const;

interface BadgePalette {
  pillBg: string;
  pillText: string;
  accent: string;
  border: string;
}

export function escapeXml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function paletteForGrade(grade: Grade): BadgePalette {
  if (grade === "AAA" || grade === "AA" || grade === "A") {
    return {
      pillBg: "#0f5132",
      pillText: "#d1fae5",
      accent: "#10b981",
      border: "#065f46",
    };
  }
  if (grade === "BBB" || grade === "BB" || grade === "B") {
    return {
      pillBg: "#78350f",
      pillText: "#fef3c7",
      accent: "#f59e0b",
      border: "#92400e",
    };
  }
  return {
    pillBg: "#7f1d1d",
    pillText: "#fee2e2",
    accent: "#ef4444",
    border: "#991b1b",
  };
}

export interface StandingBadgeParams {
  agentId: string;
  agentName?: string;
  score: number;
  grade: Grade;
  perJobUsd?: number;
  confidence?: number;
}

export function renderStandingBadgeSvg(params: StandingBadgeParams): string {
  assertPrecondition(
    Number.isInteger(params.score) && params.score >= 300 && params.score <= 850,
    "Invalid badge score"
  );

  const palette = paletteForGrade(params.grade);
  const label = escapeXml(
    params.agentName !== undefined && params.agentName.length > 0
      ? params.agentName.slice(0, 24)
      : "#" + params.agentId.slice(0, 16)
  );
  const gradeText = escapeXml(params.grade);
  const scoreText = String(params.score);
  const limitText =
    params.perJobUsd !== undefined
      ? "$" + params.perJobUsd.toLocaleString("en-US")
      : "";
  const ariaLabel = escapeXml(
    `Standing Credit Score for ${label}: ${scoreText} (${gradeText})`
  );

  const width = limitText.length > 0 ? 316 : 254;
  const height = 40;

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${ariaLabel}">`,
    `<title>${ariaLabel}</title>`,
    `<rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="6" fill="#0f172a" stroke="${palette.border}" stroke-width="1"/>`,
    `<rect x="1" y="1" width="4" height="${height - 2}" rx="2" fill="${palette.accent}"/>`,
    `<circle cx="17" cy="20" r="4" fill="${palette.accent}"/>`,
    `<text x="27" y="16" font-family="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace" font-size="9" font-weight="700" letter-spacing="1.2" fill="#94a3b8">STANDING</text>`,
    `<text x="27" y="30" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="11" font-weight="600" fill="#f8fafc">${label}</text>`,
    `<line x1="142" y1="8" x2="142" y2="32" stroke="#1e293b" stroke-width="1"/>`,
    `<text x="152" y="25" font-family="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace" font-size="16" font-weight="700" fill="#f8fafc">${scoreText}</text>`,
    `<rect x="194" y="9" width="48" height="22" rx="4" fill="${palette.pillBg}"/>`,
    `<text x="218" y="24" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace" font-size="11" font-weight="700" fill="${palette.pillText}">${gradeText}</text>`,
    limitText.length > 0
      ? `<text x="252" y="24" font-family="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace" font-size="11" font-weight="600" fill="#cbd5e1">${escapeXml(limitText)}</text>`
      : "",
    `</svg>`,
  ].join("");
}
