import { isAbsolute, resolve } from "node:path";
import { z } from "zod";
import {
  Bytes32Schema,
  EthereumAddressSchema,
  KeyRing,
  MAX_BATCH_BLOCKS,
  MAX_LIST_LIMIT,
  SqliteStorageAdapter,
  importEd25519SigningKey,
  type Bytes32,
  type EthereumAddress,
} from "@standing/core";
import {
  AgentIdClient,
  DEFAULT_BSC_RPC_URL,
  createBscPublicClient,
} from "./agent-id-client.js";
import { BscScanClient } from "./bscscan-client.js";
import {
  AttestorClient,
  DEFAULT_MAX_BATCHES_PER_RUN,
  MAX_BATCHES_PER_RUN,
  RegistryIndexer,
  readOnchainProfile,
  type RegistrySyncSummary,
} from "./registry-indexer.js";
import {
  DEFAULT_RECOMPUTE_INTERVAL_MS,
  MAX_RECOMPUTE_INTERVAL_MS,
  MIN_RECOMPUTE_INTERVAL_MS,
  RecomputeScheduler,
  recomputeAllAgents,
  type AgentOwnershipStatus,
  type RecomputeAllSummary,
} from "./stats-recompute.js";

const MAX_AUTO_ANCHORS_PER_PASS = 20;

const IndexerEnvSchema = z.object({
  BSC_RPC_URL: z.string().min(1).default(DEFAULT_BSC_RPC_URL),
  BSC_LOGS_RPC_URL: z
    .string()
    .optional()
    .transform((v) =>
      v !== undefined && v.trim().length > 0 ? v.trim() : undefined
    ),
  BSCSCAN_API_KEY: z.string().optional(),
  BSCSCAN_API_URL: z
    .string()
    .optional()
    .transform((v) =>
      v !== undefined && v.trim().length > 0 ? v.trim() : undefined
    ),
  STANDING_REGISTRY_ADDRESS: z
    .string()
    .optional()
    .transform((v) =>
      v !== undefined && v.trim().length > 0 ? v.trim() : undefined
    )
    .pipe(EthereumAddressSchema.optional()),
  ATTESTOR_PRIVATE_KEY: z
    .string()
    .optional()
    .transform((v) =>
      v !== undefined && v.trim().length > 0 ? v.trim() : undefined
    )
    .pipe(Bytes32Schema.optional()),
  STANDING_SIGNING_PRIVATE_KEY: z
    .string()
    .optional()
    .transform((v) =>
      v !== undefined && v.trim().length > 0 ? v.trim() : undefined
    ),
  STANDING_SIGNING_KID: z.string().min(1).max(128).default("standing-2026-11"),
  SANCTIONS_ADDRESSES: z.string().optional(),
  STANDING_DB_PATH: z.string().min(1).default("./standing.db"),
  INDEXER_ONCE: z.string().optional(),
  INDEXER_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(MIN_RECOMPUTE_INTERVAL_MS)
    .max(MAX_RECOMPUTE_INTERVAL_MS)
    .default(DEFAULT_RECOMPUTE_INTERVAL_MS),
  INDEXER_BLOCK_BATCH_SIZE: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_BATCH_BLOCKS)
    .default(MAX_BATCH_BLOCKS),
  INDEXER_MAX_BATCHES_PER_RUN: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_BATCHES_PER_RUN)
    .default(DEFAULT_MAX_BATCHES_PER_RUN),
  REGISTRY_START_BLOCK: z.coerce.number().int().nonnegative().default(0),
});

export interface IndexerPassResult {
  startedAt: string;
  finishedAt: string;
  registrySync: RegistrySyncSummary | null;
  bscScanIndexedAddresses: number;
  bscScanErrors: number;
  recompute: RecomputeAllSummary;
  autoAnchoredCount: number;
  autoAnchorErrors: number;
}

function logEvent(level: "info" | "error", event: string, data: Record<string, unknown>): void {
  const payload = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    service: "standing-indexer",
    event,
    ...data,
  });
  if (level === "error") {
    process.stderr.write(payload + "\n");
  } else {
    process.stdout.write(payload + "\n");
  }
}

export async function runIndexerPass(params: {
  storage: SqliteStorageAdapter;
  rpcUrl: string;
  logsRpcUrl?: string;
  maxBatchBlocks?: number;
  maxBatchesPerRun?: number;
  bscScanApiKey?: string;
  bscScanApiUrl?: string;
  registryAddress?: EthereumAddress;
  attestorPrivateKey?: Bytes32;
  keyRing?: KeyRing;
  registryStartBlock: number;
}): Promise<IndexerPassResult> {
  const startedAt = new Date().toISOString();
  const publicClient = createBscPublicClient(params.rpcUrl);
  const effectiveLogsRpcUrl = params.logsRpcUrl ?? params.rpcUrl;
  const logsPublicClient =
    effectiveLogsRpcUrl === params.rpcUrl
      ? publicClient
      : createBscPublicClient(effectiveLogsRpcUrl);

  let registrySync: RegistrySyncSummary | null = null;
  if (params.registryAddress !== undefined) {
    const registryIndexer = new RegistryIndexer({
      registryAddress: params.registryAddress,
      storage: params.storage,
      publicClient: logsPublicClient,
      startBlock: params.registryStartBlock,
      maxBatchBlocks: params.maxBatchBlocks,
      maxBatchesPerRun: params.maxBatchesPerRun,
    });
    registrySync = await registryIndexer.syncOnce();
    if (registrySync.toBlock > 0) {
      const existingMain = params.storage.getIndexerCheckpoint("bsc_main");
      params.storage.upsertIndexerCheckpoint({
        name: "bsc_main",
        lastBlock: Math.max(existingMain?.lastBlock ?? 0, registrySync.toBlock),
        lastAt: new Date().toISOString(),
      });
    }
  }

  let bscScanIndexedAddresses = 0;
  let bscScanErrors = 0;
  const hasBscScanKey =
    params.bscScanApiKey !== undefined && params.bscScanApiKey.trim().length > 0;
  const hasAlchemyRpc = params.rpcUrl.toLowerCase().includes("alchemy.com");
  if (hasBscScanKey || hasAlchemyRpc) {
    const bscScanClient = new BscScanClient({
      apiKey: hasBscScanKey ? params.bscScanApiKey?.trim() : undefined,
      baseUrl: params.bscScanApiUrl,
      rpcUrl: hasAlchemyRpc ? params.rpcUrl : undefined,
    });
    const claimedEntries = params.storage.listAgents({
      status: "claimed",
      limit: MAX_LIST_LIMIT,
      offset: 0,
    });
    for (let i = 0; i < claimedEntries.length; i += 1) {
      const entry = claimedEntries[i];
      if (entry === undefined) {
        continue;
      }
      try {
        await bscScanClient.indexClaimedAddress(
          params.storage,
          entry.agent.address
        );
        bscScanIndexedAddresses += 1;
      } catch (err: unknown) {
        bscScanErrors += 1;
        logEvent("error", "bscscan_index_failed", {
          address: entry.agent.address,
          message: err instanceof Error ? err.message : "unknown_error",
        });
      }
    }
  }

  const agentIdClient = new AgentIdClient({ publicClient });
  const verifiedByAgentId = new Map<string, AgentOwnershipStatus>();
  const allAgentsForCheck = params.storage.listAgents({
    limit: MAX_LIST_LIMIT,
    offset: 0,
  });
  for (let i = 0; i < allAgentsForCheck.length; i += 1) {
    const entry = allAgentsForCheck[i];
    if (entry === undefined) {
      continue;
    }
    try {
      const [balance, owner] = await Promise.all([
        agentIdClient.readBalance(entry.agent.address),
        agentIdClient.readOwnerOf(entry.agent.agentId),
      ]);
      const verified =
        balance > 0n &&
        owner !== null &&
        owner.toLowerCase() === entry.agent.address.toLowerCase();
      verifiedByAgentId.set(entry.agent.agentId, {
        verified,
        multipleAgentIds: balance > 1n,
      });
    } catch (err: unknown) {
      verifiedByAgentId.set(entry.agent.agentId, {
        verified: false,
        multipleAgentIds: false,
      });
      logEvent("error", "agent_id_verify_failed", {
        agentId: entry.agent.agentId,
        address: entry.agent.address,
        message: err instanceof Error ? err.message : "unknown_error",
      });
    }
  }

  const recompute = recomputeAllAgents(params.storage, {
    keyRing: params.keyRing,
    verifiedByAgentId,
  });

  let autoAnchoredCount = 0;
  let autoAnchorErrors = 0;
  if (
    params.registryAddress !== undefined &&
    params.attestorPrivateKey !== undefined
  ) {
    const attestorClient = new AttestorClient({
      registryAddress: params.registryAddress,
      privateKey: params.attestorPrivateKey,
      rpcUrl: params.rpcUrl,
      publicClient,
    });
    const nowMs = Date.now();
    const agents = params.storage.listAgents({
      limit: MAX_LIST_LIMIT,
      offset: 0,
    });
    let attempted = 0;
    for (
      let i = 0;
      i < agents.length && attempted < MAX_AUTO_ANCHORS_PER_PASS;
      i += 1
    ) {
      const entry = agents[i];
      if (entry === undefined) {
        continue;
      }
      const fleetAgents = params.storage.listFleetAgentsByAgentId(
        entry.agent.agentId
      );
      for (
        let j = 0;
        j < fleetAgents.length && attempted < MAX_AUTO_ANCHORS_PER_PASS;
        j += 1
      ) {
        const fleet = fleetAgents[j];
        if (fleet === undefined || fleet.status !== "active") {
          continue;
        }
        const report =
          params.storage.getLatestReportByAgentKey(fleet.agentKey) ??
          params.storage.getLatestReportByAgentId(entry.agent.agentId);
        if (report === null || report.onchainAnchor !== undefined) {
          continue;
        }
        const expiresAtMs = Date.parse(report.expiresAt);
        if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) {
          continue;
        }
        try {
          const onchainProfile = await readOnchainProfile(
            publicClient,
            params.registryAddress,
            fleet.agentKey
          );
          if (!onchainProfile.exists) {
            continue;
          }
        } catch (err: unknown) {
          autoAnchorErrors += 1;
          logEvent("error", "auto_anchor_profile_check_failed", {
            agentId: entry.agent.agentId,
            agentKey: fleet.agentKey,
            reportId: report.reportId,
            message: err instanceof Error ? err.message : "unknown_error",
          });
          continue;
        }
        attempted += 1;
        try {
          const anchorResult = await attestorClient.anchorSignedReport(
            report,
            fleet.agentKey,
            true
          );
          params.storage.attachReportAnchor(report.reportId, {
            contract: params.registryAddress,
            txHash: anchorResult.txHash,
            blockNumber: anchorResult.blockNumber ?? 0,
            agentKey: fleet.agentKey,
          });
          autoAnchoredCount += 1;
        } catch (err: unknown) {
          autoAnchorErrors += 1;
          logEvent("error", "auto_anchor_failed", {
            agentId: entry.agent.agentId,
            agentKey: fleet.agentKey,
            reportId: report.reportId,
            message: err instanceof Error ? err.message : "unknown_error",
          });
        }
      }
    }
  }

  const finishedAt = new Date().toISOString();

  return {
    startedAt,
    finishedAt,
    registrySync,
    bscScanIndexedAddresses,
    bscScanErrors,
    recompute,
    autoAnchoredCount,
    autoAnchorErrors,
  };
}

function resolveDbPath(rawPath: string, env: NodeJS.ProcessEnv): string {
  if (rawPath === ":memory:" || isAbsolute(rawPath)) {
    return rawPath;
  }
  const initCwd = env["INIT_CWD"];
  const baseDir =
    initCwd !== undefined && initCwd.trim().length > 0
      ? initCwd.trim()
      : process.cwd();
  return resolve(baseDir, rawPath);
}

async function main(): Promise<void> {
  const env = IndexerEnvSchema.parse(process.env);
  const once = env.INDEXER_ONCE === "1" || env.INDEXER_ONCE === "true";
  const dbPath = resolveDbPath(env.STANDING_DB_PATH, process.env);
  const storage = new SqliteStorageAdapter(dbPath);

  if (env.SANCTIONS_ADDRESSES !== undefined && env.SANCTIONS_ADDRESSES.trim().length > 0) {
    const nowIso = new Date().toISOString();
    const parts = env.SANCTIONS_ADDRESSES.split(",").slice(0, MAX_LIST_LIMIT);
    for (let i = 0; i < parts.length; i += 1) {
      const candidate = parts[i]?.trim();
      if (candidate !== undefined && candidate.length > 0) {
        const parsedAddr = EthereumAddressSchema.safeParse(candidate);
        if (parsedAddr.success) {
          storage.upsertSanction({
            address: parsedAddr.data,
            reason: "configured_sanctions_list",
            addedAt: nowIso,
          });
        }
      }
    }
  }

  let keyRing: KeyRing | undefined;
  if (env.STANDING_SIGNING_PRIVATE_KEY !== undefined) {
    const pem = env.STANDING_SIGNING_PRIVATE_KEY.includes("\\n")
      ? env.STANDING_SIGNING_PRIVATE_KEY.replace(/\\n/g, "\n")
      : env.STANDING_SIGNING_PRIVATE_KEY;
    const nowMs = Date.now();
    keyRing = new KeyRing([
      importEd25519SigningKey({
        kid: env.STANDING_SIGNING_KID,
        privateKeyPem: pem,
        validFrom: new Date(nowMs - 3_600_000).toISOString(),
        validUntil: new Date(nowMs + 90 * 86_400_000).toISOString(),
        status: "active",
      }),
    ]);
  }

  const executePass = async (): Promise<RecomputeAllSummary> => {
    const summary = await runIndexerPass({
      storage,
      rpcUrl: env.BSC_RPC_URL,
      logsRpcUrl: env.BSC_LOGS_RPC_URL ?? env.BSC_RPC_URL,
      maxBatchBlocks: env.INDEXER_BLOCK_BATCH_SIZE,
      maxBatchesPerRun: env.INDEXER_MAX_BATCHES_PER_RUN,
      bscScanApiKey: env.BSCSCAN_API_KEY,
      bscScanApiUrl: env.BSCSCAN_API_URL,
      registryAddress: env.STANDING_REGISTRY_ADDRESS,
      attestorPrivateKey: env.ATTESTOR_PRIVATE_KEY,
      keyRing,
      registryStartBlock: env.REGISTRY_START_BLOCK,
    });
    logEvent("info", "indexer_pass_complete", {
      registrySync: summary.registrySync,
      bscScanIndexedAddresses: summary.bscScanIndexedAddresses,
      bscScanErrors: summary.bscScanErrors,
      scannedAgents: summary.recompute.scannedAgents,
      evaluatedCount: summary.recompute.evaluatedCount,
      reportsPersistedCount: summary.recompute.reportsPersistedCount,
      skippedUnverifiedCount: summary.recompute.skippedUnverifiedCount,
      errorCount: summary.recompute.errorCount,
      autoAnchoredCount: summary.autoAnchoredCount,
      autoAnchorErrors: summary.autoAnchorErrors,
    });
    return summary.recompute;
  };

  if (once) {
    try {
      await executePass();
    } finally {
      storage.close();
    }
    return;
  }

  const scheduler = new RecomputeScheduler({
    intervalMs: env.INDEXER_INTERVAL_MS,
    task: executePass,
    onError: (err, runCount) => {
      logEvent("error", "indexer_pass_error", {
        runCount,
        message: err instanceof Error ? err.message : "unknown_error",
      });
    },
  });

  const keepAlive = setInterval(() => {}, 60_000);
  const shutdown = (signal: string): void => {
    logEvent("info", "indexer_shutdown", { signal });
    scheduler.stop();
    clearInterval(keepAlive);
    storage.close();
    process.exit(0);
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  logEvent("info", "indexer_started", {
    dbPath,
    intervalMs: env.INDEXER_INTERVAL_MS,
    maxBatchBlocks: env.INDEXER_BLOCK_BATCH_SIZE,
    maxBatchesPerRun: env.INDEXER_MAX_BATCHES_PER_RUN,
    separateLogsRpc:
      env.BSC_LOGS_RPC_URL !== undefined &&
      env.BSC_LOGS_RPC_URL !== env.BSC_RPC_URL,
    signingKeyConfigured: keyRing !== undefined,
    registryConfigured: env.STANDING_REGISTRY_ADDRESS !== undefined,
    autoAnchorConfigured:
      env.STANDING_REGISTRY_ADDRESS !== undefined &&
      env.ATTESTOR_PRIVATE_KEY !== undefined,
    bscScanConfigured:
      env.BSCSCAN_API_KEY !== undefined && env.BSCSCAN_API_KEY.trim().length > 0,
  });

  scheduler.start(true);
}

main().catch((err: unknown) => {
  logEvent("error", "indexer_fatal", {
    message: err instanceof Error ? err.message : "unknown_error",
  });
  process.exit(1);
});
