import { createHash } from "node:crypto";
export { canonicalizeJson } from "./jcs.js";

export function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

export function sha256Prefixed(data: string | Uint8Array): string {
  return "sha256:" + sha256Hex(data);
}

export function sha256Bytes32(data: string | Uint8Array): `0x${string}` {
  return ("0x" + sha256Hex(data)) as `0x${string}`;
}
