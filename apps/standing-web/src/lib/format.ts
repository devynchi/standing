import {
  EXPIRED_DATA_DAYS,
  STALE_DATA_DAYS,
  type Grade,
  type ReasonCode,
} from "@standing/core/browser";
import { COLOR_TOKENS } from "@/design/tokens";

export type GradeTier = "green" | "amber" | "red";

export function gradeTier(grade: Grade | string): GradeTier {
  if (grade === "AAA" || grade === "AA" || grade === "A") {
    return "green";
  }
  if (grade === "BBB" || grade === "BB" || grade === "B") {
    return "amber";
  }
  return "red";
}

export function gradeColorHex(grade: Grade | string): string {
  const tier = gradeTier(grade);
  if (tier === "green") return COLOR_TOKENS.gradeGreen;
  if (tier === "amber") return COLOR_TOKENS.gradeAmber;
  return COLOR_TOKENS.gradeRed;
}

export function formatUsd(amount: number): string {
  if (!Number.isFinite(amount)) return "$0";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: amount < 10 && amount % 1 !== 0 ? 2 : 0,
  }).format(amount);
}

export function formatUsdtUnits(units: string): string {
  const numeric = Number(units);
  if (!Number.isFinite(numeric)) return "$0.25 USDT";
  const usd = numeric / 1_000_000;
  return `$${usd.toFixed(2)} USDT`;
}

export function truncateHex(value: string, head = 6, tail = 4): string {
  if (!value || value.length <= head + tail + 3) {
    return value;
  }
  return `${value.slice(0, head)}...${value.slice(-tail)}`;
}

export function truncateAgentId(agentId: string, head = 6, tail = 4): string {
  const trimmed = agentId.trim();
  if (!trimmed || trimmed.length <= head + tail + 3) {
    return trimmed;
  }
  return `${trimmed.slice(0, head)}…${trimmed.slice(-tail)}`;
}

export function formatUtcTimestamp(iso: string | null | undefined): string {
  if (!iso) return "N/A";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toISOString().replace("T", " ").slice(0, 19) + " UTC";
}

export function computeFreshnessStatus(lastIndexedAt: string | null | undefined): {
  ageDays: number;
  label: string;
  tier: GradeTier;
} {
  if (!lastIndexedAt) {
    return { ageDays: 999, label: "No index timestamp", tier: "amber" };
  }
  const ms = Date.parse(lastIndexedAt);
  if (!Number.isFinite(ms)) {
    return { ageDays: 999, label: "Invalid timestamp", tier: "amber" };
  }
  const diffMs = Math.max(0, Date.now() - ms);
  const ageDays = diffMs / 86_400_000;
  if (ageDays > EXPIRED_DATA_DAYS) {
    return {
      ageDays,
      label: `Expired (${Math.floor(ageDays)}d old)`,
      tier: "red",
    };
  }
  if (ageDays > STALE_DATA_DAYS) {
    return {
      ageDays,
      label: `Stale (${Math.floor(ageDays)}d old)`,
      tier: "amber",
    };
  }
  const hours = Math.floor(diffMs / 3_600_000);
  if (hours < 1) {
    const mins = Math.max(1, Math.floor(diffMs / 60_000));
    return { ageDays, label: `Fresh (${mins}m ago)`, tier: "green" };
  }
  if (hours < 48) {
    return { ageDays, label: `Fresh (${hours}h ago)`, tier: "green" };
  }
  return {
    ageDays,
    label: `Fresh (${Math.floor(ageDays)}d ago)`,
    tier: "green",
  };
}

export function bscScanTxUrl(txHash: string): string {
  return `https://bscscan.com/tx/${txHash}`;
}

export function bscScanAddressUrl(address: string): string {
  return `https://bscscan.com/address/${address}`;
}

export function bscScanEvidenceUrl(ref: string): string | null {
  if (!ref.startsWith("bsc:")) {
    return null;
  }
  const parts = ref.slice(4).split(":");
  const hex = parts[0];
  if (!hex) return null;
  if (/^0x[0-9a-fA-F]{64}$/.test(hex)) {
    return bscScanTxUrl(hex);
  }
  if (/^0x[0-9a-fA-F]{40}$/.test(hex)) {
    return bscScanAddressUrl(hex);
  }
  return null;
}

export type ReasonSeverity = "hardstop" | "warning" | "positive" | "info";

const HARD_STOP_CODES = new Set<string>([
  "CONDUCT_ACTIVE_DISPUTE",
  "CONDUCT_SLASH_EVENT",
  "SYBIL_SUSPECTED",
  "SANCTIONS_HIT",
  "LIMIT_ZERO_INSUFFICIENT_CONFIDENCE",
]);

const WARNING_CODES = new Set<string>([
  "AUTHORITY_UNLIMITED_APPROVALS",
  "AUTHORITY_NO_APPROVAL_DATA",
  "CONDUCT_REFUNDS",
  "PAY_FAILURES",
  "DATA_STALE",
  "IDENTITY_MULTIPLE",
]);

const POSITIVE_CODES = new Set<string>([
  "IDENTITY_VERIFIED",
  "IDENTITY_AGED",
  "AUTHORITY_SCOPED",
  "AUTHORITY_MANDATE_VERIFIED",
  "CONDUCT_CLEAN",
  "PAY_RELIABLE",
  "PERF_VERIFIED",
]);

export function classifyReasonCode(code: ReasonCode | string): ReasonSeverity {
  if (HARD_STOP_CODES.has(code)) return "hardstop";
  if (WARNING_CODES.has(code)) return "warning";
  if (POSITIVE_CODES.has(code)) return "positive";
  return "info";
}

export function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${count.toLocaleString("en-US")} ${count === 1 ? singular : plural}`;
}

export function sortReasonCodesBySeverity<T extends string>(codes: readonly T[]): T[] {
  const rank: Record<ReasonSeverity, number> = {
    hardstop: 0,
    warning: 1,
    positive: 2,
    info: 3,
  };
  return [...codes].sort((a, b) => rank[classifyReasonCode(a)] - rank[classifyReasonCode(b)]);
}

export function encodeBase64Json(payload: unknown): string {
  const text = JSON.stringify(payload);
  if (typeof window !== "undefined" && typeof window.btoa === "function") {
    const bytes = new TextEncoder().encode(text);
    let binary = "";
    for (let i = 0; i < bytes.length; i += 1) {
      const b = bytes[i];
      if (b !== undefined) {
        binary += String.fromCharCode(b);
      }
    }
    return window.btoa(binary);
  }
  return Buffer.from(text, "utf8").toString("base64");
}

export function extractExecutorAddress(
  profileJson: string | null | undefined
): string | null {
  if (!profileJson || profileJson.trim().length === 0) {
    return null;
  }
  try {
    const parsed = JSON.parse(profileJson) as unknown;
    if (typeof parsed !== "object" || parsed === null) {
      return null;
    }
    const addr = (parsed as Record<string, unknown>).executorAddress;
    if (typeof addr === "string" && /^0x[0-9a-fA-F]{40}$/.test(addr)) {
      return addr.toLowerCase();
    }
    return null;
  } catch {
    return null;
  }
}
