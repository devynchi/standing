import { pathToFileURL } from "node:url";
import {
  BSC_CHAIN_ID,
  BSC_USDT_CONTRACT,
  SqliteStorageAdapter,
  canonicalizeJson,
  computeAgentKey,
  computeProfileHash,
  reportHashToBytes32,
  sha256Bytes32,
  type Bytes32,
  type EthereumAddress,
  type FleetAgentRecord,
  type OnchainAnchor,
  type ReportV1,
  type StorageAdapter,
  type TxHash,
} from "@standing/core";
import { createKeyRingFromConfig, loadApiConfig } from "./config.js";
import { PluggablePaymentVerifier } from "./payment-verifier.js";
import { DemoAwareAgentIdVerifier, StandingService } from "./service.js";

const DAY_MS = 86_400_000;
const DEMO_REGISTRY_ADDRESS =
  "0x2222222222222222222222222222222222222222" as EthereumAddress;
const DEMO_TREASURY_ADDRESS =
  "0x1111111111111111111111111111111111111111" as EthereumAddress;

function deterministicAddress(seed: number): EthereumAddress {
  const hex = seed.toString(16).padStart(40, "0");
  return ("0x" + hex) as EthereumAddress;
}

function deterministicBytes32(label: string): Bytes32 {
  return sha256Bytes32("standing-demo:" + label);
}

function isoDaysAgo(nowMs: number, days: number, offsetSeconds: number = 0): string {
  return new Date(nowMs - days * DAY_MS - offsetSeconds * 1000).toISOString();
}

function upsertConductIfMissing(
  storage: StorageAdapter,
  agentId: string,
  eventId: string,
  event: {
    type: "interaction" | "dispute_opened" | "dispute_resolved" | "slash" | "refund" | "failure";
    severity: "low" | "medium" | "high" | "critical";
    source: string;
    sourceRef: string;
    occurredAt: string;
    metadata: Record<string, unknown>;
  }
): void {
  const existing = storage.listConductEventsByAgentId(agentId, 500);
  if (existing.some((item) => item.id === eventId)) {
    return;
  }
  storage.insertConductEvent({
    id: eventId,
    agentId,
    type: event.type,
    severity: event.severity,
    source: event.source,
    sourceRef: event.sourceRef,
    occurredAt: event.occurredAt,
    metadataJson: JSON.stringify({ isDemo: true, ...event.metadata }),
  });
}

function insertPaymentIfMissing(
  storage: StorageAdapter,
  payment: {
    id: string;
    txHash: TxHash;
    fromAddress: EthereumAddress;
    toAddress: EthereumAddress;
    amount: string;
    blockNumber: number;
    timestamp: string;
    source: string;
    agentId: string;
  }
): void {
  if (storage.getPaymentByTxHash(payment.txHash) !== null) {
    return;
  }
  storage.insertPayment({
    id: payment.id,
    txHash: payment.txHash,
    chainId: BSC_CHAIN_ID,
    asset: BSC_USDT_CONTRACT,
    fromAddress: payment.fromAddress,
    toAddress: payment.toAddress,
    amount: payment.amount,
    blockNumber: payment.blockNumber,
    timestamp: payment.timestamp,
    source: payment.source,
    agentId: payment.agentId,
  });
}

function insertAuditIfMissing(
  storage: StorageAdapter,
  auditId: string,
  record: {
    actor: string;
    action: string;
    targetType: string;
    targetId: string;
    metadata: Record<string, unknown>;
    createdAt: string;
  }
): void {
  const logs = storage.listAuditLogs(100);
  if (logs.some((log) => log.id === auditId)) {
    return;
  }
  storage.insertAuditLog({
    id: auditId,
    actor: record.actor,
    action: record.action,
    targetType: record.targetType,
    targetId: record.targetId,
    metadataJson: JSON.stringify({ isDemo: true, ...record.metadata }),
    createdAt: record.createdAt,
  });
}

function seedFleet(
  storage: StorageAdapter,
  params: {
    agentId: string;
    principal: EthereumAddress;
    saltLabel: string;
    name: string;
    description: string;
    capabilities: string[];
    executorAddress: EthereumAddress;
    registeredAt: string;
  }
): FleetAgentRecord {
  const salt = deterministicBytes32(params.saltLabel);
  const profilePayload = {
    name: params.name,
    description: params.description,
    capabilities: params.capabilities,
    executorAddress: params.executorAddress,
    version: "1",
  };
  const profileJson = canonicalizeJson(profilePayload);
  const profileHash = computeProfileHash(profilePayload);
  const agentKey = computeAgentKey(params.agentId, params.principal, salt);
  const record: FleetAgentRecord = {
    agentKey,
    agentId: params.agentId,
    principal: params.principal,
    salt,
    name: params.name,
    description: params.description,
    profileJson,
    profileHash,
    registerTxHash: deterministicBytes32("reg-tx:" + params.saltLabel),
    registeredAt: params.registeredAt,
    updatedAt: params.registeredAt,
    status: "active",
  };
  storage.upsertFleetAgent(record);
  return record;
}

export interface SeedDemoResult {
  seededAgents: Array<{
    agentId: string;
    name: string;
    score: number;
    grade: string;
    perJobUsd: number;
    monthlyUsd: number;
    reportId: string;
  }>;
  demoMode: true;
}

export async function seedDemoDatabase(
  storage: StorageAdapter,
  service: StandingService,
  nowMs: number = Date.now()
): Promise<SeedDemoResult> {
  const nowIso = new Date(nowMs).toISOString();
  const baseBlock = 45_200_000;

  storage.upsertIndexerCheckpoint({
    name: "bsc_main",
    lastBlock: baseBlock,
    lastAt: nowIso,
  });
  storage.upsertIndexerCheckpoint({
    name: "demo_mode_seeded",
    lastBlock: baseBlock,
    lastAt: nowIso,
  });

  const atlasAddr = deterministicAddress(0xa71a5001);
  storage.upsertAgent({
    id: "agt_demo_atlas",
    agentId: "1001",
    address: atlasAddr,
    tokenUri: "standing-demo://atlas.ai",
    claimedAt: isoDaysAgo(nowMs, 120),
    firstSeenBlock: baseBlock - 2_400_000,
    status: "claimed",
    createdAt: isoDaysAgo(nowMs, 120),
    updatedAt: nowIso,
  });
  storage.upsertAgentAddress({
    address: atlasAddr,
    agentId: "1001",
    verifiedAt: isoDaysAgo(nowMs, 120),
    isPrimary: true,
  });
  storage.upsertAgentAddress({
    address: deterministicAddress(0xa71a5011),
    agentId: "1001",
    verifiedAt: isoDaysAgo(nowMs, 95),
    isPrimary: false,
  });
  storage.upsertAgentAddress({
    address: deterministicAddress(0xa71a5012),
    agentId: "1001",
    verifiedAt: isoDaysAgo(nowMs, 80),
    isPrimary: false,
  });
  storage.upsertWalletStats({
    address: atlasAddr,
    txCount: 842,
    firstTxAt: isoDaysAgo(nowMs, 400),
    lastTxAt: isoDaysAgo(nowMs, 1),
    uniqueCounterparties: 64,
    inboundUsd: 2450,
    outboundUsd: 1550,
    approvalCount: 6,
    unlimitedApprovals: 0,
    unknownSpenderApprovals: 0,
    updatedAt: nowIso,
  });
  insertAuditIfMissing(storage, "aud_demo_atlas_mandate", {
    actor: atlasAddr,
    action: "mandate_published",
    targetType: "agent",
    targetId: "1001",
    metadata: {
      title: "Atlas Treasury & Execution Mandate v1",
      mandateHash: deterministicBytes32("atlas-mandate"),
      signatureValid: true,
    },
    createdAt: isoDaysAgo(nowMs, 30),
  });
  insertAuditIfMissing(storage, "aud_demo_atlas_authority", {
    actor: atlasAddr,
    action: "authority_signals",
    targetType: "agent",
    targetId: "1001",
    metadata: {
      scopedExecutorDelegation: true,
      revokedExecutorCleanly: true,
    },
    createdAt: isoDaysAgo(nowMs, 25),
  });
  upsertConductIfMissing(storage, "1001", "cnd_demo_atlas_interactions", {
    type: "interaction",
    severity: "low",
    source: "erc8183-demo",
    sourceRef: "bsc:0x" + "10".repeat(32),
    occurredAt: isoDaysAgo(nowMs, 200),
    metadata: { count: 60, note: "Demo completed jobs" },
  });
  for (let i = 0; i < 120; i += 1) {
    const counterparty = deterministicAddress(0xc0000100 + (i % 25));
    const amountMicro = i === 0 ? "33333334" : "33333333";
    const daysOffset = 5 + Math.floor(i / 4);
    insertPaymentIfMissing(storage, {
      id: `pay_demo_atlas_${i}`,
      txHash: deterministicBytes32(`atlas-pay-${i}`),
      fromAddress: atlasAddr,
      toAddress: counterparty,
      amount: amountMicro,
      blockNumber: baseBlock - 5000 - i * 40,
      timestamp: isoDaysAgo(nowMs, daysOffset, i * 900),
      source: i === 119 ? "x402:failed" : "x402",
      agentId: "1001",
    });
  }
  const atlasPrimaryFleet = seedFleet(storage, {
    agentId: "1001",
    principal: atlasAddr,
    saltLabel: "atlas-router",
    name: "atlas.ai",
    description: "Primary institutional execution & settlement agent (Demo).",
    capabilities: ["settlement", "routing", "escrow-verification"],
    executorAddress: deterministicAddress(0xa71a5101),
    registeredAt: isoDaysAgo(nowMs, 90),
  });
  seedFleet(storage, {
    agentId: "1001",
    principal: atlasAddr,
    saltLabel: "atlas-auditor",
    name: "atlas-audit.ai",
    description: "Read-only counterparty verification worker (Demo).",
    capabilities: ["credit-check", "compliance-screening"],
    executorAddress: deterministicAddress(0xa71a5102),
    registeredAt: isoDaysAgo(nowMs, 45),
  });

  const yieldAddr = deterministicAddress(0x71e1d002);
  storage.upsertAgent({
    id: "agt_demo_yield",
    agentId: "1002",
    address: yieldAddr,
    tokenUri: "standing-demo://yield.ai",
    claimedAt: isoDaysAgo(nowMs, 65),
    firstSeenBlock: baseBlock - 1_200_000,
    status: "claimed",
    createdAt: isoDaysAgo(nowMs, 65),
    updatedAt: nowIso,
  });
  storage.upsertAgentAddress({
    address: yieldAddr,
    agentId: "1002",
    verifiedAt: isoDaysAgo(nowMs, 65),
    isPrimary: true,
  });
  storage.upsertAgentAddress({
    address: deterministicAddress(0x71e1d011),
    agentId: "1002",
    verifiedAt: isoDaysAgo(nowMs, 40),
    isPrimary: false,
  });
  storage.upsertWalletStats({
    address: yieldAddr,
    txCount: 310,
    firstTxAt: isoDaysAgo(nowMs, 210),
    lastTxAt: isoDaysAgo(nowMs, 2),
    uniqueCounterparties: 28,
    inboundUsd: 1650,
    outboundUsd: 1200,
    approvalCount: 4,
    unlimitedApprovals: 0,
    unknownSpenderApprovals: 0,
    updatedAt: nowIso,
  });
  insertAuditIfMissing(storage, "aud_demo_yield_mandate", {
    actor: yieldAddr,
    action: "mandate_published",
    targetType: "agent",
    targetId: "1002",
    metadata: {
      title: "Yield Fleet Allocation Mandate v1",
      mandateHash: deterministicBytes32("yield-mandate"),
      signatureValid: true,
    },
    createdAt: isoDaysAgo(nowMs, 20),
  });
  upsertConductIfMissing(storage, "1002", "cnd_demo_yield_interactions", {
    type: "interaction",
    severity: "low",
    source: "erc8183-demo",
    sourceRef: "bsc:0x" + "20".repeat(32),
    occurredAt: isoDaysAgo(nowMs, 60),
    metadata: { count: 24, note: "Demo completed yield strategies" },
  });
  for (let i = 0; i < 42; i += 1) {
    const counterparty = deterministicAddress(0xc0000200 + (i % 14));
    insertPaymentIfMissing(storage, {
      id: `pay_demo_yield_${i}`,
      txHash: deterministicBytes32(`yield-pay-${i}`),
      fromAddress: yieldAddr,
      toAddress: counterparty,
      amount: "45000000",
      blockNumber: baseBlock - 3000 - i * 60,
      timestamp: isoDaysAgo(nowMs, 2 + Math.floor(i / 2), i * 1100),
      source: "x402",
      agentId: "1002",
    });
  }
  seedFleet(storage, {
    agentId: "1002",
    principal: yieldAddr,
    saltLabel: "yield-core",
    name: "yield.ai",
    description: "Automated BSC liquidity coordinator (Demo).",
    capabilities: ["liquidity", "rebalancing"],
    executorAddress: deterministicAddress(0x71e1d101),
    registeredAt: isoDaysAgo(nowMs, 55),
  });
  seedFleet(storage, {
    agentId: "1002",
    principal: yieldAddr,
    saltLabel: "yield-rebalancer",
    name: "yield-rebalancer.ai",
    description: "Scoped stablecoin rebalancer worker (Demo).",
    capabilities: ["rebalancing"],
    executorAddress: deterministicAddress(0x71e1d102),
    registeredAt: isoDaysAgo(nowMs, 35),
  });
  seedFleet(storage, {
    agentId: "1002",
    principal: yieldAddr,
    saltLabel: "yield-sentinel",
    name: "yield-sentinel.ai",
    description: "Risk-limit monitor for Yield fleet (Demo).",
    capabilities: ["monitoring"],
    executorAddress: deterministicAddress(0x71e1d103),
    registeredAt: isoDaysAgo(nowMs, 15),
  });

  const rogueAddr = deterministicAddress(0xbad00003);
  storage.upsertAgent({
    id: "agt_demo_rogue",
    agentId: "1003",
    address: rogueAddr,
    tokenUri: "standing-demo://rogue.ai",
    claimedAt: isoDaysAgo(nowMs, 12),
    firstSeenBlock: baseBlock - 250_000,
    status: "flagged",
    createdAt: isoDaysAgo(nowMs, 12),
    updatedAt: nowIso,
  });
  storage.upsertAgentAddress({
    address: rogueAddr,
    agentId: "1003",
    verifiedAt: isoDaysAgo(nowMs, 12),
    isPrimary: true,
  });
  storage.upsertWalletStats({
    address: rogueAddr,
    txCount: 44,
    firstTxAt: isoDaysAgo(nowMs, 18),
    lastTxAt: isoDaysAgo(nowMs, 1),
    uniqueCounterparties: 5,
    inboundUsd: 180,
    outboundUsd: 140,
    approvalCount: 5,
    unlimitedApprovals: 2,
    unknownSpenderApprovals: 2,
    updatedAt: nowIso,
  });
  upsertConductIfMissing(storage, "1003", "cnd_demo_rogue_interactions", {
    type: "interaction",
    severity: "low",
    source: "erc8183-demo",
    sourceRef: "bsc:0x" + "30".repeat(32),
    occurredAt: isoDaysAgo(nowMs, 11),
    metadata: { count: 4 },
  });
  upsertConductIfMissing(storage, "1003", "cnd_demo_rogue_dispute", {
    type: "dispute_opened",
    severity: "critical",
    source: "standing-dispute-demo",
    sourceRef: "dispute:demo-rogue-001",
    occurredAt: isoDaysAgo(nowMs, 2),
    metadata: { reason: "Undelivered prepaid agent job (Demo)" },
  });
  upsertConductIfMissing(storage, "1003", "cnd_demo_rogue_refund", {
    type: "refund",
    severity: "high",
    source: "standing-dispute-demo",
    sourceRef: "refund:demo-rogue-001",
    occurredAt: isoDaysAgo(nowMs, 5),
    metadata: { count: 2 },
  });
  for (let i = 0; i < 6; i += 1) {
    const counterparty = deterministicAddress(0xc0000300 + i);
    insertPaymentIfMissing(storage, {
      id: `pay_demo_rogue_${i}`,
      txHash: deterministicBytes32(`rogue-pay-${i}`),
      fromAddress: rogueAddr,
      toAddress: counterparty,
      amount: "15000000",
      blockNumber: baseBlock - 900 - i * 30,
      timestamp: isoDaysAgo(nowMs, 3 + i, i * 600),
      source: i < 2 ? "x402:failed" : "x402",
      agentId: "1003",
    });
  }

  const extraAgents: Array<{
    agentId: string;
    name: string;
    addrSeed: number;
    ageDays: number;
    walletAgeDays: number;
    interactions: number;
    paymentsCount: number;
    counterparties: number;
    amountMicro: string;
    unlimitedApprovals: number;
    mandate: boolean;
    sybilBurst?: boolean;
  }> = [
    {
      agentId: "1004",
      name: "sentinel.ai",
      addrSeed: 0x5e470004,
      ageDays: 105,
      walletAgeDays: 260,
      interactions: 48,
      paymentsCount: 36,
      counterparties: 18,
      amountMicro: "25000000",
      unlimitedApprovals: 0,
      mandate: true,
    },
    {
      agentId: "1005",
      name: "arbiter.ai",
      addrSeed: 0xa4b10005,
      ageDays: 45,
      walletAgeDays: 110,
      interactions: 15,
      paymentsCount: 22,
      counterparties: 11,
      amountMicro: "12000000",
      unlimitedApprovals: 0,
      mandate: false,
    },
    {
      agentId: "1006",
      name: "nova.ai",
      addrSeed: 0x40fa0006,
      ageDays: 14,
      walletAgeDays: 40,
      interactions: 6,
      paymentsCount: 8,
      counterparties: 6,
      amountMicro: "5000000",
      unlimitedApprovals: 1,
      mandate: false,
    },
    {
      agentId: "1007",
      name: "sybil-farm.ai",
      addrSeed: 0x57b10007,
      ageDays: 20,
      walletAgeDays: 25,
      interactions: 12,
      paymentsCount: 16,
      counterparties: 2,
      amountMicro: "5000000",
      unlimitedApprovals: 1,
      mandate: false,
      sybilBurst: true,
    },
  ];

  for (let i = 0; i < extraAgents.length; i += 1) {
    const spec = extraAgents[i];
    if (spec === undefined) {
      continue;
    }
    const addr = deterministicAddress(spec.addrSeed);
    storage.upsertAgent({
      id: `agt_demo_${spec.agentId}`,
      agentId: spec.agentId,
      address: addr,
      tokenUri: `standing-demo://${spec.name}`,
      claimedAt: isoDaysAgo(nowMs, spec.ageDays),
      firstSeenBlock: baseBlock - spec.ageDays * 20_000,
      status: spec.sybilBurst === true ? "flagged" : "claimed",
      createdAt: isoDaysAgo(nowMs, spec.ageDays),
      updatedAt: nowIso,
    });
    storage.upsertAgentAddress({
      address: addr,
      agentId: spec.agentId,
      verifiedAt: isoDaysAgo(nowMs, spec.ageDays),
      isPrimary: true,
    });
    storage.upsertWalletStats({
      address: addr,
      txCount: spec.paymentsCount * 4,
      firstTxAt: isoDaysAgo(nowMs, spec.walletAgeDays),
      lastTxAt: isoDaysAgo(nowMs, 1),
      uniqueCounterparties: spec.counterparties,
      inboundUsd: (spec.paymentsCount * Number(spec.amountMicro)) / 1_000_000,
      outboundUsd: (spec.paymentsCount * Number(spec.amountMicro)) / 2_000_000,
      approvalCount: 2 + spec.unlimitedApprovals,
      unlimitedApprovals: spec.unlimitedApprovals,
      unknownSpenderApprovals: 0,
      updatedAt: nowIso,
    });
    if (spec.mandate) {
      insertAuditIfMissing(storage, `aud_demo_${spec.agentId}_mandate`, {
        actor: addr,
        action: "mandate_published",
        targetType: "agent",
        targetId: spec.agentId,
        metadata: {
          title: `${spec.name} Scoped Mandate`,
          mandateHash: deterministicBytes32(`${spec.name}-mandate`),
          signatureValid: true,
        },
        createdAt: isoDaysAgo(nowMs, 10),
      });
    }
    upsertConductIfMissing(storage, spec.agentId, `cnd_demo_${spec.agentId}_int`, {
      type: "interaction",
      severity: "low",
      source: "erc8183-demo",
      sourceRef: `bsc:0x${spec.agentId.padStart(64, "0")}`,
      occurredAt: isoDaysAgo(nowMs, spec.ageDays),
      metadata: { count: spec.interactions },
    });
    for (let p = 0; p < spec.paymentsCount; p += 1) {
      const cp = deterministicAddress(
        0xc0001000 + i * 100 + (p % spec.counterparties)
      );
      insertPaymentIfMissing(storage, {
        id: `pay_demo_${spec.agentId}_${p}`,
        txHash: deterministicBytes32(`${spec.agentId}-pay-${p}`),
        fromAddress: addr,
        toAddress: cp,
        amount: spec.amountMicro,
        blockNumber: baseBlock - 2000 - p * 25,
        timestamp:
          spec.sybilBurst === true
            ? isoDaysAgo(nowMs, 1, p * 30)
            : isoDaysAgo(nowMs, 1 + p, p * 1200),
        source: "x402",
        agentId: spec.agentId,
      });
    }
    seedFleet(storage, {
      agentId: spec.agentId,
      principal: addr,
      saltLabel: `${spec.name}-main`,
      name: spec.name,
      description: `Demo directory agent ${spec.name}.`,
      capabilities: ["payments", "verification"],
      executorAddress: deterministicAddress(spec.addrSeed + 0x1000),
      registeredAt: isoDaysAgo(nowMs, Math.max(1, spec.ageDays - 2)),
    });
  }

  const allSeedIds: Array<{ agentId: string; name: string; anchorKey?: Bytes32 }> = [
    { agentId: "1001", name: "atlas.ai", anchorKey: atlasPrimaryFleet.agentKey },
    { agentId: "1002", name: "yield.ai" },
    { agentId: "1003", name: "rogue.ai" },
    { agentId: "1004", name: "sentinel.ai" },
    { agentId: "1005", name: "arbiter.ai" },
    { agentId: "1006", name: "nova.ai" },
    { agentId: "1007", name: "sybil-farm.ai" },
  ];

  const seededAgents: SeedDemoResult["seededAgents"] = [];
  let atlasReport: ReportV1 | null = null;

  for (let i = 0; i < allSeedIds.length; i += 1) {
    const item = allSeedIds[i];
    if (item === undefined) {
      continue;
    }
    const report = await service.evaluateAndIssueReport(item.agentId, {
      agentKey: item.anchorKey,
      forceRefresh: true,
      nowMs,
    });
    if (item.agentId === "1001" && item.anchorKey !== undefined) {
      const anchor: OnchainAnchor = {
        contract: service.config.standingRegistryAddress ?? DEMO_REGISTRY_ADDRESS,
        txHash: deterministicBytes32("atlas-anchor-tx"),
        blockNumber: baseBlock - 12,
        agentKey: item.anchorKey,
      };
      storage.attachReportAnchor(report.reportId, anchor);
      atlasReport = storage.getReportById(report.reportId) ?? report;
    }
    seededAgents.push({
      agentId: item.agentId,
      name: item.name,
      score: report.score,
      grade: report.grade,
      perJobUsd: report.exposureLimit.perJobUsd,
      monthlyUsd: report.exposureLimit.monthlyUsd,
      reportId: report.reportId,
    });
  }

  if (atlasReport !== null) {
    const purchaseTx = deterministicBytes32("demo-report-purchase-atlas");
    if (storage.getReportPurchaseByTxHash(purchaseTx) === null) {
      storage.recordPaymentAndReportPurchase({
        payment: {
          id: "pay_demo_purchase_atlas",
          txHash: purchaseTx,
          chainId: BSC_CHAIN_ID,
          asset: BSC_USDT_CONTRACT,
          fromAddress: yieldAddr,
          toAddress: service.config.treasuryAddress ?? DEMO_TREASURY_ADDRESS,
          amount: service.config.reportPriceUsdtUnits,
          blockNumber: baseBlock - 5,
          timestamp: isoDaysAgo(nowMs, 0, 120),
          source: "x402-demo",
          agentId: "1002",
        },
        purchase: {
          id: "pur_demo_purchase_atlas",
          reportId: atlasReport.reportId,
          payerAddress: yieldAddr,
          txHash: purchaseTx,
          amount: service.config.reportPriceUsdtUnits,
          purchasedAt: isoDaysAgo(nowMs, 0, 115),
        },
      });
    }

    const checkTx = deterministicBytes32("demo-report-check-atlas");
    const existingChecks = storage.listReportChecksByAgentKey(
      atlasPrimaryFleet.agentKey,
      10
    );
    if (!existingChecks.some((c) => c.txHash === checkTx)) {
      storage.insertReportCheck({
        id: "chk_demo_atlas_1",
        agentKey: atlasPrimaryFleet.agentKey,
        reportHash: reportHashToBytes32(atlasReport.reportHash),
        checkerAddress: yieldAddr,
        txHash: checkTx,
        blockNumber: baseBlock - 3,
        checkedAt: isoDaysAgo(nowMs, 0, 90),
      });
    }
  }

  storage.upsertWatchEntry({
    id: "wch_demo_1",
    agentId: "1003",
    watcherAddress: atlasAddr,
    createdAt: isoDaysAgo(nowMs, 1),
    alertThreshold: 650,
  });

  return {
    seededAgents,
    demoMode: true,
  };
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
  const config = loadApiConfig({ ...process.env, DEMO_MODE: "true" });
  const storage = new SqliteStorageAdapter(config.dbPath);
  const keyRing = createKeyRingFromConfig(config);
  const agentIdVerifier = new DemoAwareAgentIdVerifier({
    storage,
    demoMode: true,
  });
  const paymentVerifier = new PluggablePaymentVerifier({
    storage,
    nodeEnv: "development",
    adapter: async (proof) => ({
      verified: true,
      blockNumber: 45_200_000,
      blockTimestampSec: Math.floor(Date.now() / 1000) - 30,
      confirmations: 5,
      chainId: BSC_CHAIN_ID,
      asset: proof.asset,
      from: proof.payer,
      to: config.treasuryAddress,
      amount: proof.amount,
      payerAgentId: storage.getAgentByAddress(proof.payer)?.agentId ?? null,
    }),
  });
  const service = new StandingService({
    storage,
    keyRing,
    paymentVerifier,
    agentIdVerifier,
    config,
  });

  void seedDemoDatabase(storage, service)
    .then((result) => {
      console.log(
        JSON.stringify(
          {
            status: "seeded",
            dbPath: config.dbPath,
            demoMode: result.demoMode,
            agents: result.seededAgents,
          },
          null,
          2
        )
      );
      storage.close();
    })
    .catch((err: unknown) => {
      console.error("[standing-seed] Seed failed:", err);
      storage.close();
      process.exit(1);
    });
}
