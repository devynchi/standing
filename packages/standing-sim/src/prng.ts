import { ZERO_BYTES32, assertPrecondition } from "@standing/core";

const MAX_HEX_BYTES = 64;
const HEX_CHARS = "0123456789abcdef";

export class Mulberry32Prng {
  private state: number;

  public constructor(seed: number) {
    assertPrecondition(
      Number.isInteger(seed) && Number.isFinite(seed),
      "PRNG seed must be a finite integer",
      { seed }
    );
    this.state = seed >>> 0;
  }

  public getState(): number {
    return this.state >>> 0;
  }

  public nextFloat(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  public nextInt(minInclusive: number, maxInclusive: number): number {
    assertPrecondition(
      Number.isInteger(minInclusive) &&
        Number.isInteger(maxInclusive) &&
        minInclusive <= maxInclusive,
      "Invalid nextInt bounds",
      { minInclusive, maxInclusive }
    );
    const span = maxInclusive - minInclusive + 1;
    assertPrecondition(span > 0 && span <= 0xffffffff, "nextInt span overflow", {
      minInclusive,
      maxInclusive,
    });
    return minInclusive + Math.floor(this.nextFloat() * span);
  }

  public chance(probability: number): boolean {
    assertPrecondition(
      Number.isFinite(probability) && probability >= 0 && probability <= 1,
      "Invalid probability bound",
      { probability }
    );
    return this.nextFloat() < probability;
  }

  public pick<T>(items: readonly T[]): T {
    assertPrecondition(items.length > 0, "Cannot pick from empty array");
    const index = this.nextInt(0, items.length - 1);
    const item = items[index];
    assertPrecondition(item !== undefined, "Picked item is undefined", { index });
    return item;
  }

  public nextHex(byteLength: number): `0x${string}` {
    assertPrecondition(
      Number.isInteger(byteLength) && byteLength >= 1 && byteLength <= MAX_HEX_BYTES,
      "Invalid hex byteLength",
      { byteLength, max: MAX_HEX_BYTES }
    );
    let out = "0x";
    for (let i = 0; i < byteLength; i += 1) {
      const byte = this.nextInt(0, 255);
      out += HEX_CHARS[(byte >>> 4) & 0xf] ?? "0";
      out += HEX_CHARS[byte & 0xf] ?? "0";
    }
    return out as `0x${string}`;
  }

  public nextNonZeroBytes32(): `0x${string}` {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const candidate = this.nextHex(32);
      if (candidate !== ZERO_BYTES32) {
        return candidate;
      }
    }
    return "0x0000000000000000000000000000000000000000000000000000000000000001";
  }

  public nextPrivateKey(): `0x${string}` {
    const firstByte = this.nextInt(1, 254);
    let out = "0x";
    out += HEX_CHARS[(firstByte >>> 4) & 0xf] ?? "0";
    out += HEX_CHARS[firstByte & 0xf] ?? "1";
    for (let i = 1; i < 32; i += 1) {
      const byte = this.nextInt(0, 255);
      out += HEX_CHARS[(byte >>> 4) & 0xf] ?? "0";
      out += HEX_CHARS[byte & 0xf] ?? "0";
    }
    return out as `0x${string}`;
  }
}

export function createPrng(seed: number): Mulberry32Prng {
  return new Mulberry32Prng(seed);
}
