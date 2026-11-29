import { createHash, createPrivateKey, randomBytes } from "node:crypto";
import { isAbsolute, resolve } from "node:path";
import { z } from "zod";
import {
  EthereumAddressSchema,
  KeyRing,
  REPORT_PRICE_USDT_UNITS,
  StandingError,
  importEd25519SigningKey,
  type EthereumAddress,
} from "@standing/core";

const MAX_CORS_ORIGINS = 32;
const DEFAULT_DEV_TREASURY =
  "0x1111111111111111111111111111111111111111" as EthereumAddress;
const DEFAULT_BSC_RPC_URL = "https://bsc-dataseed.binance.org";
const DEFAULT_SIGNING_KID = "standing-2026-11";
const KEY_VALIDITY_DAYS = 90;
const ED25519_PKCS8_PREFIX = Buffer.from(
  "302e020100300506032b657004220420",
  "hex"
);

const BooleanEnvSchema = z
  .union([z.boolean(), z.string()])
  .optional()
  .transform((value) => {
    if (typeof value === "boolean") {
      return value;
    }
    if (typeof value === "string") {
      const normalized = value.trim().toLowerCase();
      return normalized === "true" || normalized === "1" || normalized === "yes";
    }
    return false;
  });

const RawEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  HOST: z.string().min(1).max(255).default("127.0.0.1"),
  STANDING_DB_PATH: z.string().min(1).max(1024).default("./standing.db"),
  PUBLIC_BASE_URL: z.string().url().default("http://localhost:4000"),
  CORS_ORIGINS: z.string().default("http://localhost:3000"),
  TREASURY_ADDRESS: EthereumAddressSchema.optional(),
  BSC_RPC_URL: z.string().url().default(DEFAULT_BSC_RPC_URL),
  STANDING_REGISTRY_ADDRESS: EthereumAddressSchema.optional(),
  STANDING_SIGNING_PRIVATE_KEY: z.string().min(1).optional(),
  STANDING_SIGNING_KID: z.string().min(1).max(128).default(DEFAULT_SIGNING_KID),
  SESSION_SECRET: z.string().min(32).optional(),
  REPORT_PRICE_USDT_UNITS: z
    .string()
    .regex(/^\d+$/)
    .default(REPORT_PRICE_USDT_UNITS),
  DEMO_MODE: BooleanEnvSchema,
  TRUST_PROXY: BooleanEnvSchema,
  CLAIM_DAILY_LIMIT: z.coerce.number().int().min(1).max(100).default(1),
});

export interface ApiConfig {
  nodeEnv: "development" | "production" | "test";
  port: number;
  host: string;
  dbPath: string;
  publicBaseUrl: string;
  corsOrigins: string[];
  treasuryAddress: EthereumAddress;
  bscRpcUrl: string;
  standingRegistryAddress: EthereumAddress | null;
  signingPrivateKeyPem: string | null;
  signingKid: string;
  sessionSecret: string;
  reportPriceUsdtUnits: string;
  demoMode: boolean;
  trustProxy: boolean;
  claimDailyLimit: number;
  ephemeralSessionSecret: boolean;
  ephemeralSigningKey: boolean;
}

function parseCorsOrigins(raw: string): string[] {
  const parts = raw
    .split(",")
    .map((item) => item.trim().replace(/\/+$/, ""))
    .filter((item) => item.length > 0);
  if (parts.length === 0) {
    return ["http://localhost:3000"];
  }
  return parts.slice(0, MAX_CORS_ORIGINS);
}

function normalizePem(raw: string): string {
  return raw.includes("\\n") ? raw.replace(/\\n/g, "\n") : raw;
}

function resolveDbPath(
  rawPath: string,
  env: Record<string, string | undefined>
): string {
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

export function loadApiConfig(
  env: Record<string, string | undefined> = process.env
): ApiConfig {
  const parsed = RawEnvSchema.parse(env);
  const publicBaseUrl = parsed.PUBLIC_BASE_URL.replace(/\/+$/, "");
  const corsOrigins = parseCorsOrigins(parsed.CORS_ORIGINS);

  const ephemeralSessionSecret = parsed.SESSION_SECRET === undefined;
  if (ephemeralSessionSecret) {
    if (parsed.NODE_ENV === "production") {
      throw new StandingError(
        "INTERNAL_ERROR",
        "SESSION_SECRET is required in production"
      );
    }
    console.warn(
      "[standing-api] WARNING: SESSION_SECRET not set; generated ephemeral dev session secret."
    );
  }
  const sessionSecret =
    parsed.SESSION_SECRET ?? randomBytes(32).toString("hex");

  const ephemeralSigningKey = parsed.STANDING_SIGNING_PRIVATE_KEY === undefined;
  if (ephemeralSigningKey) {
    if (parsed.NODE_ENV === "production") {
      throw new StandingError(
        "INTERNAL_ERROR",
        "STANDING_SIGNING_PRIVATE_KEY is required in production"
      );
    }
    console.warn(
      "[standing-api] WARNING: STANDING_SIGNING_PRIVATE_KEY not set; using deterministic dev-only Ed25519 signing key."
    );
  }

  if (parsed.TREASURY_ADDRESS === undefined) {
    if (parsed.NODE_ENV === "production") {
      throw new StandingError(
        "INTERNAL_ERROR",
        "TREASURY_ADDRESS is required in production"
      );
    }
    console.warn(
      "[standing-api] WARNING: TREASURY_ADDRESS not set; using placeholder dev treasury address."
    );
  }
  const treasuryAddress = parsed.TREASURY_ADDRESS ?? DEFAULT_DEV_TREASURY;

  if (parsed.NODE_ENV === "production" && parsed.DEMO_MODE) {
    throw new StandingError(
      "INTERNAL_ERROR",
      "DEMO_MODE cannot be enabled in production"
    );
  }

  const claimDailyLimit =
    parsed.NODE_ENV === "production" ? 1 : parsed.CLAIM_DAILY_LIMIT;

  return {
    nodeEnv: parsed.NODE_ENV,
    port: parsed.PORT,
    host: parsed.HOST,
    dbPath: resolveDbPath(parsed.STANDING_DB_PATH, env),
    publicBaseUrl,
    corsOrigins,
    treasuryAddress,
    bscRpcUrl: parsed.BSC_RPC_URL,
    standingRegistryAddress: parsed.STANDING_REGISTRY_ADDRESS ?? null,
    signingPrivateKeyPem:
      parsed.STANDING_SIGNING_PRIVATE_KEY !== undefined
        ? normalizePem(parsed.STANDING_SIGNING_PRIVATE_KEY)
        : null,
    signingKid: parsed.STANDING_SIGNING_KID,
    sessionSecret,
    reportPriceUsdtUnits: parsed.REPORT_PRICE_USDT_UNITS,
    demoMode: parsed.DEMO_MODE,
    trustProxy: parsed.TRUST_PROXY,
    claimDailyLimit,
    ephemeralSessionSecret,
    ephemeralSigningKey,
  };
}

function deriveDevEd25519PrivateKeyPem(kid: string): string {
  const seed = createHash("sha256")
    .update("standing-dev-ed25519-key:" + kid, "utf8")
    .digest();
  const pkcs8Der = Buffer.concat([ED25519_PKCS8_PREFIX, seed]);
  const keyObj = createPrivateKey({
    key: pkcs8Der,
    format: "der",
    type: "pkcs8",
  });
  return keyObj.export({ type: "pkcs8", format: "pem" }).toString();
}

export function createKeyRingFromConfig(
  config: Pick<ApiConfig, "signingPrivateKeyPem" | "signingKid"> & {
    nodeEnv?: ApiConfig["nodeEnv"];
  },
  nowMs: number = Date.now()
): KeyRing {
  const validFrom = new Date(nowMs - 3600_000).toISOString();
  const validUntil = new Date(
    nowMs + KEY_VALIDITY_DAYS * 86_400_000
  ).toISOString();

  if (config.signingPrivateKeyPem !== null) {
    const imported = importEd25519SigningKey({
      kid: config.signingKid,
      privateKeyPem: config.signingPrivateKeyPem,
      validFrom,
      validUntil,
      status: "active",
    });
    return new KeyRing([imported]);
  }

  if (config.nodeEnv === "production") {
    throw new StandingError(
      "INTERNAL_ERROR",
      "STANDING_SIGNING_PRIVATE_KEY is required in production"
    );
  }

  const devPem = deriveDevEd25519PrivateKeyPem(config.signingKid);
  const devEntry = importEd25519SigningKey({
    kid: config.signingKid,
    privateKeyPem: devPem,
    validFrom,
    validUntil,
    status: "active",
  });
  return new KeyRing([devEntry]);
}
