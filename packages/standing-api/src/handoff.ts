import { createHash, randomBytes } from "node:crypto";
import {
  StandingError,
  timingSafeEqualStrings,
  type EthereumAddress,
} from "@standing/core";

const MAX_ACTIVE_HANDOFFS = 1000;
const HANDOFF_TTL_MS = 10 * 60 * 1000;
const HANDOFF_ID_REGEX = /^[0-9a-f]{64}$/;

export interface CompletedClaimHandoff {
  agentId: string;
  address: EthereumAddress;
  sessionToken: string;
  sessionExpiresAt: string;
}

interface StoredClaimHandoff {
  pollSecretHash: string;
  status: "pending" | "completed";
  expiresAtMs: number;
  completed?: CompletedClaimHandoff;
}

export interface CreatedClaimHandoff {
  handoffId: string;
  pollSecret: string;
  expiresAt: string;
}

export type ClaimHandoffPollResult =
  | {
      status: "pending";
      expiresAt: string;
    }
  | {
      status: "completed";
      agentId: string;
      address: EthereumAddress;
      sessionToken: string;
      sessionExpiresAt: string;
    };

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export class ClaimHandoffStore {
  private readonly entries = new Map<string, StoredClaimHandoff>();
  private readonly maxEntries: number;
  private readonly ttlMs: number;

  public constructor(options?: { maxEntries?: number; ttlMs?: number }) {
    this.maxEntries = Math.max(1, Math.min(10_000, options?.maxEntries ?? MAX_ACTIVE_HANDOFFS));
    this.ttlMs = Math.max(10_000, Math.min(3_600_000, options?.ttlMs ?? HANDOFF_TTL_MS));
  }

  public create(nowMs: number = Date.now()): CreatedClaimHandoff {
    this.pruneExpired(nowMs);
    while (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.entries.delete(oldestKey);
    }

    const handoffId = randomBytes(32).toString("hex");
    const pollSecret = randomBytes(32).toString("hex");
    const expiresAtMs = nowMs + this.ttlMs;

    this.entries.set(handoffId, {
      pollSecretHash: sha256Hex(pollSecret),
      status: "pending",
      expiresAtMs,
    });

    return {
      handoffId,
      pollSecret,
      expiresAt: new Date(expiresAtMs).toISOString(),
    };
  }

  public complete(
    handoffId: string,
    completed: CompletedClaimHandoff,
    nowMs: number = Date.now()
  ): boolean {
    if (!HANDOFF_ID_REGEX.test(handoffId)) {
      return false;
    }
    this.pruneExpired(nowMs);
    const entry = this.entries.get(handoffId);
    if (entry === undefined) {
      return false;
    }
    if (entry.expiresAtMs <= nowMs) {
      this.entries.delete(handoffId);
      return false;
    }
    if (entry.status !== "pending") {
      return false;
    }
    entry.status = "completed";
    entry.completed = completed;
    return true;
  }

  public poll(
    handoffId: string,
    pollSecret: string | undefined,
    nowMs: number = Date.now()
  ): ClaimHandoffPollResult {
    if (!HANDOFF_ID_REGEX.test(handoffId)) {
      throw new StandingError("NOT_FOUND", "Claim handoff session not found or expired");
    }
    const entry = this.entries.get(handoffId);
    if (entry === undefined || entry.expiresAtMs <= nowMs) {
      if (entry !== undefined) {
        this.entries.delete(handoffId);
      }
      throw new StandingError("NOT_FOUND", "Claim handoff session not found or expired");
    }

    const trimmedSecret = pollSecret?.trim() ?? "";
    if (trimmedSecret.length === 0) {
      throw new StandingError("UNAUTHENTICATED", "Missing X-Standing-Handoff-Secret header");
    }
    const providedHash = sha256Hex(trimmedSecret);
    if (!timingSafeEqualStrings(entry.pollSecretHash, providedHash)) {
      throw new StandingError("UNAUTHENTICATED", "Invalid handoff poll secret");
    }

    if (entry.status === "completed" && entry.completed !== undefined) {
      const completed = entry.completed;
      this.entries.delete(handoffId);
      return {
        status: "completed",
        agentId: completed.agentId,
        address: completed.address,
        sessionToken: completed.sessionToken,
        sessionExpiresAt: completed.sessionExpiresAt,
      };
    }

    return {
      status: "pending",
      expiresAt: new Date(entry.expiresAtMs).toISOString(),
    };
  }

  private pruneExpired(nowMs: number): void {
    for (const [id, entry] of this.entries.entries()) {
      if (entry.expiresAtMs <= nowMs) {
        this.entries.delete(id);
      }
    }
  }
}
