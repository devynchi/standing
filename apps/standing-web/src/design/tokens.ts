import rawTokens from "./tokens.json";

export const DESIGN_TOKENS = rawTokens;

export type DesignTokens = typeof DESIGN_TOKENS;

export const COLOR_TOKENS = DESIGN_TOKENS.color;
export const TYPOGRAPHY_TOKENS = DESIGN_TOKENS.typography;
export const RADIUS_TOKENS = DESIGN_TOKENS.radius;
export const SPACE_TOKENS = DESIGN_TOKENS.space;
export const SHADOW_TOKENS = DESIGN_TOKENS.shadow;
export const MOTION_TOKENS = DESIGN_TOKENS.motion;
export const LAYOUT_TOKENS = DESIGN_TOKENS.layout;

export const CSS_VARS = {
  bgCanvas: "var(--bg-canvas)",
  bgCanvasDot: "var(--bg-canvas-dot)",
  bgSurface: "var(--bg-surface)",
  bgElevated: "var(--bg-elevated)",
  bgSubtle: "var(--bg-subtle)",
  bgNav: "var(--bg-nav)",
  bgOverlay: "var(--bg-overlay)",
  bgRowHover: "var(--bg-row-hover)",
  bgPrint: "var(--bg-print)",
  borderHairline: "var(--border-hairline)",
  borderStrong: "var(--border-strong)",
  borderSubtle: "var(--border-subtle)",
  inkPrimary: "var(--ink-primary)",
  inkSecondary: "var(--ink-secondary)",
  inkMuted: "var(--ink-muted)",
  inkInverse: "var(--ink-inverse)",
  accentPrimary: "var(--accent-primary)",
  accentPrimaryHover: "var(--accent-primary-hover)",
  accentPrimarySoft: "var(--accent-primary-soft)",
  accentPrimaryBorder: "var(--accent-primary-border)",
  highlightBg: "var(--highlight-bg)",
  highlightBorder: "var(--highlight-border)",
  highlightInk: "var(--highlight-ink)",
  accentGold: "var(--accent-gold)",
  gradeGreen: "var(--grade-green)",
  gradeGreenText: "var(--grade-green-text)",
  gradeGreenBg: "var(--grade-green-bg)",
  gradeGreenBorder: "var(--grade-green-border)",
  gradeAmber: "var(--grade-amber)",
  gradeAmberText: "var(--grade-amber-text)",
  gradeAmberBg: "var(--grade-amber-bg)",
  gradeAmberBorder: "var(--grade-amber-border)",
  gradeRed: "var(--grade-red)",
  gradeRedText: "var(--grade-red-text)",
  gradeRedBg: "var(--grade-red-bg)",
  gradeRedBorder: "var(--grade-red-border)",
  gradeRedHover: "var(--grade-red-hover)",
  badgeLabelBg: "var(--badge-label-bg)",
  badgeLabelInk: "var(--badge-label-ink)",
  badgeValueInk: "var(--badge-value-ink)",
  navPillBg: "var(--nav-pill-bg)",
  navPillBorder: "var(--nav-pill-border)",
  navChipBg: "var(--nav-chip-bg)",
  navChipHover: "var(--nav-chip-hover)",
  fontDisplay: "var(--font-display)",
  fontSans: "var(--font-sans)",
  fontMono: "var(--font-mono)",
  radiusXs: "var(--radius-xs)",
  radiusSm: "var(--radius-sm)",
  radiusMd: "var(--radius-md)",
  radiusLg: "var(--radius-lg)",
  radiusXl: "var(--radius-xl)",
  radiusPill: "var(--radius-pill)",
  shadowXs: "var(--shadow-xs)",
  shadowSm: "var(--shadow-sm)",
  shadowMd: "var(--shadow-md)",
  shadowLg: "var(--shadow-lg)",
  shadowDock: "var(--shadow-dock)",
} as const;
