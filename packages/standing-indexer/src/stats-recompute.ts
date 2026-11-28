import {
  AgentIdSchema,
  FleetProfilePayloadSchema,
  MAX_LINKED_ADDRESSES,
  MAX_LIST_LIMIT,
  MAX_PAYMENTS_PER_SCORE,
  ScoringEvidenceInputSchema,
  StandingError,
  ZERO_BYTES32,
  assertPostcondition,
  assertPrecondition,
  clamp,
  daysBetweenIso,
  evaluateStandingScore,
  isStandingError,
  type AuthorityStats,
  type ConductStats,
  type EthereumAddress,
  type IdentityStats,
  type PaymentRecord,
  type PaymentStats,
  type PerformanceStats,
  type ScoringEvaluationResult,
  type ScoringEvidenceInput,
  type StorageAdapter,
  type SybilPaymentSample,
} from "@standing/core";

export const DEFAULT_RECOMPUTE_INTERVAL_MS = 300_000 as const;
export const MIN_RECOMPUTE_INTERVAL_MS = 1_000 as const;
export const MAX_RECOMPUTE_INTERVAL_MS = 86_400_000 as const;
export const MAX_RECOMPUTE_PAGES = 100 as const;
export const STATS_RECOMPUTE_CHECKPOINT_NAME = "stats_recompute" as const;

export type SchedulerState = "STOPPED" | "IDLE" | "RUNNING" | "STOPPING";

export interface BuildEvidenceOptions {
  evaluatedAtIso?: string;
  agentIdVerified?: boolean;
  multipleAgentIds?: boolean;
  agentIdMintedAtIso?: string;
  authorityOverride?: Partial<AuthorityStats>;
}

export interface RecomputedAgentScore {
  agentId: string;
  address: EthereumAddress;
  evidence: ScoringEvidenceInput;
  evaluation: ScoringEvaluationResult;
  computedAt: string;
}

export interface RecomputeAllOptions {
  evaluatedAtIso?: string;
  maxPages?: number;
  pageSize?: number;
  agentIdVerifiedOverride?: boolean;
}

export interface RecomputeAllSummary {
  computedAt: string;
  scannedAgents: number;
  evaluatedCount: number;
  skippedUnverifiedCount: number;
  errorCount: number;
  results: RecomputedAgentScore[];
}

export interface RecomputeSchedulerOptions {
  intervalMs?: number;
  maxRuns?: number;
  task: () => Promise<RecomputeAllSummary | void>;
  onComplete?: (summary: RecomputeAllSummary | void, runCount: number) => void;
  onError?: (err: unknown, runCount: number) => void;
}

function parsePaymentAmountUsd(amountRaw: string): number {
  const trimmed = amountRaw.trim();
  if (/^\d+$/.test(trimmed)) {
    const rawBig = BigInt(trimmed);
    const divisor = trimmed.length >= 15 ? 10n ** 12n : 1n;
    const microUsd = rawBig / divisor;
    const usd = Number(microUsd) / 1_000_000;
    return Number.isFinite(usd) && usd >= 0 ? usd : 0;
  }
  const asFloat = Number(trimmed);
  return Number.isFinite(asFloat) && asFloat >= 0 ? asFloat : 0;
}

function earliestIso(candidates: readonly (string | null | undefined)[]): string | null {
  let bestMs = Number.POSITIVE_INFINITY;
  let bestIso: string | null = null;
  for (let i = 0; i < candidates.length; i += 1) {
    const iso = candidates[i];
    if (iso === null || iso === undefined) {
      continue;
    }
    const ms = Date.parse(iso);
    if (Number.isFinite(ms) && ms < bestMs) {
      bestMs = ms;
      bestIso = iso;
    }
  }
  return bestIso;
}

function latestIso(candidates: readonly (string | null | undefined)[]): string | null {
  let bestMs = Number.NEGATIVE_INFINITY;
  let bestIso: string | null = null;
  for (let i = 0; i < candidates.length; i += 1) {
    const iso = candidates[i];
    if (iso === null || iso === undefined) {
      continue;
    }
    const ms = Date.parse(iso);
    if (Number.isFinite(ms) && ms > bestMs) {
      bestMs = ms;
      bestIso = iso;
    }
  }
  return bestIso;
}

function deriveAuthorityStats(
  storage: StorageAdapter,
  agentId: string,
  address: EthereumAddress,
  override?: Partial<AuthorityStats>
): AuthorityStats {
  const walletStats = storage.getWalletStats(address);
  const fleetAgents = storage.listFleetAgentsByAgentId(agentId);
  const auditLogs = storage.listAuditLogs(MAX_LIST_LIMIT);

  let mandatePublished = false;
  let mandateSignatureValid = false;
  let scopedExecutorDelegation = false;
  let revokedExecutorCleanly = false;

  for (let i = 0; i < fleetAgents.length; i += 1) {
    const fleet = fleetAgents[i];
    if (fleet === undefined) {
      continue;
    }
    try {
      const parsedJson = JSON.parse(fleet.profileJson) as unknown;
      const parsedProfile = FleetProfilePayloadSchema.safeParse(parsedJson);
      if (parsedProfile.success) {
        if (
          parsedProfile.data.mandateHash !== undefined &&
          parsedProfile.data.mandateHash !== ZERO_BYTES32
        ) {
          mandatePublished = true;
          mandateSignatureValid = true;
        }
        if (parsedProfile.data.executorAddress !== undefined) {
          scopedExecutorDelegation = true;
        }
      }
    } catch {
    }
  }

  for (let i = 0; i < auditLogs.length; i += 1) {
    const log = auditLogs[i];
    if (log === undefined || log.targetId !== agentId) {
      continue;
    }
    if (log.action === "mandate_published" || log.action === "mandate_verified") {
      mandatePublished = true;
      mandateSignatureValid = true;
    } else if (log.action === "executor_revoked_cleanly") {
      revokedExecutorCleanly = true;
    } else if (log.action === "executor_delegated") {
      scopedExecutorDelegation = true;
    }
  }

  return {
    approvalDataAvailable:
      override?.approvalDataAvailable ?? walletStats !== null,
    unlimitedApprovals:
      override?.unlimitedApprovals ?? walletStats?.unlimitedApprovals ?? 0,
    unknownSpenderApprovals:
      override?.unknownSpenderApprovals ??
      walletStats?.unknownSpenderApprovals ??
      0,
    mandatePublished: override?.mandatePublished ?? mandatePublished,
    mandateSignatureValid:
      override?.mandateSignatureValid ?? mandateSignatureValid,
    scopedExecutorDelegation:
      override?.scopedExecutorDelegation ?? scopedExecutorDelegation,
    revokedExecutorCleanly:
      override?.revokedExecutorCleanly ?? revokedExecutorCleanly,
  };
}

function deriveConductStats(
  storage: StorageAdapter,
  agentId: string,
  anchorIso: string,
  evaluatedAtIso: string
): ConductStats {
  const events = storage.listConductEventsByAgentId(
    agentId,
    MAX_PAYMENTS_PER_SCORE
  );

  let completedInteractions = 0;
  let openedWithoutRef = 0;
  let resolvedWithoutRef = 0;
  const openDisputeRefs = new Set<string>();
  const resolvedDisputeRefs = new Set<string>();
  let confirmedSlashes90d = 0;
  let refunds90d = 0;
  let failures90d = 0;
  let latestNegativeIso: string | null = null;

  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    if (ev === undefined) {
      continue;
    }
    const ageDays = daysBetweenIso(ev.occurredAt, evaluatedAtIso);

    if (ev.type === "interaction") {
      completedInteractions += 1;
      continue;
    }
    if (ev.type === "dispute_opened") {
      if (ev.sourceRef.length > 0) {
        openDisputeRefs.add(ev.sourceRef);
      } else {
        openedWithoutRef += 1;
      }
      latestNegativeIso = latestIso([latestNegativeIso, ev.occurredAt]);
      continue;
    }
    if (ev.type === "dispute_resolved") {
      if (ev.sourceRef.length > 0) {
        resolvedDisputeRefs.add(ev.sourceRef);
      } else {
        resolvedWithoutRef += 1;
      }
      continue;
    }
    if (ev.type === "slash") {
      if (ageDays <= 90) {
        confirmedSlashes90d += 1;
      }
      latestNegativeIso = latestIso([latestNegativeIso, ev.occurredAt]);
      continue;
    }
    if (ev.type === "refund") {
      if (ageDays <= 90) {
        refunds90d += 1;
      }
      latestNegativeIso = latestIso([latestNegativeIso, ev.occurredAt]);
      continue;
    }
    if (ev.type === "failure") {
      if (ageDays <= 90) {
        failures90d += 1;
      }
      latestNegativeIso = latestIso([latestNegativeIso, ev.occurredAt]);
    }
  }

  let unresolvedByRef = 0;
  for (const ref of openDisputeRefs) {
    if (!resolvedDisputeRefs.has(ref)) {
      unresolvedByRef += 1;
    }
  }
  const activeDisputes =
    unresolvedByRef + Math.max(0, openedWithoutRef - resolvedWithoutRef);

  const cleanDays =
    activeDisputes > 0
      ? 0
      : latestNegativeIso !== null
        ? daysBetweenIso(latestNegativeIso, evaluatedAtIso)
        : daysBetweenIso(anchorIso, evaluatedAtIso);

  return {
    completedInteractions,
    activeDisputes,
    confirmedSlashes90d,
    refunds90d,
    failures90d,
    cleanDays,
  };
}

function collectDeduplicatedPayments(
  storage: StorageAdapter,
  agentId: string,
  subjectAddress: EthereumAddress
): PaymentRecord[] {
  const byAgent = storage.listPaymentsByAgentId(agentId, MAX_PAYMENTS_PER_SCORE);
  const byAddress = storage.listPaymentsByAddress(
    subjectAddress,
    MAX_PAYMENTS_PER_SCORE
  );

  const seenTxHashes = new Set<string>();
  const merged: PaymentRecord[] = [];

  for (let i = 0; i < byAgent.length && merged.length < MAX_PAYMENTS_PER_SCORE; i += 1) {
    const p = byAgent[i];
    if (p !== undefined && !seenTxHashes.has(p.txHash)) {
      seenTxHashes.add(p.txHash);
      merged.push(p);
    }
  }
  for (let i = 0; i < byAddress.length && merged.length < MAX_PAYMENTS_PER_SCORE; i += 1) {
    const p = byAddress[i];
    if (p !== undefined && !seenTxHashes.has(p.txHash)) {
      seenTxHashes.add(p.txHash);
      merged.push(p);
    }
  }

  return merged;
}

function derivePaymentEvidence(
  payments: readonly PaymentRecord[],
  subjectAddress: EthereumAddress,
  linkedAddresses: readonly EthereumAddress[]
): { payment: PaymentStats; paymentSamples: SybilPaymentSample[] } {
  const owned = new Set<string>([subjectAddress.toLowerCase()]);
  for (let i = 0; i < linkedAddresses.length; i += 1) {
    const addr = linkedAddresses[i];
    if (addr !== undefined) {
      owned.add(addr.toLowerCase());
    }
  }

  const samples: SybilPaymentSample[] = [];
  let volumeUsd = 0;
  let paymentCount = 0;
  let failedCount = 0;
  let lastPaymentIso: string | null = null;
  const counterparties = new Set<string>();

  for (let i = 0; i < payments.length && samples.length < MAX_PAYMENTS_PER_SCORE; i += 1) {
    const record = payments[i];
    if (record === undefined) {
      continue;
    }
    const amountUsd = parsePaymentAmountUsd(record.amount);
    const tsMs = Date.parse(record.timestamp);
    const timestampSec = Number.isFinite(tsMs) && tsMs >= 0 ? Math.floor(tsMs / 1000) : 0;
    const failed = record.source.toLowerCase().includes("failed");

    samples.push({
      fromAddress: record.fromAddress,
      toAddress: record.toAddress,
      amountUsd,
      timestampSec,
      failed,
    });

    const from = record.fromAddress.toLowerCase();
    const to = record.toAddress.toLowerCase();
    if (from === to || (owned.has(from) && owned.has(to))) {
      continue;
    }

    paymentCount += 1;
    volumeUsd += amountUsd;
    if (failed) {
      failedCount += 1;
    }
    counterparties.add(owned.has(from) ? to : from);
    lastPaymentIso = latestIso([lastPaymentIso, record.timestamp]);
  }

  const payment: PaymentStats = {
    volumeUsd: Math.round(volumeUsd * 1_000_000) / 1_000_000,
    paymentCount,
    uniqueCounterparties: counterparties.size,
    lastPaymentAt: lastPaymentIso,
    failureRate: paymentCount > 0 ? failedCount / paymentCount : 0,
  };

  return { payment, paymentSamples: samples };
}

function derivePerformanceStats(
  storage: StorageAdapter,
  agentId: string
): PerformanceStats {
  const snapshot = storage.getLatestPerformanceSnapshot(agentId);
  if (snapshot === null || !snapshot.verified) {
    return {
      verified: false,
      annualizedReturnPct: 0,
      maxDrawdownPct: 0,
      profitableMonths: 0,
    };
  }

  const windowDays = Math.max(
    1,
    daysBetweenIso(snapshot.windowStart, snapshot.windowEnd)
  );
  const capitalBase = Math.max(1, snapshot.volumeUsd);
  const rawReturnPct = (snapshot.pnlUsd / capitalBase) * (365 / windowDays) * 100;
  const annualizedReturnPct = clamp(rawReturnPct, -100, 1000);
  const maxDrawdownPct = clamp(snapshot.maxDrawdownBps / 100, 0, 100);
  const profitableMonths =
    snapshot.pnlUsd > 0 ? Math.max(1, Math.floor(windowDays / 30)) : 0;

  return {
    verified: true,
    annualizedReturnPct,
    maxDrawdownPct,
    profitableMonths,
  };
}

export function buildScoringEvidenceFromStorage(
  storage: StorageAdapter,
  agentId: string,
  options: BuildEvidenceOptions = {}
): ScoringEvidenceInput {
  const parsedAgentId = AgentIdSchema.parse(agentId);
  const evaluatedAtIso = options.evaluatedAtIso ?? new Date().toISOString();
  const agent = storage.getAgentByAgentId(parsedAgentId);
  if (agent === null) {
    throw new StandingError("NOT_FOUND", "Agent not found in storage", {
      agentId: parsedAgentId,
    });
  }

  const addressRecords = storage.listAgentAddresses(parsedAgentId);
  const linkedAddresses: EthereumAddress[] = [];
  for (
    let i = 0;
    i < addressRecords.length && linkedAddresses.length < MAX_LINKED_ADDRESSES;
    i += 1
  ) {
    const rec = addressRecords[i];
    if (rec !== undefined && rec.address !== agent.address) {
      linkedAddresses.push(rec.address);
    }
  }

  const claims = storage.listClaimsByAgentId(parsedAgentId);
  const walletStats = storage.getWalletStats(agent.address);

  const agentIdVerified =
    options.agentIdVerified ??
    (agent.status === "claimed" || agent.claimedAt !== null);

  const agentIdentityOriginIso =
    earliestIso([
      options.agentIdMintedAtIso,
      agent.createdAt,
      agent.claimedAt,
      ...claims.map((c) => c.usedAt),
    ]) ?? agent.createdAt;

  const identity: IdentityStats = {
    agentIdVerified,
    agentIdAgeDays: daysBetweenIso(agentIdentityOriginIso, evaluatedAtIso),
    walletAgeDays:
      walletStats?.firstTxAt !== null && walletStats?.firstTxAt !== undefined
        ? daysBetweenIso(walletStats.firstTxAt, evaluatedAtIso)
        : 0,
    linkedAddresses: linkedAddresses.length,
    multipleAgentIds: options.multipleAgentIds ?? false,
  };

  const authority = deriveAuthorityStats(
    storage,
    parsedAgentId,
    agent.address,
    options.authorityOverride
  );

  const conductAnchorIso =
    earliestIso([walletStats?.firstTxAt, agentIdentityOriginIso]) ??
    agent.createdAt;
  const conduct = deriveConductStats(
    storage,
    parsedAgentId,
    conductAnchorIso,
    evaluatedAtIso
  );

  const payments = collectDeduplicatedPayments(
    storage,
    parsedAgentId,
    agent.address
  );
  const { payment, paymentSamples } = derivePaymentEvidence(
    payments,
    agent.address,
    linkedAddresses
  );

  const performance = derivePerformanceStats(storage, parsedAgentId);

  let sanctionsHit = storage.getSanction(agent.address) !== null;
  if (!sanctionsHit) {
    for (let i = 0; i < linkedAddresses.length; i += 1) {
      const linkedAddr = linkedAddresses[i];
      if (linkedAddr !== undefined && storage.getSanction(linkedAddr) !== null) {
        sanctionsHit = true;
        break;
      }
    }
  }

  const registryCheckpoint = storage.getIndexerCheckpoint("standing_registry");
  const lastIndexedAt =
    latestIso([
      walletStats?.updatedAt,
      registryCheckpoint?.lastAt,
      agent.updatedAt,
    ]) ?? agent.updatedAt;

  return ScoringEvidenceInputSchema.parse({
    subjectAddress: agent.address,
    linkedAddresses,
    identity,
    authority,
    conduct,
    payment,
    paymentSamples,
    performance,
    sanctionsHit,
    lastIndexedAt,
    evaluatedAt: evaluatedAtIso,
  });
}

export function recomputeAgentScore(
  storage: StorageAdapter,
  agentId: string,
  options: BuildEvidenceOptions = {}
): RecomputedAgentScore {
  const computedAt = options.evaluatedAtIso ?? new Date().toISOString();
  const evidence = buildScoringEvidenceFromStorage(storage, agentId, {
    ...options,
    evaluatedAtIso: computedAt,
  });
  const evaluation = evaluateStandingScore(evidence);
  return {
    agentId: AgentIdSchema.parse(agentId),
    address: evidence.subjectAddress,
    evidence,
    evaluation,
    computedAt,
  };
}

export function recomputeAllAgents(
  storage: StorageAdapter,
  options: RecomputeAllOptions = {}
): RecomputeAllSummary {
  const computedAt = options.evaluatedAtIso ?? new Date().toISOString();
  const maxPages = options.maxPages ?? MAX_RECOMPUTE_PAGES;
  const pageSize = options.pageSize ?? MAX_LIST_LIMIT;

  assertPrecondition(
    Number.isInteger(maxPages) &&
      maxPages >= 1 &&
      maxPages <= MAX_RECOMPUTE_PAGES,
    "maxPages out of bounds",
    { maxPages, bound: MAX_RECOMPUTE_PAGES }
  );
  assertPrecondition(
    Number.isInteger(pageSize) && pageSize >= 1 && pageSize <= MAX_LIST_LIMIT,
    "pageSize out of bounds",
    { pageSize, bound: MAX_LIST_LIMIT }
  );

  let scannedAgents = 0;
  let evaluatedCount = 0;
  let skippedUnverifiedCount = 0;
  let errorCount = 0;
  const results: RecomputedAgentScore[] = [];

  for (let page = 0; page < maxPages; page += 1) {
    const offset = page * pageSize;
    const entries = storage.listAgents({ limit: pageSize, offset });
    if (entries.length === 0) {
      break;
    }

    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i];
      if (entry === undefined) {
        continue;
      }
      scannedAgents += 1;
      try {
        const recomputed = recomputeAgentScore(storage, entry.agent.agentId, {
          evaluatedAtIso: computedAt,
          agentIdVerified: options.agentIdVerifiedOverride,
        });
        evaluatedCount += 1;
        results.push(recomputed);
      } catch (err: unknown) {
        if (isStandingError(err) && err.code === "NO_VERIFIED_AGENT_ID") {
          skippedUnverifiedCount += 1;
        } else {
          errorCount += 1;
        }
      }
    }

    if (entries.length < pageSize) {
      break;
    }
  }

  const existingCheckpoint = storage.getIndexerCheckpoint(
    STATS_RECOMPUTE_CHECKPOINT_NAME
  );
  storage.upsertIndexerCheckpoint({
    name: STATS_RECOMPUTE_CHECKPOINT_NAME,
    lastBlock: existingCheckpoint?.lastBlock ?? 0,
    lastAt: computedAt,
  });

  assertPostcondition(
    evaluatedCount + skippedUnverifiedCount + errorCount === scannedAgents,
    "Recompute accounting mismatch"
  );

  return {
    computedAt,
    scannedAgents,
    evaluatedCount,
    skippedUnverifiedCount,
    errorCount,
    results,
  };
}

export class RecomputeScheduler {
  private readonly intervalMs: number;
  private readonly maxRuns: number | null;
  private readonly task: () => Promise<RecomputeAllSummary | void>;
  private readonly onComplete?: (
    summary: RecomputeAllSummary | void,
    runCount: number
  ) => void;
  private readonly onError?: (err: unknown, runCount: number) => void;

  private state: SchedulerState = "STOPPED";
  private timer: ReturnType<typeof setTimeout> | null = null;
  private runCount = 0;
  private lastSummary: RecomputeAllSummary | null = null;

  public constructor(options: RecomputeSchedulerOptions) {
    const intervalMs = options.intervalMs ?? DEFAULT_RECOMPUTE_INTERVAL_MS;
    assertPrecondition(
      Number.isInteger(intervalMs) &&
        intervalMs >= MIN_RECOMPUTE_INTERVAL_MS &&
        intervalMs <= MAX_RECOMPUTE_INTERVAL_MS,
      "Scheduler intervalMs out of bounds",
      {
        intervalMs,
        min: MIN_RECOMPUTE_INTERVAL_MS,
        max: MAX_RECOMPUTE_INTERVAL_MS,
      }
    );
    if (options.maxRuns !== undefined) {
      assertPrecondition(
        Number.isInteger(options.maxRuns) && options.maxRuns >= 1,
        "Scheduler maxRuns must be a positive integer"
      );
    }

    this.intervalMs = intervalMs;
    this.maxRuns = options.maxRuns ?? null;
    this.task = options.task;
    this.onComplete = options.onComplete;
    this.onError = options.onError;
  }

  public getState(): SchedulerState {
    return this.state;
  }

  public getRunCount(): number {
    return this.runCount;
  }

  public getLastSummary(): RecomputeAllSummary | null {
    return this.lastSummary;
  }

  public start(runImmediately: boolean = true): void {
    if (this.state !== "STOPPED") {
      return;
    }
    this.state = "IDLE";
    if (runImmediately) {
      this.scheduleNext(0);
    } else {
      this.scheduleNext(this.intervalMs);
    }
  }

  public stop(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.state === "RUNNING") {
      this.state = "STOPPING";
      return;
    }
    this.state = "STOPPED";
  }

  public async runOnce(): Promise<RecomputeAllSummary | void> {
    if (this.state === "RUNNING") {
      return;
    }
    const previousState = this.state;
    this.state = "RUNNING";
    this.runCount += 1;
    const currentRun = this.runCount;

    try {
      const summary = await this.task();
      if (summary !== undefined) {
        this.lastSummary = summary;
      }
      if (this.onComplete !== undefined) {
        this.onComplete(summary, currentRun);
      }
      return summary;
    } catch (err: unknown) {
      if (this.onError !== undefined) {
        this.onError(err, currentRun);
      }
      return undefined;
    } finally {
      if (
        this.getState() === "STOPPING" ||
        previousState === "STOPPED" ||
        (this.maxRuns !== null && this.runCount >= this.maxRuns)
      ) {
        this.state = "STOPPED";
      } else {
        this.state = "IDLE";
      }
    }
  }

  private scheduleNext(delayMs: number): void {
    if (this.state !== "IDLE") {
      return;
    }
    if (this.maxRuns !== null && this.runCount >= this.maxRuns) {
      this.state = "STOPPED";
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.executeScheduledTick();
    }, delayMs);
    if (typeof this.timer.unref === "function") {
      this.timer.unref();
    }
  }

  private async executeScheduledTick(): Promise<void> {
    if (this.state !== "IDLE") {
      return;
    }
    await this.runOnce();
    if (this.state === "IDLE") {
      this.scheduleNext(this.intervalMs);
    }
  }
}
