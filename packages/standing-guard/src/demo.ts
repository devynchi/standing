import {
  BSC_USDT_CONTRACT,
  EthereumAddressSchema,
  StandingError,
  assertPostcondition,
  isStandingError,
  type EthereumAddress,
} from "@standing/core";
import { createDefaultWalletPolicy, createStandingGuard } from "./index.js";

const DEFAULT_BASE_URL =
  "https://standing-production-e1cd3fed.up.railway.app";
const DEFAULT_AGENT_ID =
  "8026719333883798516408653160943567781687389279024736404145367338204423011170";
const DEFAULT_COUNTERPARTY =
  "0x97ecf96ae2ef005f7300ab508c035357d0e720df" as EthereumAddress;
const WRONG_RECIPIENT =
  "0x000000000000000000000000000000000000dead" as EthereumAddress;

async function main(): Promise<void> {
  const baseUrl = process.env["STANDING_API_URL"] ?? DEFAULT_BASE_URL;
  const agentId = process.env["STANDING_AGENT_ID"] ?? DEFAULT_AGENT_ID;
  const counterparty = EthereumAddressSchema.parse(
    process.env["STANDING_COUNTERPARTY"] ?? DEFAULT_COUNTERPARTY
  );

  const policy = createDefaultWalletPolicy({
    policyId: "buyer-treasury-v1",
    maxTxUsd: 100,
    minConfidence: 40,
    allowedPurposes: ["data_purchase"],
  });

  const guard = createStandingGuard({
    baseUrl,
    policy,
  });

  const descriptor = await guard.discover();
  assertPostcondition(
    descriptor.version === "standing.service.v1",
    "Unexpected Standing service descriptor version"
  );

  const credential = await guard.getCredential(agentId);
  const perJobUsd = credential.exposureLimit.perJobUsd;
  const allowedAmountUsd = perJobUsd > 1 ? Math.min(10, perJobUsd) : perJobUsd;
  const overLimitAmountUsd = Math.max(50, perJobUsd + 10);

  const executionState = {
    approved: false,
    overLimit: false,
    wrongRecipient: false,
  };

  const approvedTransfer = await guard.guardAction(
    {
      agentId,
      to: counterparty,
      amountUsd: allowedAmountUsd,
      purpose: "data_purchase",
    },
    async (receipt, policyResult) => {
      executionState.approved = true;
      return {
        status: "authorized_for_wallet_sign",
        receiptId: receipt.receiptId,
        approvedUsd: policyResult.approvedUsd,
        reportHash: receipt.reportHash,
        walletCommand: `baw transfer --chain bsc --token ${BSC_USDT_CONTRACT} --to ${counterparty} --amount ${policyResult.approvedUsd}`,
      };
    }
  );
  assertPostcondition(
    executionState.approved && approvedTransfer.approvedUsd === allowedAmountUsd,
    "Approved transfer callback did not execute as expected"
  );

  let overLimitReason = "NONE";
  try {
    await guard.guardAction(
      {
        agentId,
        to: counterparty,
        amountUsd: overLimitAmountUsd,
        purpose: "data_purchase",
      },
      async () => {
        executionState.overLimit = true;
        return null;
      }
    );
  } catch (err: unknown) {
    if (isStandingError(err) && err.details !== undefined) {
      const reason = err.details["reason"];
      if (typeof reason === "string") {
        overLimitReason = reason;
      }
    } else {
      throw err;
    }
  }
  assertPostcondition(
    !executionState.overLimit && overLimitReason === "EXCEEDS_APPROVED_USD",
    `Expected EXCEEDS_APPROVED_USD block, got executed=${executionState.overLimit} reason=${overLimitReason}`
  );

  let wrongRecipientReason = "NONE";
  try {
    await guard.guardAction(
      {
        agentId,
        to: WRONG_RECIPIENT,
        amountUsd: Math.max(1, allowedAmountUsd),
        purpose: "data_purchase",
      },
      async () => {
        executionState.wrongRecipient = true;
        return null;
      }
    );
  } catch (err: unknown) {
    if (isStandingError(err) && err.details !== undefined) {
      const reason = err.details["reason"];
      if (typeof reason === "string") {
        wrongRecipientReason = reason;
      }
    } else {
      throw err;
    }
  }
  assertPostcondition(
    !executionState.wrongRecipient &&
      wrongRecipientReason === "RECIPIENT_MISMATCH",
    `Expected RECIPIENT_MISMATCH block, got executed=${executionState.wrongRecipient} reason=${wrongRecipientReason}`
  );

  process.stdout.write(
    `${JSON.stringify(
      {
        endpoint: descriptor.api.baseUrl,
        serviceVersion: descriptor.version,
        agentId: credential.subject.agentId,
        verifiedOfflineScore: credential.score,
        verifiedOfflineGrade: credential.grade,
        perJobUsd,
        checks: {
          approvedWithinLimit: {
            executed: executionState.approved,
            approvedUsd: approvedTransfer.approvedUsd,
            receiptId: approvedTransfer.receiptId,
            walletCommand: approvedTransfer.walletCommand,
          },
          blockedOverLimit: {
            executed: executionState.overLimit,
            requestedUsd: overLimitAmountUsd,
            reason: overLimitReason,
          },
          blockedWrongRecipient: {
            executed: executionState.wrongRecipient,
            attemptedTo: WRONG_RECIPIENT,
            reason: wrongRecipientReason,
          },
        },
      },
      null,
      2
    )}\n`
  );
}

main().catch((err: unknown) => {
  const message =
    err instanceof StandingError || err instanceof Error
      ? err.message
      : "Unknown guard demo failure";
  process.stderr.write(`${message}\n`);
  process.exit(1);
});
