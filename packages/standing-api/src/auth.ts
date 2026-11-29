import { createHmac, randomBytes } from "node:crypto";
import { z } from "zod";
import {
  AgentIdSchema,
  EthereumAddressSchema,
  assertPrecondition,
  hashApiKey,
  timingSafeEqualStrings,
  type EthereumAddress,
  type StorageAdapter,
} from "@standing/core";

export const SESSION_COOKIE_NAME = "standing_session" as const;
export const SESSION_TTL_SECONDS = 7 * 86400;
const MAX_COOKIE_PAIRS = 64;
const MAX_COOKIE_HEADER_LENGTH = 4096;
const MAX_API_KEY_LENGTH = 256;
const MIN_API_KEY_LENGTH = 16;
const MAX_CLOCK_SKEW_SECONDS = 60;

export const IP_RATE_LIMIT_MAX = 100;
export const IP_RATE_LIMIT_WINDOW_MS = 60_000;
export const CLAIM_RATE_LIMIT_MAX = 1;
export const CLAIM_RATE_LIMIT_WINDOW_MS = 86_400_000;
export const REPORT_PAYER_RATE_LIMIT_MAX = 10;
export const REPORT_PAYER_RATE_LIMIT_WINDOW_MS = 86_400_000;
const DEFAULT_RATE_LIMITER_MAX_KEYS = 10_000;

const JwtHeaderSchema = z.object({
  alg: z.literal("HS256"),
  typ: z.literal("JWT"),
});

export const SessionPayloadSchema = z.object({
  sub: EthereumAddressSchema,
  agentId: AgentIdSchema,
  iat: z.number().int().positive(),
  exp: z.number().int().positive(),
  jti: z.string().min(8).max(128),
});

export type SessionPayload = z.infer<typeof SessionPayloadSchema>;

export interface AuthenticatedPrincipal {
  agentId: string;
  address: EthereumAddress;
  authMethod: "session" | "api_key";
  apiKeyId?: string;
}

function toBase64Url(input: string | Buffer): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function fromBase64Url(encoded: string): string {
  const padded = encoded.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + "=".repeat(padLen), "base64").toString("utf8");
}

function signHmacSha256Base64Url(data: string, secret: string): string {
  const mac = createHmac("sha256", secret).update(data, "utf8").digest();
  return toBase64Url(mac);
}

export function signSessionToken(
  params: { address: EthereumAddress; agentId: string },
  secret: string,
  nowMs: number = Date.now(),
  ttlSeconds: number = SESSION_TTL_SECONDS
): {
  token: string;
  expiresAt: string;
  payload: SessionPayload;
} {
  assertPrecondition(secret.length >= 32, "Session secret must be at least 32 chars");
  assertPrecondition(
    Number.isInteger(ttlSeconds) && ttlSeconds > 0 && ttlSeconds <= SESSION_TTL_SECONDS,
    "Invalid session TTL"
  );

  const iat = Math.floor(nowMs / 1000);
  const exp = iat + ttlSeconds;
  const payload: SessionPayload = SessionPayloadSchema.parse({
    sub: params.address,
    agentId: params.agentId,
    iat,
    exp,
    jti: randomBytes(16).toString("hex"),
  });

  const headerPart = toBase64Url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payloadPart = toBase64Url(JSON.stringify(payload));
  const signingInput = headerPart + "." + payloadPart;
  const signaturePart = signHmacSha256Base64Url(signingInput, secret);

  return {
    token: signingInput + "." + signaturePart,
    expiresAt: new Date(exp * 1000).toISOString(),
    payload,
  };
}

export function verifySessionToken(
  token: string,
  secret: string,
  nowMs: number = Date.now()
): SessionPayload | null {
  if (token.length < 32 || token.length > 2048) {
    return null;
  }
  const parts = token.split(".");
  if (parts.length !== 3) {
    return null;
  }
  const [headerPart, payloadPart, signaturePart] = parts;
  if (
    headerPart === undefined ||
    payloadPart === undefined ||
    signaturePart === undefined ||
    headerPart.length === 0 ||
    payloadPart.length === 0 ||
    signaturePart.length === 0
  ) {
    return null;
  }

  const signingInput = headerPart + "." + payloadPart;
  const expectedSig = signHmacSha256Base64Url(signingInput, secret);
  if (!timingSafeEqualStrings(signaturePart, expectedSig)) {
    return null;
  }

  try {
    const headerJson = JSON.parse(fromBase64Url(headerPart)) as unknown;
    const parsedHeader = JwtHeaderSchema.safeParse(headerJson);
    if (!parsedHeader.success) {
      return null;
    }

    const payloadJson = JSON.parse(fromBase64Url(payloadPart)) as unknown;
    const parsedPayload = SessionPayloadSchema.safeParse(payloadJson);
    if (!parsedPayload.success) {
      return null;
    }

    const nowSec = Math.floor(nowMs / 1000);
    if (parsedPayload.data.exp <= nowSec) {
      return null;
    }
    if (parsedPayload.data.iat > nowSec + MAX_CLOCK_SKEW_SECONDS) {
      return null;
    }
    return parsedPayload.data;
  } catch {
    return null;
  }
}

export function buildSessionCookieHeader(
  token: string,
  isHttps: boolean,
  maxAgeSeconds: number = SESSION_TTL_SECONDS
): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${token}`,
    "Path=/",
    "HttpOnly",
    isHttps ? "SameSite=None" : "SameSite=Lax",
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isHttps) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export function parseCookieHeader(
  cookieHeader: string | undefined
): Map<string, string> {
  const result = new Map<string, string>();
  if (
    cookieHeader === undefined ||
    cookieHeader.length === 0 ||
    cookieHeader.length > MAX_COOKIE_HEADER_LENGTH
  ) {
    return result;
  }

  const pairs = cookieHeader.split(";");
  const limit = Math.min(pairs.length, MAX_COOKIE_PAIRS);
  for (let i = 0; i < limit; i += 1) {
    const raw = pairs[i];
    if (raw === undefined) {
      continue;
    }
    const eqIndex = raw.indexOf("=");
    if (eqIndex <= 0) {
      continue;
    }
    const key = raw.slice(0, eqIndex).trim();
    const val = raw.slice(eqIndex + 1).trim();
    if (key.length > 0 && val.length > 0) {
      result.set(key, val);
    }
  }
  return result;
}

export function authenticateApiKey(
  rawKey: string,
  storage: StorageAdapter,
  nowIso: string = new Date().toISOString()
): AuthenticatedPrincipal | null {
  const trimmed = rawKey.trim();
  if (
    !trimmed.startsWith("stk_") ||
    trimmed.length < MIN_API_KEY_LENGTH ||
    trimmed.length > MAX_API_KEY_LENGTH
  ) {
    return null;
  }
  const computedHash = hashApiKey(trimmed);
  const record = storage.getApiKeyByHash(computedHash);
  if (record === null || record.revokedAt !== null) {
    return null;
  }
  if (!timingSafeEqualStrings(record.keyHash, computedHash)) {
    return null;
  }
  storage.touchApiKey(record.id, nowIso);
  return {
    agentId: record.agentId,
    address: record.address,
    authMethod: "api_key",
    apiKeyId: record.id,
  };
}

function getHeaderValue(
  headers: Record<string, string | string[] | undefined>,
  name: string
): string | undefined {
  const direct = headers[name] ?? headers[name.toLowerCase()];
  if (Array.isArray(direct)) {
    return direct[0];
  }
  return direct;
}

export function authenticateRequest(
  headers: Record<string, string | string[] | undefined>,
  sessionSecret: string,
  storage: StorageAdapter,
  nowMs: number = Date.now()
): AuthenticatedPrincipal | null {
  const nowIso = new Date(nowMs).toISOString();
  const authHeader = getHeaderValue(headers, "authorization");
  if (authHeader !== undefined && authHeader.length <= MAX_API_KEY_LENGTH + 16) {
    const lower = authHeader.toLowerCase();
    if (lower.startsWith("bearer ")) {
      const token = authHeader.slice(7).trim();
      if (token.startsWith("stk_")) {
        return authenticateApiKey(token, storage, nowIso);
      }
      const session = verifySessionToken(token, sessionSecret, nowMs);
      if (session !== null) {
        return {
          agentId: session.agentId,
          address: session.sub,
          authMethod: "session",
        };
      }
      return null;
    }
  }

  const apiKeyHeader = getHeaderValue(headers, "x-api-key");
  if (apiKeyHeader !== undefined) {
    return authenticateApiKey(apiKeyHeader, storage, nowIso);
  }

  const cookies = parseCookieHeader(getHeaderValue(headers, "cookie"));
  const sessionToken = cookies.get(SESSION_COOKIE_NAME);
  if (sessionToken !== undefined) {
    const session = verifySessionToken(sessionToken, sessionSecret, nowMs);
    if (session !== null) {
      return {
        agentId: session.agentId,
        address: session.sub,
        authMethod: "session",
      };
    }
  }

  return null;
}

export interface RateLimitCheckResult {
  allowed: boolean;
  remaining: number;
  resetAtMs: number;
}

export class SlidingWindowRateLimiter {
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly maxKeys: number;
  private readonly buckets = new Map<string, number[]>();

  public constructor(params: {
    maxRequests: number;
    windowMs: number;
    maxKeys?: number;
  }) {
    assertPrecondition(
      Number.isInteger(params.maxRequests) && params.maxRequests >= 1,
      "maxRequests must be a positive integer"
    );
    assertPrecondition(
      Number.isInteger(params.windowMs) && params.windowMs >= 1000,
      "windowMs must be at least 1000ms"
    );
    this.maxRequests = params.maxRequests;
    this.windowMs = params.windowMs;
    this.maxKeys = params.maxKeys ?? DEFAULT_RATE_LIMITER_MAX_KEYS;
  }

  public consume(key: string, nowMs: number = Date.now()): RateLimitCheckResult {
    const normalizedKey = key.trim().toLowerCase();
    const cutoff = nowMs - this.windowMs;

    if (!this.buckets.has(normalizedKey) && this.buckets.size >= this.maxKeys) {
      this.evictOldest(cutoff);
    }

    const existing = this.buckets.get(normalizedKey) ?? [];
    const active: number[] = [];
    for (let i = 0; i < existing.length; i += 1) {
      const ts = existing[i];
      if (ts !== undefined && ts > cutoff) {
        active.push(ts);
      }
    }

    if (active.length >= this.maxRequests) {
      const oldest = active[0] ?? nowMs;
      this.buckets.set(normalizedKey, active);
      return {
        allowed: false,
        remaining: 0,
        resetAtMs: oldest + this.windowMs,
      };
    }

    active.push(nowMs);
    this.buckets.set(normalizedKey, active);
    const oldest = active[0] ?? nowMs;
    return {
      allowed: true,
      remaining: Math.max(0, this.maxRequests - active.length),
      resetAtMs: oldest + this.windowMs,
    };
  }

  public peek(key: string, nowMs: number = Date.now()): RateLimitCheckResult {
    const normalizedKey = key.trim().toLowerCase();
    const cutoff = nowMs - this.windowMs;
    const existing = this.buckets.get(normalizedKey) ?? [];
    const active = existing.filter((ts) => ts > cutoff);
    const oldest = active[0] ?? nowMs;
    return {
      allowed: active.length < this.maxRequests,
      remaining: Math.max(0, this.maxRequests - active.length),
      resetAtMs: oldest + this.windowMs,
    };
  }

  private evictOldest(cutoff: number): void {
    let evicted = 0;
    for (const [k, timestamps] of this.buckets.entries()) {
      const latest = timestamps[timestamps.length - 1] ?? 0;
      if (latest <= cutoff) {
        this.buckets.delete(k);
        evicted += 1;
        if (evicted >= 64) {
          return;
        }
      }
    }
    if (this.buckets.size >= this.maxKeys) {
      const firstKey = this.buckets.keys().next().value;
      if (firstKey !== undefined) {
        this.buckets.delete(firstKey);
      }
    }
  }
}

export interface ApiRateLimiters {
  ip: SlidingWindowRateLimiter;
  claimByAddress: SlidingWindowRateLimiter;
  reportByPayer: SlidingWindowRateLimiter;
}

export function createDefaultRateLimiters(options?: {
  claimDailyLimit?: number;
}): ApiRateLimiters {
  const claimLimit = Math.max(
    1,
    Math.min(100, options?.claimDailyLimit ?? CLAIM_RATE_LIMIT_MAX)
  );
  return {
    ip: new SlidingWindowRateLimiter({
      maxRequests: IP_RATE_LIMIT_MAX,
      windowMs: IP_RATE_LIMIT_WINDOW_MS,
    }),
    claimByAddress: new SlidingWindowRateLimiter({
      maxRequests: claimLimit,
      windowMs: CLAIM_RATE_LIMIT_WINDOW_MS,
    }),
    reportByPayer: new SlidingWindowRateLimiter({
      maxRequests: REPORT_PAYER_RATE_LIMIT_MAX,
      windowMs: REPORT_PAYER_RATE_LIMIT_WINDOW_MS,
    }),
  };
}
