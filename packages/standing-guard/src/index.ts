import {
  BSC_CHAIN_ID,
  BSC_USDT_CONTRACT,
  PREFLIGHT_RECEIPT_TTL_SECONDS,
  PreflightReceiptSchema,
  PreflightRequestSchema,
  STANDING_POLICY_VERSION,
  StandingCredentialSchema,
  StandingError,
  StandingKeysDocumentSchema,
  StandingServiceDescriptorSchema,
  WalletPolicySchema,
  assertPrecondition,
  evaluateWalletPolicy,
  verifyCanonicalPayload,
  verifyCredentialSignature,
  type EthereumAddress,
  type PreflightDecisionResult,
  type PreflightReceipt,
  type PreflightRequest,
  type StandingCredential,
  type StandingKeysDocument,
  type StandingServiceDescriptor,
  type WalletPolicy,
  type WalletPolicyResult,
} from "@standing/core";

const DEFAULT_KEYS_CACHE_TTL_MS = 300_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;

export type StandingFetchFn = (
  input: string,
  init?: RequestInit
) => Promise<Response>;

export interface StandingGuardOptions {
  baseUrl: string;
  policy?: WalletPolicy;
  fetchFn?: StandingFetchFn;
  keysCacheTtlMs?: number;
  requestTimeoutMs?: number;
  nowFn?: () => number;
}

export interface AuthorizeTransferParams {
  agentId: string;
  to: EthereumAddress;
  amountUsd: number;
  purpose: string;
  chainId?: number;
  asset?: EthereumAddress;
  requester?: EthereumAddress;
  policy?: WalletPolicy;
}

export interface AuthorizeTransferResult {
  policyResult: WalletPolicyResult;
  receipt: PreflightReceipt | null;
}

export function createDefaultWalletPolicy(params: {
  policyId: string;
  maxTxUsd: number;
  minConfidence?: number;
  allowedPurposes?: string[];
  blockedAddresses?: EthereumAddress[];
  requireMandateMatch?: boolean;
  maxReceiptAgeSeconds?: number;
  allowedChainIds?: number[];
}): WalletPolicy {
  return WalletPolicySchema.parse({
    version: STANDING_POLICY_VERSION,
    policyId: params.policyId,
    maxTxUsd: params.maxTxUsd,
    minConfidence: params.minConfidence ?? 40,
    allowedPurposes: params.allowedPurposes ?? [],
    blockedAddresses: params.blockedAddresses ?? [],
    requireMandateMatch: params.requireMandateMatch ?? false,
    maxReceiptAgeSeconds:
      params.maxReceiptAgeSeconds ?? PREFLIGHT_RECEIPT_TTL_SECONDS,
    allowedChainIds: params.allowedChainIds ?? [BSC_CHAIN_ID],
  });
}

export class StandingGuardClient {
  private readonly baseUrl: string;
  private readonly defaultPolicy: WalletPolicy | null;
  private readonly fetchFn: StandingFetchFn;
  private readonly keysCacheTtlMs: number;
  private readonly requestTimeoutMs: number;
  private readonly nowFn: () => number;
  private cachedKeys: {
    doc: StandingKeysDocument;
    expiresAtMs: number;
  } | null = null;

  public constructor(options: StandingGuardOptions) {
    assertPrecondition(
      typeof options.baseUrl === "string" && options.baseUrl.startsWith("http"),
      "StandingGuard baseUrl must be a valid HTTP(S) URL"
    );
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.defaultPolicy =
      options.policy !== undefined
        ? WalletPolicySchema.parse(options.policy)
        : null;
    this.fetchFn = options.fetchFn ?? ((url, init) => fetch(url, init));
    this.keysCacheTtlMs = options.keysCacheTtlMs ?? DEFAULT_KEYS_CACHE_TTL_MS;
    this.requestTimeoutMs =
      options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.nowFn = options.nowFn ?? (() => Date.now());
  }

  private async fetchJson(
    path: string,
    init?: RequestInit
  ): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs);
    try {
      const response = await this.fetchFn(`${this.baseUrl}${path}`, {
        ...init,
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new StandingError(
          "INTERNAL_ERROR",
          `Standing API request failed (${response.status})`,
          { path, status: response.status },
          response.status
        );
      }
      return (await response.json()) as unknown;
    } finally {
      clearTimeout(timer);
    }
  }

  public async discover(): Promise<StandingServiceDescriptor> {
    const raw = await this.fetchJson("/.well-known/standing.json");
    return StandingServiceDescriptorSchema.parse(raw);
  }

  public async getKeys(
    forceRefresh: boolean = false
  ): Promise<StandingKeysDocument> {
    const nowMs = this.nowFn();
    if (
      !forceRefresh &&
      this.cachedKeys !== null &&
      nowMs < this.cachedKeys.expiresAtMs
    ) {
      return this.cachedKeys.doc;
    }
    const raw = await this.fetchJson("/.well-known/standing-keys.json");
    const doc = StandingKeysDocumentSchema.parse(raw);
    this.cachedKeys = {
      doc,
      expiresAtMs: nowMs + this.keysCacheTtlMs,
    };
    return doc;
  }

  public async preflight(
    request: PreflightRequest
  ): Promise<{ decision: PreflightDecisionResult; receipt: PreflightReceipt }> {
    const parsedReq = PreflightRequestSchema.parse(request);
    const raw = await this.fetchJson("/v1/preflight", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(parsedReq),
    });
    if (
      typeof raw !== "object" ||
      raw === null ||
      !("receipt" in raw) ||
      !("decision" in raw)
    ) {
      throw new StandingError(
        "INVALID_INPUT",
        "Malformed preflight response from Standing API"
      );
    }
    const receipt = PreflightReceiptSchema.parse(
      (raw as { receipt: unknown }).receipt
    );
    const keys = await this.getKeys();
    const keyEntry = keys.keys.find((k) => k.kid === receipt.signature.kid);
    if (keyEntry === undefined) {
      const refreshed = await this.getKeys(true);
      const retryKey = refreshed.keys.find(
        (k) => k.kid === receipt.signature.kid
      );
      if (retryKey === undefined) {
        throw new StandingError(
          "UNAUTHENTICATED",
          "Unknown Standing signing key for preflight receipt",
          { kid: receipt.signature.kid }
        );
      }
      const { signature, ...body } = receipt;
      if (!verifyCanonicalPayload(body, signature, retryKey.publicKeyPem)) {
        throw new StandingError(
          "UNAUTHENTICATED",
          "Preflight receipt signature verification failed"
        );
      }
    } else {
      const { signature, ...body } = receipt;
      if (!verifyCanonicalPayload(body, signature, keyEntry.publicKeyPem)) {
        throw new StandingError(
          "UNAUTHENTICATED",
          "Preflight receipt signature verification failed"
        );
      }
    }

    const nowMs = this.nowFn();
    if (nowMs > Date.parse(receipt.expiresAt)) {
      throw new StandingError(
        "INVALID_INPUT",
        "Standing preflight receipt is expired"
      );
    }

    return {
      decision: (raw as { decision: PreflightDecisionResult }).decision,
      receipt,
    };
  }

  public async verifyCredential(
    rawCredential: unknown
  ): Promise<{ valid: boolean; reason: string }> {
    const parsed = StandingCredentialSchema.safeParse(rawCredential);
    if (!parsed.success) {
      return { valid: false, reason: "malformed" };
    }
    const keys = await this.getKeys();
    let keyEntry = keys.keys.find((k) => k.kid === parsed.data.signature.kid);
    if (keyEntry === undefined) {
      const refreshed = await this.getKeys(true);
      keyEntry = refreshed.keys.find(
        (k) => k.kid === parsed.data.signature.kid
      );
    }
    if (keyEntry === undefined) {
      return { valid: false, reason: "unknown_kid" };
    }
    if (!verifyCredentialSignature(parsed.data, keyEntry.publicKeyPem)) {
      return { valid: false, reason: "invalid_signature" };
    }
    if (this.nowFn() > Date.parse(parsed.data.expiresAt)) {
      return { valid: false, reason: "expired" };
    }
    return { valid: true, reason: "ok" };
  }

  public async getCredential(agentId: string): Promise<StandingCredential> {
    assertPrecondition(agentId.length > 0 && agentId.length <= 128, "Invalid agentId");
    const raw = await this.fetchJson(
      `/v1/credential/${encodeURIComponent(agentId)}`
    );
    const verified = await this.verifyCredential(raw);
    if (!verified.valid) {
      throw new StandingError(
        "UNAUTHENTICATED",
        `Standing credential failed offline verification: ${verified.reason}`
      );
    }
    return StandingCredentialSchema.parse(raw);
  }

  public async authorizeTransfer(
    params: AuthorizeTransferParams
  ): Promise<AuthorizeTransferResult> {
    const activePolicy = params.policy ?? this.defaultPolicy;
    if (activePolicy === null) {
      throw new StandingError(
        "INVALID_INPUT",
        "WalletPolicy is required for authorizeTransfer"
      );
    }

    const keys = await this.getKeys();
    const { receipt } = await this.preflight({
      agentId: params.agentId,
      amountUsd: params.amountUsd,
      purpose: params.purpose,
      ...(params.requester !== undefined ? { requester: params.requester } : {}),
    });

    const policyResult = evaluateWalletPolicy({
      policy: activePolicy,
      intent: {
        to: params.to,
        amountUsd: params.amountUsd,
        purpose: params.purpose,
        chainId: params.chainId ?? BSC_CHAIN_ID,
        asset:
          params.asset ?? (BSC_USDT_CONTRACT.toLowerCase() as EthereumAddress),
      },
      receipt,
      keysSource: keys,
      nowMs: this.nowFn(),
    });

    return {
      policyResult,
      receipt,
    };
  }

  public async guardAction<T>(
    params: AuthorizeTransferParams,
    executeFn: (
      receipt: PreflightReceipt,
      policyResult: WalletPolicyResult
    ) => Promise<T>
  ): Promise<T> {
    const auth = await this.authorizeTransfer(params);
    if (!auth.policyResult.allowed || auth.receipt === null) {
      throw new StandingError(
        "UNAUTHENTICATED",
        `Wallet policy rejected transfer: ${auth.policyResult.reason}`,
        {
          policyId: auth.policyResult.policyId,
          reason: auth.policyResult.reason,
          receiptId: auth.policyResult.receiptId,
        },
        403
      );
    }
    return executeFn(auth.receipt, auth.policyResult);
  }
}

export function createStandingGuard(
  options: StandingGuardOptions
): StandingGuardClient {
  return new StandingGuardClient(options);
}
