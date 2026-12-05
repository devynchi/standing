import type {
  AgentRecord,
  ClaimNonceResponse,
  ClaimVerifyRequest,
  ClaimVerifyResponse,
  DataFreshness,
  EvidenceItem,
  ExposureLimit,
  FleetAgentRecord,
  FreeScoreSummary,
  Grade,
  MethodologySpec,
  OnchainAnchor,
  PaymentProof,
  PreflightDecision,
  PreflightMandateStatus,
  PreflightReceipt,
  ReasonCode,
  ReportV1,
  ReportVerifyResult,
  StandingCredential,
  StandingKeysDocument,
  StatsProof,
  Subscores,
  WatchEntry,
  X402Challenge,
} from "@standing/core/browser";
import { encodeBase64Json } from "./format";

export const DEFAULT_API_BASE_URL = "http://localhost:4000";
const REQUEST_TIMEOUT_MS = 20000;

export function getApiBaseUrl(): string {
  const configured = process.env.NEXT_PUBLIC_API_URL;
  if (configured && configured.trim().length > 0) {
    return configured.trim().replace(/\/+$/, "");
  }
  return DEFAULT_API_BASE_URL;
}

export interface ApiErrorShape {
  code: string;
  message: string;
  status: number;
  offline: boolean;
}

export interface ApiResult<T> {
  ok: boolean;
  status: number;
  data: T | null;
  error: ApiErrorShape | null;
  challenge?: X402Challenge;
  demoMode?: boolean;
}

export interface DirectoryAgentItem {
  agentId: string;
  address: `0x${string}`;
  agentName?: string;
  status?: string;
  score: number;
  grade: Grade;
  confidence: number;
  exposureLimit: {
    perJobUsd: number;
    monthlyUsd: number;
  };
  reasonCodes: ReasonCode[];
  volumeUsd?: number;
  ageDays?: number;
  updatedAt: string;
  lastIndexedAt?: string;
  latestReportId?: string;
  onchainAnchor?: OnchainAnchor;
  isDemo?: boolean;
}

export interface DirectoryResponse {
  agents: DirectoryAgentItem[];
  total: number;
  demoMode: boolean;
}

export interface AgentProfileDetail {
  agent: AgentRecord & { agentName?: string; isDemo?: boolean };
  scoreSummary: FreeScoreSummary;
  subscores: Subscores;
  evidence: EvidenceItem[];
  dataFreshness: DataFreshness;
  fleetAgents: FleetAgentRecord[];
  latestReportId?: string;
  onchainAnchor?: OnchainAnchor;
  demoMode: boolean;
}

export interface ReportPreviewResponse {
  reportId: string;
  agentId: string;
  address: `0x${string}`;
  agentName?: string;
  score: number;
  grade: Grade;
  confidence: number;
  exposureLimit: ExposureLimit;
  reasonCodes: ReasonCode[];
  issuedAt: string;
  expiresAt: string;
  dataFreshness: DataFreshness;
  onchainAnchor?: OnchainAnchor;
  priceUsd?: number;
  challenge?: X402Challenge;
  demoMode?: boolean;
}

export interface ChecklistItem {
  id: string;
  label: string;
  completed: boolean;
  impact: string;
  actionHint?: string;
}

export interface DashboardWatchItem {
  id: string;
  agentId: string;
  agentName?: string;
  watcherAddress: `0x${string}`;
  createdAt: string;
  alertThreshold: number;
  currentScore?: number | null;
  currentGrade?: Grade | null;
  triggered?: boolean;
}

export interface DashboardResponse {
  agentId: string;
  address: `0x${string}`;
  agentName?: string;
  authMethod?: "session" | "api_key";
  score: number;
  grade: Grade;
  confidence: number;
  exposureLimit: ExposureLimit;
  subscores: Subscores;
  reasonCodes: ReasonCode[];
  dataFreshness?: DataFreshness;
  checklist: ChecklistItem[];
  fleetAgents: FleetAgentRecord[];
  watchlist: DashboardWatchItem[];
  apiKeyPrefix?: string | null;
  mandatePublished?: boolean;
  mandateTitle?: string;
  mandateHash?: string;
  standingRegistryAddress?: `0x${string}` | null;
  demoMode?: boolean;
}

export interface FleetRegisterPayload {
  agentId?: string;
  name: string;
  description: string;
  capabilities: string[];
  salt?: `0x${string}`;
  profileHash?: `0x${string}`;
  registerTxHash?: `0x${string}`;
  endpointUrl?: string;
  executorAddress?: `0x${string}`;
}

export interface MandatePayload {
  title: string;
  maxPerJobUsd: number;
  maxMonthlyUsd: number;
  allowedActions: string[];
  executorAddress?: `0x${string}`;
  expiresAt: number;
  signature: `0x${string}`;
}

export interface StatsResponse extends StatsProof {
  demoMode?: boolean;
  isDemo?: boolean;
}

export function getStoredSessionToken(): string | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    const localToken = window.localStorage.getItem("standing_session_token");
    if (localToken && localToken.trim().length > 0) {
      return localToken.trim();
    }
    const sessionToken = window.sessionStorage.getItem("standing_session_token");
    if (sessionToken && sessionToken.trim().length > 0) {
      return sessionToken.trim();
    }
  } catch {
  }
  return null;
}

function buildHeaders(options?: {
  apiKey?: string | null;
  paymentProof?: PaymentProof | string | null;
  hasBody?: boolean;
  extraHeaders?: Record<string, string>;
}): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  if (options?.hasBody) {
    headers["Content-Type"] = "application/json";
  }
  if (options?.apiKey && options.apiKey.trim().length > 0) {
    headers["Authorization"] = `Bearer ${options.apiKey.trim()}`;
  } else {
    const sessionToken = getStoredSessionToken();
    if (sessionToken !== null) {
      headers["Authorization"] = `Bearer ${sessionToken}`;
    }
  }
  if (options?.paymentProof) {
    headers["X-PAYMENT"] =
      typeof options.paymentProof === "string"
        ? options.paymentProof
        : encodeBase64Json(options.paymentProof);
  }
  if (options?.extraHeaders) {
    for (const [k, v] of Object.entries(options.extraHeaders)) {
      headers[k] = v;
    }
  }
  return headers;
}

async function requestJson<T>(
  path: string,
  init: {
    method?: "GET" | "POST" | "DELETE";
    body?: unknown;
    apiKey?: string | null;
    paymentProof?: PaymentProof | string | null;
    extraHeaders?: Record<string, string>;
  } = {}
): Promise<ApiResult<T>> {
  const url = `${getApiBaseUrl()}${path}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      method: init.method ?? "GET",
      headers: buildHeaders({
        apiKey: init.apiKey,
        paymentProof: init.paymentProof,
        hasBody: init.body !== undefined,
        extraHeaders: init.extraHeaders,
      }),
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      credentials: "include",
      cache: "no-store",
      signal: controller.signal,
    });

    clearTimeout(timer);

    const text = await response.text();
    let parsed: unknown = null;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }

    const demoHeader = response.headers.get("x-standing-demo") === "true";
    const demoBody =
      typeof parsed === "object" &&
      parsed !== null &&
      (("demoMode" in parsed && Boolean((parsed as Record<string, unknown>).demoMode)) ||
        ("isDemo" in parsed && Boolean((parsed as Record<string, unknown>).isDemo)));
    const demoMode = demoHeader || demoBody;

    if (response.status === 402) {
      const challenge = extractChallenge(parsed);
      return {
        ok: false,
        status: 402,
        data: null,
        challenge,
        demoMode,
        error: {
          code: "PAYMENT_REQUIRED",
          message: "x402 on-chain USDT payment required to unlock this signed report.",
          status: 402,
          offline: false,
        },
      };
    }

    if (!response.ok) {
      const errObj =
        typeof parsed === "object" &&
        parsed !== null &&
        "error" in parsed &&
        typeof (parsed as Record<string, unknown>).error === "object" &&
        (parsed as Record<string, unknown>).error !== null
          ? ((parsed as Record<string, unknown>).error as Record<string, unknown>)
          : null;
      return {
        ok: false,
        status: response.status,
        data: null,
        demoMode,
        error: {
          code: typeof errObj?.code === "string" ? errObj.code : `HTTP_${response.status}`,
          message:
            typeof errObj?.message === "string"
              ? errObj.message
              : `API returned HTTP ${response.status}`,
          status: response.status,
          offline: false,
        },
      };
    }

    return {
      ok: true,
      status: response.status,
      data: parsed as T,
      error: null,
      demoMode,
    };
  } catch (err) {
    clearTimeout(timer);
    const message =
      err instanceof Error && err.name === "AbortError"
        ? "Standing API request timed out."
        : "Standing API is unreachable at " + getApiBaseUrl();
    return {
      ok: false,
      status: 0,
      data: null,
      error: {
        code: "API_OFFLINE",
        message,
        status: 0,
        offline: true,
      },
    };
  }
}

function extractChallenge(parsed: unknown): X402Challenge | undefined {
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const record = parsed as Record<string, unknown>;
  if (record.x402Version === 1 && Array.isArray(record.accepts)) {
    return record as unknown as X402Challenge;
  }
  if (
    typeof record.paymentChallenge === "object" &&
    record.paymentChallenge !== null &&
    (record.paymentChallenge as Record<string, unknown>).x402Version === 1
  ) {
    return record.paymentChallenge as unknown as X402Challenge;
  }
  if (
    typeof record.challenge === "object" &&
    record.challenge !== null &&
    (record.challenge as Record<string, unknown>).x402Version === 1
  ) {
    return record.challenge as unknown as X402Challenge;
  }
  return undefined;
}

function normalizeDirectoryItem(entry: unknown): DirectoryAgentItem | null {
  if (typeof entry !== "object" || entry === null) return null;
  const raw = entry as Record<string, unknown>;
  if (typeof raw.agent === "object" && raw.agent !== null) {
    const agent = raw.agent as AgentRecord;
    const summary = (raw.summary ?? null) as FreeScoreSummary | null;
    const walletStats = (raw.walletStats ?? null) as { updatedAt?: string } | null;
    return {
      agentId: agent.agentId,
      address: agent.address,
      agentName:
        (typeof raw.agentName === "string" ? raw.agentName : undefined) ?? summary?.agentName,
      status: agent.status,
      score: summary?.score ?? 300,
      grade: summary?.grade ?? "CCC",
      confidence: summary?.confidence ?? 0,
      exposureLimit: summary?.exposureLimit ?? { perJobUsd: 0, monthlyUsd: 0 },
      reasonCodes: summary?.reasonCodes ?? [],
      volumeUsd: typeof raw.volumeUsd === "number" ? raw.volumeUsd : undefined,
      ageDays: typeof raw.ageDays === "number" ? raw.ageDays : undefined,
      updatedAt: summary?.updatedAt ?? agent.updatedAt,
      lastIndexedAt: walletStats?.updatedAt ?? summary?.updatedAt ?? agent.updatedAt,
      onchainAnchor: summary?.onchainAnchor,
      isDemo: Boolean(raw.isDemo),
    };
  }
  return raw as unknown as DirectoryAgentItem;
}

export interface ListAgentsFilters {
  q?: string;
  minScore?: number;
  maxScore?: number;
  grade?: Grade | "";
  minVolume?: number;
  minAgeDays?: number;
  limit?: number;
  offset?: number;
}

export async function listAgents(
  filters: ListAgentsFilters = {}
): Promise<ApiResult<DirectoryResponse>> {
  const params = new URLSearchParams();
  if (filters.q && filters.q.trim().length > 0) {
    params.set("q", filters.q.trim());
  }
  if (typeof filters.minScore === "number" && Number.isFinite(filters.minScore)) {
    params.set("minScore", String(filters.minScore));
  }
  if (typeof filters.maxScore === "number" && Number.isFinite(filters.maxScore)) {
    params.set("maxScore", String(filters.maxScore));
  }
  if (filters.grade) {
    params.set("grade", filters.grade);
  }
  if (typeof filters.minVolume === "number" && filters.minVolume > 0) {
    params.set("minVolume", String(filters.minVolume));
  }
  if (typeof filters.minAgeDays === "number" && filters.minAgeDays > 0) {
    params.set("minAgeDays", String(filters.minAgeDays));
  }
  if (typeof filters.limit === "number") {
    params.set("limit", String(filters.limit));
  }
  if (typeof filters.offset === "number") {
    params.set("offset", String(filters.offset));
  }
  const qs = params.toString();
  const res = await requestJson<unknown>(`/v1/agents${qs ? `?${qs}` : ""}`);
  if (!res.ok || res.data === null) {
    return {
      ok: false,
      status: res.status,
      data: null,
      error: res.error,
      demoMode: res.demoMode,
    };
  }
  const raw = res.data as Record<string, unknown>;
  const listRaw = Array.isArray(res.data)
    ? res.data
    : Array.isArray(raw.agents)
      ? raw.agents
      : Array.isArray(raw.items)
        ? raw.items
        : [];
  const agents = listRaw
    .map(normalizeDirectoryItem)
    .filter((item): item is DirectoryAgentItem => item !== null);
  const total = typeof raw.total === "number" ? raw.total : agents.length;
  const demoMode = Boolean(
    res.demoMode || raw.demoMode || raw.isDemo || agents.some((a) => a.isDemo)
  );
  return {
    ok: true,
    status: res.status,
    data: { agents, total, demoMode },
    error: null,
    demoMode,
  };
}

export async function getAgentProfile(
  agentId: string
): Promise<ApiResult<AgentProfileDetail>> {
  const encoded = encodeURIComponent(agentId);
  const res = await requestJson<Record<string, unknown>>(`/v1/agents/${encoded}`);
  if (!res.ok || !res.data) {
    return {
      ok: false,
      status: res.status,
      data: null,
      error: res.error,
      demoMode: res.demoMode,
    };
  }
  const raw = res.data;
  const agentObj = (raw.agent ?? raw) as AgentRecord & {
    agentName?: string;
    isDemo?: boolean;
  };
  const summarySource = (raw.summary ?? raw.scoreSummary) as FreeScoreSummary | undefined;
  const scoreSummary: FreeScoreSummary = summarySource ?? {
    agentId: agentObj.agentId ?? agentId,
    address: agentObj.address ?? "0x0000000000000000000000000000000000000000",
    agentName: (raw.agentName as string | undefined) ?? agentObj.agentName,
    score: typeof raw.score === "number" ? raw.score : 300,
    grade: (raw.grade as Grade | undefined) ?? "CCC",
    confidence: typeof raw.confidence === "number" ? raw.confidence : 0,
    exposureLimit: (raw.exposureLimit as { perJobUsd: number; monthlyUsd: number } | undefined) ?? {
      perJobUsd: 0,
      monthlyUsd: 0,
    },
    reasonCodes: (raw.reasonCodes as ReasonCode[] | undefined) ?? [],
    updatedAt: (raw.updatedAt as string | undefined) ?? new Date().toISOString(),
    reportUrl: `/v1/agents/${encoded}/report`,
    onchainAnchor: raw.onchainAnchor as OnchainAnchor | undefined,
  };

  const subscores = (raw.subscores ?? {
    identity: 0,
    authority: 0,
    conduct: 0,
    payment: 0,
    performance: 50,
  }) as Subscores;

  const evidence = (Array.isArray(raw.evidence) ? raw.evidence : []) as EvidenceItem[];
  const dataFreshness = (raw.dataFreshness ?? {
    lastIndexedBlock: agentObj.firstSeenBlock ?? 0,
    lastIndexedAt: scoreSummary.updatedAt,
  }) as DataFreshness;

  const fleetAgents = (Array.isArray(raw.fleetAgents)
    ? raw.fleetAgents
    : Array.isArray(raw.fleet)
      ? raw.fleet
      : []) as FleetAgentRecord[];

  const onchainAnchor =
    (raw.onchainAnchor as OnchainAnchor | undefined) ?? scoreSummary.onchainAnchor;
  const latestReportId =
    typeof raw.latestReportId === "string"
      ? raw.latestReportId
      : typeof raw.reportId === "string"
        ? raw.reportId
        : undefined;
  const demoMode = Boolean(res.demoMode || raw.demoMode || raw.isDemo || agentObj.isDemo);

  return {
    ok: true,
    status: res.status,
    data: {
      agent: {
        ...agentObj,
        agentName: (raw.agentName as string | undefined) ?? scoreSummary.agentName ?? agentObj.agentName,
      },
      scoreSummary,
      subscores,
      evidence,
      dataFreshness,
      fleetAgents,
      latestReportId,
      onchainAnchor,
      demoMode,
    },
    error: null,
    demoMode,
  };
}

export async function getAgentScore(
  agentId: string
): Promise<ApiResult<FreeScoreSummary>> {
  return requestJson<FreeScoreSummary>(
    `/v1/agents/${encodeURIComponent(agentId)}/score`
  );
}

export async function getAgentReport(
  agentId: string,
  paymentProof?: PaymentProof | string | null
): Promise<ApiResult<ReportV1>> {
  return requestJson<ReportV1>(
    `/v1/agents/${encodeURIComponent(agentId)}/report`,
    { paymentProof }
  );
}

export async function getReportPreview(
  reportId: string
): Promise<ApiResult<ReportPreviewResponse>> {
  const res = await requestJson<Record<string, unknown>>(
    `/v1/reports/${encodeURIComponent(reportId)}/preview`
  );
  if (!res.ok || !res.data) {
    return {
      ok: false,
      status: res.status,
      data: null,
      error: res.error,
      demoMode: res.demoMode,
    };
  }
  const raw = res.data;
  const subject = (raw.subject ?? null) as
    | { agentId: string; address: `0x${string}`; agentName?: string }
    | null;
  const normalized: ReportPreviewResponse = {
    reportId: (raw.reportId as string | undefined) ?? reportId,
    agentId: subject?.agentId ?? (raw.agentId as string),
    address: subject?.address ?? (raw.address as `0x${string}`),
    agentName: subject?.agentName ?? (raw.agentName as string | undefined),
    score: raw.score as number,
    grade: raw.grade as Grade,
    confidence: raw.confidence as number,
    exposureLimit: raw.exposureLimit as ExposureLimit,
    reasonCodes: (raw.reasonCodes as ReasonCode[] | undefined) ?? [],
    issuedAt: raw.issuedAt as string,
    expiresAt: raw.expiresAt as string,
    dataFreshness: raw.dataFreshness as DataFreshness,
    onchainAnchor: raw.onchainAnchor as OnchainAnchor | undefined,
    challenge: extractChallenge(raw),
    demoMode: res.demoMode,
  };
  return {
    ok: true,
    status: res.status,
    data: normalized,
    error: null,
    demoMode: res.demoMode,
  };
}

export async function getPaidReport(
  reportId: string,
  paymentProof?: PaymentProof | string | null
): Promise<ApiResult<ReportV1>> {
  return requestJson<ReportV1>(
    `/v1/reports/${encodeURIComponent(reportId)}`,
    { paymentProof }
  );
}

export async function verifyReportOnline(
  report: ReportV1
): Promise<ApiResult<ReportVerifyResult>> {
  return requestJson<ReportVerifyResult>("/v1/reports/verify", {
    method: "POST",
    body: { report },
  });
}

export interface ClaimHandoffCreateResponse {
  handoffId: string;
  pollSecret: string;
  expiresAt: string;
}

export type ClaimHandoffPollResponse =
  | {
      status: "pending";
      expiresAt: string;
    }
  | {
      status: "completed";
      agentId: string;
      address: `0x${string}`;
      sessionExpiresAt: string;
      sessionToken?: string;
    };

export async function createClaimHandoff(): Promise<
  ApiResult<ClaimHandoffCreateResponse>
> {
  return requestJson<ClaimHandoffCreateResponse>("/v1/claim/handoff", {
    method: "POST",
  });
}

export async function pollClaimHandoff(
  handoffId: string,
  pollSecret: string
): Promise<ApiResult<ClaimHandoffPollResponse>> {
  const encoded = encodeURIComponent(handoffId);
  const res = await requestJson<ClaimHandoffPollResponse>(
    `/v1/claim/handoff/${encoded}`,
    {
      method: "GET",
      extraHeaders: {
        "X-Standing-Handoff-Secret": pollSecret,
      },
    }
  );
  if (
    res.ok &&
    res.data?.status === "completed" &&
    typeof res.data.sessionToken === "string" &&
    typeof window !== "undefined"
  ) {
    try {
      window.localStorage.setItem("standing_session_token", res.data.sessionToken);
      window.sessionStorage.setItem("standing_session_token", res.data.sessionToken);
      window.localStorage.removeItem("standing_api_key");
    } catch {
    }
  }
  return res;
}

export async function requestClaimNonce(
  address: string,
  agentId?: string
): Promise<ApiResult<ClaimNonceResponse>> {
  return requestJson<ClaimNonceResponse>("/v1/claim/nonce", {
    method: "POST",
    body: agentId ? { address, agentId } : { address },
  });
}

export async function submitClaimVerify(
  payload: ClaimVerifyRequest
): Promise<ApiResult<ClaimVerifyResponse>> {
  return requestJson<ClaimVerifyResponse>("/v1/claim/verify", {
    method: "POST",
    body: payload,
  });
}

export interface FleetRegisterOnchainCall {
  contract: `0x${string}` | null;
  functionName: "registerAgent";
  args: {
    agentId: string;
    salt: `0x${string}`;
    profileHash: `0x${string}`;
  };
}

export interface FleetRegisterResponse {
  fleetAgent: FleetAgentRecord;
  onchainCall?: FleetRegisterOnchainCall;
}

export async function registerFleetAgent(
  payload: FleetRegisterPayload,
  apiKey?: string | null
): Promise<ApiResult<FleetRegisterResponse>> {
  return requestJson<FleetRegisterResponse>("/v1/fleet/register", {
    method: "POST",
    body: payload,
    apiKey,
  });
}

export async function getPrincipalFleet(
  address: string
): Promise<ApiResult<{ principal: string; fleetAgents: FleetAgentRecord[] }>> {
  const res = await requestJson<Record<string, unknown>>(
    `/v1/principals/${encodeURIComponent(address)}/fleet`
  );
  if (!res.ok || !res.data) {
    return {
      ok: false,
      status: res.status,
      data: null,
      error: res.error,
      demoMode: res.demoMode,
    };
  }
  const rawList = Array.isArray(res.data.fleetAgents) ? res.data.fleetAgents : [];
  const fleetAgents: FleetAgentRecord[] = [];
  for (const item of rawList) {
    if (typeof item === "object" && item !== null) {
      const rec = item as Record<string, unknown>;
      if (typeof rec.fleetAgent === "object" && rec.fleetAgent !== null) {
        fleetAgents.push(rec.fleetAgent as FleetAgentRecord);
      } else {
        fleetAgents.push(rec as unknown as FleetAgentRecord);
      }
    }
  }
  return {
    ok: true,
    status: res.status,
    data: { principal: address, fleetAgents },
    error: null,
    demoMode: res.demoMode,
  };
}

export async function addWatch(
  agentId: string,
  alertThreshold = 600,
  apiKey?: string | null
): Promise<ApiResult<WatchEntry>> {
  return requestJson<WatchEntry>("/v1/watch", {
    method: "POST",
    body: { agentId, alertThreshold },
    apiKey,
  });
}

export async function removeWatch(
  agentId: string,
  apiKey?: string | null
): Promise<ApiResult<{ removed: boolean }>> {
  return requestJson<{ removed: boolean }>(
    `/v1/watch/${encodeURIComponent(agentId)}`,
    {
      method: "DELETE",
      apiKey,
    }
  );
}

export async function getWatchlist(
  apiKey?: string | null
): Promise<ApiResult<DashboardWatchItem[]>> {
  const res = await requestJson<Record<string, unknown>>("/v1/watchlist", { apiKey });
  if (!res.ok || !res.data) {
    return {
      ok: false,
      status: res.status,
      data: null,
      error: res.error,
      demoMode: res.demoMode,
    };
  }
  const rawItems = Array.isArray(res.data.items)
    ? res.data.items
    : Array.isArray(res.data)
      ? (res.data as unknown[])
      : [];
  return {
    ok: true,
    status: res.status,
    data: normalizeWatchItems(rawItems),
    error: null,
    demoMode: res.demoMode,
  };
}

function normalizeWatchItems(rawList: unknown[]): DashboardWatchItem[] {
  const result: DashboardWatchItem[] = [];
  for (const item of rawList) {
    if (typeof item !== "object" || item === null) continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.entry === "object" && rec.entry !== null) {
      const entry = rec.entry as WatchEntry;
      result.push({
        id: entry.id,
        agentId: entry.agentId,
        watcherAddress: entry.watcherAddress,
        createdAt: entry.createdAt,
        alertThreshold: entry.alertThreshold,
        agentName: typeof rec.agentName === "string" ? rec.agentName : undefined,
        currentScore: typeof rec.currentScore === "number" ? rec.currentScore : null,
        currentGrade: (rec.currentGrade as Grade | null | undefined) ?? null,
        triggered: Boolean(rec.alertTriggered),
      });
    } else {
      result.push(rec as unknown as DashboardWatchItem);
    }
  }
  return result;
}

export async function getDashboard(
  apiKey?: string | null
): Promise<ApiResult<DashboardResponse>> {
  const res = await requestJson<Record<string, unknown>>("/v1/dashboard", { apiKey });
  if (!res.ok || !res.data) {
    return {
      ok: false,
      status: res.status,
      data: null,
      error: res.error,
      demoMode: res.demoMode,
    };
  }
  const raw = res.data;
  const principal = (raw.principal ?? null) as
    | { agentId: string; address: `0x${string}`; authMethod?: "session" | "api_key" }
    | null;
  const summary = (raw.summary ?? null) as FreeScoreSummary | null;
  const agent = (raw.agent ?? null) as AgentRecord | null;
  const mandate = (raw.mandate ?? null) as
    | { published?: boolean; mandateHash?: string; title?: string }
    | null;
  const rawChecklist = Array.isArray(raw.checklist) ? raw.checklist : [];
  const checklist: ChecklistItem[] = rawChecklist.map((c) => {
    const item = c as Record<string, unknown>;
    return {
      id: String(item.id ?? ""),
      label: String(item.title ?? item.label ?? ""),
      completed: Boolean(item.completed),
      impact: String(item.impact ?? ""),
      actionHint:
        typeof item.detail === "string"
          ? item.detail
          : typeof item.actionHint === "string"
            ? item.actionHint
            : undefined,
    };
  });

  const normalized: DashboardResponse = {
    agentId: principal?.agentId ?? summary?.agentId ?? String(raw.agentId ?? ""),
    address:
      principal?.address ??
      summary?.address ??
      (raw.address as `0x${string}`),
    agentName: summary?.agentName ?? (raw.agentName as string | undefined),
    authMethod: principal?.authMethod,
    score: summary?.score ?? (raw.score as number),
    grade: summary?.grade ?? (raw.grade as Grade),
    confidence: summary?.confidence ?? (raw.confidence as number),
    exposureLimit: {
      perJobUsd: summary?.exposureLimit.perJobUsd ?? 0,
      monthlyUsd: summary?.exposureLimit.monthlyUsd ?? 0,
      currency: "USD",
    },
    subscores: raw.subscores as Subscores,
    reasonCodes: summary?.reasonCodes ?? (raw.reasonCodes as ReasonCode[] | undefined) ?? [],
    dataFreshness: {
      lastIndexedBlock: agent?.firstSeenBlock ?? 0,
      lastIndexedAt: summary?.updatedAt ?? agent?.updatedAt ?? new Date().toISOString(),
    },
    checklist,
    fleetAgents: (Array.isArray(raw.fleetAgents) ? raw.fleetAgents : []) as FleetAgentRecord[],
    watchlist: normalizeWatchItems(Array.isArray(raw.watchlist) ? raw.watchlist : []),
    apiKeyPrefix: (raw.apiKeyPrefix as string | null | undefined) ?? null,
    mandatePublished: Boolean(mandate?.published ?? raw.mandatePublished),
    mandateTitle: mandate?.title,
    mandateHash: mandate?.mandateHash,
    standingRegistryAddress:
      typeof raw.standingRegistryAddress === "string"
        ? (raw.standingRegistryAddress as `0x${string}`)
        : null,
    demoMode: Boolean(res.demoMode || raw.isDemo || raw.demoMode),
  };

  return {
    ok: true,
    status: res.status,
    data: normalized,
    error: null,
    demoMode: normalized.demoMode,
  };
}

export async function publishMandate(
  payload: MandatePayload,
  apiKey?: string | null
): Promise<ApiResult<{ mandateHash: string; signatureValid: boolean }>> {
  return requestJson<{ mandateHash: string; signatureValid: boolean }>("/v1/mandate", {
    method: "POST",
    body: payload,
    apiKey,
  });
}

export async function getMethodology(): Promise<ApiResult<MethodologySpec>> {
  return requestJson<MethodologySpec>("/v1/methodology");
}

export async function getStats(): Promise<ApiResult<StatsResponse>> {
  return requestJson<StatsResponse>("/v1/stats");
}

export async function getStandingKeys(): Promise<ApiResult<StandingKeysDocument>> {
  return requestJson<StandingKeysDocument>("/.well-known/standing-keys.json");
}

export function getBadgeUrl(agentId: string): string {
  return `${getApiBaseUrl()}/badge/${encodeURIComponent(agentId)}.svg`;
}

export interface PreflightApiResponse {
  decision: {
    decision: PreflightDecision;
    approvedUsd: number;
    perJobUsd: number;
    monthlyUsd: number;
    confidence: number;
    coldStart: boolean;
    mandateStatus: PreflightMandateStatus;
    mandateHash: `0x${string}` | null;
    reasons: ReasonCode[];
  };
  receipt: PreflightReceipt;
}

export interface PrincipalCreditMemberView {
  agentKey: `0x${string}`;
  name: string;
  reportBinding: "principal" | "agent_key";
  perJobUsd: number;
  monthlyUsd: number;
  score: number;
  grade: Grade;
  confidence: number;
  reportId: string;
  reportHash: string;
  anchorTxHash: `0x${string}` | null;
}

export interface PrincipalCreditResponse {
  principal: `0x${string}`;
  agentId: string;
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
  members: PrincipalCreditMemberView[];
  computedAt: string;
}

export async function runPreflight(payload: {
  agentId: string;
  amountUsd: number;
  purpose: string;
  requester?: `0x${string}`;
}): Promise<ApiResult<PreflightApiResponse>> {
  return requestJson<PreflightApiResponse>("/v1/preflight", {
    method: "POST",
    body: payload,
  });
}

export async function verifyPreflightOnline(
  payload: unknown
): Promise<ApiResult<{ valid: boolean; reason: string }>> {
  return requestJson<{ valid: boolean; reason: string }>("/v1/preflight/verify", {
    method: "POST",
    body: payload,
  });
}

export async function getAgentCredential(
  agentId: string
): Promise<ApiResult<StandingCredential>> {
  return requestJson<StandingCredential>(
    `/v1/credential/${encodeURIComponent(agentId)}`
  );
}

export async function verifyCredentialOnline(
  payload: unknown
): Promise<ApiResult<{ valid: boolean; reason: string }>> {
  return requestJson<{ valid: boolean; reason: string }>("/v1/credential/verify", {
    method: "POST",
    body: payload,
  });
}

export async function getPrincipalCredit(
  address: string
): Promise<ApiResult<PrincipalCreditResponse>> {
  return requestJson<PrincipalCreditResponse>(
    `/v1/principals/${encodeURIComponent(address)}/credit`
  );
}
