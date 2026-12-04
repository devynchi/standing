import { encodeEventTopics, encodeAbiParameters } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  BSC_CHAIN_ID,
  BSC_USDT_CONTRACT,
  ERC20_TRANSFER_ABI,
  KeyRing,
  REPORT_PRICE_USDT_UNITS,
  SqliteStorageAdapter,
  generateEd25519KeyPair,
  type Bytes32,
  type EthereumAddress,
  type TxHash,
} from "@standing/core";
import {
  BscOnchainPaymentVerifier,
  StandingService,
  loadApiConfig,
  type AgentIdVerifier,
} from "@standing/api";

export async function verifyShippingApiPaths(seed: number): Promise<number> {
  let checks = 0;
  const assertCheck = (name: string, cond: boolean, detail: string) => {
    checks += 1;
    if (!cond) {
      throw new Error(`Shipping API invariant failed [${name}] (seed=${seed}): ${detail}`);
    }
  };

  const storage = new SqliteStorageAdapter(":memory:");
  try {
    const keyPair = generateEd25519KeyPair("sim-prod-kid");
    const keyRing = new KeyRing([keyPair]);
    const principalAcct = privateKeyToAccount(
      "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"
    );
    const buyerAcct = privateKeyToAccount(
      "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a"
    );
    const treasury = "0x3000000000000000000000000000000000000003" as EthereumAddress;
    const config = loadApiConfig({
      NODE_ENV: "test",
      PORT: "4000",
      HOST: "127.0.0.1",
      STANDING_DB_PATH: ":memory:",
      TREASURY_ADDRESS: treasury,
      SESSION_SECRET: "a".repeat(64),
      DEMO_MODE: "false",
    });

    const holders = new Map<string, string>([
      [principalAcct.address.toLowerCase(), "7001"],
      [buyerAcct.address.toLowerCase(), "7002"],
    ]);

    const agentIdVerifier: AgentIdVerifier = {
      async verifyOwnership(address, expectedAgentId) {
        const owned = holders.get(address.toLowerCase()) ?? null;
        if (owned === null) {
          return {
            verified: false,
            agentId: null,
            balance: 0,
            multipleAgentIds: false,
            tokenUri: null,
          };
        }
        if (expectedAgentId !== undefined && owned !== expectedAgentId) {
          return {
            verified: false,
            agentId: owned,
            balance: 1,
            multipleAgentIds: false,
            tokenUri: null,
          };
        }
        return {
          verified: true,
          agentId: owned,
          balance: 1,
          multipleAgentIds: false,
          tokenUri: null,
        };
      },
    };

    const nowMs = Date.now();
    const nowSec = Math.floor(nowMs / 1000);
    const validTxHash = ("0x" + "ab".repeat(32)) as TxHash;
    const transferTopics = encodeEventTopics({
      abi: ERC20_TRANSFER_ABI,
      eventName: "Transfer",
      args: {
        from: buyerAcct.address,
        to: treasury,
      },
    });
    const transferData = encodeAbiParameters(
      [{ type: "uint256" }],
      [BigInt(REPORT_PRICE_USDT_UNITS)]
    );

    const paymentVerifier = new BscOnchainPaymentVerifier({
      storage,
      rpcClient: {
        async getChainId() {
          return BSC_CHAIN_ID;
        },
        async getTransactionReceipt({ hash }) {
          if (hash.toLowerCase() !== validTxHash) {
            throw new Error("Receipt not found");
          }
          return {
            status: "success" as const,
            blockNumber: 1000n,
            logs: [
              {
                address: BSC_USDT_CONTRACT,
                topics: transferTopics,
                data: transferData,
              },
            ],
          } as unknown as Awaited<
            ReturnType<
              NonNullable<
                ConstructorParameters<typeof BscOnchainPaymentVerifier>[0]["rpcClient"]
              >["getTransactionReceipt"]
            >
          >;
        },
        async getBlockNumber() {
          return 1005n;
        },
        async getBlock() {
          return { timestamp: BigInt(nowSec - 30) };
        },
      },
      resolvePayerAgentId: async (payer) => {
        const own = await agentIdVerifier.verifyOwnership(payer);
        return own.verified ? own.agentId : null;
      },
    });

    const service = new StandingService({
      storage,
      keyRing,
      paymentVerifier,
      agentIdVerifier,
      config,
    });

    const handoff = service.claimHandoffs.create(nowMs);
    const nonce = await service.createClaimNonce({ address: principalAcct.address }, nowMs);
    const sig = await principalAcct.signTypedData({
      domain: nonce.typedData.domain,
      types: nonce.typedData.types,
      primaryType: nonce.typedData.primaryType,
      message: {
        wallet: nonce.typedData.message.wallet,
        agentId: BigInt(nonce.typedData.message.agentId),
        nonce: nonce.typedData.message.nonce,
        issuedAt: BigInt(nonce.typedData.message.issuedAt),
        expiresAt: BigInt(nonce.typedData.message.expiresAt),
      },
    });

    const verifiedClaim = await service.verifyClaim(
      {
        address: principalAcct.address,
        agentId: nonce.typedData.message.agentId,
        nonce: nonce.nonce,
        issuedAt: Number(nonce.typedData.message.issuedAt),
        expiresAt: Number(nonce.typedData.message.expiresAt),
        signature: sig,
        handoffId: handoff.handoffId,
      },
      nowMs
    );
    assertCheck("PROD_CLAIM_API_KEY", verifiedClaim.response.apiKey.startsWith("stk_"), "apiKey");

    const handoffDone = service.claimHandoffs.poll(handoff.handoffId, handoff.pollSecret, nowMs);
    assertCheck("PROD_HANDOFF_COMPLETED", handoffDone.status === "completed", handoffDone.status);

    const beforeScoreReports = storage.getStatsProof(new Date(nowMs).toISOString()).totalReportsIssued;
    const freeScore = await service.getAgentScore("7001", nowMs + 7_200_000);
    const afterScoreReports = storage.getStatsProof(new Date(nowMs).toISOString()).totalReportsIssued;
    assertCheck(
      "PROD_FREE_SCORE_READ_ONLY",
      freeScore.score >= 300 && afterScoreReports === beforeScoreReports,
      `before=${beforeScoreReports} after=${afterScoreReports}`
    );

    let fleetWithoutTxRejected = false;
    try {
      await service.registerFleetAgent(
        { agentId: "7001", address: principalAcct.address.toLowerCase() as EthereumAddress, authMethod: "api_key" },
        { name: "unverified-bot", description: "d", capabilities: ["a"] },
        nowMs
      );
    } catch {
      fleetWithoutTxRejected = true;
    }
    assertCheck(
      "PROD_FLEET_REQUIRES_ONCHAIN_TX",
      fleetWithoutTxRejected && storage.listFleetAgentsByAgentId("7001").length === 0,
      `rejected=${fleetWithoutTxRejected} count=${storage.listFleetAgentsByAgentId("7001").length}`
    );

    const statsBeforePay = await service.getVerifiedStatsProof(new Date(nowMs).toISOString());
    assertCheck(
      "PROD_STATS_EXCLUDES_UNVERIFIED_FLEET",
      statsBeforePay.uniqueRegistrants === 0 && statsBeforePay.totalFleetAgents === 0,
      `registrants=${statsBeforePay.uniqueRegistrants}`
    );

    const unpaid = await service.getPaidAgentReport({
      identifier: "7001",
      paymentHeader: null,
      resourceUrl: "http://localhost:4000/v1/agents/7001/report",
      nowMs,
    });
    assertCheck(
      "PROD_402_BOUND_TO_REPORT_ID",
      unpaid.status === "payment_required" &&
        unpaid.challenge.accepts[0]?.extra.reportId === unpaid.reportId,
      unpaid.status
    );

    const proofHeader = Buffer.from(
      JSON.stringify({
        x402Version: 1,
        scheme: "exact",
        network: "bsc",
        txHash: validTxHash,
        payer: buyerAcct.address,
        asset: BSC_USDT_CONTRACT,
        amount: REPORT_PRICE_USDT_UNITS,
        payTo: treasury,
        chainId: BSC_CHAIN_ID,
      }),
      "utf8"
    ).toString("base64");

    const paid = await service.getPaidReportById({
      reportId: unpaid.status === "payment_required" ? unpaid.reportId : "",
      paymentHeader: proofHeader,
      resourceUrl: `http://localhost:4000/v1/reports/${unpaid.status === "payment_required" ? unpaid.reportId : ""}`,
      nowMs,
    });
    assertCheck("PROD_X402_PAID_VERIFIED", paid.status === "paid", paid.status);

    let replayRejected = false;
    try {
      await service.getPaidReportById({
        reportId: unpaid.status === "payment_required" ? unpaid.reportId : "",
        paymentHeader: proofHeader,
        resourceUrl: `http://localhost:4000/v1/reports/${unpaid.status === "payment_required" ? unpaid.reportId : ""}`,
        nowMs,
      });
    } catch {
      replayRejected = true;
    }
    assertCheck("PROD_X402_REPLAY_REJECTED", replayRejected, "replay must fail");

    if (paid.status === "paid") {
      const testAgentKey = `0x${"ab".repeat(32)}` as Bytes32;
      const testAnchorTx = `0x${"cd".repeat(32)}` as TxHash;
      const attached = storage.attachReportAnchorByHash(
        testAgentKey,
        paid.report.reportHash,
        {
          contract: treasury,
          txHash: testAnchorTx,
          blockNumber: 136465700,
          agentKey: testAgentKey,
        }
      );
      const reloaded = storage.getReportById(paid.report.reportId);
      assertCheck(
        "PROD_ANCHOR_ATTACH_NULL_AGENT_KEY",
        attached &&
          reloaded !== null &&
          reloaded.onchainAnchor !== undefined &&
          reloaded.onchainAnchor.txHash === testAnchorTx,
        `attached=${String(attached)}`
      );
    }

    return checks;
  } finally {
    storage.close();
  }
}
