import {
  AgentIdSchema,
  DEFAULT_DISCLAIMER,
  KeyRing,
  MAX_LIST_LIMIT,
  METHODOLOGY_VERSION,
  REPORT_TTL_SECONDS,
  STANDING_REPORT_VERSION,
  ScoringEvidenceInputSchema,
  StandingError,
  assertPostcondition,
  assertPrecondition,
  buildCanonicalScoringEvidence,
  evaluateStandingScore,
  extractAgentNameFromTokenUri,
  generateId,
  isStandingError,
  signReport,
  type AuthorityStats,
  type EthereumAddress,
  type ScoringEvaluationResult,
  type ScoringEvidenceInput,
  type StorageAdapter,
  type UnsignedReportV1,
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

export interface AgentOwnershipStatus {
  verified: boolean;
  multipleAgentIds: boolean;
}

export interface RecomputeAllOptions {
  evaluatedAtIso?: string;
  maxPages?: number;
  pageSize?: number;
  agentIdVerifiedOverride?: boolean;
  verifiedByAgentId?: ReadonlyMap<string, AgentOwnershipStatus>;
  keyRing?: KeyRing;
  reportRefreshIntervalMs?: number;
}

export interface RecomputeAllSummary {
  computedAt: string;
  scannedAgents: number;
  evaluatedCount: number;
  reportsPersistedCount: number;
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

  const agentIdVerified =
    options.agentIdVerified ??
    (agent.status === "claimed" || agent.claimedAt !== null);
  const nowMs = Date.parse(evaluatedAtIso);
  const bundle = buildCanonicalScoringEvidence({
    storage,
    agent,
    agentIdVerified,
    multipleAgentIds: options.multipleAgentIds ?? false,
    agentIdMintedAtIso: options.agentIdMintedAtIso,
    nowMs: Number.isFinite(nowMs) ? nowMs : Date.now(),
  });

  if (options.authorityOverride !== undefined) {
    return ScoringEvidenceInputSchema.parse({
      ...bundle.input,
      authority: {
        ...bundle.input.authority,
        ...options.authorityOverride,
      },
    });
  }

  return ScoringEvidenceInputSchema.parse(bundle.input);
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
  let reportsPersistedCount = 0;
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
        const ownership = options.verifiedByAgentId?.get(entry.agent.agentId);
        const agentIdVerified =
          options.agentIdVerifiedOverride ??
          (ownership !== undefined
            ? ownership.verified
            : entry.agent.status === "claimed" || entry.agent.claimedAt !== null);
        const multipleAgentIds = ownership?.multipleAgentIds ?? false;
        const recomputed = recomputeAgentScore(storage, entry.agent.agentId, {
          evaluatedAtIso: computedAt,
          agentIdVerified,
          multipleAgentIds,
        });
        if (options.keyRing !== undefined) {
          const refreshMs = options.reportRefreshIntervalMs ?? 3_600_000;
          const existingReport = storage.getLatestReportByAgentId(entry.agent.agentId);
          const nowMs = Date.parse(computedAt);
          const shouldPersist =
            existingReport === null ||
            !Number.isFinite(Date.parse(existingReport.issuedAt)) ||
            nowMs - Date.parse(existingReport.issuedAt) >= refreshMs ||
            existingReport.score !== recomputed.evaluation.score ||
            existingReport.grade !== recomputed.evaluation.grade;
          if (shouldPersist) {
            const bundle = buildCanonicalScoringEvidence({
              storage,
              agent: entry.agent,
              agentIdVerified,
              multipleAgentIds,
              nowMs: Number.isFinite(nowMs) ? nowMs : Date.now(),
            });
            const issuedAt = new Date(
              Number.isFinite(nowMs) ? nowMs : Date.now()
            ).toISOString();
            const expiresAt = new Date(
              (Number.isFinite(nowMs) ? nowMs : Date.now()) +
                REPORT_TTL_SECONDS * 1000
            ).toISOString();
            const resolvedAgentName =
              extractAgentNameFromTokenUri(entry.agent.tokenUri) ??
              existingReport?.subject.agentName;
            const unsignedReport: UnsignedReportV1 = {
              version: STANDING_REPORT_VERSION,
              reportId: generateId("rpt"),
              subject: {
                agentId: entry.agent.agentId,
                address: entry.agent.address,
                ...(resolvedAgentName !== undefined ? { agentName: resolvedAgentName } : {}),
              },
              issuedAt,
              expiresAt,
              methodologyVersion: METHODOLOGY_VERSION,
              score: recomputed.evaluation.score,
              grade: recomputed.evaluation.grade,
              confidence: recomputed.evaluation.confidence,
              exposureLimit: recomputed.evaluation.exposureLimit,
              subscores: recomputed.evaluation.subscores,
              reasonCodes: recomputed.evaluation.reasonCodes,
              evidence: bundle.evidence,
              dataFreshness: {
                lastIndexedBlock: bundle.lastIndexedBlock,
                lastIndexedAt: bundle.lastIndexedAt,
              },
              disclaimer: DEFAULT_DISCLAIMER,
            };
            const signed = signReport(unsignedReport, options.keyRing.getActiveSigningKey(Number.isFinite(nowMs) ? nowMs : Date.now()));
            storage.insertReport(signed, null);
            reportsPersistedCount += 1;
          }
        }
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
    reportsPersistedCount,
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
