import { z } from "zod";
import {
  APPROVE_METHOD_SELECTOR,
  BINANCE_AGENT_ID_CONTRACT,
  BSC_USDC_CONTRACT,
  BSC_USDT_CONTRACT,
  EthereumAddressSchema,
  MAX_API_RECORDS,
  MAX_BACKFILL_TXS,
  MAX_LIST_LIMIT,
  MAX_RETRY_ATTEMPTS,
  StandingError,
  WalletStatsSchema,
  assertPostcondition,
  assertPrecondition,
  generateId,
  retryWithBackoff,
  type EthereumAddress,
  type RetryOptions,
  type StorageAdapter,
  type WalletStats,
} from "@standing/core";

export const DEFAULT_BSCSCAN_API_URL =
  "https://api.etherscan.io/v2/api?chainid=56" as const;
export const UNLIMITED_APPROVAL_THRESHOLD = 1n << 255n;
export const DEFAULT_CACHE_TTL_MS = 300_000 as const;
export const DEFAULT_CACHE_MAX_ENTRIES = 500 as const;
export const MAX_CACHE_ENTRIES = 2000 as const;
const MAX_ALCHEMY_TRANSFERS_PER_DIRECTION = 100 as const;

export const DEFAULT_KNOWN_BSC_ROUTERS: readonly EthereumAddress[] = [
  "0x10ed43c718714eb63d5aa57b78b54704e256024e",
  "0x13f4ea83d0bd40e75c8222255bc855a974568dd4",
  "0x1b81d678ffb9c0263b24a97847620c99d213eb14",
  "0x000000000022d473030f116ddee9f6b43ac78ba3",
  "0x1111111254eeb25477b68fb85ed929f73a960582",
  "0x111111125421ca6dc452d289314280a0f8842a65",
  "0xd9c500dff816a1da71a58c43737263ff409f4275",
] as const;

const BscScanNormalTxSchema = z.object({
  blockNumber: z.string(),
  timeStamp: z.string(),
  hash: z.string(),
  from: z.string(),
  to: z.string().default(""),
  value: z.string().default("0"),
  input: z.string().default("0x"),
  isError: z.string().default("0"),
  txreceipt_status: z.string().optional(),
});

const BscScanTokenTxSchema = z.object({
  blockNumber: z.string(),
  timeStamp: z.string(),
  hash: z.string(),
  from: z.string(),
  to: z.string(),
  value: z.string(),
  contractAddress: z.string(),
  tokenDecimal: z.string().default("18"),
});

const BscScanApiEnvelopeSchema = z.object({
  status: z.string(),
  message: z.string(),
  result: z.union([z.array(z.unknown()), z.string()]),
});

const AlchemyTransferItemSchema = z.object({
  blockNum: z.string(),
  hash: z.string(),
  from: z.string(),
  to: z.string().nullable().optional(),
  category: z.string(),
  erc721TokenId: z.string().nullable().optional(),
  tokenId: z.string().nullable().optional(),
  rawContract: z
    .object({
      value: z.string().nullable().optional(),
      address: z.string().nullable().optional(),
      decimal: z.string().nullable().optional(),
    })
    .optional(),
  metadata: z
    .object({
      blockTimestamp: z.string().optional(),
    })
    .optional(),
});

const AlchemyTransfersRpcResponseSchema = z.object({
  result: z
    .object({
      transfers: z.array(AlchemyTransferItemSchema),
    })
    .optional(),
  error: z
    .object({
      code: z.number().optional(),
      message: z.string().optional(),
    })
    .optional(),
});

export type BscScanNormalTx = z.infer<typeof BscScanNormalTxSchema>;
export type BscScanTokenTx = z.infer<typeof BscScanTokenTxSchema>;

export interface DecodedApproveCall {
  spender: EthereumAddress;
  amount: bigint;
  isUnlimited: boolean;
  isRevoke: boolean;
}

export interface BscScanWalletIndexResult {
  walletStats: WalletStats;
  activeDays: number;
  normalTxCount: number;
  stablecoinTransferCount: number;
  excludedSelfTransfers: number;
  revokedApprovals: number;
  latestBlockNumber: number;
  truncatedBackfill: boolean;
}

export interface BscScanClientOptions {
  apiKey?: string;
  baseUrl?: string;
  rpcUrl?: string;
  knownRouters?: readonly EthereumAddress[];
  cacheTtlMs?: number;
  cacheMaxEntries?: number;
  pageSize?: number;
  maxBackfillTxs?: number;
  retryOptions?: RetryOptions;
  fetchFn?: typeof fetch;
  nowFn?: () => number;
}

interface CacheEntry<T> {
  value: T;
  expiresAtMs: number;
}

export class BoundedTtlCache<K, V> {
  private readonly store = new Map<K, CacheEntry<V>>();
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly nowFn: () => number;

  public constructor(
    maxEntries: number = DEFAULT_CACHE_MAX_ENTRIES,
    ttlMs: number = DEFAULT_CACHE_TTL_MS,
    nowFn: () => number = () => Date.now()
  ) {
    assertPrecondition(
      Number.isInteger(maxEntries) &&
        maxEntries >= 1 &&
        maxEntries <= MAX_CACHE_ENTRIES,
      "Cache maxEntries out of bounds",
      { maxEntries, bound: MAX_CACHE_ENTRIES }
    );
    assertPrecondition(
      Number.isInteger(ttlMs) && ttlMs >= 0,
      "Cache ttlMs must be non-negative"
    );
    this.maxEntries = maxEntries;
    this.ttlMs = ttlMs;
    this.nowFn = nowFn;
  }

  public get(key: K): V | undefined {
    const entry = this.store.get(key);
    if (entry === undefined) {
      return undefined;
    }
    if (this.nowFn() >= entry.expiresAtMs) {
      this.store.delete(key);
      return undefined;
    }
    return entry.value;
  }

  public set(key: K, value: V): void {
    const now = this.nowFn();
    if (this.store.size >= this.maxEntries && !this.store.has(key)) {
      this.evictExpired(now);
    }
    if (this.store.size >= this.maxEntries && !this.store.has(key)) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    this.store.set(key, {
      value,
      expiresAtMs: now + this.ttlMs,
    });
    assertPostcondition(
      this.store.size <= this.maxEntries,
      "Cache size exceeded maxEntries"
    );
  }

  public size(): number {
    return this.store.size;
  }

  public clear(): void {
    this.store.clear();
  }

  private evictExpired(nowMs: number): void {
    const keys = Array.from(this.store.keys());
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];
      if (key === undefined) {
        continue;
      }
      const entry = this.store.get(key);
      if (entry !== undefined && nowMs >= entry.expiresAtMs) {
        this.store.delete(key);
      }
    }
  }
}

export function decodeApproveCall(input: string): DecodedApproveCall | null {
  if (typeof input !== "string" || input.length < 138) {
    return null;
  }
  const lower = input.toLowerCase();
  if (!lower.startsWith(APPROVE_METHOD_SELECTOR)) {
    return null;
  }
  const spenderWord = lower.slice(10, 74);
  const amountWord = lower.slice(74, 138);
  if (!/^[0-9a-f]{64}$/.test(spenderWord) || !/^[0-9a-f]{64}$/.test(amountWord)) {
    return null;
  }
  const spenderRaw = "0x" + spenderWord.slice(24, 64);
  const parsedSpender = EthereumAddressSchema.safeParse(spenderRaw);
  if (!parsedSpender.success) {
    return null;
  }
  const amount = BigInt("0x" + amountWord);
  return {
    spender: parsedSpender.data,
    amount,
    isUnlimited: amount >= UNLIMITED_APPROVAL_THRESHOLD,
    isRevoke: amount === 0n,
  };
}

function parseTokenAmountUsd(rawValue: string, rawDecimals: string): number {
  if (!/^\d+$/.test(rawValue)) {
    return 0;
  }
  const parsedDecimals = Number.parseInt(rawDecimals, 10);
  const decimals =
    Number.isInteger(parsedDecimals) &&
    parsedDecimals >= 0 &&
    parsedDecimals <= 36
      ? parsedDecimals
      : 18;

  const valueBig = BigInt(rawValue);
  if (valueBig === 0n) {
    return 0;
  }

  const targetScale = 6;
  let scaledMicroUsd: bigint;
  if (decimals >= targetScale) {
    const divisor = 10n ** BigInt(decimals - targetScale);
    scaledMicroUsd = valueBig / divisor;
  } else {
    const multiplier = 10n ** BigInt(targetScale - decimals);
    scaledMicroUsd = valueBig * multiplier;
  }

  const usd = Number(scaledMicroUsd) / 1_000_000;
  return Number.isFinite(usd) && usd >= 0 ? usd : 0;
}

function parseUnixTimestampSec(raw: string): number | null {
  if (!/^\d+$/.test(raw)) {
    return null;
  }
  const sec = Number.parseInt(raw, 10);
  return Number.isSafeInteger(sec) && sec >= 0 ? sec : null;
}

function utcDayKey(timestampSec: number): string {
  return new Date(timestampSec * 1000).toISOString().slice(0, 10);
}

function isStablecoinContract(contractAddress: string): boolean {
  const lower = contractAddress.toLowerCase();
  return (
    lower === BSC_USDT_CONTRACT.toLowerCase() ||
    lower === BSC_USDC_CONTRACT.toLowerCase()
  );
}

export class BscScanClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly rpcUrl: string;
  private readonly knownRouters: ReadonlySet<string>;
  private readonly cache: BoundedTtlCache<string, unknown>;
  private readonly pageSize: number;
  private readonly maxBackfillTxs: number;
  private readonly retryOptions: RetryOptions;
  private readonly fetchFn: typeof fetch;
  private readonly nowFn: () => number;

  public constructor(options: BscScanClientOptions = {}) {
    const pageSize = options.pageSize ?? MAX_API_RECORDS;
    const maxBackfillTxs = options.maxBackfillTxs ?? MAX_BACKFILL_TXS;
    const maxAttempts = options.retryOptions?.maxAttempts ?? MAX_RETRY_ATTEMPTS;

    assertPrecondition(
      Number.isInteger(pageSize) &&
        pageSize >= 1 &&
        pageSize <= MAX_API_RECORDS,
      "BscScan pageSize must be between 1 and MAX_API_RECORDS",
      { pageSize, bound: MAX_API_RECORDS }
    );
    assertPrecondition(
      Number.isInteger(maxBackfillTxs) &&
        maxBackfillTxs >= 1 &&
        maxBackfillTxs <= MAX_BACKFILL_TXS,
      "BscScan maxBackfillTxs must be between 1 and MAX_BACKFILL_TXS",
      { maxBackfillTxs, bound: MAX_BACKFILL_TXS }
    );
    assertPrecondition(
      Number.isInteger(maxAttempts) &&
        maxAttempts >= 1 &&
        maxAttempts <= MAX_RETRY_ATTEMPTS,
      "Retry maxAttempts out of bounds",
      { maxAttempts, bound: MAX_RETRY_ATTEMPTS }
    );

    this.apiKey = options.apiKey ?? "";
    this.baseUrl = options.baseUrl ?? DEFAULT_BSCSCAN_API_URL;
    this.rpcUrl = options.rpcUrl ?? "";
    this.pageSize = pageSize;
    this.maxBackfillTxs = maxBackfillTxs;
    this.fetchFn = options.fetchFn ?? fetch;
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.retryOptions = {
      maxAttempts,
      baseDelayMs: options.retryOptions?.baseDelayMs ?? 250,
      maxDelayMs: options.retryOptions?.maxDelayMs ?? 5000,
      shouldRetry: options.retryOptions?.shouldRetry,
      sleep: options.retryOptions?.sleep,
    };

    const routerSet = new Set<string>();
    const routers = options.knownRouters ?? DEFAULT_KNOWN_BSC_ROUTERS;
    for (let i = 0; i < routers.length; i += 1) {
      const router = routers[i];
      if (router !== undefined) {
        routerSet.add(EthereumAddressSchema.parse(router));
      }
    }
    this.knownRouters = routerSet;
    this.cache = new BoundedTtlCache<string, unknown>(
      options.cacheMaxEntries ?? DEFAULT_CACHE_MAX_ENTRIES,
      options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS,
      this.nowFn
    );
  }

  public isKnownRouter(spender: EthereumAddress): boolean {
    const normalized = EthereumAddressSchema.parse(spender);
    return this.knownRouters.has(normalized);
  }

  public clearCache(): void {
    this.cache.clear();
  }

  public async fetchNormalTransactions(
    address: EthereumAddress,
    maxRecords: number = this.maxBackfillTxs
  ): Promise<{ transactions: BscScanNormalTx[]; truncated: boolean }> {
    const normalized = EthereumAddressSchema.parse(address);
    const boundedMax = Math.min(Math.max(1, maxRecords), this.maxBackfillTxs);
    const cacheKey = "txlist:" + normalized + ":" + String(boundedMax);
    const cached = this.cache.get(cacheKey) as
      | { transactions: BscScanNormalTx[]; truncated: boolean }
      | undefined;
    if (cached !== undefined) {
      return cached;
    }

    const result = await this.fetchPaginatedAction(
      "txlist",
      normalized,
      boundedMax,
      BscScanNormalTxSchema
    );
    const output = {
      transactions: result.records,
      truncated: result.truncated,
    };
    this.cache.set(cacheKey, output);
    return output;
  }

  public async fetchTokenTransfers(
    address: EthereumAddress,
    maxRecords: number = this.maxBackfillTxs
  ): Promise<{ transfers: BscScanTokenTx[]; truncated: boolean }> {
    const normalized = EthereumAddressSchema.parse(address);
    const boundedMax = Math.min(Math.max(1, maxRecords), this.maxBackfillTxs);
    const cacheKey = "tokentx:" + normalized + ":" + String(boundedMax);
    const cached = this.cache.get(cacheKey) as
      | { transfers: BscScanTokenTx[]; truncated: boolean }
      | undefined;
    if (cached !== undefined) {
      return cached;
    }

    const result = await this.fetchPaginatedAction(
      "tokentx",
      normalized,
      boundedMax,
      BscScanTokenTxSchema
    );
    const output = {
      transfers: result.records,
      truncated: result.truncated,
    };
    this.cache.set(cacheKey, output);
    return output;
  }

  public computeWalletStatsFromHistory(
    address: EthereumAddress,
    normalTxs: readonly BscScanNormalTx[],
    tokenTxs: readonly BscScanTokenTx[],
    options: {
      linkedAddresses?: readonly EthereumAddress[];
      truncatedBackfill?: boolean;
      updatedAtIso?: string;
    } = {}
  ): BscScanWalletIndexResult {
    const normalized = EthereumAddressSchema.parse(address);
    assertPrecondition(
      normalTxs.length <= MAX_BACKFILL_TXS,
      "Normal transaction list exceeds MAX_BACKFILL_TXS",
      { count: normalTxs.length, bound: MAX_BACKFILL_TXS }
    );
    assertPrecondition(
      tokenTxs.length <= MAX_BACKFILL_TXS,
      "Token transfer list exceeds MAX_BACKFILL_TXS",
      { count: tokenTxs.length, bound: MAX_BACKFILL_TXS }
    );

    const ownedAddresses = new Set<string>([normalized]);
    const linked = options.linkedAddresses ?? [];
    for (let i = 0; i < linked.length; i += 1) {
      const linkedAddr = linked[i];
      if (linkedAddr !== undefined) {
        ownedAddresses.add(EthereumAddressSchema.parse(linkedAddr));
      }
    }

    let firstTsSec: number | null = null;
    let lastTsSec: number | null = null;
    let latestBlockNumber = 0;
    let excludedSelfTransfers = 0;
    let approvalCount = 0;
    let revokedApprovals = 0;

    const activeDaySet = new Set<string>();
    const counterparties = new Set<string>();
    const activeApprovals = new Map<
      string,
      { spender: EthereumAddress; isUnlimited: boolean }
    >();

    const sortedNormal = [...normalTxs].sort((a, b) => {
      const tsA = parseUnixTimestampSec(a.timeStamp) ?? 0;
      const tsB = parseUnixTimestampSec(b.timeStamp) ?? 0;
      if (tsA !== tsB) {
        return tsA - tsB;
      }
      return Number.parseInt(a.blockNumber, 10) - Number.parseInt(b.blockNumber, 10);
    });

    for (let i = 0; i < sortedNormal.length; i += 1) {
      const tx = sortedNormal[i];
      if (tx === undefined) {
        continue;
      }
      const from = tx.from.toLowerCase();
      const to = tx.to.toLowerCase();
      const blockNum = Number.parseInt(tx.blockNumber, 10);
      if (Number.isSafeInteger(blockNum) && blockNum > latestBlockNumber) {
        latestBlockNumber = blockNum;
      }

      const tsSec = parseUnixTimestampSec(tx.timeStamp);
      if (tsSec !== null) {
        if (firstTsSec === null || tsSec < firstTsSec) {
          firstTsSec = tsSec;
        }
        if (lastTsSec === null || tsSec > lastTsSec) {
          lastTsSec = tsSec;
        }
        activeDaySet.add(utcDayKey(tsSec));
      }

      if (from === to || (ownedAddresses.has(from) && ownedAddresses.has(to))) {
        excludedSelfTransfers += 1;
      } else {
        const counterparty = ownedAddresses.has(from) ? to : from;
        if (/^0x[0-9a-f]{40}$/.test(counterparty)) {
          counterparties.add(counterparty);
        }
      }

      const failed = tx.isError === "1" || tx.txreceipt_status === "0";
      if (!failed && ownedAddresses.has(from) && /^0x[0-9a-f]{40}$/.test(to)) {
        const decoded = decodeApproveCall(tx.input);
        if (decoded !== null) {
          const approvalKey = to + ":" + decoded.spender;
          if (decoded.isRevoke) {
            if (activeApprovals.delete(approvalKey)) {
              revokedApprovals += 1;
            }
          } else {
            approvalCount += 1;
            activeApprovals.set(approvalKey, {
              spender: decoded.spender,
              isUnlimited: decoded.isUnlimited,
            });
          }
        }
      }
    }

    let inboundUsd = 0;
    let outboundUsd = 0;
    let stablecoinTransferCount = 0;

    for (let i = 0; i < tokenTxs.length; i += 1) {
      const tx = tokenTxs[i];
      if (tx === undefined) {
        continue;
      }
      const blockNum = Number.parseInt(tx.blockNumber, 10);
      if (Number.isSafeInteger(blockNum) && blockNum > latestBlockNumber) {
        latestBlockNumber = blockNum;
      }
      const tsSec = parseUnixTimestampSec(tx.timeStamp);
      if (tsSec !== null) {
        if (firstTsSec === null || tsSec < firstTsSec) {
          firstTsSec = tsSec;
        }
        if (lastTsSec === null || tsSec > lastTsSec) {
          lastTsSec = tsSec;
        }
        activeDaySet.add(utcDayKey(tsSec));
      }

      const from = tx.from.toLowerCase();
      const to = tx.to.toLowerCase();
      if (from === to || (ownedAddresses.has(from) && ownedAddresses.has(to))) {
        excludedSelfTransfers += 1;
        continue;
      }

      const counterparty = ownedAddresses.has(from) ? to : from;
      if (/^0x[0-9a-f]{40}$/.test(counterparty)) {
        counterparties.add(counterparty);
      }

      if (!isStablecoinContract(tx.contractAddress)) {
        continue;
      }
      stablecoinTransferCount += 1;
      const usdAmount = parseTokenAmountUsd(tx.value, tx.tokenDecimal);
      if (ownedAddresses.has(to)) {
        inboundUsd += usdAmount;
      } else if (ownedAddresses.has(from)) {
        outboundUsd += usdAmount;
      }
    }

    let unlimitedApprovals = 0;
    let unknownSpenderApprovals = 0;
    for (const approval of activeApprovals.values()) {
      if (approval.isUnlimited) {
        unlimitedApprovals += 1;
      }
      if (!this.knownRouters.has(approval.spender)) {
        unknownSpenderApprovals += 1;
      }
    }

    const updatedAt = options.updatedAtIso ?? new Date(this.nowFn()).toISOString();
    const walletStats = WalletStatsSchema.parse({
      address: normalized,
      txCount: sortedNormal.length,
      firstTxAt:
        firstTsSec !== null ? new Date(firstTsSec * 1000).toISOString() : null,
      lastTxAt:
        lastTsSec !== null ? new Date(lastTsSec * 1000).toISOString() : null,
      uniqueCounterparties: counterparties.size,
      inboundUsd: Math.round(inboundUsd * 1_000_000) / 1_000_000,
      outboundUsd: Math.round(outboundUsd * 1_000_000) / 1_000_000,
      approvalCount,
      unlimitedApprovals,
      unknownSpenderApprovals,
      updatedAt,
    });

    assertPostcondition(
      walletStats.inboundUsd >= 0 && walletStats.outboundUsd >= 0,
      "USD volume must be non-negative"
    );

    return {
      walletStats,
      activeDays: activeDaySet.size,
      normalTxCount: sortedNormal.length,
      stablecoinTransferCount,
      excludedSelfTransfers,
      revokedApprovals,
      latestBlockNumber,
      truncatedBackfill: options.truncatedBackfill ?? false,
    };
  }

  public async fetchWalletStats(
    address: EthereumAddress,
    options: { linkedAddresses?: readonly EthereumAddress[] } = {}
  ): Promise<BscScanWalletIndexResult> {
    const normalized = EthereumAddressSchema.parse(address);
    const { normalResult, tokenResult } =
      await this.fetchHistoryForAddress(normalized);

    return this.computeWalletStatsFromHistory(
      normalized,
      normalResult.transactions,
      tokenResult.transfers,
      {
        linkedAddresses: options.linkedAddresses,
        truncatedBackfill: normalResult.truncated || tokenResult.truncated,
      }
    );
  }

  public async indexClaimedAddress(
    storage: StorageAdapter,
    address: EthereumAddress
  ): Promise<BscScanWalletIndexResult> {
    const normalized = EthereumAddressSchema.parse(address);
    const agent = storage.getAgentByAddress(normalized);
    if (agent === null || (agent.status !== "claimed" && agent.claimedAt === null)) {
      throw new StandingError(
        "INVALID_INPUT",
        "BscScan backfill is restricted to claimed addresses",
        { address: normalized }
      );
    }

    const linkedRecords = storage.listAgentAddresses(agent.agentId);
    const linkedAddresses = linkedRecords.map((record) => record.address);
    const linkedSet = new Set<string>([
      normalized.toLowerCase(),
      ...linkedAddresses.map((a) => a.toLowerCase()),
    ]);

    const { normalResult, tokenResult, agentIdMint } =
      await this.fetchHistoryForAddress(normalized, agent.agentId);

    const result = this.computeWalletStatsFromHistory(
      normalized,
      normalResult.transactions,
      tokenResult.transfers,
      {
        linkedAddresses,
        truncatedBackfill: normalResult.truncated || tokenResult.truncated,
      }
    );

    const existingConduct = storage.listConductEventsByAgentId(agent.agentId, 1000);
    const seenConductRefs = new Set<string>(existingConduct.map((e) => e.sourceRef));

    storage.runInTransaction(() => {
      storage.upsertWalletStats(result.walletStats);

      const maxTokenPersist = Math.min(tokenResult.transfers.length, 200);
      for (let i = 0; i < maxTokenPersist; i += 1) {
        const tx = tokenResult.transfers[i];
        if (tx === undefined) {
          continue;
        }
        const contractAddr = tx.contractAddress.toLowerCase();
        if (
          contractAddr !== BSC_USDT_CONTRACT.toLowerCase() &&
          contractAddr !== BSC_USDC_CONTRACT.toLowerCase()
        ) {
          continue;
        }
        const fromLower = tx.from.toLowerCase();
        const toLower = tx.to.toLowerCase();
        if (linkedSet.has(fromLower) && linkedSet.has(toLower)) {
          continue;
        }
        const txHash = tx.hash.toLowerCase() as `0x${string}`;
        if (!/^0x[0-9a-f]{64}$/.test(txHash)) {
          continue;
        }
        if (storage.getPaymentByTxHash(txHash) !== null) {
          continue;
        }
        const decimals = Math.max(0, Math.min(36, Number.parseInt(tx.tokenDecimal, 10) || 18));
        const rawVal = BigInt(tx.value);
        const microUsd =
          decimals >= 6
            ? rawVal / 10n ** BigInt(decimals - 6)
            : rawVal * 10n ** BigInt(6 - decimals);
        if (microUsd <= 0n) {
          continue;
        }
        const tsSec = Number.parseInt(tx.timeStamp, 10) || 0;
        const blockNum = Number.parseInt(tx.blockNumber, 10) || 0;
        storage.insertPayment({
          id: `pay_bsc_${txHash.slice(2, 22)}`,
          txHash,
          chainId: 56,
          asset: contractAddr as EthereumAddress,
          fromAddress: fromLower as EthereumAddress,
          toAddress: toLower as EthereumAddress,
          amount: microUsd.toString(),
          blockNumber: blockNum,
          timestamp: new Date(tsSec * 1000).toISOString(),
          source: "bscscan_erc20",
          agentId: agent.agentId,
        });
      }

      const maxNormalPersist = Math.min(normalResult.transactions.length, 200);
      for (let i = 0; i < maxNormalPersist; i += 1) {
        const tx = normalResult.transactions[i];
        if (tx === undefined) {
          continue;
        }
        const txHash = tx.hash.toLowerCase();
        if (!/^0x[0-9a-f]{64}$/.test(txHash)) {
          continue;
        }
        const sourceRef = `bsc:${txHash}`;
        if (seenConductRefs.has(sourceRef)) {
          continue;
        }
        const fromLower = tx.from.toLowerCase();
        const toLower = tx.to.toLowerCase();
        if (linkedSet.has(fromLower) && linkedSet.has(toLower)) {
          continue;
        }
        seenConductRefs.add(sourceRef);
        const tsSec = Number.parseInt(tx.timeStamp, 10) || 0;
        const failed = tx.isError === "1" || tx.txreceipt_status === "0";
        storage.insertConductEvent({
          id: `cnd_bsc_${txHash.slice(2, 22)}`,
          agentId: agent.agentId,
          type: failed ? "failure" : "interaction",
          severity: failed ? "medium" : "low",
          source: "bscscan",
          sourceRef,
          occurredAt: new Date(tsSec * 1000).toISOString(),
          metadataJson: JSON.stringify({ blockNumber: tx.blockNumber }),
        });
      }

      if (agentIdMint !== undefined) {
        if (agent.firstSeenBlock === 0 || agentIdMint.blockNumber < agent.firstSeenBlock) {
          storage.upsertAgent({
            ...agent,
            firstSeenBlock: agentIdMint.blockNumber,
            updatedAt: new Date(this.nowFn()).toISOString(),
          });
        }
        const existingLogs = storage.listAuditLogs(MAX_LIST_LIMIT);
        const alreadyRecorded = existingLogs.some(
          (log) =>
            log.targetId === agent.agentId &&
            log.action === "agent_id_mint_observed"
        );
        if (!alreadyRecorded) {
          storage.insertAuditLog({
            id: generateId("aud"),
            actor: normalized,
            action: "agent_id_mint_observed",
            targetType: "agent",
            targetId: agent.agentId,
            metadataJson: JSON.stringify({
              mintedAtIso: agentIdMint.mintedAtIso,
              blockNumber: agentIdMint.blockNumber,
              txHash: agentIdMint.txHash,
            }),
            createdAt: new Date(this.nowFn()).toISOString(),
          });
        }
      }

      if (result.latestBlockNumber > 0) {
        const nowIso = new Date().toISOString();
        const existingWalletCp = storage.getIndexerCheckpoint("wallet_stats");
        storage.upsertIndexerCheckpoint({
          name: "wallet_stats",
          lastBlock: Math.max(existingWalletCp?.lastBlock ?? 0, result.latestBlockNumber),
          lastAt: nowIso,
        });
        const existingMainCp = storage.getIndexerCheckpoint("bsc_main");
        storage.upsertIndexerCheckpoint({
          name: "bsc_main",
          lastBlock: Math.max(existingMainCp?.lastBlock ?? 0, result.latestBlockNumber),
          lastAt: nowIso,
        });
      }
    });

    return result;
  }

  private async fetchPaginatedAction<T>(
    action: "txlist" | "tokentx",
    address: EthereumAddress,
    maxRecords: number,
    recordSchema: z.ZodType<T, z.ZodTypeDef, unknown>
  ): Promise<{ records: T[]; truncated: boolean }> {
    const maxPages = Math.ceil(maxRecords / this.pageSize);
    assertPrecondition(
      maxPages >= 1 && maxPages <= Math.ceil(MAX_BACKFILL_TXS / this.pageSize),
      "Calculated BscScan page count out of bounds",
      { maxPages }
    );

    const collected: T[] = [];
    let truncated = false;

    for (let page = 1; page <= maxPages; page += 1) {
      const remaining = maxRecords - collected.length;
      if (remaining <= 0) {
        break;
      }
      const offset = Math.min(this.pageSize, remaining);
      const rawItems = await this.requestPage(action, address, page, offset);
      if (rawItems.length === 0) {
        break;
      }

      for (let i = 0; i < rawItems.length && collected.length < maxRecords; i += 1) {
        const parsed = recordSchema.safeParse(rawItems[i]);
        if (parsed.success) {
          collected.push(parsed.data);
        }
      }

      if (rawItems.length < offset) {
        break;
      }
      if (page === maxPages && collected.length >= maxRecords) {
        truncated = true;
      }
    }

    assertPostcondition(
      collected.length <= maxRecords && collected.length <= MAX_BACKFILL_TXS,
      "Collected BscScan records exceeded backfill bound"
    );

    return { records: collected, truncated };
  }

  private async requestPage(
    action: "txlist" | "tokentx",
    address: EthereumAddress,
    page: number,
    offset: number
  ): Promise<unknown[]> {
    assertPrecondition(
      offset >= 1 && offset <= MAX_API_RECORDS,
      "BscScan offset exceeds MAX_API_RECORDS",
      { offset, bound: MAX_API_RECORDS }
    );

    const url = new URL(this.baseUrl);
    url.searchParams.set("module", "account");
    url.searchParams.set("action", action);
    url.searchParams.set("address", address);
    url.searchParams.set("page", String(page));
    url.searchParams.set("offset", String(offset));
    url.searchParams.set("sort", "desc");
    if (this.apiKey.length > 0) {
      url.searchParams.set("apikey", this.apiKey);
    }

    return retryWithBackoff(async () => {
      const response = await this.fetchFn(url.toString(), {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      if (!response.ok) {
        throw new StandingError(
          "INTERNAL_ERROR",
          "BscScan HTTP request failed",
          { status: response.status, action }
        );
      }
      const payload = (await response.json()) as unknown;
      const parsed = BscScanApiEnvelopeSchema.safeParse(payload);
      if (!parsed.success) {
        throw new StandingError(
          "INTERNAL_ERROR",
          "Malformed BscScan API response",
          { action }
        );
      }
      const envelope = parsed.data;
      if (Array.isArray(envelope.result)) {
        return envelope.result;
      }
      const messageLower = (envelope.message + " " + envelope.result).toLowerCase();
      if (
        messageLower.includes("no transactions found") ||
        messageLower.includes("no records found")
      ) {
        return [];
      }
      if (messageLower.includes("rate limit")) {
        throw new StandingError("RATE_LIMITED", "BscScan rate limit reached", {
          action,
        });
      }
      const nonRetryable =
        messageLower.includes("not supported for this chain") ||
        messageLower.includes("invalid api key") ||
        messageLower.includes("upgrade your api plan");
      throw new StandingError("INTERNAL_ERROR", "BscScan API returned error", {
        action,
        message: envelope.message,
        detail: envelope.result,
        nonRetryable,
      });
    }, {
      ...this.retryOptions,
      shouldRetry: (err, attempt) => {
        if (err instanceof StandingError && err.details?.["nonRetryable"] === true) {
          return false;
        }
        return this.retryOptions.shouldRetry
          ? this.retryOptions.shouldRetry(err, attempt)
          : true;
      },
    });
  }

  private async fetchHistoryForAddress(
    address: EthereumAddress,
    agentId?: string
  ): Promise<{
    normalResult: { transactions: BscScanNormalTx[]; truncated: boolean };
    tokenResult: { transfers: BscScanTokenTx[]; truncated: boolean };
    agentIdMint?: { blockNumber: number; mintedAtIso: string; txHash: string };
  }> {
    if (this.apiKey.length > 0) {
      try {
        const [normalResult, tokenResult] = await Promise.all([
          this.fetchNormalTransactions(address, this.maxBackfillTxs),
          this.fetchTokenTransfers(address, this.maxBackfillTxs),
        ]);
        return { normalResult, tokenResult };
      } catch (err: unknown) {
        if (this.rpcUrl.length === 0) {
          throw err;
        }
      }
    }

    if (this.rpcUrl.length > 0) {
      return this.fetchHistoryViaAlchemyRpc(address, agentId);
    }

    const [normalResult, tokenResult] = await Promise.all([
      this.fetchNormalTransactions(address, this.maxBackfillTxs),
      this.fetchTokenTransfers(address, this.maxBackfillTxs),
    ]);
    return { normalResult, tokenResult };
  }

  private async fetchAlchemyDirection(
    direction: "fromAddress" | "toAddress",
    address: EthereumAddress
  ): Promise<z.infer<typeof AlchemyTransferItemSchema>[]> {
    const maxCountHex = "0x" + MAX_ALCHEMY_TRANSFERS_PER_DIRECTION.toString(16);
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: direction === "fromAddress" ? 1 : 2,
      method: "alchemy_getAssetTransfers",
      params: [
        {
          fromBlock: "0x0",
          toBlock: "latest",
          [direction]: address,
          category: ["external", "erc20", "erc721"],
          withMetadata: true,
          excludeZeroValue: false,
          maxCount: maxCountHex,
          order: "desc",
        },
      ],
    });

    const response = await this.fetchFn(this.rpcUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body,
    });
    if (!response.ok) {
      throw new StandingError(
        "INTERNAL_ERROR",
        "Alchemy getAssetTransfers HTTP request failed",
        { status: response.status, direction }
      );
    }
    const payload = (await response.json()) as unknown;
    const parsed = AlchemyTransfersRpcResponseSchema.safeParse(payload);
    if (!parsed.success || parsed.data.error !== undefined || parsed.data.result === undefined) {
      throw new StandingError(
        "INTERNAL_ERROR",
        parsed.success && parsed.data.error?.message !== undefined
          ? parsed.data.error.message
          : "Malformed Alchemy getAssetTransfers response",
        { direction }
      );
    }
    return parsed.data.result.transfers;
  }

  private async fetchHistoryViaAlchemyRpc(
    address: EthereumAddress,
    agentId?: string
  ): Promise<{
    normalResult: { transactions: BscScanNormalTx[]; truncated: boolean };
    tokenResult: { transfers: BscScanTokenTx[]; truncated: boolean };
    agentIdMint?: { blockNumber: number; mintedAtIso: string; txHash: string };
  }> {
    const [outbound, inbound] = await Promise.all([
      this.fetchAlchemyDirection("fromAddress", address),
      this.fetchAlchemyDirection("toAddress", address),
    ]);

    const combined = [...outbound, ...inbound];
    const normalByHash = new Map<string, BscScanNormalTx>();
    const tokenByKey = new Map<string, BscScanTokenTx>();
    const agentIdContractLower = BINANCE_AGENT_ID_CONTRACT.toLowerCase();
    let agentIdMint:
      | { blockNumber: number; mintedAtIso: string; txHash: string }
      | undefined;

    for (let i = 0; i < combined.length; i += 1) {
      const item = combined[i];
      if (item === undefined) {
        continue;
      }
      const blockNumInt = Number.parseInt(item.blockNum, 16);
      if (!Number.isSafeInteger(blockNumInt) || blockNumInt < 0) {
        continue;
      }
      const isoTs = item.metadata?.blockTimestamp;
      const tsMs = isoTs !== undefined ? Date.parse(isoTs) : Number.NaN;
      const tsSec = Number.isFinite(tsMs) && tsMs >= 0 ? Math.floor(tsMs / 1000) : 0;
      const fromLower = item.from.toLowerCase();
      const toLower = (item.to ?? "").toLowerCase();
      const hashLower = item.hash.toLowerCase();
      const rawValHex = item.rawContract?.value;
      let rawValDec = "0";
      if (rawValHex !== undefined && rawValHex !== null && /^0x[0-9a-fA-F]+$/.test(rawValHex)) {
        rawValDec = BigInt(rawValHex).toString(10);
      }

      if (item.category === "erc721") {
        const contractAddr = item.rawContract?.address?.toLowerCase() ?? "";
        const rawTokenId = item.erc721TokenId ?? item.tokenId ?? null;
        if (
          contractAddr === agentIdContractLower &&
          toLower === address.toLowerCase() &&
          rawTokenId !== null &&
          tsSec > 0
        ) {
          let tokenIdDec: string | null = null;
          try {
            tokenIdDec = BigInt(rawTokenId).toString(10);
          } catch {
            tokenIdDec = null;
          }
          if (tokenIdDec !== null && (agentId === undefined || tokenIdDec === agentId)) {
            if (agentIdMint === undefined || blockNumInt < agentIdMint.blockNumber) {
              agentIdMint = {
                blockNumber: blockNumInt,
                mintedAtIso: new Date(tsSec * 1000).toISOString(),
                txHash: hashLower,
              };
            }
          }
        }
        continue;
      }

      if (item.category === "external") {
        if (!normalByHash.has(hashLower)) {
          normalByHash.set(hashLower, {
            blockNumber: String(blockNumInt),
            timeStamp: String(tsSec),
            hash: hashLower,
            from: fromLower,
            to: toLower,
            value: rawValDec,
            input: "0x",
            isError: "0",
            txreceipt_status: "1",
          });
        }
      } else if (item.category === "erc20") {
        const contractAddr = item.rawContract?.address?.toLowerCase() ?? "";
        if (!/^0x[0-9a-f]{40}$/.test(contractAddr)) {
          continue;
        }
        const decHex = item.rawContract?.decimal;
        const parsedDec =
          decHex !== undefined && decHex !== null && /^0x[0-9a-fA-F]+$/.test(decHex)
            ? Number.parseInt(decHex, 16)
            : 18;
        const tokenDecimal =
          Number.isSafeInteger(parsedDec) && parsedDec >= 0 && parsedDec <= 36
            ? String(parsedDec)
            : "18";
        const dedupKey = `${hashLower}:${contractAddr}:${fromLower}:${toLower}:${rawValDec}`;
        if (!tokenByKey.has(dedupKey)) {
          tokenByKey.set(dedupKey, {
            blockNumber: String(blockNumInt),
            timeStamp: String(tsSec),
            hash: hashLower,
            from: fromLower,
            to: toLower,
            value: rawValDec,
            contractAddress: contractAddr,
            tokenDecimal,
          });
        }
      }
    }

    return {
      normalResult: {
        transactions: Array.from(normalByHash.values()),
        truncated:
          outbound.length >= MAX_ALCHEMY_TRANSFERS_PER_DIRECTION ||
          inbound.length >= MAX_ALCHEMY_TRANSFERS_PER_DIRECTION,
      },
      tokenResult: {
        transfers: Array.from(tokenByKey.values()),
        truncated:
          outbound.length >= MAX_ALCHEMY_TRANSFERS_PER_DIRECTION ||
          inbound.length >= MAX_ALCHEMY_TRANSFERS_PER_DIRECTION,
      },
      ...(agentIdMint !== undefined ? { agentIdMint } : {}),
    };
  }
}
