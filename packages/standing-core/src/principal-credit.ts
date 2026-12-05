import {
  FLEET_CONCENTRATION_WARNING_THRESHOLD,
  MAX_FLEET_AGENTS_PER_PRINCIPAL,
  type Grade,
} from "./constants.js";
import { assertPostcondition, assertPrecondition } from "./errors.js";
import type { AgentId, Bytes32, EthereumAddress, TxHash } from "./schemas.js";

export type PrincipalCreditReportBinding = "principal" | "agent_key";

export interface PrincipalCreditMember {
  agentKey: Bytes32;
  name: string;
  reportBinding: PrincipalCreditReportBinding;
  perJobUsd: number;
  monthlyUsd: number;
  score: number;
  grade: Grade;
  confidence: number;
  reportId: string;
  reportHash: string;
  anchorTxHash: TxHash | null;
}

export interface PrincipalCreditSummary {
  principal: EthereumAddress;
  agentId: AgentId;
  activeFleetCount: number;
  fleetCount: number;
  principalPerJobUsd: number;
  principalMonthlyUsd: number;
  allocatedPerJobMaxUsd: number;
  allocatedMonthlySumUsd: number;
  aggregatePerJobUsd: number;
  aggregateMonthlyUsd: number;
  concentration: {
    fleetCount: number;
    warning: boolean;
  };
  members: PrincipalCreditMember[];
  computedAt: string;
}

export function aggregatePrincipalCredit(params: {
  principal: EthereumAddress;
  agentId: AgentId;
  activeFleetCount: number;
  principalPerJobUsd: number;
  principalMonthlyUsd: number;
  members: readonly PrincipalCreditMember[];
  nowIso: string;
}): PrincipalCreditSummary {
  const {
    principal,
    agentId,
    activeFleetCount,
    principalPerJobUsd,
    principalMonthlyUsd,
    members,
    nowIso,
  } = params;

  assertPrecondition(
    members.length <= MAX_FLEET_AGENTS_PER_PRINCIPAL,
    "Fleet credit members exceed maximum bound"
  );
  assertPrecondition(
    Number.isInteger(activeFleetCount) &&
      activeFleetCount >= members.length &&
      activeFleetCount <= MAX_FLEET_AGENTS_PER_PRINCIPAL,
    "activeFleetCount out of bounds"
  );
  assertPrecondition(
    Number.isFinite(principalPerJobUsd) &&
      principalPerJobUsd >= 0 &&
      Number.isFinite(principalMonthlyUsd) &&
      principalMonthlyUsd >= 0,
    "Principal credit limits must be finite and non-negative"
  );

  let allocatedPerJobMaxUsd = 0;
  let allocatedMonthlySumUsd = 0;

  for (let i = 0; i < members.length; i += 1) {
    const member = members[i];
    if (member === undefined) {
      continue;
    }
    assertPrecondition(
      Number.isFinite(member.perJobUsd) &&
        member.perJobUsd >= 0 &&
        Number.isFinite(member.monthlyUsd) &&
        member.monthlyUsd >= 0,
      "Member credit limits must be finite and non-negative"
    );
    if (member.perJobUsd > allocatedPerJobMaxUsd) {
      allocatedPerJobMaxUsd = member.perJobUsd;
    }
    allocatedMonthlySumUsd += member.monthlyUsd;
  }

  const fleetCount = members.length;
  const aggregatePerJobUsd = Math.min(principalPerJobUsd, allocatedPerJobMaxUsd);
  const aggregateMonthlyUsd = Math.min(
    principalMonthlyUsd,
    allocatedMonthlySumUsd
  );
  const warning = fleetCount >= FLEET_CONCENTRATION_WARNING_THRESHOLD;

  const sortedMembers = members.slice().sort((a, b) => {
    if (b.monthlyUsd !== a.monthlyUsd) {
      return b.monthlyUsd - a.monthlyUsd;
    }
    return a.agentKey.localeCompare(b.agentKey);
  });

  const expectedSum = members.reduce((acc, m) => acc + m.monthlyUsd, 0);
  assertPostcondition(
    fleetCount === sortedMembers.length,
    "fleetCount must equal members.length"
  );
  assertPostcondition(
    allocatedMonthlySumUsd === expectedSum,
    "allocatedMonthlySumUsd mismatch"
  );
  assertPostcondition(
    aggregatePerJobUsd <= principalPerJobUsd &&
      aggregateMonthlyUsd <= principalMonthlyUsd,
    "Aggregate credit exceeds principal ceiling"
  );

  return {
    principal,
    agentId,
    activeFleetCount,
    fleetCount,
    principalPerJobUsd,
    principalMonthlyUsd,
    allocatedPerJobMaxUsd,
    allocatedMonthlySumUsd,
    aggregatePerJobUsd,
    aggregateMonthlyUsd,
    concentration: {
      fleetCount,
      warning,
    },
    members: sortedMembers,
    computedAt: nowIso,
  };
}
