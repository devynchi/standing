import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import {
  DEFAULT_DISCLAIMER,
  MAX_FLEET_AGENTS_PER_PRINCIPAL,
  MAX_LIST_LIMIT,
  MAX_PAYMENTS_PER_SCORE,
  MAX_WATCHLIST_PER_USER,
  STANDING_REPORT_VERSION,
  type Grade,
  type ReasonCode,
} from "../constants.js";
import { normalizeReportHash } from "../contracts.js";
import { StandingError, assertPrecondition } from "../errors.js";
import {
  ListAgentsQuerySchema,
  type AgentAddressRecord,
  type AgentRecord,
  type AgentStatus,
  type ApiKeyRecord,
  type AuditLogRecord,
  type Bytes32,
  type ClaimRecord,
  type ConductEventRecord,
  type ConductEventType,
  type ConductSeverity,
  type EthereumAddress,
  type EvidenceItem,
  type FleetAgentRecord,
  type FleetAgentStatus,
  type IndexerCheckpoint,
  type ListAgentsQuery,
  type NonceRecord,
  type OnchainAnchor,
  type PaymentRecord,
  type PerformanceSnapshotRecord,
  type ReportCheckInput,
  type ReportCheckRecord,
  type ReportPurchaseRecord,
  type ReportV1,
  type SanctionRecord,
  type StatsProof,
  type StatsProofEntry,
  type Subscores,
  type TxHash,
  type WalletStats,
  type WatchEntry,
} from "../schemas.js";
import type {
  AgentDirectoryEntry,
  ConsumeNonceAndClaimParams,
  RecordPaymentAndPurchaseParams,
  StorageAdapter,
} from "./adapter.js";

type SqlRow = Record<string, SQLOutputValue>;

function asString(value: SQLOutputValue | undefined, field: string): string {
  if (typeof value !== "string") {
    throw new StandingError("INTERNAL_ERROR", "Expected string column", { field });
  }
  return value;
}

function asNullableString(value: SQLOutputValue | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return String(value);
}

function asNumber(value: SQLOutputValue | undefined, field: string): number {
  if (typeof value === "number") {
    return value;
  }
  if (typeof value === "bigint") {
    return Number(value);
  }
  throw new StandingError("INTERNAL_ERROR", "Expected numeric column", { field });
}

function asNullableNumber(value: SQLOutputValue | undefined): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "number") {
    return value;
  }
  if (typeof value === "bigint") {
    return Number(value);
  }
  return null;
}

function isUniqueConstraintError(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false;
  }
  return err.message.includes("UNIQUE constraint failed");
}

function mapAgentRow(row: SqlRow): AgentRecord {
  return {
    id: asString(row["id"], "id"),
    agentId: asString(row["agent_id"], "agent_id"),
    address: asString(row["address"], "address").toLowerCase() as EthereumAddress,
    tokenUri: asNullableString(row["token_uri"]),
    claimedAt: asNullableString(row["claimed_at"]),
    firstSeenBlock: asNumber(row["first_seen_block"], "first_seen_block"),
    status: asString(row["status"], "status") as AgentStatus,
    createdAt: asString(row["created_at"], "created_at"),
    updatedAt: asString(row["updated_at"], "updated_at"),
  };
}

function mapFleetAgentRow(row: SqlRow): FleetAgentRecord {
  return {
    agentKey: asString(row["agent_key"], "agent_key").toLowerCase() as Bytes32,
    agentId: asString(row["agent_id"], "agent_id"),
    principal: asString(row["principal"], "principal").toLowerCase() as EthereumAddress,
    salt: asString(row["salt"], "salt").toLowerCase() as Bytes32,
    name: asString(row["name"], "name"),
    description: asString(row["description"], "description"),
    profileJson: asString(row["profile_json"], "profile_json"),
    profileHash: asString(row["profile_hash"], "profile_hash").toLowerCase() as Bytes32,
    registerTxHash: asNullableString(row["register_tx_hash"]) as TxHash | null,
    registeredAt: asString(row["registered_at"], "registered_at"),
    updatedAt: asString(row["updated_at"], "updated_at"),
    status: asString(row["status"], "status") as FleetAgentStatus,
  };
}

function mapPaymentRow(row: SqlRow): PaymentRecord {
  return {
    id: asString(row["id"], "id"),
    txHash: asString(row["tx_hash"], "tx_hash").toLowerCase() as TxHash,
    chainId: asNumber(row["chain_id"], "chain_id"),
    asset: asString(row["asset"], "asset").toLowerCase() as EthereumAddress,
    fromAddress: asString(row["from_address"], "from_address").toLowerCase() as EthereumAddress,
    toAddress: asString(row["to_address"], "to_address").toLowerCase() as EthereumAddress,
    amount: asString(row["amount"], "amount"),
    blockNumber: asNumber(row["block_number"], "block_number"),
    timestamp: asString(row["timestamp"], "timestamp"),
    source: asString(row["source"], "source"),
    agentId: asNullableString(row["agent_id"]),
  };
}

function mapReportRow(row: SqlRow): ReportV1 {
  const agentId = asString(row["agent_id"], "agent_id");
  const subjectAddress = asString(row["subject_address"], "subject_address").toLowerCase() as EthereumAddress;
  const subjectAgentName = asNullableString(row["subject_agent_name"]);
  const agentKey = asNullableString(row["agent_key"]) as Bytes32 | null;
  const subjectPrincipal = asNullableString(row["subject_principal"]) as EthereumAddress | null;

  const reasonCodes = JSON.parse(
    asString(row["reason_codes_json"], "reason_codes_json")
  ) as ReasonCode[];
  const subscores = JSON.parse(
    asString(row["subscores_json"], "subscores_json")
  ) as Subscores;
  const evidence = JSON.parse(
    asString(row["evidence_json"], "evidence_json")
  ) as EvidenceItem[];

  const anchorContract = asNullableString(row["anchor_contract"]);
  const anchorTxHash = asNullableString(row["anchor_tx_hash"]);
  const anchorBlockNumber = asNullableNumber(row["anchor_block_number"]);
  const anchorAgentKey = asNullableString(row["anchor_agent_key"]);

  const onchainAnchor: OnchainAnchor | undefined =
    anchorContract !== null &&
    anchorTxHash !== null &&
    anchorBlockNumber !== null &&
    anchorAgentKey !== null
      ? {
          contract: anchorContract.toLowerCase() as EthereumAddress,
          txHash: anchorTxHash.toLowerCase() as TxHash,
          blockNumber: anchorBlockNumber,
          agentKey: anchorAgentKey.toLowerCase() as Bytes32,
        }
      : undefined;

  const ipfsCid = asNullableString(row["ipfs_cid"]) ?? undefined;

  return {
    version: STANDING_REPORT_VERSION,
    reportId: asString(row["id"], "id"),
    subject: {
      agentId,
      address: subjectAddress,
      ...(subjectAgentName !== null ? { agentName: subjectAgentName } : {}),
      ...(agentKey !== null ? { agentKey } : {}),
      ...(subjectPrincipal !== null ? { principal: subjectPrincipal } : {}),
    },
    issuedAt: asString(row["issued_at"], "issued_at"),
    expiresAt: asString(row["expires_at"], "expires_at"),
    methodologyVersion: asString(row["methodology_version"], "methodology_version"),
    score: asNumber(row["score"], "score"),
    grade: asString(row["grade"], "grade") as Grade,
    confidence: asNumber(row["confidence"], "confidence"),
    exposureLimit: {
      perJobUsd: asNumber(row["per_job_usd"], "per_job_usd"),
      monthlyUsd: asNumber(row["monthly_usd"], "monthly_usd"),
      currency: "USD",
    },
    subscores,
    reasonCodes,
    evidence,
    dataFreshness: {
      lastIndexedBlock: asNumber(row["last_indexed_block"], "last_indexed_block"),
      lastIndexedAt: asString(row["last_indexed_at"], "last_indexed_at"),
    },
    disclaimer: asNullableString(row["disclaimer"]) ?? DEFAULT_DISCLAIMER,
    reportHash: asString(row["report_hash"], "report_hash"),
    signature: {
      alg: "Ed25519",
      kid: asString(row["key_id"], "key_id"),
      value: asString(row["signature"], "signature"),
    },
    ...(onchainAnchor !== undefined ? { onchainAnchor } : {}),
    ...(ipfsCid !== undefined ? { ipfsCid } : {}),
  };
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL UNIQUE,
  address TEXT NOT NULL,
  token_uri TEXT,
  claimed_at TEXT,
  first_seen_block INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'unclaimed',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_addresses (
  address TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  verified_at TEXT NOT NULL,
  is_primary INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (address, agent_id)
);

CREATE TABLE IF NOT EXISTS claims (
  id TEXT PRIMARY KEY,
  address TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  nonce TEXT NOT NULL,
  typed_data_hash TEXT NOT NULL,
  signature TEXT NOT NULL,
  issued_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS wallet_stats (
  address TEXT PRIMARY KEY,
  tx_count INTEGER NOT NULL DEFAULT 0,
  first_tx_at TEXT,
  last_tx_at TEXT,
  unique_counterparties INTEGER NOT NULL DEFAULT 0,
  inbound_usd REAL NOT NULL DEFAULT 0,
  outbound_usd REAL NOT NULL DEFAULT 0,
  approval_count INTEGER NOT NULL DEFAULT 0,
  unlimited_approvals INTEGER NOT NULL DEFAULT 0,
  unknown_spender_approvals INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  tx_hash TEXT NOT NULL UNIQUE,
  chain_id INTEGER NOT NULL,
  asset TEXT NOT NULL,
  from_address TEXT NOT NULL,
  to_address TEXT NOT NULL,
  amount TEXT NOT NULL,
  block_number INTEGER NOT NULL,
  timestamp TEXT NOT NULL,
  source TEXT NOT NULL,
  agent_id TEXT
);

CREATE TABLE IF NOT EXISTS conduct_events (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  type TEXT NOT NULL,
  severity TEXT NOT NULL,
  source TEXT NOT NULL,
  source_ref TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  metadata_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS performance_snapshots (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  source TEXT NOT NULL,
  window_start TEXT NOT NULL,
  window_end TEXT NOT NULL,
  pnl_usd REAL NOT NULL,
  volume_usd REAL NOT NULL,
  max_drawdown_bps INTEGER NOT NULL,
  trades INTEGER NOT NULL,
  verified INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  agent_key TEXT,
  subject_address TEXT NOT NULL,
  subject_agent_name TEXT,
  subject_principal TEXT,
  methodology_version TEXT NOT NULL,
  score INTEGER NOT NULL,
  grade TEXT NOT NULL,
  confidence INTEGER NOT NULL,
  per_job_usd INTEGER NOT NULL,
  monthly_usd INTEGER NOT NULL,
  reason_codes_json TEXT NOT NULL,
  subscores_json TEXT NOT NULL,
  evidence_json TEXT NOT NULL,
  report_hash TEXT NOT NULL,
  signature TEXT NOT NULL,
  key_id TEXT NOT NULL,
  issued_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_indexed_block INTEGER NOT NULL DEFAULT 0,
  last_indexed_at TEXT NOT NULL,
  disclaimer TEXT NOT NULL,
  anchor_contract TEXT,
  anchor_tx_hash TEXT,
  anchor_block_number INTEGER,
  anchor_agent_key TEXT,
  ipfs_cid TEXT
);

CREATE TABLE IF NOT EXISTS report_purchases (
  id TEXT PRIMARY KEY,
  report_id TEXT NOT NULL,
  payer_address TEXT NOT NULL,
  tx_hash TEXT NOT NULL UNIQUE,
  amount TEXT NOT NULL,
  purchased_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS watchlist (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  watcher_address TEXT NOT NULL,
  created_at TEXT NOT NULL,
  alert_threshold INTEGER NOT NULL,
  UNIQUE(agent_id, watcher_address)
);

CREATE TABLE IF NOT EXISTS nonces (
  address TEXT NOT NULL,
  nonce TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  PRIMARY KEY (address, nonce)
);

CREATE TABLE IF NOT EXISTS indexer_checkpoints (
  name TEXT PRIMARY KEY,
  last_block INTEGER NOT NULL,
  last_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sanctions (
  address TEXT PRIMARY KEY,
  reason TEXT NOT NULL,
  added_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS fleet_agents (
  agent_key TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  principal TEXT NOT NULL,
  salt TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  profile_json TEXT NOT NULL,
  profile_hash TEXT NOT NULL,
  register_tx_hash TEXT,
  registered_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active'
);

CREATE TABLE IF NOT EXISTS report_checks (
  id TEXT PRIMARY KEY,
  agent_key TEXT NOT NULL,
  report_hash TEXT NOT NULL,
  checker_address TEXT NOT NULL,
  tx_hash TEXT NOT NULL,
  log_index INTEGER NOT NULL DEFAULT 0,
  block_number INTEGER NOT NULL,
  checked_at TEXT NOT NULL,
  UNIQUE(tx_hash, log_index)
);

CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  address TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  key_prefix TEXT NOT NULL,
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  last_used_at TEXT
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  metadata_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_agents_agent_id ON agents(agent_id);
CREATE INDEX IF NOT EXISTS idx_agents_address ON agents(address);
CREATE INDEX IF NOT EXISTS idx_agent_addresses_agent_id ON agent_addresses(agent_id);
CREATE INDEX IF NOT EXISTS idx_claims_agent_id ON claims(agent_id);
CREATE INDEX IF NOT EXISTS idx_claims_address ON claims(address);
CREATE INDEX IF NOT EXISTS idx_payments_from_address ON payments(from_address);
CREATE INDEX IF NOT EXISTS idx_payments_to_address ON payments(to_address);
CREATE INDEX IF NOT EXISTS idx_payments_tx_hash ON payments(tx_hash);
CREATE INDEX IF NOT EXISTS idx_payments_agent_id ON payments(agent_id);
CREATE INDEX IF NOT EXISTS idx_conduct_events_agent_id ON conduct_events(agent_id);
CREATE INDEX IF NOT EXISTS idx_performance_snapshots_agent_id ON performance_snapshots(agent_id);
CREATE INDEX IF NOT EXISTS idx_reports_agent_id ON reports(agent_id);
CREATE INDEX IF NOT EXISTS idx_reports_agent_key ON reports(agent_key);
CREATE INDEX IF NOT EXISTS idx_report_purchases_tx_hash ON report_purchases(tx_hash);
CREATE INDEX IF NOT EXISTS idx_report_purchases_payer ON report_purchases(payer_address);
CREATE INDEX IF NOT EXISTS idx_watchlist_watcher_address ON watchlist(watcher_address);
CREATE INDEX IF NOT EXISTS idx_watchlist_agent_id ON watchlist(agent_id);
CREATE INDEX IF NOT EXISTS idx_fleet_agents_principal ON fleet_agents(principal);
CREATE INDEX IF NOT EXISTS idx_fleet_agents_agent_id ON fleet_agents(agent_id);
CREATE INDEX IF NOT EXISTS idx_report_checks_agent_key ON report_checks(agent_key);
CREATE INDEX IF NOT EXISTS idx_report_checks_checker ON report_checks(checker_address);
CREATE INDEX IF NOT EXISTS idx_api_keys_agent_id ON api_keys(agent_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at);
`;

export class SqliteStorageAdapter implements StorageAdapter {
  private readonly db: DatabaseSync;
  private transactionDepth = 0;

  public constructor(dbPath: string = ":memory:") {
    assertPrecondition(dbPath.length > 0, "SQLite dbPath must not be empty");
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.db.exec(SCHEMA_SQL);
  }

  public close(): void {
    this.db.close();
  }

  public runInTransaction<T>(fn: () => T): T {
    if (this.transactionDepth === 0) {
      this.db.exec("BEGIN IMMEDIATE");
      this.transactionDepth = 1;
      try {
        const result = fn();
        this.db.exec("COMMIT");
        return result;
      } catch (err: unknown) {
        try {
          this.db.exec("ROLLBACK");
        } catch {
        }
        throw err;
      } finally {
        this.transactionDepth = 0;
      }
    }

    const spName = "sp_" + String(this.transactionDepth);
    this.db.exec("SAVEPOINT " + spName);
    this.transactionDepth += 1;
    try {
      const result = fn();
      this.db.exec("RELEASE SAVEPOINT " + spName);
      return result;
    } catch (err: unknown) {
      try {
        this.db.exec("ROLLBACK TO SAVEPOINT " + spName);
        this.db.exec("RELEASE SAVEPOINT " + spName);
      } catch {
      }
      throw err;
    } finally {
      this.transactionDepth -= 1;
    }
  }

  public upsertAgent(agent: AgentRecord): void {
    const stmt = this.db.prepare(`
      INSERT INTO agents (
        id, agent_id, address, token_uri, claimed_at, first_seen_block, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(agent_id) DO UPDATE SET
        address = excluded.address,
        token_uri = COALESCE(excluded.token_uri, agents.token_uri),
        claimed_at = COALESCE(excluded.claimed_at, agents.claimed_at),
        first_seen_block = CASE
          WHEN agents.first_seen_block = 0 THEN excluded.first_seen_block
          WHEN excluded.first_seen_block = 0 THEN agents.first_seen_block
          ELSE MIN(agents.first_seen_block, excluded.first_seen_block)
        END,
        status = excluded.status,
        updated_at = excluded.updated_at
    `);
    stmt.run(
      agent.id,
      agent.agentId,
      agent.address.toLowerCase(),
      agent.tokenUri,
      agent.claimedAt,
      agent.firstSeenBlock,
      agent.status,
      agent.createdAt,
      agent.updatedAt
    );
  }

  public getAgentByAgentId(agentId: string): AgentRecord | null {
    const row = this.db
      .prepare("SELECT * FROM agents WHERE agent_id = ? LIMIT 1")
      .get(agentId) as SqlRow | undefined;
    return row !== undefined ? mapAgentRow(row) : null;
  }

  public getAgentByAddress(address: EthereumAddress): AgentRecord | null {
    const row = this.db
      .prepare("SELECT * FROM agents WHERE address = ? LIMIT 1")
      .get(address.toLowerCase()) as SqlRow | undefined;
    return row !== undefined ? mapAgentRow(row) : null;
  }

  public listAgents(rawQuery: Partial<ListAgentsQuery> = {}): AgentDirectoryEntry[] {
    const query = ListAgentsQuerySchema.parse(rawQuery);
    const conditions: string[] = [];
    const params: Array<string | number> = [];

    if (query.status !== undefined) {
      conditions.push("a.status = ?");
      params.push(query.status);
    }
    if (query.search !== undefined && query.search.trim().length > 0) {
      const needle = "%" + query.search.trim().toLowerCase() + "%";
      conditions.push("(LOWER(a.agent_id) LIKE ? OR LOWER(a.address) LIKE ?)");
      params.push(needle, needle);
    }
    if (query.minScore !== undefined) {
      conditions.push("r.score >= ?");
      params.push(query.minScore);
    }
    if (query.maxScore !== undefined) {
      conditions.push("r.score <= ?");
      params.push(query.maxScore);
    }
    if (query.grade !== undefined) {
      conditions.push("r.grade = ?");
      params.push(query.grade);
    }

    const whereClause =
      conditions.length > 0 ? "WHERE " + conditions.join(" AND ") : "";

    const sql = `
      SELECT
        a.*,
        (SELECT COUNT(*) FROM fleet_agents f WHERE f.agent_id = a.agent_id) AS fleet_count
      FROM agents a
      LEFT JOIN reports r ON r.id = (
        SELECT r2.id FROM reports r2
        WHERE r2.agent_id = a.agent_id
        ORDER BY r2.issued_at DESC
        LIMIT 1
      )
      ${whereClause}
      ORDER BY COALESCE(r.score, 0) DESC, a.updated_at DESC
      LIMIT ? OFFSET ?
    `;

    params.push(query.limit, query.offset);
    const rows = this.db.prepare(sql).all(...params) as SqlRow[];
    const entries: AgentDirectoryEntry[] = [];
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (row === undefined) {
        continue;
      }
      const agent = mapAgentRow(row);
      const latestReport = this.getLatestReportByAgentId(agent.agentId);
      const fleetCount = asNumber(row["fleet_count"], "fleet_count");
      entries.push({ agent, latestReport, fleetCount });
    }
    return entries;
  }

  public updateAgentStatus(
    agentId: string,
    status: AgentStatus,
    updatedAt: string
  ): void {
    this.db
      .prepare("UPDATE agents SET status = ?, updated_at = ? WHERE agent_id = ?")
      .run(status, updatedAt, agentId);
  }

  public upsertAgentAddress(record: AgentAddressRecord): void {
    this.db
      .prepare(`
        INSERT INTO agent_addresses (address, agent_id, verified_at, is_primary)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(address, agent_id) DO UPDATE SET
          verified_at = excluded.verified_at,
          is_primary = excluded.is_primary
      `)
      .run(
        record.address.toLowerCase(),
        record.agentId,
        record.verifiedAt,
        record.isPrimary ? 1 : 0
      );
  }

  public listAgentAddresses(agentId: string): AgentAddressRecord[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM agent_addresses WHERE agent_id = ? ORDER BY is_primary DESC, verified_at ASC LIMIT 64"
      )
      .all(agentId) as SqlRow[];
    return rows.map((row) => ({
      address: asString(row["address"], "address").toLowerCase() as EthereumAddress,
      agentId: asString(row["agent_id"], "agent_id"),
      verifiedAt: asString(row["verified_at"], "verified_at"),
      isPrimary: asNumber(row["is_primary"], "is_primary") === 1,
    }));
  }

  public upsertFleetAgent(record: FleetAgentRecord): void {
    this.db
      .prepare(`
        INSERT INTO fleet_agents (
          agent_key, agent_id, principal, salt, name, description, profile_json,
          profile_hash, register_tx_hash, registered_at, updated_at, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(agent_key) DO UPDATE SET
          name = excluded.name,
          description = excluded.description,
          profile_json = excluded.profile_json,
          profile_hash = excluded.profile_hash,
          register_tx_hash = COALESCE(excluded.register_tx_hash, fleet_agents.register_tx_hash),
          updated_at = excluded.updated_at,
          status = excluded.status
      `)
      .run(
        record.agentKey.toLowerCase(),
        record.agentId,
        record.principal.toLowerCase(),
        record.salt.toLowerCase(),
        record.name,
        record.description,
        record.profileJson,
        record.profileHash.toLowerCase(),
        record.registerTxHash !== null ? record.registerTxHash.toLowerCase() : null,
        record.registeredAt,
        record.updatedAt,
        record.status
      );
  }

  public getFleetAgentByKey(agentKey: Bytes32): FleetAgentRecord | null {
    const row = this.db
      .prepare("SELECT * FROM fleet_agents WHERE agent_key = ? LIMIT 1")
      .get(agentKey.toLowerCase()) as SqlRow | undefined;
    return row !== undefined ? mapFleetAgentRow(row) : null;
  }

  public listFleetAgentsByPrincipal(principal: EthereumAddress): FleetAgentRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM fleet_agents WHERE principal = ? ORDER BY registered_at DESC LIMIT ${MAX_FLEET_AGENTS_PER_PRINCIPAL}`
      )
      .all(principal.toLowerCase()) as SqlRow[];
    return rows.map(mapFleetAgentRow);
  }

  public listFleetAgentsByAgentId(agentId: string): FleetAgentRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM fleet_agents WHERE agent_id = ? ORDER BY registered_at DESC LIMIT ${MAX_FLEET_AGENTS_PER_PRINCIPAL}`
      )
      .all(agentId) as SqlRow[];
    return rows.map(mapFleetAgentRow);
  }

  public createNonce(record: NonceRecord): void {
    this.db
      .prepare(`
        INSERT INTO nonces (address, nonce, expires_at, used_at)
        VALUES (?, ?, ?, ?)
      `)
      .run(
        record.address.toLowerCase(),
        record.nonce,
        record.expiresAt,
        record.usedAt
      );
  }

  public getNonce(address: EthereumAddress, nonce: string): NonceRecord | null {
    const row = this.db
      .prepare("SELECT * FROM nonces WHERE address = ? AND nonce = ? LIMIT 1")
      .get(address.toLowerCase(), nonce) as SqlRow | undefined;
    if (row === undefined) {
      return null;
    }
    return {
      address: asString(row["address"], "address").toLowerCase() as EthereumAddress,
      nonce: asString(row["nonce"], "nonce"),
      expiresAt: asString(row["expires_at"], "expires_at"),
      usedAt: asNullableString(row["used_at"]),
    };
  }

  public consumeNonceAndRecordClaim(params: ConsumeNonceAndClaimParams): {
    claim: ClaimRecord;
    agent: AgentRecord;
    apiKeyRecord: ApiKeyRecord | null;
  } {
    const addr = params.address.toLowerCase() as EthereumAddress;
    return this.runInTransaction(() => {
      const nonceRow = this.db
        .prepare("SELECT * FROM nonces WHERE address = ? AND nonce = ? LIMIT 1")
        .get(addr, params.nonce) as SqlRow | undefined;

      if (nonceRow === undefined) {
        throw new StandingError("INVALID_INPUT", "Claim nonce not found");
      }
      const existingUsedAt = asNullableString(nonceRow["used_at"]);
      if (existingUsedAt !== null) {
        throw new StandingError("REPLAY_DETECTED", "Claim nonce already used");
      }
      const nonceExpiresAt = asString(nonceRow["expires_at"], "expires_at");
      if (Date.parse(params.nowIso) > Date.parse(nonceExpiresAt)) {
        throw new StandingError("INVALID_INPUT", "Claim nonce expired");
      }

      const existingAgentByAddress = this.db
        .prepare("SELECT agent_id FROM agents WHERE address = ? LIMIT 1")
        .get(addr) as SqlRow | undefined;
      if (
        existingAgentByAddress !== undefined &&
        asString(existingAgentByAddress["agent_id"], "agent_id") !== params.agentId
      ) {
        throw new StandingError(
          "CONFLICT",
          "Address is already associated with a different Agent ID"
        );
      }

      const existingAgentById = this.db
        .prepare("SELECT address FROM agents WHERE agent_id = ? LIMIT 1")
        .get(params.agentId) as SqlRow | undefined;
      if (
        existingAgentById !== undefined &&
        asString(existingAgentById["address"], "address").toLowerCase() !== addr
      ) {
        throw new StandingError(
          "CONFLICT",
          "Agent ID is already claimed by a different address"
        );
      }

      this.db
        .prepare("UPDATE nonces SET used_at = ? WHERE address = ? AND nonce = ?")
        .run(params.nowIso, addr, params.nonce);

      const claim: ClaimRecord = {
        id: params.claimId,
        address: addr,
        agentId: params.agentId,
        nonce: params.nonce,
        typedDataHash: params.typedDataHash.toLowerCase() as Bytes32,
        signature: params.signature,
        issuedAt: params.issuedAt,
        expiresAt: params.expiresAt,
        usedAt: params.nowIso,
      };

      this.db
        .prepare(`
          INSERT INTO claims (
            id, address, agent_id, nonce, typed_data_hash, signature, issued_at, expires_at, used_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          claim.id,
          claim.address,
          claim.agentId,
          claim.nonce,
          claim.typedDataHash,
          claim.signature,
          claim.issuedAt,
          claim.expiresAt,
          claim.usedAt
        );

      const agent: AgentRecord = {
        id: params.agentRecordId,
        agentId: params.agentId,
        address: addr,
        tokenUri: params.tokenUri,
        claimedAt: params.nowIso,
        firstSeenBlock: params.firstSeenBlock,
        status: "claimed",
        createdAt: params.nowIso,
        updatedAt: params.nowIso,
      };

      this.upsertAgent(agent);
      this.upsertAgentAddress({
        address: addr,
        agentId: params.agentId,
        verifiedAt: params.nowIso,
        isPrimary: true,
      });

      let apiKeyRecord: ApiKeyRecord | null = null;
      if (params.apiKey !== undefined) {
        this.db
          .prepare(
            "UPDATE api_keys SET revoked_at = ? WHERE agent_id = ? AND revoked_at IS NULL"
          )
          .run(params.nowIso, params.agentId);

        apiKeyRecord = {
          id: params.apiKey.id,
          agentId: params.agentId,
          address: addr,
          keyHash: params.apiKey.keyHash,
          keyPrefix: params.apiKey.keyPrefix,
          createdAt: params.nowIso,
          revokedAt: null,
          lastUsedAt: null,
        };

        this.db
          .prepare(`
            INSERT INTO api_keys (
              id, agent_id, address, key_hash, key_prefix, created_at, revoked_at, last_used_at
            ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)
          `)
          .run(
            apiKeyRecord.id,
            apiKeyRecord.agentId,
            apiKeyRecord.address,
            apiKeyRecord.keyHash,
            apiKeyRecord.keyPrefix,
            apiKeyRecord.createdAt
          );
      }

      const persistedAgent = this.getAgentByAgentId(params.agentId) ?? agent;
      return { claim, agent: persistedAgent, apiKeyRecord };
    });
  }

  public listClaimsByAgentId(agentId: string): ClaimRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM claims WHERE agent_id = ? ORDER BY used_at DESC LIMIT ${MAX_LIST_LIMIT}`
      )
      .all(agentId) as SqlRow[];
    return rows.map((row) => ({
      id: asString(row["id"], "id"),
      address: asString(row["address"], "address").toLowerCase() as EthereumAddress,
      agentId: asString(row["agent_id"], "agent_id"),
      nonce: asString(row["nonce"], "nonce"),
      typedDataHash: asString(row["typed_data_hash"], "typed_data_hash").toLowerCase() as Bytes32,
      signature: asString(row["signature"], "signature") as `0x${string}`,
      issuedAt: asString(row["issued_at"], "issued_at"),
      expiresAt: asString(row["expires_at"], "expires_at"),
      usedAt: asString(row["used_at"], "used_at"),
    }));
  }

  public upsertWalletStats(stats: WalletStats): void {
    this.db
      .prepare(`
        INSERT INTO wallet_stats (
          address, tx_count, first_tx_at, last_tx_at, unique_counterparties,
          inbound_usd, outbound_usd, approval_count, unlimited_approvals,
          unknown_spender_approvals, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(address) DO UPDATE SET
          tx_count = excluded.tx_count,
          first_tx_at = excluded.first_tx_at,
          last_tx_at = excluded.last_tx_at,
          unique_counterparties = excluded.unique_counterparties,
          inbound_usd = excluded.inbound_usd,
          outbound_usd = excluded.outbound_usd,
          approval_count = excluded.approval_count,
          unlimited_approvals = excluded.unlimited_approvals,
          unknown_spender_approvals = excluded.unknown_spender_approvals,
          updated_at = excluded.updated_at
      `)
      .run(
        stats.address.toLowerCase(),
        stats.txCount,
        stats.firstTxAt,
        stats.lastTxAt,
        stats.uniqueCounterparties,
        stats.inboundUsd,
        stats.outboundUsd,
        stats.approvalCount,
        stats.unlimitedApprovals,
        stats.unknownSpenderApprovals,
        stats.updatedAt
      );
  }

  public getWalletStats(address: EthereumAddress): WalletStats | null {
    const row = this.db
      .prepare("SELECT * FROM wallet_stats WHERE address = ? LIMIT 1")
      .get(address.toLowerCase()) as SqlRow | undefined;
    if (row === undefined) {
      return null;
    }
    return {
      address: asString(row["address"], "address").toLowerCase() as EthereumAddress,
      txCount: asNumber(row["tx_count"], "tx_count"),
      firstTxAt: asNullableString(row["first_tx_at"]),
      lastTxAt: asNullableString(row["last_tx_at"]),
      uniqueCounterparties: asNumber(
        row["unique_counterparties"],
        "unique_counterparties"
      ),
      inboundUsd: asNumber(row["inbound_usd"], "inbound_usd"),
      outboundUsd: asNumber(row["outbound_usd"], "outbound_usd"),
      approvalCount: asNumber(row["approval_count"], "approval_count"),
      unlimitedApprovals: asNumber(
        row["unlimited_approvals"],
        "unlimited_approvals"
      ),
      unknownSpenderApprovals: asNumber(
        row["unknown_spender_approvals"],
        "unknown_spender_approvals"
      ),
      updatedAt: asString(row["updated_at"], "updated_at"),
    };
  }

  public insertPayment(payment: PaymentRecord): void {
    try {
      this.db
        .prepare(`
          INSERT INTO payments (
            id, tx_hash, chain_id, asset, from_address, to_address,
            amount, block_number, timestamp, source, agent_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          payment.id,
          payment.txHash.toLowerCase(),
          payment.chainId,
          payment.asset.toLowerCase(),
          payment.fromAddress.toLowerCase(),
          payment.toAddress.toLowerCase(),
          payment.amount,
          payment.blockNumber,
          payment.timestamp,
          payment.source,
          payment.agentId
        );
    } catch (err: unknown) {
      if (isUniqueConstraintError(err)) {
        throw new StandingError("REPLAY_DETECTED", "Payment tx_hash already recorded", {
          txHash: payment.txHash,
        });
      }
      throw err;
    }
  }

  public getPaymentByTxHash(txHash: TxHash): PaymentRecord | null {
    const row = this.db
      .prepare("SELECT * FROM payments WHERE tx_hash = ? LIMIT 1")
      .get(txHash.toLowerCase()) as SqlRow | undefined;
    return row !== undefined ? mapPaymentRow(row) : null;
  }

  public listPaymentsByAddress(
    address: EthereumAddress,
    limit: number = MAX_LIST_LIMIT
  ): PaymentRecord[] {
    const bounded = Math.min(Math.max(1, limit), MAX_PAYMENTS_PER_SCORE);
    const addr = address.toLowerCase();
    const rows = this.db
      .prepare(
        "SELECT * FROM payments WHERE from_address = ? OR to_address = ? ORDER BY timestamp DESC LIMIT ?"
      )
      .all(addr, addr, bounded) as SqlRow[];
    return rows.map(mapPaymentRow);
  }

  public listPaymentsByAgentId(
    agentId: string,
    limit: number = MAX_LIST_LIMIT
  ): PaymentRecord[] {
    const bounded = Math.min(Math.max(1, limit), MAX_PAYMENTS_PER_SCORE);
    const rows = this.db
      .prepare(
        "SELECT * FROM payments WHERE agent_id = ? ORDER BY timestamp DESC LIMIT ?"
      )
      .all(agentId, bounded) as SqlRow[];
    return rows.map(mapPaymentRow);
  }

  public insertConductEvent(event: ConductEventRecord): void {
    this.db
      .prepare(`
        INSERT INTO conduct_events (
          id, agent_id, type, severity, source, source_ref, occurred_at, metadata_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        event.id,
        event.agentId,
        event.type,
        event.severity,
        event.source,
        event.sourceRef,
        event.occurredAt,
        event.metadataJson
      );
  }

  public listConductEventsByAgentId(
    agentId: string,
    limit: number = MAX_LIST_LIMIT
  ): ConductEventRecord[] {
    const bounded = Math.min(Math.max(1, limit), MAX_PAYMENTS_PER_SCORE);
    const rows = this.db
      .prepare(
        "SELECT * FROM conduct_events WHERE agent_id = ? ORDER BY occurred_at DESC LIMIT ?"
      )
      .all(agentId, bounded) as SqlRow[];
    return rows.map((row) => ({
      id: asString(row["id"], "id"),
      agentId: asString(row["agent_id"], "agent_id"),
      type: asString(row["type"], "type") as ConductEventType,
      severity: asString(row["severity"], "severity") as ConductSeverity,
      source: asString(row["source"], "source"),
      sourceRef: asString(row["source_ref"], "source_ref"),
      occurredAt: asString(row["occurred_at"], "occurred_at"),
      metadataJson: asString(row["metadata_json"], "metadata_json"),
    }));
  }

  public upsertPerformanceSnapshot(snapshot: PerformanceSnapshotRecord): void {
    this.db
      .prepare(`
        INSERT INTO performance_snapshots (
          id, agent_id, source, window_start, window_end, pnl_usd,
          volume_usd, max_drawdown_bps, trades, verified, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          pnl_usd = excluded.pnl_usd,
          volume_usd = excluded.volume_usd,
          max_drawdown_bps = excluded.max_drawdown_bps,
          trades = excluded.trades,
          verified = excluded.verified,
          updated_at = excluded.updated_at
      `)
      .run(
        snapshot.id,
        snapshot.agentId,
        snapshot.source,
        snapshot.windowStart,
        snapshot.windowEnd,
        snapshot.pnlUsd,
        snapshot.volumeUsd,
        snapshot.maxDrawdownBps,
        snapshot.trades,
        snapshot.verified ? 1 : 0,
        snapshot.updatedAt
      );
  }

  public getLatestPerformanceSnapshot(
    agentId: string
  ): PerformanceSnapshotRecord | null {
    const row = this.db
      .prepare(
        "SELECT * FROM performance_snapshots WHERE agent_id = ? ORDER BY updated_at DESC LIMIT 1"
      )
      .get(agentId) as SqlRow | undefined;
    if (row === undefined) {
      return null;
    }
    return {
      id: asString(row["id"], "id"),
      agentId: asString(row["agent_id"], "agent_id"),
      source: asString(row["source"], "source"),
      windowStart: asString(row["window_start"], "window_start"),
      windowEnd: asString(row["window_end"], "window_end"),
      pnlUsd: asNumber(row["pnl_usd"], "pnl_usd"),
      volumeUsd: asNumber(row["volume_usd"], "volume_usd"),
      maxDrawdownBps: asNumber(row["max_drawdown_bps"], "max_drawdown_bps"),
      trades: asNumber(row["trades"], "trades"),
      verified: asNumber(row["verified"], "verified") === 1,
      updatedAt: asString(row["updated_at"], "updated_at"),
    };
  }

  public insertReport(report: ReportV1, agentKey: Bytes32 | null = null): void {
    const effectiveAgentKey = agentKey ?? report.subject.agentKey ?? null;
    const anchor = report.onchainAnchor;
    this.db
      .prepare(`
        INSERT INTO reports (
          id, agent_id, agent_key, subject_address, subject_agent_name, subject_principal,
          methodology_version, score, grade, confidence, per_job_usd, monthly_usd,
          reason_codes_json, subscores_json, evidence_json, report_hash, signature, key_id,
          issued_at, expires_at, last_indexed_block, last_indexed_at, disclaimer,
          anchor_contract, anchor_tx_hash, anchor_block_number, anchor_agent_key, ipfs_cid
        ) VALUES (
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?
        )
      `)
      .run(
        report.reportId,
        report.subject.agentId,
        effectiveAgentKey !== null ? effectiveAgentKey.toLowerCase() : null,
        report.subject.address.toLowerCase(),
        report.subject.agentName ?? null,
        report.subject.principal !== undefined
          ? report.subject.principal.toLowerCase()
          : null,
        report.methodologyVersion,
        report.score,
        report.grade,
        report.confidence,
        report.exposureLimit.perJobUsd,
        report.exposureLimit.monthlyUsd,
        JSON.stringify(report.reasonCodes),
        JSON.stringify(report.subscores),
        JSON.stringify(report.evidence),
        report.reportHash,
        report.signature.value,
        report.signature.kid,
        report.issuedAt,
        report.expiresAt,
        report.dataFreshness.lastIndexedBlock,
        report.dataFreshness.lastIndexedAt,
        report.disclaimer,
        anchor !== undefined ? anchor.contract.toLowerCase() : null,
        anchor !== undefined ? anchor.txHash.toLowerCase() : null,
        anchor !== undefined ? anchor.blockNumber : null,
        anchor !== undefined ? anchor.agentKey.toLowerCase() : null,
        report.ipfsCid ?? null
      );
  }

  public getReportById(reportId: string): ReportV1 | null {
    const row = this.db
      .prepare("SELECT * FROM reports WHERE id = ? LIMIT 1")
      .get(reportId) as SqlRow | undefined;
    return row !== undefined ? mapReportRow(row) : null;
  }

  public getLatestReportByAgentId(agentId: string): ReportV1 | null {
    const row = this.db
      .prepare(
        "SELECT * FROM reports WHERE agent_id = ? ORDER BY issued_at DESC LIMIT 1"
      )
      .get(agentId) as SqlRow | undefined;
    return row !== undefined ? mapReportRow(row) : null;
  }

  public getLatestReportByAgentKey(agentKey: Bytes32): ReportV1 | null {
    const row = this.db
      .prepare(
        "SELECT * FROM reports WHERE agent_key = ? ORDER BY issued_at DESC LIMIT 1"
      )
      .get(agentKey.toLowerCase()) as SqlRow | undefined;
    return row !== undefined ? mapReportRow(row) : null;
  }

  public attachReportAnchor(reportId: string, anchor: OnchainAnchor): void {
    this.db
      .prepare(`
        UPDATE reports
        SET anchor_contract = ?, anchor_tx_hash = ?, anchor_block_number = ?, anchor_agent_key = ?, agent_key = COALESCE(agent_key, ?)
        WHERE id = ?
      `)
      .run(
        anchor.contract.toLowerCase(),
        anchor.txHash.toLowerCase(),
        anchor.blockNumber,
        anchor.agentKey.toLowerCase(),
        anchor.agentKey.toLowerCase(),
        reportId
      );
  }

  public attachReportAnchorByHash(
    agentKey: Bytes32,
    reportHash: string,
    anchor: OnchainAnchor
  ): boolean {
    const normalizedHash = normalizeReportHash(reportHash);
    const normalizedKey = agentKey.toLowerCase();
    const result = this.db
      .prepare(`
        UPDATE reports
        SET anchor_contract = ?, anchor_tx_hash = ?, anchor_block_number = ?, anchor_agent_key = ?, agent_key = COALESCE(agent_key, ?)
        WHERE report_hash = ? AND (agent_key = ? OR agent_key IS NULL)
      `)
      .run(
        anchor.contract.toLowerCase(),
        anchor.txHash.toLowerCase(),
        anchor.blockNumber,
        anchor.agentKey.toLowerCase(),
        normalizedKey,
        normalizedHash,
        normalizedKey
      );
    return Number(result.changes) > 0;
  }

  public recordPaymentAndReportPurchase(
    params: RecordPaymentAndPurchaseParams
  ): {
    payment: PaymentRecord;
    purchase: ReportPurchaseRecord;
  } {
    const paymentTxHash = params.payment.txHash.toLowerCase() as TxHash;
    const purchaseTxHash = params.purchase.txHash.toLowerCase() as TxHash;
    assertPrecondition(
      paymentTxHash === purchaseTxHash,
      "Payment and report purchase txHash must match"
    );

    return this.runInTransaction(() => {
      const existingPayment = this.db
        .prepare("SELECT id FROM payments WHERE tx_hash = ? LIMIT 1")
        .get(paymentTxHash) as SqlRow | undefined;
      if (existingPayment !== undefined) {
        throw new StandingError("REPLAY_DETECTED", "Payment txHash already used", {
          txHash: paymentTxHash,
        });
      }

      const existingPurchase = this.db
        .prepare("SELECT id FROM report_purchases WHERE tx_hash = ? LIMIT 1")
        .get(purchaseTxHash) as SqlRow | undefined;
      if (existingPurchase !== undefined) {
        throw new StandingError(
          "REPLAY_DETECTED",
          "Report purchase txHash already used",
          { txHash: purchaseTxHash }
        );
      }

      const normalizedPayment: PaymentRecord = {
        ...params.payment,
        txHash: paymentTxHash,
        asset: params.payment.asset.toLowerCase() as EthereumAddress,
        fromAddress: params.payment.fromAddress.toLowerCase() as EthereumAddress,
        toAddress: params.payment.toAddress.toLowerCase() as EthereumAddress,
      };
      const normalizedPurchase: ReportPurchaseRecord = {
        ...params.purchase,
        txHash: purchaseTxHash,
        payerAddress: params.purchase.payerAddress.toLowerCase() as EthereumAddress,
      };

      try {
        this.db
          .prepare(`
            INSERT INTO payments (
              id, tx_hash, chain_id, asset, from_address, to_address,
              amount, block_number, timestamp, source, agent_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            normalizedPayment.id,
            normalizedPayment.txHash,
            normalizedPayment.chainId,
            normalizedPayment.asset,
            normalizedPayment.fromAddress,
            normalizedPayment.toAddress,
            normalizedPayment.amount,
            normalizedPayment.blockNumber,
            normalizedPayment.timestamp,
            normalizedPayment.source,
            normalizedPayment.agentId
          );

        this.db
          .prepare(`
            INSERT INTO report_purchases (
              id, report_id, payer_address, tx_hash, amount, purchased_at
            ) VALUES (?, ?, ?, ?, ?, ?)
          `)
          .run(
            normalizedPurchase.id,
            normalizedPurchase.reportId,
            normalizedPurchase.payerAddress,
            normalizedPurchase.txHash,
            normalizedPurchase.amount,
            normalizedPurchase.purchasedAt
          );
      } catch (err: unknown) {
        if (isUniqueConstraintError(err)) {
          throw new StandingError("REPLAY_DETECTED", "Duplicate payment txHash", {
            txHash: paymentTxHash,
          });
        }
        throw err;
      }

      return { payment: normalizedPayment, purchase: normalizedPurchase };
    });
  }

  public getReportPurchaseByTxHash(txHash: TxHash): ReportPurchaseRecord | null {
    const row = this.db
      .prepare("SELECT * FROM report_purchases WHERE tx_hash = ? LIMIT 1")
      .get(txHash.toLowerCase()) as SqlRow | undefined;
    if (row === undefined) {
      return null;
    }
    return {
      id: asString(row["id"], "id"),
      reportId: asString(row["report_id"], "report_id"),
      payerAddress: asString(row["payer_address"], "payer_address").toLowerCase() as EthereumAddress,
      txHash: asString(row["tx_hash"], "tx_hash").toLowerCase() as TxHash,
      amount: asString(row["amount"], "amount"),
      purchasedAt: asString(row["purchased_at"], "purchased_at"),
    };
  }

  public listReportPurchasesByReportId(reportId: string): ReportPurchaseRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM report_purchases WHERE report_id = ? ORDER BY purchased_at DESC LIMIT ${MAX_LIST_LIMIT}`
      )
      .all(reportId) as SqlRow[];
    return rows.map((row) => ({
      id: asString(row["id"], "id"),
      reportId: asString(row["report_id"], "report_id"),
      payerAddress: asString(row["payer_address"], "payer_address").toLowerCase() as EthereumAddress,
      txHash: asString(row["tx_hash"], "tx_hash").toLowerCase() as TxHash,
      amount: asString(row["amount"], "amount"),
      purchasedAt: asString(row["purchased_at"], "purchased_at"),
    }));
  }

  public countReportPurchasesByPayerSince(
    payerAddress: EthereumAddress,
    sinceIso: string
  ): number {
    const row = this.db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM report_purchases WHERE payer_address = ? AND purchased_at >= ?"
      )
      .get(payerAddress.toLowerCase(), sinceIso) as SqlRow | undefined;
    return row !== undefined ? asNumber(row["cnt"], "cnt") : 0;
  }

  public insertReportCheck(check: ReportCheckInput): void {
    const normalizedHash = normalizeReportHash(check.reportHash);
    const logIndex = check.logIndex ?? 0;
    assertPrecondition(
      Number.isInteger(logIndex) && logIndex >= 0,
      "logIndex must be a non-negative integer"
    );
    try {
      this.db
        .prepare(`
          INSERT INTO report_checks (
            id, agent_key, report_hash, checker_address, tx_hash, log_index, block_number, checked_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          check.id,
          check.agentKey.toLowerCase(),
          normalizedHash,
          check.checkerAddress.toLowerCase(),
          check.txHash.toLowerCase(),
          logIndex,
          check.blockNumber,
          check.checkedAt
        );
    } catch (err: unknown) {
      if (isUniqueConstraintError(err)) {
        throw new StandingError(
          "REPLAY_DETECTED",
          "Report check (tx_hash, log_index) already recorded",
          {
            txHash: check.txHash,
            logIndex,
          }
        );
      }
      throw err;
    }
  }

  public listReportChecksByAgentKey(
    agentKey: Bytes32,
    limit: number = MAX_LIST_LIMIT
  ): ReportCheckRecord[] {
    const bounded = Math.min(Math.max(1, limit), MAX_LIST_LIMIT);
    const rows = this.db
      .prepare(
        "SELECT * FROM report_checks WHERE agent_key = ? ORDER BY checked_at DESC, log_index DESC LIMIT ?"
      )
      .all(agentKey.toLowerCase(), bounded) as SqlRow[];
    return rows.map((row) => ({
      id: asString(row["id"], "id"),
      agentKey: asString(row["agent_key"], "agent_key").toLowerCase() as Bytes32,
      reportHash: normalizeReportHash(asString(row["report_hash"], "report_hash")),
      checkerAddress: asString(
        row["checker_address"],
        "checker_address"
      ).toLowerCase() as EthereumAddress,
      txHash: asString(row["tx_hash"], "tx_hash").toLowerCase() as TxHash,
      logIndex: asNumber(row["log_index"], "log_index"),
      blockNumber: asNumber(row["block_number"], "block_number"),
      checkedAt: asString(row["checked_at"], "checked_at"),
    }));
  }

  public upsertWatchEntry(entry: WatchEntry): void {
    const countRow = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM watchlist WHERE watcher_address = ?")
      .get(entry.watcherAddress.toLowerCase()) as SqlRow | undefined;
    const count = countRow !== undefined ? asNumber(countRow["cnt"], "cnt") : 0;
    assertPrecondition(
      count < MAX_WATCHLIST_PER_USER,
      "Watchlist entry limit reached for watcher"
    );

    this.db
      .prepare(`
        INSERT INTO watchlist (id, agent_id, watcher_address, created_at, alert_threshold)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(agent_id, watcher_address) DO UPDATE SET
          alert_threshold = excluded.alert_threshold
      `)
      .run(
        entry.id,
        entry.agentId,
        entry.watcherAddress.toLowerCase(),
        entry.createdAt,
        entry.alertThreshold
      );
  }

  public removeWatchEntry(
    watcherAddress: EthereumAddress,
    agentId: string
  ): void {
    this.db
      .prepare(
        "DELETE FROM watchlist WHERE watcher_address = ? AND agent_id = ?"
      )
      .run(watcherAddress.toLowerCase(), agentId);
  }

  public listWatchlistByWatcher(watcherAddress: EthereumAddress): WatchEntry[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM watchlist WHERE watcher_address = ? ORDER BY created_at DESC LIMIT ${MAX_WATCHLIST_PER_USER}`
      )
      .all(watcherAddress.toLowerCase()) as SqlRow[];
    return rows.map((row) => ({
      id: asString(row["id"], "id"),
      agentId: asString(row["agent_id"], "agent_id"),
      watcherAddress: asString(
        row["watcher_address"],
        "watcher_address"
      ).toLowerCase() as EthereumAddress,
      createdAt: asString(row["created_at"], "created_at"),
      alertThreshold: asNumber(row["alert_threshold"], "alert_threshold"),
    }));
  }

  public listWatchersByAgentId(agentId: string): WatchEntry[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM watchlist WHERE agent_id = ? ORDER BY created_at DESC LIMIT ${MAX_WATCHLIST_PER_USER}`
      )
      .all(agentId) as SqlRow[];
    return rows.map((row) => ({
      id: asString(row["id"], "id"),
      agentId: asString(row["agent_id"], "agent_id"),
      watcherAddress: asString(
        row["watcher_address"],
        "watcher_address"
      ).toLowerCase() as EthereumAddress,
      createdAt: asString(row["created_at"], "created_at"),
      alertThreshold: asNumber(row["alert_threshold"], "alert_threshold"),
    }));
  }

  public upsertIndexerCheckpoint(checkpoint: IndexerCheckpoint): void {
    this.db
      .prepare(`
        INSERT INTO indexer_checkpoints (name, last_block, last_at)
        VALUES (?, ?, ?)
        ON CONFLICT(name) DO UPDATE SET
          last_block = excluded.last_block,
          last_at = excluded.last_at
      `)
      .run(checkpoint.name, checkpoint.lastBlock, checkpoint.lastAt);
  }

  public getIndexerCheckpoint(name: string): IndexerCheckpoint | null {
    const row = this.db
      .prepare("SELECT * FROM indexer_checkpoints WHERE name = ? LIMIT 1")
      .get(name) as SqlRow | undefined;
    if (row === undefined) {
      return null;
    }
    return {
      name: asString(row["name"], "name"),
      lastBlock: asNumber(row["last_block"], "last_block"),
      lastAt: asString(row["last_at"], "last_at"),
    };
  }

  public upsertSanction(sanction: SanctionRecord): void {
    this.db
      .prepare(`
        INSERT INTO sanctions (address, reason, added_at)
        VALUES (?, ?, ?)
        ON CONFLICT(address) DO UPDATE SET
          reason = excluded.reason,
          added_at = excluded.added_at
      `)
      .run(sanction.address.toLowerCase(), sanction.reason, sanction.addedAt);
  }

  public removeSanction(address: EthereumAddress): void {
    this.db
      .prepare("DELETE FROM sanctions WHERE address = ?")
      .run(address.toLowerCase());
  }

  public getSanction(address: EthereumAddress): SanctionRecord | null {
    const row = this.db
      .prepare("SELECT * FROM sanctions WHERE address = ? LIMIT 1")
      .get(address.toLowerCase()) as SqlRow | undefined;
    if (row === undefined) {
      return null;
    }
    return {
      address: asString(row["address"], "address").toLowerCase() as EthereumAddress,
      reason: asString(row["reason"], "reason"),
      addedAt: asString(row["added_at"], "added_at"),
    };
  }

  public listSanctions(limit: number = MAX_LIST_LIMIT): SanctionRecord[] {
    const bounded = Math.min(Math.max(1, limit), MAX_LIST_LIMIT);
    const rows = this.db
      .prepare("SELECT * FROM sanctions ORDER BY added_at DESC LIMIT ?")
      .all(bounded) as SqlRow[];
    return rows.map((row) => ({
      address: asString(row["address"], "address").toLowerCase() as EthereumAddress,
      reason: asString(row["reason"], "reason"),
      addedAt: asString(row["added_at"], "added_at"),
    }));
  }

  public getApiKeyByHash(keyHash: string): ApiKeyRecord | null {
    const row = this.db
      .prepare("SELECT * FROM api_keys WHERE key_hash = ? LIMIT 1")
      .get(keyHash) as SqlRow | undefined;
    if (row === undefined) {
      return null;
    }
    return {
      id: asString(row["id"], "id"),
      agentId: asString(row["agent_id"], "agent_id"),
      address: asString(row["address"], "address").toLowerCase() as EthereumAddress,
      keyHash: asString(row["key_hash"], "key_hash"),
      keyPrefix: asString(row["key_prefix"], "key_prefix"),
      createdAt: asString(row["created_at"], "created_at"),
      revokedAt: asNullableString(row["revoked_at"]),
      lastUsedAt: asNullableString(row["last_used_at"]),
    };
  }

  public touchApiKey(id: string, usedAt: string): void {
    this.db
      .prepare("UPDATE api_keys SET last_used_at = ? WHERE id = ?")
      .run(usedAt, id);
  }

  public revokeApiKeysForAgent(agentId: string, revokedAt: string): void {
    this.db
      .prepare(
        "UPDATE api_keys SET revoked_at = ? WHERE agent_id = ? AND revoked_at IS NULL"
      )
      .run(revokedAt, agentId);
  }

  public insertAuditLog(log: AuditLogRecord): void {
    this.db
      .prepare(`
        INSERT INTO audit_logs (
          id, actor, action, target_type, target_id, metadata_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        log.id,
        log.actor,
        log.action,
        log.targetType,
        log.targetId,
        log.metadataJson,
        log.createdAt
      );
  }

  public listAuditLogs(limit: number = MAX_LIST_LIMIT): AuditLogRecord[] {
    const bounded = Math.min(Math.max(1, limit), MAX_LIST_LIMIT);
    const rows = this.db
      .prepare("SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT ?")
      .all(bounded) as SqlRow[];
    return rows.map((row) => ({
      id: asString(row["id"], "id"),
      actor: asString(row["actor"], "actor"),
      action: asString(row["action"], "action"),
      targetType: asString(row["target_type"], "target_type"),
      targetId: asString(row["target_id"], "target_id"),
      metadataJson: asString(row["metadata_json"], "metadata_json"),
      createdAt: asString(row["created_at"], "created_at"),
    }));
  }

  public getStatsProof(
    nowIso: string = new Date().toISOString(),
    proofLimit: number = MAX_LIST_LIMIT,
    options: { excludeDemo?: boolean } = {}
  ): StatsProof {
    const boundedLimit = Math.min(Math.max(1, proofLimit), MAX_LIST_LIMIT);
    const excludeDemo = options.excludeDemo === true;

    const claimantsRows = this.db
      .prepare(
        excludeDemo
          ? "SELECT DISTINCT c.address FROM claims c LEFT JOIN agents a ON a.agent_id = c.agent_id WHERE c.id NOT LIKE 'clm_demo_%' AND (a.token_uri IS NULL OR a.token_uri NOT LIKE 'standing-demo://%')"
          : "SELECT DISTINCT address FROM claims"
      )
      .all() as SqlRow[];
    const payersRows = this.db
      .prepare(
        excludeDemo
          ? "SELECT DISTINCT p.from_address AS address FROM report_purchases rp INNER JOIN payments p ON p.tx_hash = rp.tx_hash WHERE p.agent_id IS NOT NULL AND p.id NOT LIKE 'pay_demo_%' AND rp.id NOT LIKE 'pur_demo_%'"
          : "SELECT DISTINCT p.from_address AS address FROM report_purchases rp INNER JOIN payments p ON p.tx_hash = rp.tx_hash WHERE p.agent_id IS NOT NULL"
      )
      .all() as SqlRow[];
    const registrantsRows = this.db
      .prepare(
        excludeDemo
          ? "SELECT DISTINCT f.principal AS address FROM fleet_agents f LEFT JOIN agents a ON a.agent_id = f.agent_id WHERE f.status = 'active' AND f.register_tx_hash IS NOT NULL AND (a.token_uri IS NULL OR a.token_uri NOT LIKE 'standing-demo://%')"
          : "SELECT DISTINCT principal AS address FROM fleet_agents WHERE status = 'active' AND register_tx_hash IS NOT NULL"
      )
      .all() as SqlRow[];
    const checkersRows = this.db
      .prepare(
        excludeDemo
          ? "SELECT DISTINCT checker_address AS address FROM report_checks WHERE id NOT LIKE 'chk_demo_%'"
          : "SELECT DISTINCT checker_address AS address FROM report_checks"
      )
      .all() as SqlRow[];

    const holderSet = new Set<string>();
    for (const row of claimantsRows) {
      holderSet.add(asString(row["address"], "address").toLowerCase());
    }
    for (const row of payersRows) {
      holderSet.add(asString(row["address"], "address").toLowerCase());
    }
    for (const row of registrantsRows) {
      holderSet.add(asString(row["address"], "address").toLowerCase());
    }
    for (const row of checkersRows) {
      holderSet.add(asString(row["address"], "address").toLowerCase());
    }

    const totalAgentsRow = this.db
      .prepare(
        excludeDemo
          ? "SELECT COUNT(*) AS cnt FROM agents WHERE token_uri IS NULL OR token_uri NOT LIKE 'standing-demo://%'"
          : "SELECT COUNT(*) AS cnt FROM agents"
      )
      .get() as SqlRow | undefined;
    const totalFleetRow = this.db
      .prepare(
        excludeDemo
          ? "SELECT COUNT(*) AS cnt FROM fleet_agents f LEFT JOIN agents a ON a.agent_id = f.agent_id WHERE f.status = 'active' AND f.register_tx_hash IS NOT NULL AND (a.token_uri IS NULL OR a.token_uri NOT LIKE 'standing-demo://%')"
          : "SELECT COUNT(*) AS cnt FROM fleet_agents WHERE status = 'active' AND register_tx_hash IS NOT NULL"
      )
      .get() as SqlRow | undefined;
    const totalReportsRow = this.db
      .prepare(
        excludeDemo
          ? "SELECT COUNT(*) AS cnt FROM reports r LEFT JOIN agents a ON a.agent_id = r.agent_id WHERE a.token_uri IS NULL OR a.token_uri NOT LIKE 'standing-demo://%'"
          : "SELECT COUNT(*) AS cnt FROM reports"
      )
      .get() as SqlRow | undefined;
    const totalSoldRow = this.db
      .prepare(
        excludeDemo
          ? "SELECT COUNT(*) AS cnt FROM report_purchases WHERE id NOT LIKE 'pur_demo_%'"
          : "SELECT COUNT(*) AS cnt FROM report_purchases"
      )
      .get() as SqlRow | undefined;

    const purchaseAmounts = this.db
      .prepare(
        excludeDemo
          ? "SELECT amount FROM report_purchases WHERE id NOT LIKE 'pur_demo_%'"
          : "SELECT amount FROM report_purchases"
      )
      .all() as SqlRow[];
    let totalMicroUsd = 0n;
    for (let i = 0; i < purchaseAmounts.length; i += 1) {
      const row = purchaseAmounts[i];
      if (row !== undefined) {
        totalMicroUsd += BigInt(asString(row["amount"], "amount"));
      }
    }
    const totalPaymentVolumeUsd = Number(totalMicroUsd) / 1_000_000;

    const proofRows = this.db
      .prepare(
        excludeDemo
          ? `
        SELECT f.principal AS address, f.agent_id AS agent_id, 'register_agent' AS interaction_type, f.register_tx_hash AS tx_hash, f.registered_at AS observed_at
        FROM fleet_agents f
        LEFT JOIN agents a ON a.agent_id = f.agent_id
        WHERE f.status = 'active' AND f.register_tx_hash IS NOT NULL AND (a.token_uri IS NULL OR a.token_uri NOT LIKE 'standing-demo://%')
        UNION ALL
        SELECT p.from_address AS address, p.agent_id AS agent_id, 'report_purchase' AS interaction_type, rp.tx_hash AS tx_hash, rp.purchased_at AS observed_at
        FROM report_purchases rp
        INNER JOIN payments p ON p.tx_hash = rp.tx_hash
        WHERE p.agent_id IS NOT NULL AND p.id NOT LIKE 'pay_demo_%' AND rp.id NOT LIKE 'pur_demo_%'
        UNION ALL
        SELECT
          rc.checker_address AS address,
          (SELECT a.agent_id FROM agents a WHERE a.address = rc.checker_address ORDER BY a.created_at ASC LIMIT 1) AS agent_id,
          'report_check' AS interaction_type,
          rc.tx_hash AS tx_hash,
          rc.checked_at AS observed_at
        FROM report_checks rc
        WHERE rc.id NOT LIKE 'chk_demo_%'
        UNION ALL
        SELECT c.address AS address, c.agent_id AS agent_id, 'claim' AS interaction_type, NULL AS tx_hash, c.used_at AS observed_at
        FROM claims c
        LEFT JOIN agents a ON a.agent_id = c.agent_id
        WHERE c.id NOT LIKE 'clm_demo_%' AND (a.token_uri IS NULL OR a.token_uri NOT LIKE 'standing-demo://%')
        ORDER BY observed_at DESC
        LIMIT ?
        `
          : `
        SELECT principal AS address, agent_id, 'register_agent' AS interaction_type, register_tx_hash AS tx_hash, registered_at AS observed_at
        FROM fleet_agents
        WHERE status = 'active' AND register_tx_hash IS NOT NULL
        UNION ALL
        SELECT p.from_address AS address, p.agent_id AS agent_id, 'report_purchase' AS interaction_type, rp.tx_hash AS tx_hash, rp.purchased_at AS observed_at
        FROM report_purchases rp
        INNER JOIN payments p ON p.tx_hash = rp.tx_hash
        WHERE p.agent_id IS NOT NULL
        UNION ALL
        SELECT
          rc.checker_address AS address,
          (SELECT a.agent_id FROM agents a WHERE a.address = rc.checker_address ORDER BY a.created_at ASC LIMIT 1) AS agent_id,
          'report_check' AS interaction_type,
          rc.tx_hash AS tx_hash,
          rc.checked_at AS observed_at
        FROM report_checks rc
        UNION ALL
        SELECT address, agent_id, 'claim' AS interaction_type, NULL AS tx_hash, used_at AS observed_at
        FROM claims
        ORDER BY observed_at DESC
        LIMIT ?
        `
      )
      .all(boundedLimit) as SqlRow[];

    const proofs: StatsProofEntry[] = proofRows.map((row) => ({
      address: asString(row["address"], "address").toLowerCase() as EthereumAddress,
      agentId: asNullableString(row["agent_id"]),
      interactionType: asString(
        row["interaction_type"],
        "interaction_type"
      ) as StatsProofEntry["interactionType"],
      txHash: asNullableString(row["tx_hash"]) as TxHash | null,
      observedAt: asString(row["observed_at"], "observed_at"),
    }));

    return {
      generatedAt: nowIso,
      uniqueAgentIdHolders: holderSet.size,
      uniqueClaimants: claimantsRows.length,
      uniquePayers: payersRows.length,
      uniqueRegistrants: registrantsRows.length,
      uniqueCheckers: checkersRows.length,
      totalAgents: totalAgentsRow !== undefined ? asNumber(totalAgentsRow["cnt"], "cnt") : 0,
      totalFleetAgents: totalFleetRow !== undefined ? asNumber(totalFleetRow["cnt"], "cnt") : 0,
      totalReportsIssued:
        totalReportsRow !== undefined ? asNumber(totalReportsRow["cnt"], "cnt") : 0,
      totalReportsSold:
        totalSoldRow !== undefined ? asNumber(totalSoldRow["cnt"], "cnt") : 0,
      totalPaymentVolumeUsd,
      proofs,
    };
  }
}
