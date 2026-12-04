import {
  createWalletClient,
  http,
  parseEventLogs,
  type Account,
  type PublicClient,
  type WalletClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bsc } from "viem/chains";
import {
  Bytes32Schema,
  CONFIDENCE_MAX,
  CONFIDENCE_MIN,
  EthereumAddressSchema,
  MAX_BATCH_BLOCKS,
  MAX_RETRY_ATTEMPTS,
  REPORT_TTL_SECONDS,
  SCORE_MAX,
  SCORE_MIN,
  STANDING_REGISTRY_ABI,
  StandingError,
  ZERO_BYTES32,
  assertPostcondition,
  assertPrecondition,
  bytes32ToReportHash,
  generateId,
  gradeForScore,
  gradeToUint8,
  isStandingError,
  reportHashToBytes32,
  retryWithBackoff,
  uint8ToGrade,
  type Bytes32,
  type EthereumAddress,
  type Grade,
  type OnchainAnchor,
  type ReportV1,
  type RetryOptions,
  type StorageAdapter,
  type TxHash,
} from "@standing/core";
import {
  DEFAULT_BSC_RPC_URL,
  createBscPublicClient,
} from "./agent-id-client.js";

export const DEFAULT_REGISTRY_CHECKPOINT_NAME = "standing_registry" as const;
export const DEFAULT_REGISTRY_CONFIRMATIONS = 3 as const;
export const DEFAULT_MAX_BATCHES_PER_RUN = 20 as const;
export const MAX_BATCHES_PER_RUN = 1000 as const;
export const MAX_ISO_TIMESTAMP_SEC = 8_640_000_000_000 as const;
export const MAX_RANGE_SPLIT_ATTEMPTS = 12 as const;

const BLOCK_RANGE_ERROR_PATTERNS = [
  "block range",
  "limit exceeded",
  "too many blocks",
  "exceed maximum block",
  "max block range",
  "10 block range",
  "free tier plan",
  "query returned more than",
  "log response size",
  "response size exceeded",
] as const;

function collectErrorText(err: unknown): string {
  const parts: string[] = [];
  let current: unknown = err;
  for (let depth = 0; depth < 4 && current !== null && current !== undefined; depth += 1) {
    if (typeof current === "string") {
      parts.push(current);
      break;
    }
    if (typeof current === "object") {
      const record = current as Record<string, unknown>;
      if (typeof record["message"] === "string") {
        parts.push(record["message"]);
      }
      if (typeof record["shortMessage"] === "string") {
        parts.push(record["shortMessage"]);
      }
      if (typeof record["details"] === "string") {
        parts.push(record["details"]);
      }
      current = record["cause"];
    } else {
      break;
    }
  }
  return parts.join(" ").toLowerCase();
}

export function isBlockRangeLimitError(err: unknown): boolean {
  const text = collectErrorText(err);
  if (text.length === 0) {
    return false;
  }
  for (let i = 0; i < BLOCK_RANGE_ERROR_PATTERNS.length; i += 1) {
    const pattern = BLOCK_RANGE_ERROR_PATTERNS[i];
    if (pattern !== undefined && text.includes(pattern)) {
      return true;
    }
  }
  return false;
}

type SyncState =
  | "IDLE"
  | "LOAD_CHECKPOINT"
  | "FETCH_HEAD"
  | "SCAN_BATCH"
  | "DONE";

export interface OnchainProfile {
  agentId: string;
  agentKey: Bytes32;
  profileHash: Bytes32;
  registeredAt: number;
  updatedAt: number;
  exists: boolean;
}

export interface OnchainReport {
  reportHash: Bytes32;
  reportHashPrefixed: string | null;
  score: number;
  grade: Grade | null;
  gradeUint8: number;
  confidence: number;
  issuedAt: number;
  expiresAt: number;
  exists: boolean;
}

export interface RegistryIndexerOptions {
  registryAddress: EthereumAddress;
  storage: StorageAdapter;
  rpcUrl?: string;
  publicClient?: PublicClient;
  checkpointName?: string;
  startBlock?: number;
  confirmations?: number;
  maxBatchBlocks?: number;
  maxBatchesPerRun?: number;
  retryOptions?: RetryOptions;
  nowFn?: () => number;
}

export interface RegistrySyncSummary {
  fromBlock: number;
  toBlock: number;
  headBlock: number;
  batchesProcessed: number;
  eventsProcessed: number;
  agentRegisteredCount: number;
  agentUpdatedCount: number;
  reportAnchoredCount: number;
  reportCheckedCount: number;
  reportRevokedCount: number;
  lastCheckpointBlock: number;
}

export interface AnchorReportOnchainParams {
  agentKey: Bytes32;
  reportHash: string;
  score: number;
  grade: Grade;
  confidence: number;
  issuedAtSec: number;
  expiresAtSec: number;
  waitForReceipt?: boolean;
}

export interface AnchorReportOnchainResult {
  txHash: TxHash;
  blockNumber: number | null;
  anchor: OnchainAnchor | null;
}

export interface RevokeReportOnchainResult {
  txHash: TxHash;
  blockNumber: number | null;
}

export interface AttestorClientOptions {
  registryAddress: EthereumAddress;
  rpcUrl?: string;
  privateKey?: `0x${string}`;
  publicClient?: PublicClient;
  walletClient?: WalletClient;
  account?: Account;
  retryOptions?: RetryOptions;
  nowFn?: () => number;
}

function isoFromSec(timestampSec: number): string {
  assertPrecondition(
    Number.isFinite(timestampSec) &&
      timestampSec >= 0 &&
      timestampSec <= MAX_ISO_TIMESTAMP_SEC,
    "Unix timestamp out of valid ISO bounds",
    { timestampSec, max: MAX_ISO_TIMESTAMP_SEC }
  );
  return new Date(timestampSec * 1000).toISOString();
}

function normalizeRetryOptions(options?: RetryOptions): RetryOptions {
  const maxAttempts = options?.maxAttempts ?? MAX_RETRY_ATTEMPTS;
  assertPrecondition(
    Number.isInteger(maxAttempts) &&
      maxAttempts >= 1 &&
      maxAttempts <= MAX_RETRY_ATTEMPTS,
    "Retry maxAttempts out of bounds",
    { maxAttempts, bound: MAX_RETRY_ATTEMPTS }
  );
  return {
    maxAttempts,
    baseDelayMs: options?.baseDelayMs ?? 200,
    maxDelayMs: options?.maxDelayMs ?? 4000,
    shouldRetry: options?.shouldRetry,
    sleep: options?.sleep,
  };
}

export async function readOnchainProfile(
  publicClient: PublicClient,
  registryAddress: EthereumAddress,
  agentKey: Bytes32,
  retryOptions?: RetryOptions
): Promise<OnchainProfile> {
  const normalizedRegistry = EthereumAddressSchema.parse(registryAddress);
  const normalizedKey = Bytes32Schema.parse(agentKey);
  const retry = normalizeRetryOptions(retryOptions);

  const raw = await retryWithBackoff(
    () =>
      publicClient.readContract({
        address: normalizedRegistry,
        abi: STANDING_REGISTRY_ABI,
        functionName: "getProfile",
        args: [normalizedKey],
      }),
    retry
  );

  const profileHash = Bytes32Schema.parse(raw.profileHash);
  const registeredAt = Number(raw.registeredAt);
  const updatedAt = Number(raw.updatedAt);

  return {
    agentId: raw.agentId.toString(),
    agentKey: Bytes32Schema.parse(raw.agentKey),
    profileHash,
    registeredAt,
    updatedAt,
    exists: registeredAt > 0 && profileHash !== ZERO_BYTES32,
  };
}

export async function readOnchainReport(
  publicClient: PublicClient,
  registryAddress: EthereumAddress,
  agentKey: Bytes32,
  retryOptions?: RetryOptions
): Promise<OnchainReport> {
  const normalizedRegistry = EthereumAddressSchema.parse(registryAddress);
  const normalizedKey = Bytes32Schema.parse(agentKey);
  const retry = normalizeRetryOptions(retryOptions);

  const raw = await retryWithBackoff(
    () =>
      publicClient.readContract({
        address: normalizedRegistry,
        abi: STANDING_REGISTRY_ABI,
        functionName: "getReport",
        args: [normalizedKey],
      }),
    retry
  );

  const reportHash = Bytes32Schema.parse(raw.reportHash);
  const gradeUint8 = Number(raw.grade);
  const issuedAt = Number(raw.issuedAt);
  const expiresAt = Number(raw.expiresAt);
  const exists = issuedAt > 0 && reportHash !== ZERO_BYTES32;
  const grade: Grade | null = exists ? uint8ToGrade(gradeUint8) : null;
  const reportHashPrefixed = exists ? bytes32ToReportHash(reportHash) : null;

  return {
    reportHash,
    reportHashPrefixed,
    score: Number(raw.score),
    grade,
    gradeUint8,
    confidence: Number(raw.confidence),
    issuedAt,
    expiresAt,
    exists,
  };
}

export async function readFreshOnchainReport(
  publicClient: PublicClient,
  registryAddress: EthereumAddress,
  agentKey: Bytes32,
  retryOptions?: RetryOptions
): Promise<OnchainReport> {
  const normalizedRegistry = EthereumAddressSchema.parse(registryAddress);
  const normalizedKey = Bytes32Schema.parse(agentKey);
  const retry = normalizeRetryOptions(retryOptions);

  const raw = await retryWithBackoff(
    () =>
      publicClient.readContract({
        address: normalizedRegistry,
        abi: STANDING_REGISTRY_ABI,
        functionName: "getFreshReport",
        args: [normalizedKey],
      }),
    retry
  );

  const reportHash = Bytes32Schema.parse(raw.reportHash);
  const gradeUint8 = Number(raw.grade);
  const issuedAt = Number(raw.issuedAt);
  const expiresAt = Number(raw.expiresAt);
  assertPostcondition(
    issuedAt > 0 && reportHash !== ZERO_BYTES32,
    "getFreshReport returned empty report"
  );

  return {
    reportHash,
    reportHashPrefixed: bytes32ToReportHash(reportHash),
    score: Number(raw.score),
    grade: uint8ToGrade(gradeUint8),
    gradeUint8,
    confidence: Number(raw.confidence),
    issuedAt,
    expiresAt,
    exists: true,
  };
}

export async function readIsFresh(
  publicClient: PublicClient,
  registryAddress: EthereumAddress,
  agentKey: Bytes32,
  retryOptions?: RetryOptions
): Promise<boolean> {
  const normalizedRegistry = EthereumAddressSchema.parse(registryAddress);
  const normalizedKey = Bytes32Schema.parse(agentKey);
  const retry = normalizeRetryOptions(retryOptions);

  return retryWithBackoff(
    () =>
      publicClient.readContract({
        address: normalizedRegistry,
        abi: STANDING_REGISTRY_ABI,
        functionName: "isFresh",
        args: [normalizedKey],
      }),
    retry
  );
}

export class RegistryIndexer {
  private readonly registryAddress: EthereumAddress;
  private readonly storage: StorageAdapter;
  private readonly publicClient: PublicClient;
  private readonly checkpointName: string;
  private readonly startBlock: number;
  private readonly confirmations: number;
  private readonly maxBatchBlocks: number;
  private currentBatchBlocks: number;
  private readonly maxBatchesPerRun: number;
  private readonly retryOptions: RetryOptions;
  private readonly nowFn: () => number;

  public constructor(options: RegistryIndexerOptions) {
    const normalizedRegistry = EthereumAddressSchema.parse(
      options.registryAddress
    );
    const maxBatchBlocks = options.maxBatchBlocks ?? MAX_BATCH_BLOCKS;
    const maxBatchesPerRun =
      options.maxBatchesPerRun ?? DEFAULT_MAX_BATCHES_PER_RUN;
    const startBlock = options.startBlock ?? 0;
    const confirmations =
      options.confirmations ?? DEFAULT_REGISTRY_CONFIRMATIONS;

    assertPrecondition(
      Number.isInteger(maxBatchBlocks) &&
        maxBatchBlocks >= 1 &&
        maxBatchBlocks <= MAX_BATCH_BLOCKS,
      "RegistryIndexer maxBatchBlocks must be between 1 and MAX_BATCH_BLOCKS",
      { maxBatchBlocks, bound: MAX_BATCH_BLOCKS }
    );
    assertPrecondition(
      Number.isInteger(maxBatchesPerRun) &&
        maxBatchesPerRun >= 1 &&
        maxBatchesPerRun <= MAX_BATCHES_PER_RUN,
      "RegistryIndexer maxBatchesPerRun out of bounds",
      { maxBatchesPerRun, bound: MAX_BATCHES_PER_RUN }
    );
    assertPrecondition(
      Number.isInteger(startBlock) && startBlock >= 0,
      "startBlock must be non-negative integer"
    );
    assertPrecondition(
      Number.isInteger(confirmations) && confirmations >= 0 && confirmations <= 64,
      "confirmations must be between 0 and 64"
    );

    this.registryAddress = normalizedRegistry;
    this.storage = options.storage;
    this.publicClient =
      options.publicClient ??
      createBscPublicClient(options.rpcUrl ?? DEFAULT_BSC_RPC_URL);
    this.checkpointName =
      options.checkpointName ?? DEFAULT_REGISTRY_CHECKPOINT_NAME;
    this.startBlock = startBlock;
    this.confirmations = confirmations;
    this.maxBatchBlocks = maxBatchBlocks;
    this.currentBatchBlocks = maxBatchBlocks;
    this.maxBatchesPerRun = maxBatchesPerRun;
    this.retryOptions = normalizeRetryOptions(options.retryOptions);
    this.nowFn = options.nowFn ?? (() => Date.now());
  }

  public async readOnchainProfile(agentKey: Bytes32): Promise<OnchainProfile> {
    return readOnchainProfile(
      this.publicClient,
      this.registryAddress,
      agentKey,
      this.retryOptions
    );
  }

  public async readOnchainReport(agentKey: Bytes32): Promise<OnchainReport> {
    return readOnchainReport(
      this.publicClient,
      this.registryAddress,
      agentKey,
      this.retryOptions
    );
  }

  public async readFreshOnchainReport(
    agentKey: Bytes32
  ): Promise<OnchainReport> {
    return readFreshOnchainReport(
      this.publicClient,
      this.registryAddress,
      agentKey,
      this.retryOptions
    );
  }

  public async readIsFresh(agentKey: Bytes32): Promise<boolean> {
    return readIsFresh(
      this.publicClient,
      this.registryAddress,
      agentKey,
      this.retryOptions
    );
  }

  public async syncOnce(
    explicitHeadBlock?: number
  ): Promise<RegistrySyncSummary> {
    let state: SyncState = "IDLE";
    let checkpointBlock = this.startBlock;
    let cursorBlock = this.startBlock;
    let targetHead = 0;
    let initialFromBlock = this.startBlock;
    let lastProcessedBlock = this.startBlock;
    let batchesProcessed = 0;
    let eventsProcessed = 0;
    let agentRegisteredCount = 0;
    let agentUpdatedCount = 0;
    let reportAnchoredCount = 0;
    let reportCheckedCount = 0;
    let reportRevokedCount = 0;

    const maxStateTransitions = this.maxBatchesPerRun + 8;

    for (let step = 0; step < maxStateTransitions && state !== "DONE"; step += 1) {
      if (state === "IDLE") {
        state = "LOAD_CHECKPOINT";
        continue;
      }

      if (state === "LOAD_CHECKPOINT") {
        const checkpoint = this.storage.getIndexerCheckpoint(
          this.checkpointName
        );
        if (checkpoint !== null) {
          checkpointBlock = checkpoint.lastBlock;
          cursorBlock = checkpoint.lastBlock + 1;
        } else {
          checkpointBlock = this.startBlock > 0 ? this.startBlock - 1 : 0;
          cursorBlock = this.startBlock;
        }
        initialFromBlock = cursorBlock;
        lastProcessedBlock = checkpointBlock;
        state = "FETCH_HEAD";
        continue;
      }

      if (state === "FETCH_HEAD") {
        const rawHead =
          explicitHeadBlock !== undefined
            ? BigInt(explicitHeadBlock)
            : await retryWithBackoff(
                () => this.publicClient.getBlockNumber(),
                this.retryOptions
              );
        assertPrecondition(rawHead >= 0n, "Chain head block must be non-negative");
        const safeHead =
          rawHead >= BigInt(this.confirmations)
            ? rawHead - BigInt(this.confirmations)
            : 0n;
        targetHead = Number(safeHead);
        if (cursorBlock > targetHead) {
          state = "DONE";
        } else {
          state = "SCAN_BATCH";
        }
        continue;
      }

      if (state === "SCAN_BATCH") {
        if (batchesProcessed >= this.maxBatchesPerRun || cursorBlock > targetHead) {
          state = "DONE";
          continue;
        }

        let batchEnd = Math.min(
          targetHead,
          cursorBlock + this.currentBatchBlocks - 1
        );
        let rawLogs: Awaited<ReturnType<PublicClient["getLogs"]>> = [];
        let fetched = false;

        for (let attempt = 0; attempt < MAX_RANGE_SPLIT_ATTEMPTS; attempt += 1) {
          const batchSpan = batchEnd - cursorBlock + 1;
          assertPrecondition(
            batchSpan >= 1 && batchSpan <= MAX_BATCH_BLOCKS,
            "Registry scan batch exceeds MAX_BATCH_BLOCKS",
            { batchSpan, bound: MAX_BATCH_BLOCKS }
          );

          try {
            rawLogs = await retryWithBackoff(
              () =>
                this.publicClient.getLogs({
                  address: this.registryAddress,
                  fromBlock: BigInt(cursorBlock),
                  toBlock: BigInt(batchEnd),
                }),
              {
                ...this.retryOptions,
                shouldRetry: (err) => !isBlockRangeLimitError(err),
              }
            );
            fetched = true;
            break;
          } catch (err: unknown) {
            if (!isBlockRangeLimitError(err) || batchSpan <= 1) {
              throw err;
            }
            const nextSpan = Math.max(1, Math.floor(batchSpan / 2));
            this.currentBatchBlocks = Math.min(this.currentBatchBlocks, nextSpan);
            batchEnd = Math.min(targetHead, cursorBlock + nextSpan - 1);
          }
        }

        assertPostcondition(
          fetched,
          "Adaptive eth_getLogs scan exhausted range split attempts",
          { cursorBlock, batchEnd, currentBatchBlocks: this.currentBatchBlocks }
        );

        const parsedLogs = parseEventLogs({
          abi: STANDING_REGISTRY_ABI,
          logs: rawLogs,
          strict: true,
        });

        parsedLogs.sort((a, b) => {
          const blkA = a.blockNumber ?? 0n;
          const blkB = b.blockNumber ?? 0n;
          if (blkA !== blkB) {
            return blkA < blkB ? -1 : 1;
          }
          const txA = a.transactionIndex ?? 0;
          const txB = b.transactionIndex ?? 0;
          if (txA !== txB) {
            return txA - txB;
          }
          return (a.logIndex ?? 0) - (b.logIndex ?? 0);
        });

        const batchCounts = this.storage.runInTransaction(() => {
          let batchEvents = 0;
          let batchRegistered = 0;
          let batchUpdated = 0;
          let batchAnchored = 0;
          let batchChecked = 0;
          let batchRevoked = 0;

          for (let i = 0; i < parsedLogs.length; i += 1) {
            const log = parsedLogs[i];
            if (log === undefined) {
              continue;
            }
            const applied = this.applyParsedEvent(log);
            if (applied === "AgentRegistered") {
              batchRegistered += 1;
              batchEvents += 1;
            } else if (applied === "AgentUpdated") {
              batchUpdated += 1;
              batchEvents += 1;
            } else if (applied === "ReportAnchored") {
              batchAnchored += 1;
              batchEvents += 1;
            } else if (applied === "ReportChecked") {
              batchChecked += 1;
              batchEvents += 1;
            } else if (applied === "ReportRevoked") {
              batchRevoked += 1;
              batchEvents += 1;
            }
          }

          const nowIso = new Date(this.nowFn()).toISOString();
          this.storage.upsertIndexerCheckpoint({
            name: this.checkpointName,
            lastBlock: batchEnd,
            lastAt: nowIso,
          });

          return {
            batchEvents,
            batchRegistered,
            batchUpdated,
            batchAnchored,
            batchChecked,
            batchRevoked,
          };
        });

        eventsProcessed += batchCounts.batchEvents;
        agentRegisteredCount += batchCounts.batchRegistered;
        agentUpdatedCount += batchCounts.batchUpdated;
        reportAnchoredCount += batchCounts.batchAnchored;
        reportCheckedCount += batchCounts.batchChecked;
        reportRevokedCount += batchCounts.batchRevoked;
        lastProcessedBlock = batchEnd;
        cursorBlock = batchEnd + 1;
        batchesProcessed += 1;
      }
    }

    assertPostcondition(
      state === "DONE",
      "RegistryIndexer syncOnce did not reach DONE state"
    );

    return {
      fromBlock: initialFromBlock,
      toBlock: lastProcessedBlock,
      headBlock: targetHead,
      batchesProcessed,
      eventsProcessed,
      agentRegisteredCount,
      agentUpdatedCount,
      reportAnchoredCount,
      reportCheckedCount,
      reportRevokedCount,
      lastCheckpointBlock: lastProcessedBlock,
    };
  }

  private applyParsedEvent(
    log: ReturnType<typeof parseEventLogs<typeof STANDING_REGISTRY_ABI>>[number]
  ):
    | "AgentRegistered"
    | "AgentUpdated"
    | "ReportAnchored"
    | "ReportChecked"
    | "ReportRevoked"
    | null {
    const blockNumber = Number(log.blockNumber ?? 0n);
    const txHash =
      log.transactionHash !== null
        ? (log.transactionHash.toLowerCase() as TxHash)
        : (ZERO_BYTES32 as TxHash);
    const logIndex = log.logIndex ?? 0;
    const nowIso = new Date(this.nowFn()).toISOString();

    if (log.eventName === "AgentRegistered") {
      const principal = EthereumAddressSchema.parse(log.args.principal);
      const agentId = log.args.agentId.toString();
      const agentKey = Bytes32Schema.parse(log.args.agentKey);
      const profileHash = Bytes32Schema.parse(log.args.profileHash);
      const eventIso = isoFromSec(Number(log.args.timestamp));

      const existingAgent = this.storage.getAgentByAgentId(agentId);
      if (existingAgent === null) {
        this.storage.upsertAgent({
          id: generateId("agt"),
          agentId,
          address: principal,
          tokenUri: null,
          claimedAt: null,
          firstSeenBlock: blockNumber,
          status: "unclaimed",
          createdAt: eventIso,
          updatedAt: nowIso,
        });
      } else {
        this.storage.upsertAgent({
          ...existingAgent,
          firstSeenBlock:
            existingAgent.firstSeenBlock === 0
              ? blockNumber
              : Math.min(existingAgent.firstSeenBlock, blockNumber),
          updatedAt: nowIso,
        });
      }

      const existingFleet = this.storage.getFleetAgentByKey(agentKey);
      const profileChanged =
        existingFleet !== null && existingFleet.profileHash !== profileHash;
      this.storage.upsertFleetAgent({
        agentKey,
        agentId,
        principal,
        salt: existingFleet?.salt ?? ZERO_BYTES32,
        name: existingFleet?.name ?? "fleet-" + agentKey.slice(2, 10),
        description: existingFleet?.description ?? "",
        profileJson: profileChanged ? "{}" : (existingFleet?.profileJson ?? "{}"),
        profileHash,
        registerTxHash: txHash,
        registeredAt: existingFleet?.registeredAt ?? eventIso,
        updatedAt: eventIso,
        status: existingFleet?.status ?? "active",
      });

      return "AgentRegistered";
    }

    if (log.eventName === "AgentUpdated") {
      const principal = EthereumAddressSchema.parse(log.args.principal);
      const agentId = log.args.agentId.toString();
      const agentKey = Bytes32Schema.parse(log.args.agentKey);
      const profileHash = Bytes32Schema.parse(log.args.profileHash);
      const eventIso = isoFromSec(Number(log.args.timestamp));

      const existingFleet = this.storage.getFleetAgentByKey(agentKey);
      const profileChanged =
        existingFleet !== null && existingFleet.profileHash !== profileHash;
      this.storage.upsertFleetAgent({
        agentKey,
        agentId,
        principal,
        salt: existingFleet?.salt ?? ZERO_BYTES32,
        name: existingFleet?.name ?? "fleet-" + agentKey.slice(2, 10),
        description: existingFleet?.description ?? "",
        profileJson: profileChanged ? "{}" : (existingFleet?.profileJson ?? "{}"),
        profileHash,
        registerTxHash: existingFleet?.registerTxHash ?? null,
        registeredAt: existingFleet?.registeredAt ?? eventIso,
        updatedAt: eventIso,
        status: existingFleet?.status ?? "active",
      });

      return "AgentUpdated";
    }

    if (log.eventName === "ReportAnchored") {
      const agentKey = Bytes32Schema.parse(log.args.agentKey);
      const reportHashBytes = Bytes32Schema.parse(log.args.reportHash);
      const reportHashPrefixed = bytes32ToReportHash(reportHashBytes);
      const attached = this.storage.attachReportAnchorByHash(
        agentKey,
        reportHashPrefixed,
        {
          contract: this.registryAddress,
          txHash,
          blockNumber,
          agentKey,
        }
      );

      this.storage.insertAuditLog({
        id: generateId("aud"),
        actor: this.registryAddress,
        action: "report_anchored_indexed",
        targetType: "fleet_agent",
        targetId: agentKey,
        metadataJson: JSON.stringify({
          reportHash: reportHashPrefixed,
          attached,
          score: Number(log.args.score),
          grade: Number(log.args.grade),
          confidence: Number(log.args.confidence),
          issuedAt: Number(log.args.issuedAt),
          expiresAt: Number(log.args.expiresAt),
          txHash,
          blockNumber,
          logIndex,
        }),
        createdAt: nowIso,
      });

      return "ReportAnchored";
    }

    if (log.eventName === "ReportChecked") {
      const checkerAddress = EthereumAddressSchema.parse(log.args.account);
      const agentKey = Bytes32Schema.parse(log.args.agentKey);
      const reportHashBytes = Bytes32Schema.parse(log.args.reportHash);
      const reportHashPrefixed = bytes32ToReportHash(reportHashBytes);
      const checkedAt = isoFromSec(Number(log.args.timestamp));

      try {
        this.storage.insertReportCheck({
          id: generateId("chk"),
          agentKey,
          reportHash: reportHashPrefixed,
          checkerAddress,
          txHash,
          logIndex,
          blockNumber,
          checkedAt,
        });
      } catch (err: unknown) {
        if (!isStandingError(err) || err.code !== "REPLAY_DETECTED") {
          throw err;
        }
      }

      return "ReportChecked";
    }

    if (log.eventName === "ReportRevoked") {
      const agentKey = Bytes32Schema.parse(log.args.agentKey);
      const reportHashBytes = Bytes32Schema.parse(log.args.reportHash);
      const reportHashPrefixed = bytes32ToReportHash(reportHashBytes);
      const revokedAt = isoFromSec(Number(log.args.timestamp));

      this.storage.insertAuditLog({
        id: generateId("aud"),
        actor: this.registryAddress,
        action: "report_revoked_indexed",
        targetType: "fleet_agent",
        targetId: agentKey,
        metadataJson: JSON.stringify({
          reportHash: reportHashPrefixed,
          revokedAt,
          txHash,
          blockNumber,
          logIndex,
        }),
        createdAt: nowIso,
      });

      return "ReportRevoked";
    }

    return null;
  }
}

export class AttestorClient {
  private readonly registryAddress: EthereumAddress;
  private readonly publicClient: PublicClient;
  private readonly walletClient: WalletClient;
  private readonly account: Account;
  private readonly retryOptions: RetryOptions;
  private readonly nowFn: () => number;

  public constructor(options: AttestorClientOptions) {
    const normalizedRegistry = EthereumAddressSchema.parse(
      options.registryAddress
    );
    const rpcUrl = options.rpcUrl ?? DEFAULT_BSC_RPC_URL;
    const publicClient = options.publicClient ?? createBscPublicClient(rpcUrl);

    let account = options.account;
    if (account === undefined && options.privateKey !== undefined) {
      assertPrecondition(
        /^0x[0-9a-fA-F]{64}$/.test(options.privateKey),
        "Attestor privateKey must be 32-byte hex"
      );
      account = privateKeyToAccount(options.privateKey);
    }
    if (account === undefined) {
      throw new StandingError(
        "INVALID_INPUT",
        "AttestorClient requires either account or privateKey"
      );
    }

    const walletClient =
      options.walletClient ??
      createWalletClient({
        account,
        chain: bsc,
        transport: http(rpcUrl, {
          timeout: 20_000,
          retryCount: 0,
        }),
      });

    this.registryAddress = normalizedRegistry;
    this.publicClient = publicClient;
    this.walletClient = walletClient;
    this.account = account;
    this.retryOptions = normalizeRetryOptions(options.retryOptions);
    this.nowFn = options.nowFn ?? (() => Date.now());
  }

  public getAttestorAddress(): EthereumAddress {
    return EthereumAddressSchema.parse(this.account.address);
  }

  public async anchorReportOnchain(
    params: AnchorReportOnchainParams
  ): Promise<AnchorReportOnchainResult> {
    const agentKey = Bytes32Schema.parse(params.agentKey);
    assertPrecondition(agentKey !== ZERO_BYTES32, "agentKey must be non-zero");

    const reportHashBytes = reportHashToBytes32(params.reportHash);
    assertPrecondition(
      reportHashBytes !== ZERO_BYTES32,
      "reportHash must be non-zero"
    );

    assertPrecondition(
      Number.isInteger(params.score) &&
        params.score >= SCORE_MIN &&
        params.score <= SCORE_MAX,
      "Anchor score out of bounds",
      { score: params.score }
    );
    const expectedGrade = gradeForScore(params.score);
    assertPrecondition(
      params.grade === expectedGrade,
      "Anchor grade does not match score",
      { score: params.score, grade: params.grade, expectedGrade }
    );
    const gradeUint8 = gradeToUint8(params.grade);

    assertPrecondition(
      Number.isInteger(params.confidence) &&
        params.confidence >= CONFIDENCE_MIN &&
        params.confidence <= CONFIDENCE_MAX,
      "Anchor confidence out of bounds",
      { confidence: params.confidence }
    );

    const latestBlock = await retryWithBackoff(
      () => this.publicClient.getBlock({ blockTag: "latest" }),
      this.retryOptions
    );
    const chainNowSec = Number(latestBlock.timestamp);
    const localNowSec = Math.floor(this.nowFn() / 1000);
    const referenceNowSec =
      Number.isSafeInteger(chainNowSec) && chainNowSec > 0
        ? chainNowSec
        : localNowSec;

    assertPrecondition(
      Number.isInteger(params.issuedAtSec) &&
        params.issuedAtSec > 0 &&
        params.issuedAtSec <= referenceNowSec + 60,
      "Anchor issuedAt exceeds chain timestamp tolerance",
      { issuedAtSec: params.issuedAtSec, chainNowSec: referenceNowSec }
    );
    const effectiveIssuedAtSec = Math.min(params.issuedAtSec, referenceNowSec);

    assertPrecondition(
      Number.isInteger(params.expiresAtSec) &&
        params.expiresAtSec > referenceNowSec,
      "Anchor expiresAt must be in the future relative to chain timestamp",
      { expiresAtSec: params.expiresAtSec, chainNowSec: referenceNowSec }
    );
    const ttlSec = params.expiresAtSec - effectiveIssuedAtSec;
    assertPrecondition(
      ttlSec > 0 && ttlSec <= REPORT_TTL_SECONDS,
      "Anchor TTL exceeds REPORT_TTL_SECONDS (24h)",
      {
        ttlSec,
        bound: REPORT_TTL_SECONDS,
      }
    );

    const simulation = await retryWithBackoff(
      () =>
        this.publicClient.simulateContract({
          account: this.account,
          address: this.registryAddress,
          abi: STANDING_REGISTRY_ABI,
          functionName: "anchorReport",
          args: [
            agentKey,
            reportHashBytes,
            params.score,
            gradeUint8,
            params.confidence,
            BigInt(effectiveIssuedAtSec),
            BigInt(params.expiresAtSec),
          ],
        }),
      this.retryOptions
    );

    const txHash = (await this.walletClient.writeContract(
      simulation.request
    )) as TxHash;

    if (params.waitForReceipt === false) {
      return {
        txHash: txHash.toLowerCase() as TxHash,
        blockNumber: null,
        anchor: null,
      };
    }

    const receipt = await this.publicClient.waitForTransactionReceipt({
      hash: txHash,
      timeout: 60_000,
    });
    if (receipt.status !== "success") {
      throw new StandingError(
        "INTERNAL_ERROR",
        "On-chain anchorReport transaction reverted",
        { txHash }
      );
    }

    const blockNumber = Number(receipt.blockNumber);
    const anchor: OnchainAnchor = {
      contract: this.registryAddress,
      txHash: txHash.toLowerCase() as TxHash,
      blockNumber,
      agentKey,
    };

    return {
      txHash: anchor.txHash,
      blockNumber,
      anchor,
    };
  }

  public async anchorSignedReport(
    report: ReportV1,
    agentKey: Bytes32,
    waitForReceipt: boolean = true
  ): Promise<AnchorReportOnchainResult> {
    const issuedAtMs = Date.parse(report.issuedAt);
    const expiresAtMs = Date.parse(report.expiresAt);
    assertPrecondition(
      Number.isFinite(issuedAtMs) && Number.isFinite(expiresAtMs),
      "Invalid report issuedAt or expiresAt ISO timestamp"
    );

    return this.anchorReportOnchain({
      agentKey,
      reportHash: report.reportHash,
      score: report.score,
      grade: report.grade,
      confidence: report.confidence,
      issuedAtSec: Math.floor(issuedAtMs / 1000),
      expiresAtSec: Math.floor(expiresAtMs / 1000),
      waitForReceipt,
    });
  }

  public async revokeReportOnchain(
    agentKey: Bytes32,
    waitForReceipt: boolean = true
  ): Promise<RevokeReportOnchainResult> {
    const normalizedKey = Bytes32Schema.parse(agentKey);
    assertPrecondition(
      normalizedKey !== ZERO_BYTES32,
      "agentKey must be non-zero"
    );

    const simulation = await retryWithBackoff(
      () =>
        this.publicClient.simulateContract({
          account: this.account,
          address: this.registryAddress,
          abi: STANDING_REGISTRY_ABI,
          functionName: "revokeReport",
          args: [normalizedKey],
        }),
      this.retryOptions
    );

    const txHash = (await this.walletClient.writeContract(
      simulation.request
    )) as TxHash;

    if (!waitForReceipt) {
      return {
        txHash: txHash.toLowerCase() as TxHash,
        blockNumber: null,
      };
    }

    const receipt = await this.publicClient.waitForTransactionReceipt({
      hash: txHash,
      timeout: 60_000,
    });
    if (receipt.status !== "success") {
      throw new StandingError(
        "INTERNAL_ERROR",
        "On-chain revokeReport transaction reverted",
        { txHash }
      );
    }

    return {
      txHash: txHash.toLowerCase() as TxHash,
      blockNumber: Number(receipt.blockNumber),
    };
  }
}
