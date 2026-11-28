import { getAddress, hashTypedData, verifyTypedData } from "viem";
import { BINANCE_AGENT_ID_CONTRACT, BSC_CHAIN_ID } from "./constants.js";
import { assertPrecondition } from "./errors.js";

export const STANDING_EIP712_DOMAIN = {
  name: "Standing",
  version: "1",
  chainId: BSC_CHAIN_ID,
  verifyingContract: BINANCE_AGENT_ID_CONTRACT,
} as const;

export const LINK_AGENT_TYPES = {
  LinkAgent: [
    { name: "wallet", type: "address" },
    { name: "agentId", type: "uint256" },
    { name: "nonce", type: "string" },
    { name: "issuedAt", type: "uint256" },
    { name: "expiresAt", type: "uint256" },
  ],
} as const;

export interface LinkAgentMessageInput {
  wallet: `0x${string}`;
  agentId: bigint | string | number;
  nonce: string;
  issuedAt: bigint | number;
  expiresAt: bigint | number;
}

export interface LinkAgentTypedData {
  domain: typeof STANDING_EIP712_DOMAIN;
  types: typeof LINK_AGENT_TYPES;
  primaryType: "LinkAgent";
  message: {
    wallet: `0x${string}`;
    agentId: bigint;
    nonce: string;
    issuedAt: bigint;
    expiresAt: bigint;
  };
}

export interface LinkAgentSerializableTypedData {
  domain: typeof STANDING_EIP712_DOMAIN;
  types: {
    LinkAgent: Array<{ name: string; type: string }>;
  };
  primaryType: "LinkAgent";
  message: {
    wallet: `0x${string}`;
    agentId: string;
    nonce: string;
    issuedAt: string;
    expiresAt: string;
  };
}

export function buildLinkAgentTypedData(
  input: LinkAgentMessageInput
): LinkAgentTypedData {
  assertPrecondition(input.nonce.length >= 16, "LinkAgent nonce too short");
  const wallet = getAddress(input.wallet);
  const agentId = BigInt(input.agentId);
  const issuedAt = BigInt(input.issuedAt);
  const expiresAt = BigInt(input.expiresAt);
  assertPrecondition(agentId >= 0n, "agentId must be non-negative");
  assertPrecondition(expiresAt > issuedAt, "expiresAt must be after issuedAt");

  return {
    domain: STANDING_EIP712_DOMAIN,
    types: LINK_AGENT_TYPES,
    primaryType: "LinkAgent",
    message: {
      wallet,
      agentId,
      nonce: input.nonce,
      issuedAt,
      expiresAt,
    },
  };
}

export function serializeLinkAgentTypedData(
  typedData: LinkAgentTypedData
): LinkAgentSerializableTypedData {
  return {
    domain: typedData.domain,
    types: {
      LinkAgent: LINK_AGENT_TYPES.LinkAgent.map((field) => ({
        name: field.name,
        type: field.type,
      })),
    },
    primaryType: "LinkAgent",
    message: {
      wallet: typedData.message.wallet.toLowerCase() as `0x${string}`,
      agentId: typedData.message.agentId.toString(),
      nonce: typedData.message.nonce,
      issuedAt: typedData.message.issuedAt.toString(),
      expiresAt: typedData.message.expiresAt.toString(),
    },
  };
}

export function computeLinkAgentTypedDataHash(
  input: LinkAgentMessageInput
): `0x${string}` {
  const typedData = buildLinkAgentTypedData(input);
  return hashTypedData(typedData);
}

export async function verifyLinkAgentSignature(
  input: LinkAgentMessageInput & { signature: `0x${string}` }
): Promise<boolean> {
  try {
    const typedData = buildLinkAgentTypedData(input);
    return await verifyTypedData({
      address: typedData.message.wallet,
      domain: typedData.domain,
      types: typedData.types,
      primaryType: typedData.primaryType,
      message: typedData.message,
      signature: input.signature,
    });
  } catch {
    return false;
  }
}
