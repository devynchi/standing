import {
  BINANCE_AGENT_ID_CONTRACT,
  MAX_EVIDENCE_ITEMS,
  MAX_LIST_LIMIT,
  MAX_PAYMENTS_PER_SCORE,
} from "./constants.js";
import {
  EthereumAddressSchema,
  type AgentAddressRecord,
  type AgentRecord,
  type Bytes32,
  type ConductEventRecord,
  type EthereumAddress,
  type EvidenceItem,
  type FleetAgentRecord,
  type PaymentRecord,
  type ScoringEvidenceInput,
  type SybilPaymentSample,
  type WalletStats,
} from "./schemas.js";
import { daysBetweenIso } from "./scoring.js";
import type { StorageAdapter } from "./storage/adapter.js";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const NINETY_DAYS_MS = 90 * 86_400_000;

export interface AuthorityAuditSignals {
  mandatePublished: boolean;
  mandateSignatureValid: boolean;
  mandateHash?: Bytes32;
  mandateTitle?: string;
  mandatePublishedAt?: string;
  scopedExecutorDelegation: boolean;
  revokedExecutorCleanly: boolean;
}

export interface CanonicalEvidenceBundle {
  input: ScoringEvidenceInput;
  evidence: EvidenceItem[];
  lastIndexedBlock: number;
  lastIndexedAt: string;
  walletStats: WalletStats | null;
  linkedAddresses: AgentAddressRecord[];
  conductEvents: ConductEventRecord[];
  fleetAgents: FleetAgentRecord[];
  authoritySignals: AuthorityAuditSignals;
}

function parseJsonSafe(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return {};
  } catch {
    return {};
  }
}

function parseAmountUsd(amountBaseUnits: string): number {
  try {
    const raw = BigInt(amountBaseUnits);
    if (raw <= 0n) {
      return 0;
    }
    return Number(raw) / 1_000_000;
  } catch {
    return 0;
  }
}

export function extractAuthorityAuditSignals(
  storage: StorageAdapter,
  agentId: string,
  principalAddress: string
): AuthorityAuditSignals {
  const normalizedPrincipal = principalAddress.toLowerCase();
  const logs = storage.listAuditLogs(MAX_LIST_LIMIT);
  let mandatePublished = false;
  let mandateSignatureValid = false;
  let mandateHash: Bytes32 | undefined;
  let mandateTitle: string | undefined;
  let mandatePublishedAt: string | undefined;
  let scopedExecutorDelegation = false;
  let revokedExecutorCleanly = false;

  for (let i = 0; i < logs.length; i += 1) {
    const log = logs[i];
    if (log === undefined || log.targetId !== agentId) {
      continue;
    }
    const meta = parseJsonSafe(log.metadataJson);
    if (log.action === "mandate_published" && !mandatePublished) {
      mandatePublished = true;
      mandateSignatureValid = meta["signatureValid"] === true;
      if (typeof meta["mandateHash"] === "string") {
        mandateHash = meta["mandateHash"] as Bytes32;
      }
      if (typeof meta["title"] === "string") {
        mandateTitle = meta["title"];
      }
      mandatePublishedAt = log.createdAt;
    } else if (log.action === "authority_signals") {
      if (meta["scopedExecutorDelegation"] === true) {
        scopedExecutorDelegation = true;
      }
      if (meta["revokedExecutorCleanly"] === true) {
        revokedExecutorCleanly = true;
      }
    }
  }

  const fleetAgents = storage.listFleetAgentsByAgentId(agentId);
  for (let i = 0; i < fleetAgents.length; i += 1) {
    const fleet = fleetAgents[i];
    if (
      fleet === undefined ||
      fleet.status !== "active" ||
      fleet.registerTxHash === null
    ) {
      continue;
    }
    const profile = parseJsonSafe(fleet.profileJson);
    const rawExecutor = profile["executorAddress"];
    if (typeof rawExecutor === "string") {
      const parsedExecutor = EthereumAddressSchema.safeParse(rawExecutor);
      if (parsedExecutor.success) {
        const normalizedExecutor = parsedExecutor.data.toLowerCase();
        if (
          normalizedExecutor !== ZERO_ADDRESS &&
          normalizedExecutor !== normalizedPrincipal
        ) {
          scopedExecutorDelegation = true;
        }
      }
    }
  }

  return {
    mandatePublished,
    mandateSignatureValid,
    ...(mandateHash !== undefined ? { mandateHash } : {}),
    ...(mandateTitle !== undefined ? { mandateTitle } : {}),
    ...(mandatePublishedAt !== undefined ? { mandatePublishedAt } : {}),
    scopedExecutorDelegation,
    revokedExecutorCleanly,
  };
}

function readObservedAgentIdMintIso(
  storage: StorageAdapter,
  agentId: string
): string | undefined {
  const logs = storage.listAuditLogs(MAX_LIST_LIMIT);
  for (let i = 0; i < logs.length; i += 1) {
    const log = logs[i];
    if (
      log === undefined ||
      log.targetId !== agentId ||
      log.action !== "agent_id_mint_observed"
    ) {
      continue;
    }
    const meta = parseJsonSafe(log.metadataJson);
    const mintedAtIso = meta["mintedAtIso"];
    if (typeof mintedAtIso === "string" && Number.isFinite(Date.parse(mintedAtIso))) {
      return mintedAtIso;
    }
  }
  return undefined;
}

export function buildCanonicalScoringEvidence(params: {
  storage: StorageAdapter;
  agent: AgentRecord;
  agentIdVerified: boolean;
  multipleAgentIds: boolean;
  agentIdMintedAtIso?: string;
  nowMs?: number;
}): CanonicalEvidenceBundle {
  const { storage, agent } = params;
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const walletStats = storage.getWalletStats(agent.address);
  const linkedRecords = storage.listAgentAddresses(agent.agentId);
  const nonPrimaryLinked = linkedRecords
    .filter((r) => !r.isPrimary && r.address.toLowerCase() !== agent.address.toLowerCase())
    .map((r) => r.address);

  const observedMintIso =
    params.agentIdMintedAtIso ?? readObservedAgentIdMintIso(storage, agent.agentId);
  const ageCandidatesMs: number[] = [];
  if (observedMintIso !== undefined) {
    const mintedMs = Date.parse(observedMintIso);
    if (Number.isFinite(mintedMs)) {
      ageCandidatesMs.push(mintedMs);
    }
  } else {
    if (agent.claimedAt !== null) {
      const claimedMs = Date.parse(agent.claimedAt);
      if (Number.isFinite(claimedMs)) {
        ageCandidatesMs.push(claimedMs);
      }
    }
    const createdMs = Date.parse(agent.createdAt);
    if (Number.isFinite(createdMs)) {
      ageCandidatesMs.push(createdMs);
    }
  }
  const earliestIdentityIso =
    ageCandidatesMs.length > 0
      ? new Date(Math.min(...ageCandidatesMs)).toISOString()
      : agent.createdAt;

  const agentIdAgeDays = daysBetweenIso(earliestIdentityIso, nowIso);
  const walletAgeDays =
    walletStats?.firstTxAt !== null && walletStats?.firstTxAt !== undefined
      ? daysBetweenIso(walletStats.firstTxAt, nowIso)
      : agentIdAgeDays;

  const authoritySignals = extractAuthorityAuditSignals(
    storage,
    agent.agentId,
    agent.address
  );

  const conductEvents = storage.listConductEventsByAgentId(
    agent.agentId,
    MAX_PAYMENTS_PER_SCORE
  );
  const ninetyDaysAgoMs = nowMs - NINETY_DAYS_MS;

  let completedInteractions = 0;
  let confirmedSlashes90d = 0;
  let refunds90d = 0;
  let failures90d = 0;
  const openDisputes = new Set<string>();
  const resolvedDisputes = new Set<string>();
  let latestAdverseMs = 0;
  let latestConductObservedMs = 0;

  for (let i = 0; i < conductEvents.length; i += 1) {
    const ev = conductEvents[i];
    if (ev === undefined) {
      continue;
    }
    const evMs = Date.parse(ev.occurredAt);
    if (Number.isFinite(evMs) && evMs > latestConductObservedMs) {
      latestConductObservedMs = evMs;
    }
    const in90d = Number.isFinite(evMs) && evMs >= ninetyDaysAgoMs;
    if (ev.type === "interaction") {
      completedInteractions += 1;
    } else if (ev.type === "dispute_opened") {
      openDisputes.add(ev.sourceRef);
      if (Number.isFinite(evMs) && evMs > latestAdverseMs) {
        latestAdverseMs = evMs;
      }
    } else if (ev.type === "dispute_resolved") {
      resolvedDisputes.add(ev.sourceRef);
    } else if (ev.type === "slash") {
      if (in90d) {
        confirmedSlashes90d += 1;
      }
      if (Number.isFinite(evMs) && evMs > latestAdverseMs) {
        latestAdverseMs = evMs;
      }
    } else if (ev.type === "refund") {
      if (in90d) {
        refunds90d += 1;
      }
      if (Number.isFinite(evMs) && evMs > latestAdverseMs) {
        latestAdverseMs = evMs;
      }
    } else if (ev.type === "failure") {
      if (in90d) {
        failures90d += 1;
      }
      if (Number.isFinite(evMs) && evMs > latestAdverseMs) {
        latestAdverseMs = evMs;
      }
    }
  }

  let activeDisputes = 0;
  for (const ref of openDisputes) {
    if (!resolvedDisputes.has(ref)) {
      activeDisputes += 1;
    }
  }

  const cleanReferenceMs =
    latestAdverseMs > 0
      ? latestAdverseMs
      : Date.parse(earliestIdentityIso);
  const cleanDays =
    Number.isFinite(cleanReferenceMs) && cleanReferenceMs < nowMs
      ? Math.floor((nowMs - cleanReferenceMs) / 86_400_000)
      : 0;

  const paymentsByAgent = storage.listPaymentsByAgentId(
    agent.agentId,
    MAX_PAYMENTS_PER_SCORE
  );
  const paymentsByAddr = storage.listPaymentsByAddress(
    agent.address,
    MAX_PAYMENTS_PER_SCORE
  );
  const paymentMap = new Map<string, PaymentRecord>();
  for (let i = 0; i < paymentsByAgent.length; i += 1) {
    const p = paymentsByAgent[i];
    if (p !== undefined) {
      paymentMap.set(p.txHash, p);
    }
  }
  for (let i = 0; i < paymentsByAddr.length; i += 1) {
    const p = paymentsByAddr[i];
    if (p !== undefined && !paymentMap.has(p.txHash)) {
      paymentMap.set(p.txHash, p);
    }
  }

  const paymentSamples: SybilPaymentSample[] = [];
  let totalVolumeUsd = 0;
  let lastPaymentIso: string | null = null;
  let latestPaymentObservedMs = 0;
  const counterparties = new Set<string>();

  for (const p of paymentMap.values()) {
    if (paymentSamples.length >= MAX_PAYMENTS_PER_SCORE) {
      break;
    }
    const usd = parseAmountUsd(p.amount);
    const tsMs = Date.parse(p.timestamp);
    const tsSec = Number.isFinite(tsMs) ? Math.floor(tsMs / 1000) : 0;
    if (Number.isFinite(tsMs) && tsMs > latestPaymentObservedMs) {
      latestPaymentObservedMs = tsMs;
    }
    paymentSamples.push({
      fromAddress: p.fromAddress,
      toAddress: p.toAddress,
      amountUsd: usd,
      timestampSec: tsSec,
      failed: false,
    });
    totalVolumeUsd += usd;
    const other =
      p.fromAddress.toLowerCase() === agent.address.toLowerCase()
        ? p.toAddress.toLowerCase()
        : p.fromAddress.toLowerCase();
    counterparties.add(other);
    if (lastPaymentIso === null || p.timestamp > lastPaymentIso) {
      lastPaymentIso = p.timestamp;
    }
  }

  const perf = storage.getLatestPerformanceSnapshot(agent.agentId);
  let performanceStats: ScoringEvidenceInput["performance"];
  if (perf !== null && perf.verified) {
    const windowDays = Math.max(1, daysBetweenIso(perf.windowStart, perf.windowEnd));
    const baseCapital = Math.max(100, perf.volumeUsd * 0.1);
    const rawAnnualized = ((perf.pnlUsd / baseCapital) * (365 / windowDays)) * 100;
    const annualizedReturnPct = Math.max(-100, Math.min(500, rawAnnualized));
    const maxDrawdownPct = Math.max(0, Math.min(100, perf.maxDrawdownBps / 100));
    const profitableMonths =
      perf.pnlUsd > 0 ? Math.min(12, Math.max(1, Math.floor(windowDays / 30))) : 0;
    performanceStats = {
      verified: true,
      annualizedReturnPct,
      maxDrawdownPct,
      profitableMonths,
    };
  } else {
    performanceStats = {
      verified: false,
      annualizedReturnPct: 0,
      maxDrawdownPct: 0,
      profitableMonths: 0,
    };
  }

  let sanctionsHit = storage.getSanction(agent.address) !== null;
  if (!sanctionsHit) {
    for (let i = 0; i < nonPrimaryLinked.length; i += 1) {
      const linked = nonPrimaryLinked[i];
      if (linked !== undefined && storage.getSanction(linked) !== null) {
        sanctionsHit = true;
        break;
      }
    }
  }

  const cpMain = storage.getIndexerCheckpoint("bsc_main");
  const cpReg = storage.getIndexerCheckpoint("standing_registry");
  const cpWallet = storage.getIndexerCheckpoint("wallet_stats");
  const lastIndexedBlock = Math.max(
    cpMain?.lastBlock ?? 0,
    cpReg?.lastBlock ?? 0,
    cpWallet?.lastBlock ?? 0
  );

  const observedCandidatesMs: number[] = [];
  if (walletStats !== null) {
    const wsMs = Date.parse(walletStats.updatedAt);
    if (Number.isFinite(wsMs)) {
      observedCandidatesMs.push(wsMs);
    }
  }
  for (const cp of [cpMain, cpReg, cpWallet]) {
    if (cp !== null) {
      const cpMs = Date.parse(cp.lastAt);
      if (Number.isFinite(cpMs)) {
        observedCandidatesMs.push(cpMs);
      }
    }
  }
  if (latestPaymentObservedMs > 0) {
    observedCandidatesMs.push(latestPaymentObservedMs);
  }
  if (latestConductObservedMs > 0) {
    observedCandidatesMs.push(latestConductObservedMs);
  }

  const lastIndexedAt =
    observedCandidatesMs.length > 0
      ? new Date(Math.max(...observedCandidatesMs)).toISOString()
      : agent.createdAt;

  const fleetAgents = storage.listFleetAgentsByAgentId(agent.agentId);

  const input: ScoringEvidenceInput = {
    subjectAddress: agent.address,
    linkedAddresses: nonPrimaryLinked,
    identity: {
      agentIdVerified: params.agentIdVerified,
      agentIdAgeDays,
      walletAgeDays,
      linkedAddresses: nonPrimaryLinked.length,
      multipleAgentIds: params.multipleAgentIds,
    },
    authority: {
      approvalDataAvailable: walletStats !== null,
      unlimitedApprovals: walletStats?.unlimitedApprovals ?? 0,
      unknownSpenderApprovals: walletStats?.unknownSpenderApprovals ?? 0,
      mandatePublished: authoritySignals.mandatePublished,
      mandateSignatureValid: authoritySignals.mandateSignatureValid,
      scopedExecutorDelegation: authoritySignals.scopedExecutorDelegation,
      revokedExecutorCleanly: authoritySignals.revokedExecutorCleanly,
    },
    conduct: {
      completedInteractions,
      activeDisputes,
      confirmedSlashes90d,
      refunds90d,
      failures90d,
      cleanDays,
    },
    payment: {
      volumeUsd: totalVolumeUsd,
      paymentCount: paymentSamples.length,
      uniqueCounterparties: counterparties.size,
      lastPaymentAt: lastPaymentIso,
      failureRate: 0,
    },
    paymentSamples,
    performance: performanceStats,
    sanctionsHit,
    lastIndexedAt,
    evaluatedAt: nowIso,
  };

  const evidence: EvidenceItem[] = [
    {
      type: "agent_id",
      ref: `bsc:${BINANCE_AGENT_ID_CONTRACT}:${agent.agentId}`,
      observedAt: lastIndexedAt,
    },
  ];
  if (walletStats !== null) {
    evidence.push({
      type: "wallet",
      ref: `bsc:${agent.address}`,
      observedAt: walletStats.updatedAt,
    });
  }
  if (authoritySignals.mandatePublished && authoritySignals.mandateHash !== undefined) {
    evidence.push({
      type: "mandate",
      ref: authoritySignals.mandateHash,
      observedAt: authoritySignals.mandatePublishedAt ?? lastIndexedAt,
    });
  }
  for (const p of paymentMap.values()) {
    if (evidence.length >= MAX_EVIDENCE_ITEMS) {
      break;
    }
    evidence.push({
      type: "payment",
      ref: `bsc:${p.txHash}`,
      observedAt: p.timestamp,
    });
  }
  for (let i = 0; i < conductEvents.length && evidence.length < MAX_EVIDENCE_ITEMS; i += 1) {
    const ev = conductEvents[i];
    if (ev !== undefined && ev.type !== "interaction") {
      evidence.push({
        type: "conduct",
        ref: ev.sourceRef,
        observedAt: ev.occurredAt,
      });
    }
  }
  if (perf !== null && perf.verified && evidence.length < MAX_EVIDENCE_ITEMS) {
    evidence.push({
      type: "performance",
      ref: `${perf.source}:${perf.id}`,
      observedAt: perf.updatedAt,
    });
  }

  return {
    input,
    evidence,
    lastIndexedBlock,
    lastIndexedAt,
    walletStats,
    linkedAddresses: linkedRecords,
    conductEvents,
    fleetAgents,
    authoritySignals,
  };
}

export function extractAgentNameFromTokenUri(
  tokenUri: string | null
): string | undefined {
  if (tokenUri === null) {
    return undefined;
  }
  const trimmed = tokenUri.trim();
  if (trimmed.length === 0 || trimmed.length > 512) {
    return undefined;
  }
  if (trimmed.startsWith("standing-demo://")) {
    const rest = trimmed.slice("standing-demo://".length).split("?")[0];
    if (rest !== undefined && rest.length > 0) {
      return rest;
    }
    return undefined;
  }
  try {
    const parsed = new URL(trimmed);
    const match = /\/metadata\/([a-z0-9][a-z0-9.-]{0,62})\.json$/i.exec(
      parsed.pathname
    );
    const rawLabel = match?.[1]?.toLowerCase();
    if (rawLabel === undefined || rawLabel.length === 0) {
      return undefined;
    }
    return rawLabel.endsWith(".ai") ? rawLabel : `${rawLabel}.ai`;
  } catch {
    return undefined;
  }
}
