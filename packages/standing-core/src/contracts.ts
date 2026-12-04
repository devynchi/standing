import { encodePacked, getAddress, keccak256, toBytes } from "viem";
import { canonicalizeJson } from "./jcs.js";
import {
  GRADE_TO_UINT8,
  UINT8_TO_GRADE,
  ZERO_BYTES32,
  type Grade,
} from "./constants.js";
import { StandingError, assertPrecondition } from "./errors.js";

export const BINANCE_AGENT_ID_ABI = [
  {
    type: "function",
    name: "ownerOf",
    stateMutability: "view",
    inputs: [{ name: "tokenId", type: "uint256" }],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "owner", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "tokenOfOwnerByIndex",
    stateMutability: "view",
    inputs: [
      { name: "owner", type: "address" },
      { name: "index", type: "uint256" },
    ],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "tokenURI",
    stateMutability: "view",
    inputs: [{ name: "tokenId", type: "uint256" }],
    outputs: [{ name: "", type: "string" }],
  },
  {
    type: "event",
    name: "Transfer",
    anonymous: false,
    inputs: [
      { indexed: true, name: "from", type: "address" },
      { indexed: true, name: "to", type: "address" },
      { indexed: true, name: "tokenId", type: "uint256" },
    ],
  },
] as const;

export const ERC20_TRANSFER_ABI = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "decimals",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint8" }],
  },
  {
    type: "event",
    name: "Transfer",
    anonymous: false,
    inputs: [
      { indexed: true, name: "from", type: "address" },
      { indexed: true, name: "to", type: "address" },
      { indexed: false, name: "value", type: "uint256" },
    ],
  },
] as const;

export const STANDING_REGISTRY_ABI = [
  {
    type: "constructor",
    inputs: [
      { name: "agentIdAddress", type: "address" },
      { name: "attestorAddress", type: "address" },
    ],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "agentIdContract",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "function",
    name: "attestor",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "function",
    name: "totalAgents",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "totalReports",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "MAX_AGENTS_PER_PRINCIPAL",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "hasRecordedCheck",
    stateMutability: "view",
    inputs: [{ name: "checkKey", type: "bytes32" }],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "principalOf",
    stateMutability: "view",
    inputs: [{ name: "agentKey", type: "bytes32" }],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "function",
    name: "principalAgentCount",
    stateMutability: "view",
    inputs: [{ name: "principal", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "registerAgent",
    stateMutability: "nonpayable",
    inputs: [
      { name: "agentId", type: "uint256" },
      { name: "salt", type: "bytes32" },
      { name: "profileHash", type: "bytes32" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "updateAgent",
    stateMutability: "nonpayable",
    inputs: [
      { name: "agentKey", type: "bytes32" },
      { name: "profileHash", type: "bytes32" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "anchorReport",
    stateMutability: "nonpayable",
    inputs: [
      { name: "agentKey", type: "bytes32" },
      { name: "reportHash", type: "bytes32" },
      { name: "score", type: "uint16" },
      { name: "grade", type: "uint8" },
      { name: "confidence", type: "uint8" },
      { name: "issuedAt", type: "uint64" },
      { name: "expiresAt", type: "uint64" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "recordCheck",
    stateMutability: "nonpayable",
    inputs: [
      { name: "agentKey", type: "bytes32" },
      { name: "reportHash", type: "bytes32" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "revokeReport",
    stateMutability: "nonpayable",
    inputs: [{ name: "agentKey", type: "bytes32" }],
    outputs: [],
  },
  {
    type: "function",
    name: "getProfile",
    stateMutability: "view",
    inputs: [{ name: "agentKey", type: "bytes32" }],
    outputs: [
      {
        name: "",
        type: "tuple",
        components: [
          { name: "agentId", type: "uint256" },
          { name: "agentKey", type: "bytes32" },
          { name: "profileHash", type: "bytes32" },
          { name: "registeredAt", type: "uint64" },
          { name: "updatedAt", type: "uint64" },
        ],
      },
    ],
  },
  {
    type: "function",
    name: "getReport",
    stateMutability: "view",
    inputs: [{ name: "agentKey", type: "bytes32" }],
    outputs: [
      {
        name: "",
        type: "tuple",
        components: [
          { name: "reportHash", type: "bytes32" },
          { name: "score", type: "uint16" },
          { name: "grade", type: "uint8" },
          { name: "confidence", type: "uint8" },
          { name: "issuedAt", type: "uint64" },
          { name: "expiresAt", type: "uint64" },
        ],
      },
    ],
  },
  {
    type: "function",
    name: "getFreshReport",
    stateMutability: "view",
    inputs: [{ name: "agentKey", type: "bytes32" }],
    outputs: [
      {
        name: "",
        type: "tuple",
        components: [
          { name: "reportHash", type: "bytes32" },
          { name: "score", type: "uint16" },
          { name: "grade", type: "uint8" },
          { name: "confidence", type: "uint8" },
          { name: "issuedAt", type: "uint64" },
          { name: "expiresAt", type: "uint64" },
        ],
      },
    ],
  },
  {
    type: "function",
    name: "isFresh",
    stateMutability: "view",
    inputs: [{ name: "agentKey", type: "bytes32" }],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "event",
    name: "AgentRegistered",
    anonymous: false,
    inputs: [
      { indexed: true, name: "principal", type: "address" },
      { indexed: true, name: "agentId", type: "uint256" },
      { indexed: true, name: "agentKey", type: "bytes32" },
      { indexed: false, name: "profileHash", type: "bytes32" },
      { indexed: false, name: "timestamp", type: "uint64" },
    ],
  },
  {
    type: "event",
    name: "AgentUpdated",
    anonymous: false,
    inputs: [
      { indexed: true, name: "principal", type: "address" },
      { indexed: true, name: "agentId", type: "uint256" },
      { indexed: true, name: "agentKey", type: "bytes32" },
      { indexed: false, name: "profileHash", type: "bytes32" },
      { indexed: false, name: "timestamp", type: "uint64" },
    ],
  },
  {
    type: "event",
    name: "ReportAnchored",
    anonymous: false,
    inputs: [
      { indexed: true, name: "agentKey", type: "bytes32" },
      { indexed: false, name: "reportHash", type: "bytes32" },
      { indexed: false, name: "score", type: "uint16" },
      { indexed: false, name: "grade", type: "uint8" },
      { indexed: false, name: "confidence", type: "uint8" },
      { indexed: false, name: "issuedAt", type: "uint64" },
      { indexed: false, name: "expiresAt", type: "uint64" },
    ],
  },
  {
    type: "event",
    name: "ReportChecked",
    anonymous: false,
    inputs: [
      { indexed: true, name: "account", type: "address" },
      { indexed: true, name: "agentKey", type: "bytes32" },
      { indexed: false, name: "reportHash", type: "bytes32" },
      { indexed: false, name: "timestamp", type: "uint64" },
    ],
  },
  {
    type: "event",
    name: "ReportRevoked",
    anonymous: false,
    inputs: [
      { indexed: true, name: "agentKey", type: "bytes32" },
      { indexed: false, name: "reportHash", type: "bytes32" },
      { indexed: false, name: "timestamp", type: "uint64" },
    ],
  },
  {
    type: "error",
    name: "NotAgentIdOwner",
    inputs: [],
  },
  {
    type: "error",
    name: "AgentKeyTaken",
    inputs: [],
  },
  {
    type: "error",
    name: "NotPrincipal",
    inputs: [],
  },
  {
    type: "error",
    name: "NotAttestor",
    inputs: [],
  },
  {
    type: "error",
    name: "InvalidInput",
    inputs: [],
  },
  {
    type: "error",
    name: "AlreadyChecked",
    inputs: [],
  },
] as const;

export function computeAgentKey(
  agentId: bigint | string | number,
  principal: `0x${string}`,
  salt: `0x${string}`
): `0x${string}` {
  const idBig = BigInt(agentId);
  assertPrecondition(idBig >= 0n, "agentId must be non-negative");
  assertPrecondition(
    /^0x[0-9a-fA-F]{64}$/.test(salt) && salt.toLowerCase() !== ZERO_BYTES32,
    "salt must be non-zero bytes32"
  );
  const checksumPrincipal = getAddress(principal);
  return keccak256(
    encodePacked(
      ["uint256", "address", "bytes32"],
      [idBig, checksumPrincipal, salt]
    )
  ).toLowerCase() as `0x${string}`;
}

export function computeProfileHash(profile: unknown): `0x${string}` {
  const canonical = canonicalizeJson(profile);
  const hash = keccak256(toBytes(canonical)).toLowerCase() as `0x${string}`;
  assertPrecondition(hash !== ZERO_BYTES32, "profileHash must be non-zero");
  return hash;
}

export function gradeToUint8(grade: Grade): number {
  const value = GRADE_TO_UINT8[grade];
  if (value === undefined) {
    throw new StandingError("INVALID_INPUT", "Unknown grade", { grade });
  }
  return value;
}

export function uint8ToGrade(value: number): Grade {
  const grade = UINT8_TO_GRADE[value];
  if (grade === undefined) {
    throw new StandingError("INVALID_INPUT", "Unknown grade enum value", { value });
  }
  return grade;
}

export function reportHashToBytes32(reportHash: string): `0x${string}` {
  const hex = reportHash.startsWith("sha256:")
    ? reportHash.slice(7)
    : reportHash.startsWith("0x") || reportHash.startsWith("0X")
      ? reportHash.slice(2)
      : reportHash;
  assertPrecondition(
    /^[0-9a-fA-F]{64}$/.test(hex),
    "Invalid reportHash for bytes32 conversion"
  );
  const result = ("0x" + hex.toLowerCase()) as `0x${string}`;
  assertPrecondition(result !== ZERO_BYTES32, "reportHash must be non-zero");
  return result;
}

export function normalizeReportHash(reportHash: string): string {
  const bytes32 = reportHashToBytes32(reportHash);
  return "sha256:" + bytes32.slice(2);
}

export function bytes32ToReportHash(value: `0x${string}`): string {
  assertPrecondition(
    /^0x[0-9a-fA-F]{64}$/.test(value) && value.toLowerCase() !== ZERO_BYTES32,
    "Invalid non-zero bytes32 value for reportHash conversion"
  );
  return "sha256:" + value.slice(2).toLowerCase();
}

export const PRIMARY_AGENT_SALT = keccak256(
  toBytes("standing:primary:v1")
).toLowerCase() as `0x${string}`;

export function buildPrimaryProfilePayload(
  agentId: string,
  agentName?: string
): {
  name: string;
  description: string;
  capabilities: string[];
  version: string;
} {
  const safeName =
    agentName !== undefined && agentName.trim().length > 0
      ? agentName.trim().slice(0, 64)
      : `agent-${agentId.slice(0, 12)}`;
  return {
    name: safeName,
    description: "Primary Standing Agent ID identity registered on BSC",
    capabilities: ["primary-identity", "credit-attestation"],
    version: "1.0.0",
  };
}
