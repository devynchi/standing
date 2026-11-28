import { z } from "zod";
import {
  EthereumAddressSchema,
  MAX_LIST_LIMIT,
  SqliteStorageAdapter,
  type EthereumAddress,
} from "@standing/core";
import {
  DEFAULT_BSC_RPC_URL,
  createBscPublicClient,
} from "./agent-id-client.js";
import { BscScanClient } from "./bscscan-client.js";
import {
  RegistryIndexer,
  type RegistrySyncSummary,
} from "./registry-indexer.js";
import {
  DEFAULT_RECOMPUTE_INTERVAL_MS,
  MAX_RECOMPUTE_INTERVAL_MS,
  MIN_RECOMPUTE_INTERVAL_MS,
  RecomputeScheduler,
  recomputeAllAgents,
  type RecomputeAllSummary,
} from "./stats-recompute.js";

const IndexerEnvSchema = z.object({
  BSC_RPC_URL: z.string().min(1).default(DEFAULT_BSC_RPC_URL),
  BSCSCAN_API_KEY: z.string().optional(),
  STANDING_REGISTRY_ADDRESS: z
    .string()
    .optional()
    .transform((v) =>
      v !== undefined && v.trim().length > 0 ? v.trim() : undefined
    )
    .pipe(EthereumAddressSchema.optional()),
  STANDING_DB_PATH: z.string().min(1).default("./standing.db"),
  INDEXER_ONCE: z.string().optional(),
  INDEXER_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(MIN_RECOMPUTE_INTERVAL_MS)
    .max(MAX_RECOMPUTE_INTERVAL_MS)
    .default(DEFAULT_RECOMPUTE_INTERVAL_MS),
  REGISTRY_START_BLOCK: z.coerce.number().int().nonnegative().default(0),
});

export interface IndexerPassResult {
  startedAt: string;
  finishedAt: string;
  registrySync: RegistrySyncSummary | null;
  bscScanIndexedAddresses: number;
  bscScanErrors: number;
  recompute: RecomputeAllSummary;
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
  bscScanApiKey?: string;
  registryAddress?: EthereumAddress;
  registryStartBlock: number;
}): Promise<IndexerPassResult> {
  const startedAt = new Date().toISOString();
  const publicClient = createBscPublicClient(params.rpcUrl);

  let registrySync: RegistrySyncSummary | null = null;
  if (params.registryAddress !== undefined) {
    const registryIndexer = new RegistryIndexer({
      registryAddress: params.registryAddress,
      storage: params.storage,
      publicClient,
      startBlock: params.registryStartBlock,
    });
    registrySync = await registryIndexer.syncOnce();
  }

  let bscScanIndexedAddresses = 0;
  let bscScanErrors = 0;
  if (
    params.bscScanApiKey !== undefined &&
    params.bscScanApiKey.trim().length > 0
  ) {
    const bscScanClient = new BscScanClient({
      apiKey: params.bscScanApiKey.trim(),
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

  const recompute = recomputeAllAgents(params.storage);
  const finishedAt = new Date().toISOString();

  return {
    startedAt,
    finishedAt,
    registrySync,
    bscScanIndexedAddresses,
    bscScanErrors,
    recompute,
  };
}

async function main(): Promise<void> {
  const env = IndexerEnvSchema.parse(process.env);
  const once = env.INDEXER_ONCE === "1" || env.INDEXER_ONCE === "true";
  const storage = new SqliteStorageAdapter(env.STANDING_DB_PATH);

  const executePass = async (): Promise<RecomputeAllSummary> => {
    const summary = await runIndexerPass({
      storage,
      rpcUrl: env.BSC_RPC_URL,
      bscScanApiKey: env.BSCSCAN_API_KEY,
      registryAddress: env.STANDING_REGISTRY_ADDRESS,
      registryStartBlock: env.REGISTRY_START_BLOCK,
    });
    logEvent("info", "indexer_pass_complete", {
      registrySync: summary.registrySync,
      bscScanIndexedAddresses: summary.bscScanIndexedAddresses,
      bscScanErrors: summary.bscScanErrors,
      scannedAgents: summary.recompute.scannedAgents,
      evaluatedCount: summary.recompute.evaluatedCount,
      skippedUnverifiedCount: summary.recompute.skippedUnverifiedCount,
      errorCount: summary.recompute.errorCount,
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
    dbPath: env.STANDING_DB_PATH,
    intervalMs: env.INDEXER_INTERVAL_MS,
    registryConfigured: env.STANDING_REGISTRY_ADDRESS !== undefined,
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
