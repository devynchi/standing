import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { MAX_RETRY_ATTEMPTS } from "./constants.js";
import { StandingError, assertPrecondition } from "./errors.js";

const AES_GCM_ALGO = "aes-256-gcm" as const;
const AES_KEY_BYTES = 32 as const;
const AES_IV_BYTES = 12 as const;
const AES_TAG_BYTES = 16 as const;
const ENCRYPTED_PREFIX = "v1" as const;

export function timingSafeEqualStrings(a: string, b: string): boolean {
  const hashA = createHash("sha256").update(a, "utf8").digest();
  const hashB = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(hashA, hashB) && a.length === b.length;
}

export function hashApiKey(rawKey: string): string {
  assertPrecondition(rawKey.length >= 16, "API key too short");
  return createHash("sha256").update(rawKey, "utf8").digest("hex");
}

export function generateApiKey(): {
  rawKey: string;
  keyHash: string;
  keyPrefix: string;
} {
  const secretHex = randomBytes(32).toString("hex");
  const rawKey = "stk_" + secretHex;
  const keyHash = hashApiKey(rawKey);
  const keyPrefix = rawKey.slice(0, 12);
  return { rawKey, keyHash, keyPrefix };
}

export function generateNonce(): string {
  return randomBytes(24).toString("hex");
}

export function generateId(prefix: string): string {
  assertPrecondition(
    prefix.length >= 2 && prefix.length <= 16,
    "Invalid ID prefix"
  );
  const ts = Date.now().toString(36).padStart(9, "0");
  const rand = randomBytes(10).toString("hex");
  return prefix + "_" + ts + rand;
}

function normalizeAesKey(keyHexOrBytes: string | Uint8Array): Buffer {
  if (typeof keyHexOrBytes === "string") {
    const cleaned = keyHexOrBytes.startsWith("0x")
      ? keyHexOrBytes.slice(2)
      : keyHexOrBytes;
    assertPrecondition(
      /^[0-9a-fA-F]{64}$/.test(cleaned),
      "AES-256-GCM key must be 32 bytes (64 hex chars)"
    );
    return Buffer.from(cleaned, "hex");
  }
  assertPrecondition(
    keyHexOrBytes.byteLength === AES_KEY_BYTES,
    "AES-256-GCM key must be exactly 32 bytes"
  );
  return Buffer.from(keyHexOrBytes);
}

export function encryptSecret(
  plaintext: string,
  keyHexOrBytes: string | Uint8Array
): string {
  const key = normalizeAesKey(keyHexOrBytes);
  const iv = randomBytes(AES_IV_BYTES);
  const cipher = createCipheriv(AES_GCM_ALGO, key, iv, {
    authTagLength: AES_TAG_BYTES,
  });
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return [
    ENCRYPTED_PREFIX,
    iv.toString("base64"),
    tag.toString("base64"),
    encrypted.toString("base64"),
  ].join(":");
}

export function decryptSecret(
  encoded: string,
  keyHexOrBytes: string | Uint8Array
): string {
  const key = normalizeAesKey(keyHexOrBytes);
  const parts = encoded.split(":");
  if (parts.length !== 4) {
    throw new StandingError("INVALID_INPUT", "Malformed encrypted secret format");
  }
  const [version, ivB64, tagB64, dataB64] = parts;
  if (
    version !== ENCRYPTED_PREFIX ||
    ivB64 === undefined ||
    tagB64 === undefined ||
    dataB64 === undefined
  ) {
    throw new StandingError("INVALID_INPUT", "Unsupported encrypted secret version");
  }
  const iv = Buffer.from(ivB64, "base64");
  const tag = Buffer.from(tagB64, "base64");
  const ciphertext = Buffer.from(dataB64, "base64");
  if (iv.byteLength !== AES_IV_BYTES || tag.byteLength !== AES_TAG_BYTES) {
    throw new StandingError("INVALID_INPUT", "Invalid AES-GCM IV or auth tag length");
  }
  try {
    const decipher = createDecipheriv(AES_GCM_ALGO, key, iv, {
      authTagLength: AES_TAG_BYTES,
    });
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]);
    return decrypted.toString("utf8");
  } catch {
    throw new StandingError("UNAUTHENTICATED", "Failed to decrypt secret");
  }
}

export interface RetryOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  shouldRetry?: (err: unknown, attempt: number) => boolean;
  sleep?: (ms: number) => Promise<void>;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export async function retryWithBackoff<T>(
  operation: (attempt: number) => Promise<T>,
  options: RetryOptions = {}
): Promise<T> {
  const maxAttempts = options.maxAttempts ?? MAX_RETRY_ATTEMPTS;
  const baseDelayMs = options.baseDelayMs ?? 100;
  const maxDelayMs = options.maxDelayMs ?? 5000;
  const shouldRetry = options.shouldRetry ?? (() => true);
  const sleep = options.sleep ?? defaultSleep;

  assertPrecondition(
    Number.isInteger(maxAttempts) &&
      maxAttempts >= 1 &&
      maxAttempts <= MAX_RETRY_ATTEMPTS,
    "Retry maxAttempts must be between 1 and MAX_RETRY_ATTEMPTS",
    { maxAttempts, bound: MAX_RETRY_ATTEMPTS }
  );
  assertPrecondition(
    baseDelayMs >= 0 && maxDelayMs >= baseDelayMs,
    "Invalid retry delay bounds"
  );

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await operation(attempt);
    } catch (err: unknown) {
      lastError = err;
      if (attempt === maxAttempts || !shouldRetry(err, attempt)) {
        throw err;
      }
      const delayMs = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
      await sleep(delayMs);
    }
  }
  throw lastError;
}
