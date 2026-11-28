import {
  createPublicClient,
  http,
  parseAbiItem,
  type PublicClient,
} from "viem";
import { bsc } from "viem/chains";
import {
  AgentIdSchema,
  BINANCE_AGENT_ID_ABI,
  BINANCE_AGENT_ID_CONTRACT,
  EthereumAddressSchema,
  MAX_BATCH_BLOCKS,
  MAX_RETRY_ATTEMPTS,
  ZERO_ADDRESS,
  assertPostcondition,
  assertPrecondition,
  retryWithBackoff,
  type EthereumAddress,
  type ReasonCode,
  type RetryOptions,
} from "@standing/core";

export const DEFAULT_BSC_RPC_URL = "https://bsc-dataseed.binance.org" as const;
export const DEFAULT_MINT_SCAN_BATCHES = 200 as const;
export const MAX_MINT_SCAN_BATCHES = 2000 as const;

const TRANSFER_EVENT = parseAbiItem(
  "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)"
);

type ResolveState =
  | "INIT"
  | "CHECK_BALANCE"
  | "TRY_ENUMERABLE"
  | "SCAN_MINT_LOGS"
  | "DONE";

export interface AgentIdClientOptions {
  rpcUrl?: string;
  publicClient?: PublicClient;
  contractAddress?: EthereumAddress;
  maxBatchBlocks?: number;
  maxMintScanBatches?: number;
  retryOptions?: RetryOptions;
}

export interface ResolveAgentIdOptions {
  fromBlock?: bigint;
  toBlock?: bigint;
  maxScanBatches?: number;
}

export interface AgentIdResolutionResult {
  found: boolean;
  agentId: string | null;
  balance: bigint;
  multipleTokens: boolean;
  reasonCode: ReasonCode | null;
  source: "balance_zero" | "enumerable" | "mint_logs" | "not_found";
  firstSeenBlock: number | null;
  tokenUri: string | null;
}

export interface AgentOwnershipVerificationResult {
  verified: boolean;
  balance: bigint;
  multipleTokens: boolean;
  reasonCode: ReasonCode | null;
  owner: EthereumAddress | null;
}

export function createBscPublicClient(
  rpcUrl: string = DEFAULT_BSC_RPC_URL
): PublicClient {
  assertPrecondition(
    rpcUrl.trim().length > 0,
    "BSC RPC URL must not be empty"
  );
  return createPublicClient({
    chain: bsc,
    transport: http(rpcUrl, {
      timeout: 15_000,
      retryCount: 0,
    }),
  });
}

function normalizeRetryOptions(options?: RetryOptions): RetryOptions {
  const maxAttempts = options?.maxAttempts ?? MAX_RETRY_ATTEMPTS;
  assertPrecondition(
    Number.isInteger(maxAttempts) &&
      maxAttempts >= 1 &&
      maxAttempts <= MAX_RETRY_ATTEMPTS,
    "maxAttempts must be within retry bounds",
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

export class AgentIdClient {
  private readonly publicClient: PublicClient;
  private readonly contractAddress: EthereumAddress;
  private readonly maxBatchBlocks: number;
  private readonly maxMintScanBatches: number;
  private readonly retryOptions: RetryOptions;

  public constructor(options: AgentIdClientOptions = {}) {
    const rawContract = options.contractAddress ?? BINANCE_AGENT_ID_CONTRACT;
    const parsedContract = EthereumAddressSchema.parse(rawContract);
    const batchBlocks = options.maxBatchBlocks ?? MAX_BATCH_BLOCKS;
    const scanBatches = options.maxMintScanBatches ?? DEFAULT_MINT_SCAN_BATCHES;

    assertPrecondition(
      Number.isInteger(batchBlocks) &&
        batchBlocks >= 1 &&
        batchBlocks <= MAX_BATCH_BLOCKS,
      "maxBatchBlocks must be between 1 and MAX_BATCH_BLOCKS",
      { batchBlocks, bound: MAX_BATCH_BLOCKS }
    );
    assertPrecondition(
      Number.isInteger(scanBatches) &&
        scanBatches >= 1 &&
        scanBatches <= MAX_MINT_SCAN_BATCHES,
      "maxMintScanBatches out of bounds",
      { scanBatches, bound: MAX_MINT_SCAN_BATCHES }
    );

    this.publicClient =
      options.publicClient ??
      createBscPublicClient(options.rpcUrl ?? DEFAULT_BSC_RPC_URL);
    this.contractAddress = parsedContract;
    this.maxBatchBlocks = batchBlocks;
    this.maxMintScanBatches = scanBatches;
    this.retryOptions = normalizeRetryOptions(options.retryOptions);
  }

  public getContractAddress(): EthereumAddress {
    return this.contractAddress;
  }

  public async readBalance(address: EthereumAddress): Promise<bigint> {
    const normalized = EthereumAddressSchema.parse(address);
    const balance = await retryWithBackoff(
      () =>
        this.publicClient.readContract({
          address: this.contractAddress,
          abi: BINANCE_AGENT_ID_ABI,
          functionName: "balanceOf",
          args: [normalized],
        }),
      this.retryOptions
    );
    assertPostcondition(balance >= 0n, "ERC-721 balanceOf must be non-negative");
    return balance;
  }

  public async readOwnerOf(agentId: string): Promise<EthereumAddress | null> {
    const parsedId = AgentIdSchema.parse(agentId);
    const tokenId = BigInt(parsedId);
    try {
      const owner = await retryWithBackoff(
        () =>
          this.publicClient.readContract({
            address: this.contractAddress,
            abi: BINANCE_AGENT_ID_ABI,
            functionName: "ownerOf",
            args: [tokenId],
          }),
        {
          ...this.retryOptions,
          shouldRetry: (err) => !isContractRevertError(err),
        }
      );
      return EthereumAddressSchema.parse(owner);
    } catch (err: unknown) {
      if (isContractRevertError(err)) {
        return null;
      }
      throw err;
    }
  }

  public async readTokenUri(agentId: string): Promise<string | null> {
    const parsedId = AgentIdSchema.parse(agentId);
    const tokenId = BigInt(parsedId);
    try {
      const uri = await retryWithBackoff(
        () =>
          this.publicClient.readContract({
            address: this.contractAddress,
            abi: BINANCE_AGENT_ID_ABI,
            functionName: "tokenURI",
            args: [tokenId],
          }),
        {
          ...this.retryOptions,
          shouldRetry: (err) => !isContractRevertError(err),
        }
      );
      return typeof uri === "string" && uri.length > 0 ? uri : null;
    } catch {
      return null;
    }
  }

  public async verifyAgentOwnership(
    address: EthereumAddress,
    agentId: string
  ): Promise<AgentOwnershipVerificationResult> {
    const normalizedAddress = EthereumAddressSchema.parse(address);
    const normalizedAgentId = AgentIdSchema.parse(agentId);

    const balance = await this.readBalance(normalizedAddress);
    const multipleTokens = balance > 1n;
    const reasonCode: ReasonCode | null = multipleTokens
      ? "IDENTITY_MULTIPLE"
      : null;

    if (balance === 0n) {
      return {
        verified: false,
        balance,
        multipleTokens: false,
        reasonCode: null,
        owner: null,
      };
    }

    const owner = await this.readOwnerOf(normalizedAgentId);
    const verified = owner !== null && owner === normalizedAddress;

    if (verified) {
      assertPostcondition(
        balance > 0n && owner === normalizedAddress,
        "Verified ownership invariant failed"
      );
    }

    return {
      verified,
      balance,
      multipleTokens,
      reasonCode,
      owner,
    };
  }

  public async resolveAgentId(
    address: EthereumAddress,
    options: ResolveAgentIdOptions = {}
  ): Promise<AgentIdResolutionResult> {
    const normalizedAddress = EthereumAddressSchema.parse(address);
    const maxBatches = options.maxScanBatches ?? this.maxMintScanBatches;
    assertPrecondition(
      Number.isInteger(maxBatches) &&
        maxBatches >= 1 &&
        maxBatches <= MAX_MINT_SCAN_BATCHES,
      "maxScanBatches out of bounds",
      { maxBatches, bound: MAX_MINT_SCAN_BATCHES }
    );

    let state: ResolveState = "INIT";
    let balance = 0n;
    let multipleTokens = false;
    let reasonCode: ReasonCode | null = null;
    let result: AgentIdResolutionResult | null = null;

    for (let step = 0; step < 8 && state !== "DONE"; step += 1) {
      if (state === "INIT") {
        state = "CHECK_BALANCE";
        continue;
      }

      if (state === "CHECK_BALANCE") {
        balance = await this.readBalance(normalizedAddress);
        multipleTokens = balance > 1n;
        reasonCode = multipleTokens ? "IDENTITY_MULTIPLE" : null;
        if (balance === 0n) {
          result = {
            found: false,
            agentId: null,
            balance: 0n,
            multipleTokens: false,
            reasonCode: null,
            source: "balance_zero",
            firstSeenBlock: null,
            tokenUri: null,
          };
          state = "DONE";
        } else {
          state = "TRY_ENUMERABLE";
        }
        continue;
      }

      if (state === "TRY_ENUMERABLE") {
        const enumerableTokenId = await this.tryTokenOfOwnerByIndex(
          normalizedAddress
        );
        if (enumerableTokenId !== null) {
          const agentId = enumerableTokenId.toString();
          const owner = await this.readOwnerOf(agentId);
          if (owner === normalizedAddress) {
            const tokenUri = await this.readTokenUri(agentId);
            result = {
              found: true,
              agentId,
              balance,
              multipleTokens,
              reasonCode,
              source: "enumerable",
              firstSeenBlock: null,
              tokenUri,
            };
            state = "DONE";
            continue;
          }
        }
        state = "SCAN_MINT_LOGS";
        continue;
      }

      if (state === "SCAN_MINT_LOGS") {
        const mintMatch = await this.scanMintTransferLogs(
          normalizedAddress,
          options.fromBlock,
          options.toBlock,
          maxBatches
        );
        if (mintMatch !== null) {
          const owner = await this.readOwnerOf(mintMatch.agentId);
          if (owner === normalizedAddress) {
            const tokenUri = await this.readTokenUri(mintMatch.agentId);
            result = {
              found: true,
              agentId: mintMatch.agentId,
              balance,
              multipleTokens,
              reasonCode,
              source: "mint_logs",
              firstSeenBlock: mintMatch.blockNumber,
              tokenUri,
            };
            state = "DONE";
            continue;
          }
        }
        result = {
          found: false,
          agentId: null,
          balance,
          multipleTokens,
          reasonCode,
          source: "not_found",
          firstSeenBlock: null,
          tokenUri: null,
        };
        state = "DONE";
      }
    }

    assertPostcondition(
      state === "DONE" && result !== null,
      "Agent ID resolution state machine did not terminate cleanly"
    );
    return result;
  }

  private async tryTokenOfOwnerByIndex(
    address: EthereumAddress
  ): Promise<bigint | null> {
    try {
      const tokenId = await retryWithBackoff(
        () =>
          this.publicClient.readContract({
            address: this.contractAddress,
            abi: BINANCE_AGENT_ID_ABI,
            functionName: "tokenOfOwnerByIndex",
            args: [address, 0n],
          }),
        {
          ...this.retryOptions,
          shouldRetry: (err) => !isContractRevertError(err),
        }
      );
      return tokenId >= 0n ? tokenId : null;
    } catch {
      return null;
    }
  }

  private async scanMintTransferLogs(
    address: EthereumAddress,
    explicitFromBlock: bigint | undefined,
    explicitToBlock: bigint | undefined,
    maxBatches: number
  ): Promise<{ agentId: string; blockNumber: number } | null> {
    const headBlock =
      explicitToBlock ??
      (await retryWithBackoff(
        () => this.publicClient.getBlockNumber(),
        this.retryOptions
      ));
    assertPrecondition(headBlock >= 0n, "Head block must be non-negative");

    const batchSpan = BigInt(this.maxBatchBlocks);
    const maxSpan = batchSpan * BigInt(maxBatches);
    const minAllowedFrom = headBlock >= maxSpan ? headBlock - maxSpan + 1n : 0n;
    const floorBlock =
      explicitFromBlock !== undefined
        ? explicitFromBlock > minAllowedFrom
          ? explicitFromBlock
          : minAllowedFrom
        : minAllowedFrom;

    if (floorBlock > headBlock) {
      return null;
    }

    let earliestMatch: {
      agentId: string;
      blockNumber: bigint;
      logIndex: number;
    } | null = null;

    let cursorEnd = headBlock;
    for (let batch = 0; batch < maxBatches && cursorEnd >= floorBlock; batch += 1) {
      const candidateStart =
        cursorEnd + 1n > batchSpan ? cursorEnd - batchSpan + 1n : 0n;
      const batchStart =
        candidateStart < floorBlock ? floorBlock : candidateStart;
      const blockCount = cursorEnd - batchStart + 1n;
      assertPrecondition(
        blockCount >= 1n && blockCount <= BigInt(MAX_BATCH_BLOCKS),
        "Mint log scan batch exceeds MAX_BATCH_BLOCKS",
        { blockCount: Number(blockCount), bound: MAX_BATCH_BLOCKS }
      );

      const logs = await retryWithBackoff(
        () =>
          this.publicClient.getLogs({
            address: this.contractAddress,
            event: TRANSFER_EVENT,
            args: {
              from: ZERO_ADDRESS,
              to: address,
            },
            fromBlock: batchStart,
            toBlock: cursorEnd,
          }),
        this.retryOptions
      );

      for (let i = 0; i < logs.length; i += 1) {
        const log = logs[i];
        if (log === undefined) {
          continue;
        }
        const tokenId = log.args.tokenId;
        const blockNumber = log.blockNumber;
        if (tokenId === undefined || blockNumber === null) {
          continue;
        }
        const logIndex = log.logIndex ?? 0;
        if (
          earliestMatch === null ||
          blockNumber < earliestMatch.blockNumber ||
          (blockNumber === earliestMatch.blockNumber &&
            logIndex < earliestMatch.logIndex)
        ) {
          earliestMatch = {
            agentId: tokenId.toString(),
            blockNumber,
            logIndex,
          };
        }
      }

      if (batchStart === 0n || batchStart <= floorBlock) {
        break;
      }
      cursorEnd = batchStart - 1n;
    }

    if (earliestMatch === null) {
      return null;
    }

    return {
      agentId: earliestMatch.agentId,
      blockNumber: Number(earliestMatch.blockNumber),
    };
  }
}

function isContractRevertError(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false;
  }
  const text = (err.name + " " + err.message).toLowerCase();
  return (
    text.includes("revert") ||
    text.includes("execution reverted") ||
    text.includes("contractfunctionexecutionerror") ||
    text.includes("contractfunctionzerodataerror") ||
    text.includes("nonexistent token")
  );
}

export async function resolveAgentId(
  address: EthereumAddress,
  options: AgentIdClientOptions & ResolveAgentIdOptions = {}
): Promise<AgentIdResolutionResult> {
  const client = new AgentIdClient(options);
  return client.resolveAgentId(address, {
    fromBlock: options.fromBlock,
    toBlock: options.toBlock,
    maxScanBatches: options.maxScanBatches,
  });
}

export async function verifyAgentOwnership(
  address: EthereumAddress,
  agentId: string,
  options: AgentIdClientOptions = {}
): Promise<AgentOwnershipVerificationResult> {
  const client = new AgentIdClient(options);
  return client.verifyAgentOwnership(address, agentId);
}
