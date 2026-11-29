import { pathToFileURL } from "node:url";
import { SqliteStorageAdapter, StandingError } from "@standing/core";
import { createDefaultRateLimiters } from "./auth.js";
import { createKeyRingFromConfig, loadApiConfig, type ApiConfig } from "./config.js";
import { createStandingHttpServer } from "./http.js";
import { BscOnchainPaymentVerifier } from "./payment-verifier.js";
import {
  BscAgentIdVerifier,
  DemoAwareAgentIdVerifier,
  StandingService,
} from "./service.js";

export interface RunningStandingServer {
  config: ApiConfig;
  service: StandingService;
  close(): Promise<void>;
}

export function createStandingApp(
  env: Record<string, string | undefined> = process.env
): {
  config: ApiConfig;
  storage: SqliteStorageAdapter;
  service: StandingService;
} {
  const config = loadApiConfig(env);
  const storage = new SqliteStorageAdapter(config.dbPath);
  const keyRing = createKeyRingFromConfig(config);
  const liveAgentIdVerifier = new BscAgentIdVerifier({
    bscRpcUrl: config.bscRpcUrl,
    storage,
  });
  const demoSeeded = storage.getIndexerCheckpoint("demo_mode_seeded") !== null;
  if (config.nodeEnv === "production" && demoSeeded) {
    storage.close();
    throw new StandingError(
      "INTERNAL_ERROR",
      "Demo-seeded database cannot be used in production"
    );
  }
  const agentIdVerifier = new DemoAwareAgentIdVerifier({
    storage,
    primary: liveAgentIdVerifier,
    demoMode: config.demoMode || demoSeeded,
  });
  const paymentVerifier = new BscOnchainPaymentVerifier({
    storage,
    bscRpcUrl: config.bscRpcUrl,
    resolvePayerAgentId: async (payer) => {
      const ownership = await agentIdVerifier.verifyOwnership(payer);
      return ownership.verified ? ownership.agentId : null;
    },
  });
  const service = new StandingService({
    storage,
    keyRing,
    paymentVerifier,
    agentIdVerifier,
    config,
  });

  return { config, storage, service };
}

export async function startStandingServer(
  env: Record<string, string | undefined> = process.env
): Promise<RunningStandingServer> {
  const { config, storage, service } = createStandingApp(env);
  const server = createStandingHttpServer(service, {
    trustProxy: config.trustProxy,
    rateLimiters: createDefaultRateLimiters({
      claimDailyLimit: config.claimDailyLimit,
    }),
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, config.host, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  console.log(
    `[standing-api] Listening on http://${config.host}:${config.port} (db=${config.dbPath}, demoMode=${service.isDemoMode()})`
  );

  return {
    config,
    service,
    close: async () => {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err !== undefined && err !== null) {
            reject(err);
            return;
          }
          resolve();
        });
      });
      storage.close();
    },
  };
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
  let running: RunningStandingServer | null = null;
  const shutdown = () => {
    if (running !== null) {
      const active = running;
      running = null;
      void active.close().finally(() => {
        process.exit(0);
      });
    } else {
      process.exit(0);
    }
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  void startStandingServer()
    .then((instance) => {
      running = instance;
    })
    .catch((err: unknown) => {
      console.error("[standing-api] Failed to start server:", err);
      process.exit(1);
    });
}
