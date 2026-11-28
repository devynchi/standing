import {
  CONFIDENCE_MAX,
  CONFIDENCE_MIN,
  DEFAULT_DISCLAIMER,
  EXPIRED_DATA_DAYS,
  EXPOSURE_STEP_USD,
  GRADES,
  MAX_PAYMENTS_PER_SCORE,
  METHODOLOGY_VERSION,
  MIN_EXPOSURE_CONFIDENCE,
  MONTHLY_EXPOSURE_MULTIPLIER,
  REASON_CODES,
  REASON_CODE_DESCRIPTIONS,
  REPORT_TTL_SECONDS,
  SCORE_MAX,
  SCORE_MIN,
  SCORE_WEIGHTS,
  STALE_DATA_CONFIDENCE_PENALTY,
  STALE_DATA_DAYS,
  SUBSCORE_MAX,
  SUBSCORE_MIN,
  SYBIL_BURST_MIN_WINDOW_PAYMENTS,
  SYBIL_BURST_MIN_WINDOWS,
  SYBIL_BURST_SHARE_THRESHOLD,
  SYBIL_DUST_MAX_AVG_USD,
  SYBIL_DUST_MIN_COUNT,
  SYBIL_MIN_CONCENTRATION_PAYMENTS,
  SYBIL_PAYMENT_SUBSCORE_CAP,
  SYBIL_TOP2_SHARE_THRESHOLD,
  SYBIL_BURST_WINDOW_SECONDS,
  type Grade,
  type ReasonCode,
} from "./constants.js";
import {
  StandingError,
  assertInvariant,
  assertPostcondition,
  assertPrecondition,
} from "./errors.js";
import {
  ScoringEvidenceInputSchema,
  type AuthorityStats,
  type ConductStats,
  type Coverage,
  type ExposureLimit,
  type IdentityStats,
  type MethodologySpec,
  type PaymentStats,
  type PerformanceStats,
  type ScoringEvidenceInput,
  type Subscores,
  type SybilPaymentSample,
} from "./schemas.js";

const MS_PER_DAY = 86_400_000;
const PAY_FAILURE_REASON_THRESHOLD = 0.05;
const PAY_NEW_COUNT_THRESHOLD = 5;

export function clamp(value: number, lo: number, hi: number): number {
  assertPrecondition(
    Number.isFinite(value) && Number.isFinite(lo) && Number.isFinite(hi) && lo <= hi,
    "Invalid clamp bounds"
  );
  return Math.min(hi, Math.max(lo, value));
}

export function daysBetweenIso(earlierIso: string, laterIso: string): number {
  const earlierMs = Date.parse(earlierIso);
  const laterMs = Date.parse(laterIso);
  assertPrecondition(
    Number.isFinite(earlierMs) && Number.isFinite(laterMs),
    "Invalid ISO timestamp"
  );
  if (laterMs <= earlierMs) {
    return 0;
  }
  return (laterMs - earlierMs) / MS_PER_DAY;
}

export function identityScore(stats: IdentityStats): number {
  if (!stats.agentIdVerified) {
    return 0;
  }
  let v = 40;
  if (stats.agentIdAgeDays >= 30) v += 20;
  if (stats.agentIdAgeDays >= 90) v += 10;
  if (stats.walletAgeDays >= 30) v += 15;
  if (stats.walletAgeDays >= 180) v += 10;
  if (stats.linkedAddresses >= 1) v += 5;
  return Math.round(clamp(v, SUBSCORE_MIN, SUBSCORE_MAX));
}

export function authorityScore(stats: AuthorityStats): number {
  let v = 70;
  if (stats.approvalDataAvailable) {
    v -= Math.min(40, stats.unlimitedApprovals * 20);
    v -= Math.min(30, stats.unknownSpenderApprovals * 10);
  } else {
    v -= 10;
  }
  if (stats.mandatePublished && stats.mandateSignatureValid) v += 10;
  if (stats.scopedExecutorDelegation) v += 10;
  if (stats.revokedExecutorCleanly) v += 10;
  return Math.round(clamp(v, SUBSCORE_MIN, SUBSCORE_MAX));
}

export function conductScore(stats: ConductStats): number {
  let v = 75;
  if (stats.completedInteractions >= 10) v += 10;
  if (stats.completedInteractions >= 50) v += 5;
  if (stats.cleanDays >= 180) v += 10;
  v -= Math.min(40, stats.activeDisputes * 40);
  v -= Math.min(60, stats.confirmedSlashes90d * 60);
  v -= Math.min(30, stats.refunds90d * 10);
  v -= Math.min(20, stats.failures90d * 5);
  return Math.round(clamp(v, SUBSCORE_MIN, SUBSCORE_MAX));
}

export function paymentScore(stats: PaymentStats, evaluatedAtIso: string): number {
  const volume = Math.min(40, Math.log10(1 + Math.max(0, stats.volumeUsd)) * 10);
  const count = Math.min(30, Math.sqrt(Math.max(0, stats.paymentCount)) * 5);
  const diversity = Math.min(20, Math.max(0, stats.uniqueCounterparties) * 2);
  const recency =
    stats.lastPaymentAt !== null &&
    daysBetweenIso(stats.lastPaymentAt, evaluatedAtIso) <= 30
      ? 10
      : 0;
  const failurePenalty = Math.min(40, Math.max(0, stats.failureRate) * 100);
  return Math.round(
    clamp(volume + count + diversity + recency - failurePenalty, SUBSCORE_MIN, SUBSCORE_MAX)
  );
}

export function performanceScore(stats: PerformanceStats): number {
  if (!stats.verified) {
    return 50;
  }
  const returnComponent = 50 + 25 * Math.tanh(stats.annualizedReturnPct / 50);
  const drawdownPenalty = Math.min(40, Math.max(0, stats.maxDrawdownPct) * 0.8);
  const consistencyBonus = Math.min(10, Math.max(0, stats.profitableMonths) * 2);
  return Math.round(
    clamp(returnComponent - drawdownPenalty + consistencyBonus, SUBSCORE_MIN, SUBSCORE_MAX)
  );
}

export function gradeForScore(score: number): Grade {
  assertPrecondition(
    Number.isInteger(score) && score >= SCORE_MIN && score <= SCORE_MAX,
    "Score out of bounds",
    { score }
  );
  if (score >= 800) return "AAA";
  if (score >= 750) return "AA";
  if (score >= 700) return "A";
  if (score >= 650) return "BBB";
  if (score >= 600) return "BB";
  if (score >= 550) return "B";
  return "CCC";
}

export function baseExposureForScore(score: number): number {
  if (score >= 800) return 1000;
  if (score >= 750) return 500;
  if (score >= 700) return 250;
  if (score >= 650) return 100;
  if (score >= 600) return 50;
  if (score >= 550) return 25;
  return 0;
}

export interface SybilAnalysisResult {
  effectivePaymentStats: PaymentStats;
  excludedSelfPayments: number;
  top2VolumeShare: number;
  top2CountShare: number;
  averagePaymentUsd: number;
  burstWindowCount: number;
  burstPaymentShare: number;
  sybilSuspected: boolean;
  triggers: string[];
}

export function analyzePaymentSybil(
  subjectAddress: `0x${string}`,
  linkedAddresses: readonly `0x${string}`[],
  fallbackStats: PaymentStats,
  samples?: readonly SybilPaymentSample[]
): SybilAnalysisResult {
  const owned = new Set<string>();
  owned.add(subjectAddress.toLowerCase());
  for (let i = 0; i < linkedAddresses.length; i += 1) {
    const addr = linkedAddresses[i];
    if (addr !== undefined) {
      owned.add(addr.toLowerCase());
    }
  }

  let effectiveStats: PaymentStats = fallbackStats;
  let excludedSelfPayments = 0;
  let top2VolumeShare = fallbackStats.top2CounterpartyVolumeShare ?? 0;
  let top2CountShare = fallbackStats.top2CounterpartyCountShare ?? 0;
  let burstWindowCount = 0;
  let burstPaymentShare = fallbackStats.burstPaymentShare ?? 0;

  if (samples !== undefined) {
    assertPrecondition(
      samples.length <= MAX_PAYMENTS_PER_SCORE,
      "Payment sample count exceeds bound",
      { count: samples.length, max: MAX_PAYMENTS_PER_SCORE }
    );

    const filtered: SybilPaymentSample[] = [];
    for (let i = 0; i < samples.length; i += 1) {
      const sample = samples[i];
      if (sample === undefined) {
        continue;
      }
      const from = sample.fromAddress.toLowerCase();
      const to = sample.toAddress.toLowerCase();
      const isSelfOrLinked = from === to || (owned.has(from) && owned.has(to));
      if (isSelfOrLinked) {
        excludedSelfPayments += 1;
        continue;
      }
      filtered.push(sample);
    }

    let volumeUsd = 0;
    let failedCount = 0;
    let lastTimestampSec = -1;
    const counterpartyVolume = new Map<string, number>();
    const counterpartyCount = new Map<string, number>();
    const timestamps: number[] = [];

    for (let i = 0; i < filtered.length; i += 1) {
      const sample = filtered[i];
      if (sample === undefined) {
        continue;
      }
      const from = sample.fromAddress.toLowerCase();
      const to = sample.toAddress.toLowerCase();
      const counterparty = owned.has(from) ? to : from;

      volumeUsd += sample.amountUsd;
      if (sample.failed) {
        failedCount += 1;
      }
      if (sample.timestampSec > lastTimestampSec) {
        lastTimestampSec = sample.timestampSec;
      }
      counterpartyVolume.set(
        counterparty,
        (counterpartyVolume.get(counterparty) ?? 0) + sample.amountUsd
      );
      counterpartyCount.set(
        counterparty,
        (counterpartyCount.get(counterparty) ?? 0) + 1
      );
      timestamps.push(sample.timestampSec);
    }

    const totalCount = filtered.length;
    const sortedVolumes = Array.from(counterpartyVolume.values()).sort((a, b) => b - a);
    const sortedCounts = Array.from(counterpartyCount.values()).sort((a, b) => b - a);
    const top2Vol = (sortedVolumes[0] ?? 0) + (sortedVolumes[1] ?? 0);
    const top2Cnt = (sortedCounts[0] ?? 0) + (sortedCounts[1] ?? 0);

    top2VolumeShare = volumeUsd > 0 ? top2Vol / volumeUsd : 0;
    top2CountShare = totalCount > 0 ? top2Cnt / totalCount : 0;

    timestamps.sort((a, b) => a - b);
    let burstPayments = 0;
    let idx = 0;
    while (idx < timestamps.length) {
      const startTs = timestamps[idx];
      if (startTs === undefined) {
        break;
      }
      let endIdx = idx;
      while (endIdx < timestamps.length) {
        const curTs = timestamps[endIdx];
        if (curTs === undefined || curTs - startTs > SYBIL_BURST_WINDOW_SECONDS) {
          break;
        }
        endIdx += 1;
      }
      const windowSize = endIdx - idx;
      if (windowSize >= SYBIL_BURST_MIN_WINDOW_PAYMENTS) {
        burstWindowCount += 1;
        burstPayments += windowSize;
        idx = endIdx;
      } else {
        idx += 1;
      }
    }

    burstPaymentShare =
      burstWindowCount >= SYBIL_BURST_MIN_WINDOWS && totalCount > 0
        ? burstPayments / totalCount
        : 0;

    effectiveStats = {
      volumeUsd,
      paymentCount: totalCount,
      uniqueCounterparties: counterpartyCount.size,
      lastPaymentAt:
        lastTimestampSec >= 0 ? new Date(lastTimestampSec * 1000).toISOString() : null,
      failureRate: totalCount > 0 ? failedCount / totalCount : 0,
      top2CounterpartyVolumeShare: top2VolumeShare,
      top2CounterpartyCountShare: top2CountShare,
      burstPaymentShare,
      sybilSuspected: fallbackStats.sybilSuspected,
    };
  }

  const averagePaymentUsd =
    effectiveStats.paymentCount > 0
      ? effectiveStats.volumeUsd / effectiveStats.paymentCount
      : 0;

  const triggers: string[] = [];
  if (fallbackStats.sybilSuspected === true) {
    triggers.push("explicit_sybil_flag");
  }
  if (effectiveStats.paymentCount >= SYBIL_MIN_CONCENTRATION_PAYMENTS) {
    if (top2VolumeShare > SYBIL_TOP2_SHARE_THRESHOLD) {
      triggers.push("top2_counterparty_volume_concentration");
    }
    if (top2CountShare > SYBIL_TOP2_SHARE_THRESHOLD) {
      triggers.push("top2_counterparty_count_concentration");
    }
  }
  if (
    effectiveStats.paymentCount > SYBIL_DUST_MIN_COUNT &&
    averagePaymentUsd < SYBIL_DUST_MAX_AVG_USD
  ) {
    triggers.push("micro_payment_spam");
  }
  if (burstPaymentShare > SYBIL_BURST_SHARE_THRESHOLD) {
    triggers.push("repeated_10m_bursts");
  }

  return {
    effectivePaymentStats: effectiveStats,
    excludedSelfPayments,
    top2VolumeShare,
    top2CountShare,
    averagePaymentUsd,
    burstWindowCount,
    burstPaymentShare,
    sybilSuspected: triggers.length > 0,
    triggers,
  };
}

export function computeCoverage(
  identity: IdentityStats,
  authority: AuthorityStats,
  conduct: ConductStats,
  payment: PaymentStats
): Coverage {
  return {
    identity: identity.agentIdVerified ? 100 : 0,
    authority: authority.approvalDataAvailable ? 100 : 50,
    conduct:
      conduct.completedInteractions >= 10
        ? 100
        : conduct.completedInteractions > 0
          ? 50
          : 0,
    payment:
      payment.paymentCount >= 20 ? 100 : payment.paymentCount > 0 ? 50 : 0,
  };
}

export function computeConfidence(coverage: Coverage, dataAgeDays: number): number {
  let confidence = Math.round(
    SCORE_WEIGHTS.identity * coverage.identity +
      SCORE_WEIGHTS.authority * coverage.authority +
      SCORE_WEIGHTS.conduct * coverage.conduct +
      SCORE_WEIGHTS.payment * coverage.payment
  );
  if (dataAgeDays > STALE_DATA_DAYS) {
    confidence = Math.max(CONFIDENCE_MIN, confidence - STALE_DATA_CONFIDENCE_PENALTY);
  }
  return clamp(confidence, CONFIDENCE_MIN, CONFIDENCE_MAX);
}

export function computeCompositeScore(
  subscores: Subscores,
  performanceVerified: boolean
): number {
  const weightSum =
    SCORE_WEIGHTS.identity +
    SCORE_WEIGHTS.authority +
    SCORE_WEIGHTS.conduct +
    SCORE_WEIGHTS.payment;
  assertInvariant(
    Math.abs(weightSum - 1) < 1e-9,
    "Scoring weights must sum to 1",
    { weightSum }
  );

  const weighted =
    SCORE_WEIGHTS.identity * subscores.identity +
    SCORE_WEIGHTS.authority * subscores.authority +
    SCORE_WEIGHTS.conduct * subscores.conduct +
    SCORE_WEIGHTS.payment * subscores.payment;

  const perfBonus = performanceVerified
    ? clamp((subscores.performance - 50) * 0.4, -20, 20)
    : 0;

  return clamp(Math.round(300 + 5.5 * weighted + perfBonus), SCORE_MIN, SCORE_MAX);
}

export function computeExposureLimit(params: {
  score: number;
  confidence: number;
  performanceVerified: boolean;
  performanceSubscore: number;
  hardStop: boolean;
}): ExposureLimit {
  const base = baseExposureForScore(params.score);
  const confidenceFactor = 0.25 + 0.75 * (params.confidence / 100);
  const performanceFactor = params.performanceVerified
    ? 0.75 + 0.25 * (params.performanceSubscore / 100)
    : 1.0;

  let perJobUsd =
    Math.floor((base * confidenceFactor * performanceFactor) / EXPOSURE_STEP_USD) *
    EXPOSURE_STEP_USD;
  if (params.confidence < MIN_EXPOSURE_CONFIDENCE) {
    perJobUsd = 0;
  }
  if (params.hardStop) {
    perJobUsd = 0;
  }
  const monthlyUsd = perJobUsd * MONTHLY_EXPOSURE_MULTIPLIER;

  assertPostcondition(
    perJobUsd >= 0 && perJobUsd % EXPOSURE_STEP_USD === 0,
    "perJobUsd must be non-negative multiple of 5",
    { perJobUsd }
  );
  assertPostcondition(
    monthlyUsd === perJobUsd * MONTHLY_EXPOSURE_MULTIPLIER,
    "monthlyUsd must equal perJobUsd * 4",
    { perJobUsd, monthlyUsd }
  );

  return {
    perJobUsd,
    monthlyUsd,
    currency: "USD",
  };
}

export interface ScoringEvaluationResult {
  methodologyVersion: typeof METHODOLOGY_VERSION;
  score: number;
  grade: Grade;
  confidence: number;
  coverage: Coverage;
  subscores: Subscores;
  exposureLimit: ExposureLimit;
  reasonCodes: ReasonCode[];
  hardStops: ReasonCode[];
  dataAgeDays: number;
  sybilAnalysis: SybilAnalysisResult;
}

export function evaluateStandingScore(
  rawInput: ScoringEvidenceInput
): ScoringEvaluationResult {
  const parsed = ScoringEvidenceInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new StandingError("INVALID_INPUT", "Invalid scoring evidence input", {
      issues: parsed.error.issues,
    });
  }
  const input = parsed.data;

  if (!input.identity.agentIdVerified) {
    throw new StandingError(
      "NO_VERIFIED_AGENT_ID",
      "Verified Binance Agent ID is required for scoring",
      { subjectAddress: input.subjectAddress },
      400
    );
  }

  const sybilAnalysis = analyzePaymentSybil(
    input.subjectAddress,
    input.linkedAddresses,
    input.payment,
    input.paymentSamples
  );
  const effectivePayment = sybilAnalysis.effectivePaymentStats;

  const idSubscore = identityScore(input.identity);
  const authSubscore = authorityScore(input.authority);
  const condSubscore = conductScore(input.conduct);
  let paySubscore = paymentScore(effectivePayment, input.evaluatedAt);
  if (sybilAnalysis.sybilSuspected) {
    paySubscore = Math.min(paySubscore, SYBIL_PAYMENT_SUBSCORE_CAP);
  }
  const perfSubscore = performanceScore(input.performance);

  const subscores: Subscores = {
    identity: idSubscore,
    authority: authSubscore,
    conduct: condSubscore,
    payment: paySubscore,
    performance: perfSubscore,
  };

  const dataAgeDays = daysBetweenIso(input.lastIndexedAt, input.evaluatedAt);
  const coverage = computeCoverage(
    input.identity,
    input.authority,
    input.conduct,
    effectivePayment
  );
  const confidence = computeConfidence(coverage, dataAgeDays);
  const score = computeCompositeScore(subscores, input.performance.verified);
  const grade = gradeForScore(score);

  const hardStops: ReasonCode[] = [];
  if (input.conduct.activeDisputes > 0) {
    hardStops.push("CONDUCT_ACTIVE_DISPUTE");
  }
  if (input.conduct.confirmedSlashes90d > 0) {
    hardStops.push("CONDUCT_SLASH_EVENT");
  }
  if (sybilAnalysis.sybilSuspected) {
    hardStops.push("SYBIL_SUSPECTED");
  }
  if (input.sanctionsHit) {
    hardStops.push("SANCTIONS_HIT");
  }
  if (confidence < MIN_EXPOSURE_CONFIDENCE) {
    hardStops.push("LIMIT_ZERO_INSUFFICIENT_CONFIDENCE");
  }
  if (dataAgeDays > EXPIRED_DATA_DAYS) {
    hardStops.push("DATA_STALE");
  }

  const exposureLimit = computeExposureLimit({
    score,
    confidence,
    performanceVerified: input.performance.verified,
    performanceSubscore: subscores.performance,
    hardStop: hardStops.length > 0,
  });

  const reasonSet = new Set<ReasonCode>();
  reasonSet.add("IDENTITY_VERIFIED");
  if (input.identity.agentIdAgeDays >= 90) {
    reasonSet.add("IDENTITY_AGED");
  } else if (input.identity.agentIdAgeDays < 30) {
    reasonSet.add("IDENTITY_NEW");
  }
  if (input.identity.multipleAgentIds) {
    reasonSet.add("IDENTITY_MULTIPLE");
  }

  if (!input.authority.approvalDataAvailable) {
    reasonSet.add("AUTHORITY_NO_APPROVAL_DATA");
  } else if (input.authority.unlimitedApprovals > 0) {
    reasonSet.add("AUTHORITY_UNLIMITED_APPROVALS");
  }
  if (input.authority.mandatePublished && input.authority.mandateSignatureValid) {
    reasonSet.add("AUTHORITY_MANDATE_VERIFIED");
  }
  if (
    input.authority.scopedExecutorDelegation ||
    (input.authority.approvalDataAvailable &&
      input.authority.unlimitedApprovals === 0 &&
      input.authority.unknownSpenderApprovals === 0)
  ) {
    reasonSet.add("AUTHORITY_SCOPED");
  }

  if (input.conduct.activeDisputes > 0) {
    reasonSet.add("CONDUCT_ACTIVE_DISPUTE");
  }
  if (input.conduct.confirmedSlashes90d > 0) {
    reasonSet.add("CONDUCT_SLASH_EVENT");
  }
  if (input.conduct.refunds90d > 0) {
    reasonSet.add("CONDUCT_REFUNDS");
  }
  if (
    input.conduct.activeDisputes === 0 &&
    input.conduct.confirmedSlashes90d === 0 &&
    input.conduct.refunds90d === 0 &&
    input.conduct.failures90d === 0
  ) {
    reasonSet.add("CONDUCT_CLEAN");
  }

  if (sybilAnalysis.sybilSuspected) {
    reasonSet.add("SYBIL_SUSPECTED");
  }
  if (effectivePayment.failureRate >= PAY_FAILURE_REASON_THRESHOLD) {
    reasonSet.add("PAY_FAILURES");
  }
  if (effectivePayment.paymentCount < PAY_NEW_COUNT_THRESHOLD) {
    reasonSet.add("PAY_NEW");
  } else if (
    !sybilAnalysis.sybilSuspected &&
    effectivePayment.failureRate < PAY_FAILURE_REASON_THRESHOLD
  ) {
    reasonSet.add("PAY_RELIABLE");
  }

  if (input.performance.verified) {
    reasonSet.add("PERF_VERIFIED");
  } else {
    reasonSet.add("PERF_INSUFFICIENT");
  }

  if (dataAgeDays > STALE_DATA_DAYS) {
    reasonSet.add("DATA_STALE");
  }
  if (input.sanctionsHit) {
    reasonSet.add("SANCTIONS_HIT");
  }
  if (confidence < MIN_EXPOSURE_CONFIDENCE) {
    reasonSet.add("LIMIT_ZERO_INSUFFICIENT_CONFIDENCE");
  }

  const reasonCodes = Array.from(reasonSet);

  assertPostcondition(
    score >= SCORE_MIN && score <= SCORE_MAX,
    "Composite score out of bounds",
    { score }
  );
  assertPostcondition(
    confidence >= CONFIDENCE_MIN && confidence <= CONFIDENCE_MAX,
    "Confidence out of bounds",
    { confidence }
  );
  assertPostcondition(
    subscores.identity >= SUBSCORE_MIN &&
      subscores.identity <= SUBSCORE_MAX &&
      subscores.authority >= SUBSCORE_MIN &&
      subscores.authority <= SUBSCORE_MAX &&
      subscores.conduct >= SUBSCORE_MIN &&
      subscores.conduct <= SUBSCORE_MAX &&
      subscores.payment >= SUBSCORE_MIN &&
      subscores.payment <= SUBSCORE_MAX &&
      subscores.performance >= SUBSCORE_MIN &&
      subscores.performance <= SUBSCORE_MAX,
    "Subscore out of bounds",
    { subscores }
  );
  assertPostcondition(
    computeCompositeScore(subscores, input.performance.verified) === score,
    "Composite score does not recompute cleanly"
  );
  assertPostcondition(
    grade === gradeForScore(score),
    "Grade does not match score"
  );
  if (hardStops.length > 0 || confidence < MIN_EXPOSURE_CONFIDENCE) {
    assertPostcondition(
      exposureLimit.perJobUsd === 0 && exposureLimit.monthlyUsd === 0,
      "Hard stop or low confidence must enforce zero exposure limit",
      { hardStops, confidence, exposureLimit }
    );
  }
  if (sybilAnalysis.sybilSuspected) {
    assertPostcondition(
      subscores.payment <= SYBIL_PAYMENT_SUBSCORE_CAP &&
        exposureLimit.perJobUsd === 0,
      "Sybil detection must cap payment subscore at 40 and zero exposure limit"
    );
  }

  return {
    methodologyVersion: METHODOLOGY_VERSION,
    score,
    grade,
    confidence,
    coverage,
    subscores,
    exposureLimit,
    reasonCodes,
    hardStops,
    dataAgeDays,
    sybilAnalysis,
  };
}

export function getMethodologySpec(): MethodologySpec {
  const gradeThresholds = GRADES.map((grade) => {
    const minScore =
      grade === "AAA"
        ? 800
        : grade === "AA"
          ? 750
          : grade === "A"
            ? 700
            : grade === "BBB"
              ? 650
              : grade === "BB"
                ? 600
                : grade === "B"
                  ? 550
                  : 300;
    return {
      grade,
      minScore,
      baseExposureUsd: baseExposureForScore(minScore),
    };
  });

  return {
    version: METHODOLOGY_VERSION,
    scoreRange: { min: SCORE_MIN, max: SCORE_MAX },
    weights: { ...SCORE_WEIGHTS },
    performanceBonusRange: { min: -20, max: 20 },
    gradeThresholds,
    hardStops: [
      "No verified Binance Agent ID -> no report (400)",
      "Active dispute -> limit 0 (CONDUCT_ACTIVE_DISPUTE)",
      "Confirmed slash in last 90 days -> limit 0 (CONDUCT_SLASH_EVENT)",
      "Sybil suspected -> payment cap 40 and limit 0 (SYBIL_SUSPECTED)",
      "Sanctions/watchlist hit -> limit 0 (SANCTIONS_HIT)",
      "Confidence < 40 -> limit 0 (LIMIT_ZERO_INSUFFICIENT_CONFIDENCE)",
      "Data older than 30 days -> limit 0 (DATA_STALE)",
    ],
    freshnessPolicy: {
      staleAfterDays: STALE_DATA_DAYS,
      staleConfidencePenalty: STALE_DATA_CONFIDENCE_PENALTY,
      expiredAfterDays: EXPIRED_DATA_DAYS,
      reportTtlSeconds: REPORT_TTL_SECONDS,
    },
    antiGamingRules: [
      "Exclude self-payments and linked addresses.",
      "Top 2 counterparties > 60% of payment volume or count -> SYBIL_SUSPECTED.",
      "Payment count > 100 and average < $0.01 -> SYBIL_SUSPECTED.",
      "Over 50% of payments in repeated 10-minute bursts -> SYBIL_SUSPECTED.",
      "Cap payment subscore at 40 and force zero exposure limit when SYBIL_SUSPECTED.",
    ],
    reasonCodes: REASON_CODES.map((code) => ({
      code,
      description: REASON_CODE_DESCRIPTIONS[code],
    })),
    disclaimer: DEFAULT_DISCLAIMER,
  };
}
