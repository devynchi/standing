import type {
  AgentAddressRecord,
  AgentRecord,
  AgentStatus,
  ApiKeyRecord,
  AuditLogRecord,
  Bytes32,
  ClaimRecord,
  ConductEventRecord,
  EthereumAddress,
  FleetAgentRecord,
  IndexerCheckpoint,
  ListAgentsQuery,
  NonceRecord,
  OnchainAnchor,
  PaymentRecord,
  PerformanceSnapshotRecord,
  ReportCheckInput,
  ReportCheckRecord,
  ReportPurchaseRecord,
  ReportV1,
  SanctionRecord,
  StatsProof,
  TxHash,
  WalletStats,
  WatchEntry,
} from "../schemas.js";

export interface StoredReportRecord {
  report: ReportV1;
  agentKey: Bytes32 | null;
}

export interface ConsumeNonceAndClaimParams {
  address: EthereumAddress;
  agentId: string;
  nonce: string;
  typedDataHash: Bytes32;
  signature: `0x${string}`;
  issuedAt: string;
  expiresAt: string;
  nowIso: string;
  claimId: string;
  agentRecordId: string;
  tokenUri: string | null;
  firstSeenBlock: number;
  apiKey?: {
    id: string;
    keyHash: string;
    keyPrefix: string;
  };
}

export interface RecordPaymentAndPurchaseParams {
  payment: PaymentRecord;
  purchase: ReportPurchaseRecord;
}

export interface AgentDirectoryEntry {
  agent: AgentRecord;
  latestReport: ReportV1 | null;
  fleetCount: number;
}

export interface StorageAdapter {
  close(): void;
  runInTransaction<T>(fn: () => T): T;

  upsertAgent(agent: AgentRecord): void;
  getAgentByAgentId(agentId: string): AgentRecord | null;
  getAgentByAddress(address: EthereumAddress): AgentRecord | null;
  listAgents(query?: Partial<ListAgentsQuery>): AgentDirectoryEntry[];
  updateAgentStatus(agentId: string, status: AgentStatus, updatedAt: string): void;

  upsertAgentAddress(record: AgentAddressRecord): void;
  listAgentAddresses(agentId: string): AgentAddressRecord[];

  upsertFleetAgent(record: FleetAgentRecord): void;
  getFleetAgentByKey(agentKey: Bytes32): FleetAgentRecord | null;
  listFleetAgentsByPrincipal(principal: EthereumAddress): FleetAgentRecord[];
  listFleetAgentsByAgentId(agentId: string): FleetAgentRecord[];

  createNonce(record: NonceRecord): void;
  getNonce(address: EthereumAddress, nonce: string): NonceRecord | null;
  consumeNonceAndRecordClaim(params: ConsumeNonceAndClaimParams): {
    claim: ClaimRecord;
    agent: AgentRecord;
    apiKeyRecord: ApiKeyRecord | null;
  };
  listClaimsByAgentId(agentId: string): ClaimRecord[];

  upsertWalletStats(stats: WalletStats): void;
  getWalletStats(address: EthereumAddress): WalletStats | null;

  insertPayment(payment: PaymentRecord): void;
  getPaymentByTxHash(txHash: TxHash): PaymentRecord | null;
  listPaymentsByAddress(address: EthereumAddress, limit?: number): PaymentRecord[];
  listPaymentsByAgentId(agentId: string, limit?: number): PaymentRecord[];

  insertConductEvent(event: ConductEventRecord): void;
  listConductEventsByAgentId(agentId: string, limit?: number): ConductEventRecord[];

  upsertPerformanceSnapshot(snapshot: PerformanceSnapshotRecord): void;
  getLatestPerformanceSnapshot(agentId: string): PerformanceSnapshotRecord | null;

  insertReport(report: ReportV1, agentKey?: Bytes32 | null): void;
  getReportById(reportId: string): ReportV1 | null;
  getLatestReportByAgentId(agentId: string): ReportV1 | null;
  getLatestReportByAgentKey(agentKey: Bytes32): ReportV1 | null;
  attachReportAnchor(reportId: string, anchor: OnchainAnchor): void;
  attachReportAnchorByHash(
    agentKey: Bytes32,
    reportHash: string,
    anchor: OnchainAnchor
  ): boolean;

  recordPaymentAndReportPurchase(params: RecordPaymentAndPurchaseParams): {
    payment: PaymentRecord;
    purchase: ReportPurchaseRecord;
  };
  getReportPurchaseByTxHash(txHash: TxHash): ReportPurchaseRecord | null;
  listReportPurchasesByReportId(reportId: string): ReportPurchaseRecord[];
  countReportPurchasesByPayerSince(
    payerAddress: EthereumAddress,
    sinceIso: string
  ): number;

  insertReportCheck(check: ReportCheckInput): void;
  listReportChecksByAgentKey(agentKey: Bytes32, limit?: number): ReportCheckRecord[];

  upsertWatchEntry(entry: WatchEntry): void;
  removeWatchEntry(watcherAddress: EthereumAddress, agentId: string): void;
  listWatchlistByWatcher(watcherAddress: EthereumAddress): WatchEntry[];
  listWatchersByAgentId(agentId: string): WatchEntry[];

  upsertIndexerCheckpoint(checkpoint: IndexerCheckpoint): void;
  getIndexerCheckpoint(name: string): IndexerCheckpoint | null;

  upsertSanction(sanction: SanctionRecord): void;
  removeSanction(address: EthereumAddress): void;
  getSanction(address: EthereumAddress): SanctionRecord | null;
  listSanctions(limit?: number): SanctionRecord[];

  getApiKeyByHash(keyHash: string): ApiKeyRecord | null;
  touchApiKey(id: string, usedAt: string): void;
  revokeApiKeysForAgent(agentId: string, revokedAt: string): void;

  insertAuditLog(log: AuditLogRecord): void;
  listAuditLogs(limit?: number): AuditLogRecord[];

  getStatsProof(
    nowIso?: string,
    proofLimit?: number,
    options?: { excludeDemo?: boolean }
  ): StatsProof;
}
