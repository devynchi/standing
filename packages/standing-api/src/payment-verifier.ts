import {
  createPublicClient,
  decodeEventLog,
  http,
  type Hex,
  type Log,
  type TransactionReceipt,
} from "viem";
import { bsc } from "viem/chains";
import {
  BSC_CHAIN_ID,
  BSC_USDT_CONTRACT,
  ERC20_TRANSFER_ABI,
  MIN_PAYMENT_CONFIRMATIONS,
  PAYMENT_MAX_AGE_SECONDS,
  PaymentProofSchema,
  StandingError,
  X402ChallengeSchema,
  assertPrecondition,
  generateId,
  type EthereumAddress,
  type PaymentProof,
  type PaymentRecord,
  type ReportPurchaseRecord,
  type StorageAdapter,
  type X402Challenge,
} from "@standing/core";
import { REPORT_PAYER_RATE_LIMIT_MAX } from "./auth.js";

const MAX_PAYMENT_HEADER_LENGTH = 4096;
const MAX_RECEIPT_LOGS = 500;
const MAX_FUTURE_BLOCK_DRIFT_SECONDS = 60;
const DAY_MS = 86_400_000;

export function buildX402Challenge(
  resource: string,
  priceUnits: string,
  payTo: EthereumAddress,
  reportId?: string
): X402Challenge {
  assertPrecondition(resource.length > 0 && resource.length <= 512, "Invalid x402 resource");
  assertPrecondition(/^\d+$/.test(priceUnits) && BigInt(priceUnits) > 0n, "Invalid x402 priceUnits");

  return X402ChallengeSchema.parse({
    x402Version: 1,
    accepts: [
      {
        scheme: "exact",
        network: "bsc",
        maxAmountRequired: priceUnits,
        resource,
        description: "Standing Agent Credit Report",
        mimeType: "application/json",
        payTo: payTo.toLowerCase(),
        maxTimeoutSeconds: 300,
        asset: BSC_USDT_CONTRACT.toLowerCase(),
        extra: {
          name: "USDT",
          version: "1",
          ...(reportId !== undefined ? { reportId } : {}),
        },
      },
    ],
  });
}

export function parsePaymentProofHeader(rawHeader: string): PaymentProof {
  const trimmed = rawHeader.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_PAYMENT_HEADER_LENGTH) {
    throw new StandingError("INVALID_INPUT", "Invalid X-PAYMENT header length");
  }

  let decodedUtf8: string;
  try {
    const normalized = trimmed.replace(/-/g, "+").replace(/_/g, "/");
    const padLen = (4 - (normalized.length % 4)) % 4;
    decodedUtf8 = Buffer.from(normalized + "=".repeat(padLen), "base64").toString("utf8");
  } catch {
    throw new StandingError("INVALID_INPUT", "Malformed base64 payment proof");
  }

  let rawJson: unknown;
  try {
    rawJson = JSON.parse(decodedUtf8);
  } catch {
    throw new StandingError("INVALID_INPUT", "Malformed JSON payment proof");
  }

  const parsed = PaymentProofSchema.safeParse(rawJson);
  if (!parsed.success) {
    throw new StandingError("INVALID_INPUT", "Invalid payment proof schema", {
      issues: parsed.error.issues,
    });
  }
  return parsed.data;
}

export interface PaymentVerificationRequest {
  proofHeader: string;
  reportId: string;
  requiredPriceUnits: string;
  payTo: EthereumAddress;
  requiredAsset?: EthereumAddress;
  source?: string;
  nowMs?: number;
}

export interface PaymentVerificationResult {
  payment: PaymentRecord;
  purchase: ReportPurchaseRecord;
  confirmations: number;
}

export interface PaymentVerifier {
  verifyAndRecordPayment(
    request: PaymentVerificationRequest
  ): Promise<PaymentVerificationResult>;
}

export interface BscPaymentRpcClient {
  getChainId(): Promise<number>;
  getBlockNumber(): Promise<bigint>;
  getTransactionReceipt(args: { hash: Hex }): Promise<TransactionReceipt>;
  getBlock(args: { blockNumber: bigint }): Promise<{ timestamp: bigint }>;
}

function logPaymentFailure(
  storage: StorageAdapter,
  reason: string,
  metadata: Record<string, unknown>,
  nowIso: string
): void {
  try {
    storage.insertAuditLog({
      id: generateId("aud"),
      actor: "x402-verifier",
      action: "payment_verification_failed",
      targetType: "payment",
      targetId: String(metadata["txHash"] ?? metadata["reportId"] ?? "unknown"),
      metadataJson: JSON.stringify({ reason, ...metadata }),
      createdAt: nowIso,
    });
  } catch {
  }
}

function findMatchingTransferLog(
  logs: readonly Log[],
  expectedAsset: EthereumAddress,
  expectedFrom: EthereumAddress,
  expectedTo: EthereumAddress,
  minAmount: bigint
): { amount: bigint; from: EthereumAddress; to: EthereumAddress } | null {
  const limit = Math.min(logs.length, MAX_RECEIPT_LOGS);
  const assetLower = expectedAsset.toLowerCase();
  const fromLower = expectedFrom.toLowerCase();
  const toLower = expectedTo.toLowerCase();

  for (let i = 0; i < limit; i += 1) {
    const log = logs[i];
    if (log === undefined) {
      continue;
    }
    if (log.address.toLowerCase() !== assetLower) {
      continue;
    }
    try {
      const decoded = decodeEventLog({
        abi: ERC20_TRANSFER_ABI,
        data: log.data,
        topics: log.topics,
      });
      if (decoded.eventName !== "Transfer") {
        continue;
      }
      const args = decoded.args as {
        from?: `0x${string}`;
        to?: `0x${string}`;
        value?: bigint;
      };
      if (
        args.from === undefined ||
        args.to === undefined ||
        args.value === undefined
      ) {
        continue;
      }
      if (
        args.from.toLowerCase() === fromLower &&
        args.to.toLowerCase() === toLower &&
        args.value >= minAmount
      ) {
        return {
          amount: args.value,
          from: args.from.toLowerCase() as EthereumAddress,
          to: args.to.toLowerCase() as EthereumAddress,
        };
      }
    } catch {
      continue;
    }
  }
  return null;
}

export class BscOnchainPaymentVerifier implements PaymentVerifier {
  private readonly storage: StorageAdapter;
  private readonly rpcClient: BscPaymentRpcClient;
  private readonly resolvePayerAgentId?: (
    payer: EthereumAddress
  ) => Promise<string | null>;

  public constructor(params: {
    storage: StorageAdapter;
    bscRpcUrl?: string;
    rpcClient?: BscPaymentRpcClient;
    resolvePayerAgentId?: (payer: EthereumAddress) => Promise<string | null>;
  }) {
    this.storage = params.storage;
    this.resolvePayerAgentId = params.resolvePayerAgentId;
    if (params.rpcClient !== undefined) {
      this.rpcClient = params.rpcClient;
    } else {
      assertPrecondition(
        params.bscRpcUrl !== undefined && params.bscRpcUrl.length > 0,
        "bscRpcUrl or rpcClient is required"
      );
      const client = createPublicClient({
        chain: bsc,
        transport: http(params.bscRpcUrl),
      });
      this.rpcClient = {
        getChainId: () => client.getChainId(),
        getBlockNumber: () => client.getBlockNumber(),
        getTransactionReceipt: (args) => client.getTransactionReceipt(args),
        getBlock: (args) => client.getBlock(args),
      };
    }
  }

  public async verifyAndRecordPayment(
    request: PaymentVerificationRequest
  ): Promise<PaymentVerificationResult> {
    const nowMs = request.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const requiredAsset = (
      request.requiredAsset ?? BSC_USDT_CONTRACT
    ).toLowerCase() as EthereumAddress;
    const payTo = request.payTo.toLowerCase() as EthereumAddress;
    const requiredAmount = BigInt(request.requiredPriceUnits);

    let proof: PaymentProof;
    try {
      proof = parsePaymentProofHeader(request.proofHeader);
    } catch (err: unknown) {
      logPaymentFailure(
        this.storage,
        "MALFORMED_PAYMENT_PROOF",
        { reportId: request.reportId },
        nowIso
      );
      throw err;
    }

    if (proof.chainId !== undefined && proof.chainId !== BSC_CHAIN_ID) {
      logPaymentFailure(
        this.storage,
        "WRONG_CHAIN_ID",
        { txHash: proof.txHash, chainId: proof.chainId },
        nowIso
      );
      throw new StandingError("INVALID_INPUT", "Payment proof chainId must be 56 (BSC)");
    }

    if (proof.asset.toLowerCase() !== requiredAsset) {
      logPaymentFailure(
        this.storage,
        "WRONG_PAYMENT_ASSET",
        { txHash: proof.txHash, asset: proof.asset, requiredAsset },
        nowIso
      );
      throw new StandingError("INVALID_INPUT", "Payment asset does not match BSC USDT");
    }

    if (proof.payTo !== undefined && proof.payTo.toLowerCase() !== payTo) {
      logPaymentFailure(
        this.storage,
        "WRONG_PAY_TO",
        { txHash: proof.txHash, payTo: proof.payTo, expected: payTo },
        nowIso
      );
      throw new StandingError("INVALID_INPUT", "Payment recipient does not match treasury");
    }

    if (BigInt(proof.amount) < requiredAmount) {
      logPaymentFailure(
        this.storage,
        "INSUFFICIENT_DECLARED_AMOUNT",
        { txHash: proof.txHash, amount: proof.amount, required: request.requiredPriceUnits },
        nowIso
      );
      throw new StandingError("PAYMENT_REQUIRED", "Payment amount is below report price");
    }

    if (
      this.storage.getPaymentByTxHash(proof.txHash) !== null ||
      this.storage.getReportPurchaseByTxHash(proof.txHash) !== null
    ) {
      logPaymentFailure(
        this.storage,
        "TX_REPLAY_DETECTED",
        { txHash: proof.txHash, payer: proof.payer },
        nowIso
      );
      throw new StandingError("REPLAY_DETECTED", "Payment transaction hash already used", {
        txHash: proof.txHash,
      });
    }

    const sinceIso = new Date(nowMs - DAY_MS).toISOString();
    const dailyCount = this.storage.countReportPurchasesByPayerSince(
      proof.payer,
      sinceIso
    );
    if (dailyCount >= REPORT_PAYER_RATE_LIMIT_MAX) {
      logPaymentFailure(
        this.storage,
        "PAYER_DAILY_LIMIT_EXCEEDED",
        { txHash: proof.txHash, payer: proof.payer, dailyCount },
        nowIso
      );
      throw new StandingError(
        "RATE_LIMITED",
        "Daily paid report limit reached for payer address",
        { maxPerDay: REPORT_PAYER_RATE_LIMIT_MAX }
      );
    }

    const chainId = await this.rpcClient.getChainId();
    if (chainId !== BSC_CHAIN_ID) {
      logPaymentFailure(
        this.storage,
        "RPC_WRONG_CHAIN",
        { txHash: proof.txHash, rpcChainId: chainId },
        nowIso
      );
      throw new StandingError("INTERNAL_ERROR", "Configured RPC is not BSC mainnet (chainId 56)");
    }

    let receipt: TransactionReceipt;
    try {
      receipt = await this.rpcClient.getTransactionReceipt({ hash: proof.txHash });
    } catch {
      logPaymentFailure(
        this.storage,
        "RECEIPT_NOT_FOUND",
        { txHash: proof.txHash },
        nowIso
      );
      throw new StandingError("PAYMENT_REQUIRED", "Transaction receipt not found on BSC");
    }

    if (receipt.status !== "success") {
      logPaymentFailure(
        this.storage,
        "TX_REVERTED",
        { txHash: proof.txHash, status: receipt.status },
        nowIso
      );
      throw new StandingError("PAYMENT_REQUIRED", "Payment transaction did not succeed");
    }

    const latestBlock = await this.rpcClient.getBlockNumber();
    const confirmations =
      latestBlock >= receipt.blockNumber
        ? Number(latestBlock - receipt.blockNumber) + 1
        : 0;
    if (confirmations < MIN_PAYMENT_CONFIRMATIONS) {
      logPaymentFailure(
        this.storage,
        "INSUFFICIENT_CONFIRMATIONS",
        { txHash: proof.txHash, confirmations, required: MIN_PAYMENT_CONFIRMATIONS },
        nowIso
      );
      throw new StandingError(
        "PAYMENT_REQUIRED",
        "Payment transaction has fewer than 3 confirmations",
        { confirmations, required: MIN_PAYMENT_CONFIRMATIONS }
      );
    }

    const block = await this.rpcClient.getBlock({ blockNumber: receipt.blockNumber });
    const blockTsSec = Number(block.timestamp);
    const nowSec = Math.floor(nowMs / 1000);
    if (
      nowSec - blockTsSec > PAYMENT_MAX_AGE_SECONDS ||
      blockTsSec - nowSec > MAX_FUTURE_BLOCK_DRIFT_SECONDS
    ) {
      logPaymentFailure(
        this.storage,
        "PAYMENT_TIMESTAMP_OUT_OF_WINDOW",
        { txHash: proof.txHash, blockTsSec, nowSec },
        nowIso
      );
      throw new StandingError(
        "PAYMENT_REQUIRED",
        "Payment transaction timestamp is outside the 10-minute verification window"
      );
    }

    const transfer = findMatchingTransferLog(
      receipt.logs,
      requiredAsset,
      proof.payer,
      payTo,
      requiredAmount
    );
    if (transfer === null) {
      logPaymentFailure(
        this.storage,
        "MATCHING_TRANSFER_LOG_NOT_FOUND",
        { txHash: proof.txHash, payer: proof.payer, payTo, requiredAsset },
        nowIso
      );
      throw new StandingError(
        "PAYMENT_REQUIRED",
        "No matching BSC USDT Transfer event found to treasury from payer"
      );
    }

    let payerAgentId = this.storage.getAgentByAddress(transfer.from)?.agentId ?? null;
    if (payerAgentId === null && this.resolvePayerAgentId !== undefined) {
      payerAgentId = await this.resolvePayerAgentId(transfer.from);
    }

    const recorded = this.storage.recordPaymentAndReportPurchase({
      payment: {
        id: generateId("pay"),
        txHash: proof.txHash,
        chainId: BSC_CHAIN_ID,
        asset: requiredAsset,
        fromAddress: transfer.from,
        toAddress: transfer.to,
        amount: transfer.amount.toString(),
        blockNumber: Number(receipt.blockNumber),
        timestamp: new Date(blockTsSec * 1000).toISOString(),
        source: request.source ?? "x402",
        agentId: payerAgentId,
      },
      purchase: {
        id: generateId("pur"),
        reportId: request.reportId,
        payerAddress: transfer.from,
        txHash: proof.txHash,
        amount: transfer.amount.toString(),
        purchasedAt: nowIso,
      },
    });

    return {
      payment: recorded.payment,
      purchase: recorded.purchase,
      confirmations,
    };
  }
}

export interface PluggablePaymentVerificationData {
  verified: boolean;
  reason?: string;
  blockNumber: number;
  blockTimestampSec: number;
  confirmations: number;
  chainId: number;
  asset: EthereumAddress;
  from: EthereumAddress;
  to: EthereumAddress;
  amount: string;
  payerAgentId: string | null;
}

export type PluggablePaymentAdapter = (
  proof: PaymentProof,
  request: PaymentVerificationRequest
) => Promise<PluggablePaymentVerificationData>;

export class PluggablePaymentVerifier implements PaymentVerifier {
  private readonly storage: StorageAdapter;
  private readonly adapter: PluggablePaymentAdapter;

  public constructor(params: {
    storage: StorageAdapter;
    adapter: PluggablePaymentAdapter;
    nodeEnv?: string;
  }) {
    const env = params.nodeEnv ?? process.env["NODE_ENV"] ?? "development";
    if (env === "production") {
      throw new StandingError(
        "INTERNAL_ERROR",
        "PluggablePaymentVerifier is disabled in production"
      );
    }
    this.storage = params.storage;
    this.adapter = params.adapter;
  }

  public async verifyAndRecordPayment(
    request: PaymentVerificationRequest
  ): Promise<PaymentVerificationResult> {
    const nowMs = request.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const requiredAsset = (
      request.requiredAsset ?? BSC_USDT_CONTRACT
    ).toLowerCase() as EthereumAddress;
    const payTo = request.payTo.toLowerCase() as EthereumAddress;
    const requiredAmount = BigInt(request.requiredPriceUnits);

    const proof = parsePaymentProofHeader(request.proofHeader);

    if (
      this.storage.getPaymentByTxHash(proof.txHash) !== null ||
      this.storage.getReportPurchaseByTxHash(proof.txHash) !== null
    ) {
      throw new StandingError("REPLAY_DETECTED", "Payment transaction hash already used", {
        txHash: proof.txHash,
      });
    }

    const sinceIso = new Date(nowMs - DAY_MS).toISOString();
    const dailyCount = this.storage.countReportPurchasesByPayerSince(
      proof.payer,
      sinceIso
    );
    if (dailyCount >= REPORT_PAYER_RATE_LIMIT_MAX) {
      throw new StandingError(
        "RATE_LIMITED",
        "Daily paid report limit reached for payer address"
      );
    }

    const verdict = await this.adapter(proof, request);
    if (!verdict.verified) {
      logPaymentFailure(
        this.storage,
        verdict.reason ?? "ADAPTER_REJECTED",
        { txHash: proof.txHash, reportId: request.reportId },
        nowIso
      );
      throw new StandingError(
        "PAYMENT_REQUIRED",
        verdict.reason ?? "Payment verification rejected"
      );
    }

    const nowSec = Math.floor(nowMs / 1000);
    if (verdict.chainId !== BSC_CHAIN_ID) {
      throw new StandingError("INVALID_INPUT", "Payment chainId must be 56");
    }
    if (verdict.confirmations < MIN_PAYMENT_CONFIRMATIONS) {
      throw new StandingError("PAYMENT_REQUIRED", "Insufficient payment confirmations");
    }
    if (
      nowSec - verdict.blockTimestampSec > PAYMENT_MAX_AGE_SECONDS ||
      verdict.blockTimestampSec - nowSec > MAX_FUTURE_BLOCK_DRIFT_SECONDS
    ) {
      throw new StandingError("PAYMENT_REQUIRED", "Payment timestamp expired");
    }
    if (
      verdict.asset.toLowerCase() !== requiredAsset ||
      verdict.to.toLowerCase() !== payTo ||
      verdict.from.toLowerCase() !== proof.payer.toLowerCase() ||
      BigInt(verdict.amount) < requiredAmount
    ) {
      throw new StandingError("PAYMENT_REQUIRED", "Payment transfer parameters mismatch");
    }

    const recorded = this.storage.recordPaymentAndReportPurchase({
      payment: {
        id: generateId("pay"),
        txHash: proof.txHash,
        chainId: verdict.chainId,
        asset: verdict.asset,
        fromAddress: verdict.from,
        toAddress: verdict.to,
        amount: verdict.amount,
        blockNumber: verdict.blockNumber,
        timestamp: new Date(verdict.blockTimestampSec * 1000).toISOString(),
        source: request.source ?? "x402",
        agentId:
          verdict.payerAgentId ??
          this.storage.getAgentByAddress(verdict.from)?.agentId ??
          null,
      },
      purchase: {
        id: generateId("pur"),
        reportId: request.reportId,
        payerAddress: verdict.from,
        txHash: proof.txHash,
        amount: verdict.amount,
        purchasedAt: nowIso,
      },
    });

    return {
      payment: recorded.payment,
      purchase: recorded.purchase,
      confirmations: verdict.confirmations,
    };
  }
}
