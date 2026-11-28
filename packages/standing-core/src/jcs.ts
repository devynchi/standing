import { MAX_CANONICAL_DEPTH } from "./constants.js";
import { StandingError, assertPrecondition } from "./errors.js";

function compareUtf16CodeUnits(a: string, b: string): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const ca = a.charCodeAt(i);
    const cb = b.charCodeAt(i);
    if (ca !== cb) {
      return ca - cb;
    }
  }
  return a.length - b.length;
}

function serializeJcs(value: unknown, depth: number): string {
  assertPrecondition(
    depth <= MAX_CANONICAL_DEPTH,
    "Canonical JSON depth exceeds maximum bound",
    { depth, maxDepth: MAX_CANONICAL_DEPTH }
  );

  if (value === null) {
    return "null";
  }

  const valueType = typeof value;

  if (valueType === "boolean") {
    return value ? "true" : "false";
  }

  if (valueType === "string") {
    return JSON.stringify(value);
  }

  if (valueType === "number") {
    const num = value as number;
    if (!Number.isFinite(num)) {
      throw new StandingError(
        "INVALID_INPUT",
        "Non-finite number is not valid in canonical JSON"
      );
    }
    if (Object.is(num, -0)) {
      return "0";
    }
    return JSON.stringify(num);
  }

  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (let i = 0; i < value.length; i += 1) {
      const element = value[i];
      if (element === undefined) {
        parts.push("null");
      } else {
        parts.push(serializeJcs(element, depth + 1));
      }
    }
    return "[" + parts.join(",") + "]";
  }

  if (valueType === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort(compareUtf16CodeUnits);
    const parts: string[] = [];
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];
      if (key === undefined) {
        continue;
      }
      const prop = record[key];
      if (prop === undefined) {
        continue;
      }
      parts.push(JSON.stringify(key) + ":" + serializeJcs(prop, depth + 1));
    }
    return "{" + parts.join(",") + "}";
  }

  throw new StandingError(
    "INVALID_INPUT",
    "Unsupported value type in canonical JSON",
    { valueType }
  );
}

export function canonicalizeJson(value: unknown): string {
  assertPrecondition(
    value !== undefined,
    "Cannot canonicalize undefined root value"
  );
  return serializeJcs(value, 0);
}
