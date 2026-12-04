"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { encodeFunctionData, getAddress, keccak256, toBytes } from "viem";
import {
  BSC_CHAIN_ID,
  STANDING_EIP712_DOMAIN,
  STANDING_REGISTRY_ABI,
  canonicalizeJson,
  computeAgentKey,
  computeProfileHash,
} from "@standing/core/browser";
import {
  getApiBaseUrl,
  getDashboard,
  publishMandate,
  registerFleetAgent,
  removeWatch,
  type DashboardResponse,
} from "@/lib/api";
import { ScoreGauge } from "@/components/ScoreGauge";
import { GradeBadge } from "@/components/GradeBadge";
import { ExposureLimitCard } from "@/components/ExposureLimitCard";
import { ClaimChecklist } from "@/components/ClaimChecklist";
import {
  bscScanAddressUrl,
  bscScanTxUrl,
  extractExecutorAddress,
  formatUtcTimestamp,
  truncateHex,
} from "@/lib/format";
import {
  connectInjectedWallet,
  disconnectWallet,
  getWalletSnapshot,
  requestAccounts,
  sendTransaction,
  signTypedDataV4,
  subscribeWalletState,
  walletKindLabel,
  type WalletSnapshot,
} from "@/lib/wallet";

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const TX_HASH_RE = /^0x[0-9a-fA-F]{64}$/;

interface PreparedMandate {
  title: string;
  maxPerJobUsd: number;
  maxMonthlyUsd: number;
  allowedActions: string[];
  allowedActionsHash: `0x${string}`;
  executorAddress?: `0x${string}`;
  expiresAt: number;
  typedDataJson: string;
  prompt: string;
}

interface PreparedFleetRegistration {
  name: string;
  description: string;
  capabilities: string[];
  executorAddress?: `0x${string}`;
  salt: `0x${string}`;
  agentKey: `0x${string}`;
  profileHash: `0x${string}`;
  registryAddress: string;
  calldata: `0x${string}`;
  payloadJson: string;
  prompt: string;
}

function randomBytes32Hex(): `0x${string}` {
  const bytes = new Uint8Array(32);
  if (typeof globalThis !== "undefined" && globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  }
  let hex = "0x";
  for (let i = 0; i < bytes.length; i += 1) {
    hex += (bytes[i] ?? 0).toString(16).padStart(2, "0");
  }
  return hex as `0x${string}`;
}

function buildAgentMandatePrompt(params: {
  apiBaseUrl: string;
  title: string;
  maxPerJobUsd: number;
  maxMonthlyUsd: number;
  allowedActions: string[];
  executorAddress?: `0x${string}`;
  expiresAt: number;
  typedDataJson: string;
}): string {
  const postBody: Record<string, unknown> = {
    title: params.title,
    maxPerJobUsd: params.maxPerJobUsd,
    maxMonthlyUsd: params.maxMonthlyUsd,
    allowedActions: params.allowedActions,
    ...(params.executorAddress !== undefined
      ? { executorAddress: params.executorAddress }
      : {}),
    expiresAt: params.expiresAt,
    signature: "<EIP712_SIGNATURE_HEX>",
  };
  return [
    "Sign and publish my Standing EIP-712 Operational Mandate using my Binance Agentic Wallet (baw CLI / binance-agentic-wallet skill).",
    "",
    "Prerequisites: Developer Mode must be enabled in Binance App -> Agentic Wallet -> Settings -> Developer Mode so EIP-712 typed-data signing is permitted.",
    "",
    "1. Sign this exact EIP-712 StandingMandate typed data (do NOT modify expiresAt or any field) using `baw sign-message preview` then `baw sign-message execute`:",
    params.typedDataJson,
    "",
    `2. Submit the resulting 0x... signature to POST ${params.apiBaseUrl}/v1/mandate with header "Authorization: Bearer <MY_STK_API_KEY>" and exact JSON body:`,
    JSON.stringify(postBody, null, 2),
  ].join("\n");
}

function buildAgentRegisterPrompt(params: {
  apiBaseUrl: string;
  registryAddress: string;
  agentId: string;
  salt: string;
  profileHash: string;
  calldata: string;
  fleetName: string;
  description: string;
  capabilities: string[];
  executorAddress?: `0x${string}`;
}): string {
  const target = params.registryAddress || "<STANDING_REGISTRY_ADDRESS>";
  const postBody = {
    name: params.fleetName,
    description: params.description,
    capabilities: params.capabilities,
    ...(params.executorAddress !== undefined
      ? { executorAddress: params.executorAddress }
      : {}),
    salt: params.salt,
    profileHash: params.profileHash,
    registerTxHash: "<CONFIRMED_BSC_TX_HASH>",
  };
  return [
    `Register fleet agent "${params.fleetName}" on-chain via StandingRegistry.registerAgent on BSC (Chain ID ${BSC_CHAIN_ID}) using my Binance Agentic Wallet (baw CLI), then confirm it with Standing:`,
    "",
    "Prerequisites: Developer Mode enabled in Binance App -> Agentic Wallet -> Settings, and BNB available for gas (do not use a relayer).",
    "",
    "1. Run `baw contract-call preview` with:",
    `   chainId: ${BSC_CHAIN_ID}`,
    `   to: ${target}`,
    `   data: ${params.calldata}`,
    "2. Confirm parameters:",
    `   agentId: ${params.agentId}`,
    `   salt: ${params.salt}`,
    `   profileHash: ${params.profileHash}`,
    "3. Run `baw contract-call execute` to broadcast directly from my Agentic Wallet and wait for the confirmed txHash.",
    `4. Submit the confirmed txHash to POST ${params.apiBaseUrl}/v1/fleet/register with header "Authorization: Bearer <MY_STK_API_KEY>" and exact JSON body:`,
    JSON.stringify(postBody, null, 2),
  ].join("\n");
}

export default function DashboardPage() {
  const apiBaseUrl = getApiBaseUrl();

  const [wallet, setWallet] = useState<WalletSnapshot>(() => getWalletSnapshot());
  const [apiKey, setApiKey] = useState("");
  const [dashboard, setDashboard] = useState<DashboardResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [unauthenticated, setUnauthenticated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [fleetName, setFleetName] = useState("");
  const [fleetDesc, setFleetDesc] = useState("");
  const [fleetCaps, setFleetCaps] = useState("settlement, scoring");
  const [fleetExecutor, setFleetExecutor] = useState("");
  const [fleetMessage, setFleetMessage] = useState<string | null>(null);
  const [fleetError, setFleetError] = useState<string | null>(null);
  const [fleetSubmitting, setFleetSubmitting] = useState(false);
  const [fleetTxHashInput, setFleetTxHashInput] = useState("");
  const [preparedFleet, setPreparedFleet] =
    useState<PreparedFleetRegistration | null>(null);

  const [mandateTitle, setMandateTitle] = useState("Scoped BSC Operational Mandate v1");
  const [mandateMaxPerJob, setMandateMaxPerJob] = useState("250");
  const [mandateMaxMonthly, setMandateMaxMonthly] = useState("1000");
  const [mandateActions, setMandateActions] = useState("x402_payment, bsc_usdt_settlement");
  const [mandateExecutor, setMandateExecutor] = useState("");
  const [mandateExpiryDays, setMandateExpiryDays] = useState("90");
  const [preparedMandate, setPreparedMandate] = useState<PreparedMandate | null>(null);
  const [mandateSignature, setMandateSignature] = useState("");
  const [mandateMessage, setMandateMessage] = useState<string | null>(null);
  const [mandateError, setMandateError] = useState<string | null>(null);
  const [mandateWalletMismatch, setMandateWalletMismatch] = useState(false);
  const [mandateSubmitting, setMandateSubmitting] = useState(false);

  useEffect(() => {
    setWallet(getWalletSnapshot());
    return subscribeWalletState((next) => {
      setWallet(next);
    });
  }, []);

  const loadDashboard = useCallback(async (keyOverride?: string) => {
    setLoading(true);
    setError(null);
    setUnauthenticated(false);
    const activeKey = keyOverride !== undefined ? keyOverride : apiKey;
    const res = await getDashboard(activeKey || null);
    setLoading(false);
    if (!res.ok || !res.data) {
      setDashboard(null);
      if (res.status === 401) {
        setUnauthenticated(true);
      } else {
        setError(res.error?.message ?? "Unable to load owner dashboard.");
      }
      return;
    }
    setDashboard(res.data);
  }, [apiKey]);

  useEffect(() => {
    let saved = "";
    try {
      saved = window.localStorage.getItem("standing_api_key") ?? "";
    } catch {
      saved = "";
    }
    if (saved) {
      setApiKey(saved);
    }
    void loadDashboard(saved);
  }, [loadDashboard]);

  async function copyToClipboard(id: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(id);
      setTimeout(() => {
        setCopiedId((current) => (current === id ? null : current));
      }, 2000);
    } catch {
      setCopiedId(null);
    }
  }

  function clearPreparedMandate() {
    setPreparedMandate(null);
    setMandateWalletMismatch(false);
  }

  function buildPinnedMandate(): PreparedMandate | null {
    if (!dashboard) return null;
    const allowedActions = mandateActions
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (allowedActions.length === 0) {
      setMandateError("Specify at least one allowed action.");
      return null;
    }

    const maxPerJobUsd = Math.max(0, Math.round(Number(mandateMaxPerJob) || 0));
    const maxMonthlyUsd = Math.max(0, Math.round(Number(mandateMaxMonthly) || 0));
    if (maxMonthlyUsd < maxPerJobUsd) {
      setMandateError("Max Monthly USD must be greater than or equal to Max Per-Job USD.");
      return null;
    }

    const cleanExecutor = mandateExecutor.trim();
    if (cleanExecutor.length > 0 && !ADDRESS_RE.test(cleanExecutor)) {
      setMandateError("Executor address must be a valid 42-character BSC address (0x...).");
      return null;
    }
    const executorAddress =
      cleanExecutor.length > 0 ? (cleanExecutor.toLowerCase() as `0x${string}`) : undefined;

    const title = mandateTitle.trim() || "Scoped Operational Mandate";
    const days = Math.max(1, Math.min(365, Math.round(Number(mandateExpiryDays) || 90)));
    const expiresAt = Math.floor(Date.now() / 1000) + days * 86400;
    const allowedActionsHash = keccak256(
      toBytes(canonicalizeJson(allowedActions))
    ).toLowerCase() as `0x${string}`;

    const typedData = {
      types: {
        EIP712Domain: [
          { name: "name", type: "string" },
          { name: "version", type: "string" },
          { name: "chainId", type: "uint256" },
          { name: "verifyingContract", type: "address" },
        ],
        StandingMandate: [
          { name: "wallet", type: "address" },
          { name: "agentId", type: "uint256" },
          { name: "title", type: "string" },
          { name: "maxPerJobUsd", type: "uint256" },
          { name: "maxMonthlyUsd", type: "uint256" },
          { name: "allowedActionsHash", type: "bytes32" },
          { name: "expiresAt", type: "uint256" },
        ],
      },
      primaryType: "StandingMandate",
      domain: STANDING_EIP712_DOMAIN,
      message: {
        wallet: getAddress(dashboard.address),
        agentId: dashboard.agentId,
        title,
        maxPerJobUsd: String(maxPerJobUsd),
        maxMonthlyUsd: String(maxMonthlyUsd),
        allowedActionsHash,
        expiresAt: String(expiresAt),
      },
    };

    const typedDataJson = JSON.stringify(typedData, null, 2);
    const prompt = buildAgentMandatePrompt({
      apiBaseUrl,
      title,
      maxPerJobUsd,
      maxMonthlyUsd,
      allowedActions,
      executorAddress,
      expiresAt,
      typedDataJson,
    });

    return {
      title,
      maxPerJobUsd,
      maxMonthlyUsd,
      allowedActions,
      allowedActionsHash,
      executorAddress,
      expiresAt,
      typedDataJson,
      prompt,
    };
  }

  function handlePrepareMandate() {
    setMandateError(null);
    setMandateMessage(null);
    setMandateWalletMismatch(false);
    const pinned = buildPinnedMandate();
    if (pinned) {
      setPreparedMandate(pinned);
    }
  }

  async function handleConnectInjected() {
    setMandateError(null);
    setMandateWalletMismatch(false);
    try {
      await connectInjectedWallet();
    } catch (err) {
      setMandateError(err instanceof Error ? err.message : "Wallet connection failed.");
    }
  }

  async function handleDisconnectWallet() {
    setMandateError(null);
    setMandateWalletMismatch(false);
    await disconnectWallet();
  }

  async function handleSaveKeyAndReload(e: FormEvent) {
    e.preventDefault();
    try {
      if (apiKey.trim()) {
        window.localStorage.setItem("standing_api_key", apiKey.trim());
      } else {
        window.localStorage.removeItem("standing_api_key");
      }
    } catch {
    }
    await loadDashboard(apiKey.trim());
  }

  async function handleAddFleet(e: FormEvent) {
    e.preventDefault();
    if (!dashboard) return;
    setFleetMessage(null);
    setFleetError(null);
    setPreparedFleet(null);

    const cleanName = fleetName.trim();
    if (!cleanName) {
      setFleetError("Fleet agent name is required.");
      return;
    }
    const cleanExecutor = fleetExecutor.trim();
    if (cleanExecutor.length > 0 && !ADDRESS_RE.test(cleanExecutor)) {
      setFleetError("Executor address must be a valid 42-character BSC address (0x...).");
      return;
    }
    const normalizedExecutor =
      cleanExecutor.length > 0 ? (cleanExecutor.toLowerCase() as `0x${string}`) : undefined;

    const registryContract =
      dashboard.standingRegistryAddress ??
      (process.env.NEXT_PUBLIC_STANDING_REGISTRY_ADDRESS?.trim() || "");
    if (!ADDRESS_RE.test(registryContract)) {
      setFleetError(
        "StandingRegistry contract address is not configured on the API. On-chain registration cannot proceed."
      );
      return;
    }

    const salt = randomBytes32Hex();
    const capabilities = fleetCaps
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    const profileHash = computeProfileHash({
      name: cleanName,
      description: fleetDesc.trim(),
      capabilities,
      ...(normalizedExecutor !== undefined ? { executorAddress: normalizedExecutor } : {}),
      version: "1",
    });
    const agentKey = computeAgentKey(dashboard.agentId, dashboard.address, salt);
    const calldata = encodeFunctionData({
      abi: STANDING_REGISTRY_ABI,
      functionName: "registerAgent",
      args: [BigInt(dashboard.agentId), salt, profileHash],
    });

    setPreparedFleet({
      name: cleanName,
      description: fleetDesc.trim(),
      capabilities,
      ...(normalizedExecutor !== undefined ? { executorAddress: normalizedExecutor } : {}),
      salt,
      agentKey,
      profileHash,
      registryAddress: registryContract,
      calldata,
      payloadJson: JSON.stringify(
        { to: registryContract, chainId: BSC_CHAIN_ID, data: calldata },
        null,
        2
      ),
      prompt: buildAgentRegisterPrompt({
        apiBaseUrl,
        registryAddress: registryContract,
        agentId: dashboard.agentId,
        salt,
        profileHash,
        calldata,
        fleetName: cleanName,
        description: fleetDesc.trim(),
        capabilities,
        ...(normalizedExecutor !== undefined ? { executorAddress: normalizedExecutor } : {}),
      }),
    });
    setFleetTxHashInput("");
    setFleetMessage(
      "On-chain calldata prepared (nothing saved to DB yet). Broadcast registerAgent on BSC, then verify the txHash below."
    );
  }

  async function confirmPreparedFleetWithTxHash(txHash: `0x${string}`) {
    if (!preparedFleet) return;
    setFleetError(null);
    setFleetMessage(null);
    setFleetSubmitting(true);
    const res = await registerFleetAgent(
      {
        name: preparedFleet.name,
        description: preparedFleet.description,
        capabilities: preparedFleet.capabilities,
        ...(preparedFleet.executorAddress !== undefined
          ? { executorAddress: preparedFleet.executorAddress }
          : {}),
        salt: preparedFleet.salt,
        profileHash: preparedFleet.profileHash,
        registerTxHash: txHash,
      },
      apiKey || null
    );
    setFleetSubmitting(false);

    if (!res.ok || !res.data) {
      setFleetError(res.error?.message ?? "On-chain transaction verification failed.");
      return;
    }

    setPreparedFleet(null);
    setFleetTxHashInput("");
    setFleetName("");
    setFleetDesc("");
    setFleetExecutor("");
    setFleetMessage(
      `Verified on-chain AgentRegistered tx ${truncateHex(txHash, 10, 8)} and saved fleet agent.`
    );
    await loadDashboard();
  }

  async function handleConfirmFleetTxSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = fleetTxHashInput.trim();
    if (!TX_HASH_RE.test(trimmed)) {
      setFleetError("Enter a valid 66-character BSC transaction hash (0x...).");
      return;
    }
    await confirmPreparedFleetWithTxHash(trimmed.toLowerCase() as `0x${string}`);
  }

  async function handleBroadcastFleetWithWallet() {
    if (!dashboard || !preparedFleet) return;
    setFleetError(null);
    setFleetMessage(null);
    setFleetSubmitting(true);
    try {
      const account = await requestAccounts();
      if (account.toLowerCase() !== dashboard.address.toLowerCase()) {
        throw new Error(
          `Connected wallet (${truncateHex(account)}) does not match your Agent ID principal (${truncateHex(dashboard.address)}).`
        );
      }
      const txHash = await sendTransaction({
        from: account,
        to: preparedFleet.registryAddress as `0x${string}`,
        data: preparedFleet.calldata,
      });
      setFleetTxHashInput(txHash);
      setFleetSubmitting(false);
      await confirmPreparedFleetWithTxHash(txHash);
    } catch (err) {
      setFleetSubmitting(false);
      setFleetError(
        err instanceof Error ? err.message : "On-chain registerAgent broadcast failed."
      );
    }
  }

  async function handleSignAndPublishMandate() {
    if (!dashboard) return;
    setMandateError(null);
    setMandateMessage(null);
    setMandateWalletMismatch(false);

    const pinned = preparedMandate ?? buildPinnedMandate();
    if (!pinned) return;
    setPreparedMandate(pinned);

    setMandateSubmitting(true);
    try {
      const signer = await requestAccounts();
      if (signer.toLowerCase() !== dashboard.address.toLowerCase()) {
        setMandateWalletMismatch(true);
        throw new Error(
          `Connected wallet (${truncateHex(signer)}) does not match your Agent ID principal (${truncateHex(dashboard.address)}).`
        );
      }

      const sig = await signTypedDataV4(signer, pinned.typedDataJson);
      setMandateSignature(sig);

      const res = await publishMandate(
        {
          title: pinned.title,
          maxPerJobUsd: pinned.maxPerJobUsd,
          maxMonthlyUsd: pinned.maxMonthlyUsd,
          allowedActions: pinned.allowedActions,
          ...(pinned.executorAddress !== undefined
            ? { executorAddress: pinned.executorAddress }
            : {}),
          expiresAt: pinned.expiresAt,
          signature: sig,
        },
        apiKey || null
      );

      if (!res.ok) {
        setMandateError(res.error?.message ?? "Failed to publish signed mandate.");
      } else {
        setMandateMessage("EIP-712 mandate verified and published. Authority subscore updated.");
        setPreparedMandate(null);
        await loadDashboard();
      }
    } catch (err) {
      setMandateError(err instanceof Error ? err.message : "Mandate signing failed.");
    } finally {
      setMandateSubmitting(false);
    }
  }

  async function handlePublishMandate(e: FormEvent) {
    e.preventDefault();
    if (!dashboard) return;
    setMandateError(null);
    setMandateMessage(null);
    setMandateWalletMismatch(false);

    if (!preparedMandate) {
      setMandateError(
        "Click Prepare EIP-712 Mandate first so the signed expiresAt timestamp is pinned."
      );
      return;
    }
    if (!/^0x[0-9a-fA-F]+$/.test(mandateSignature.trim())) {
      setMandateError("Provide a valid hex EIP-712 StandingMandate signature (0x...).");
      return;
    }

    setMandateSubmitting(true);
    const res = await publishMandate(
      {
        title: preparedMandate.title,
        maxPerJobUsd: preparedMandate.maxPerJobUsd,
        maxMonthlyUsd: preparedMandate.maxMonthlyUsd,
        allowedActions: preparedMandate.allowedActions,
        ...(preparedMandate.executorAddress !== undefined
          ? { executorAddress: preparedMandate.executorAddress }
          : {}),
        expiresAt: preparedMandate.expiresAt,
        signature: mandateSignature.trim() as `0x${string}`,
      },
      apiKey || null
    );
    setMandateSubmitting(false);

    if (!res.ok) {
      setMandateError(res.error?.message ?? "Failed to publish mandate.");
      return;
    }
    setMandateMessage("Signed mandate published. Authority subscore updated.");
    setPreparedMandate(null);
    setMandateSignature("");
    await loadDashboard();
  }

  async function handleRemoveWatch(watchedAgentId: string) {
    await removeWatch(watchedAgentId, apiKey || null);
    await loadDashboard();
  }

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div className="page-eyebrow">AGENT OWNER TERMINAL · SESSION &amp; API KEY</div>
        <h1 className="page-title">Owner Dashboard</h1>
        <p className="page-subtitle">
          Monitor your live Standing credit score, complete score-improvement checklist items,
          manage fleet agents, publish EIP-712 scoped mandates, and monitor watchlist thresholds.
        </p>
      </div>

      <form
        onSubmit={handleSaveKeyAndReload}
        className="card row-between"
        aria-label="API key authentication"
      >
        <div style={{ flex: "1 1 320px" }}>
          <label htmlFor="dashboard-api-key" className="field-label">
            Standing Bearer API Key (optional if HttpOnly session cookie is active)
          </label>
          <input
            id="dashboard-api-key"
            name="standingApiKey"
            type="password"
            autoComplete="new-password"
            className="input mono"
            placeholder="stk_..."
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
          />
        </div>
        <div className="row-gap" style={{ alignSelf: "flex-end" }}>
          <button type="submit" className="btn btn-primary" disabled={loading}>
            {loading ? "Loading..." : "Load Dashboard"}
          </button>
          <Link href="/claim" className="btn">
            Claim / Rotate Key
          </Link>
        </div>
      </form>

      {unauthenticated && !dashboard && (
        <div className="banner-offline" role="status">
          Not authenticated. Claim your Agent ID on{" "}
          <Link href="/claim" className="inline-link">/claim</Link> or paste your{" "}
          <code className="mono">stk_...</code> bearer API key above, then click{" "}
          <strong>Load Dashboard</strong>.
        </div>
      )}

      {error && (
        <div className="banner-offline" role="alert">
          {error}
        </div>
      )}

      {dashboard && (
        <div className="stack-lg">
          {dashboard.demoMode && (
            <div className="banner-demo" role="status">
              <span>
                <strong>DEMO SESSION:</strong> Displaying seeded local owner dashboard state.
              </span>
            </div>
          )}

          <div className="grid-profile">
            <div className="stack-md">
              <ScoreGauge
                score={dashboard.score}
                grade={dashboard.grade}
                confidence={dashboard.confidence}
                lastIndexedAt={dashboard.dataFreshness?.lastIndexedAt}
                lastIndexedBlock={dashboard.dataFreshness?.lastIndexedBlock}
              />

              <section className="card" aria-label="API key and authentication status">
                <div className="card-header">
                  <h2 className="card-title">API Key &amp; Session Status</h2>
                  <span className="pill pill-green">
                    {dashboard.authMethod === "api_key" ? "BEARER API KEY" : "SESSION AUTH"}
                  </span>
                </div>
                <div className="stack-sm">
                  <div className="kv-item">
                    <div className="kv-label">Principal Agent ID</div>
                    <div className="kv-value">
                      <Link href={`/agents/${encodeURIComponent(dashboard.agentId)}`}>
                        #{dashboard.agentId} ({dashboard.agentName ?? truncateHex(dashboard.address)})
                      </Link>
                    </div>
                  </div>
                  <div className="kv-item">
                    <div className="kv-label">Active Credential</div>
                    <div className="kv-value">
                      {dashboard.apiKeyPrefix ?? (apiKey ? `${apiKey.slice(0, 10)}...` : "HttpOnly Session Cookie")}
                    </div>
                  </div>
                  <div className="kv-item">
                    <div className="kv-label">Mandate Status</div>
                    <div className="kv-value">
                      {dashboard.mandatePublished
                        ? `${dashboard.mandateTitle ?? "Verified"} (+10 Authority)`
                        : "Not yet published"}
                    </div>
                  </div>
                </div>
              </section>
            </div>

            <div className="stack-md">
              <ExposureLimitCard
                perJobUsd={dashboard.exposureLimit.perJobUsd}
                monthlyUsd={dashboard.exposureLimit.monthlyUsd}
                confidence={dashboard.confidence}
                reasonCodes={dashboard.reasonCodes}
              />

              <ClaimChecklist items={dashboard.checklist} />
            </div>
          </div>

          <div className="grid-2">
            <section className="card stack-md" aria-label="Fleet management">
              <div className="card-header" style={{ marginBottom: 0 }}>
                <h2 className="card-title">Fleet Agents ({dashboard.fleetAgents.length})</h2>
                <span className="pill">StandingRegistry</span>
              </div>

              {dashboard.fleetAgents.length > 0 && (
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Name</th>
                        <th>Agent Key</th>
                        <th>Executor</th>
                        <th>Status</th>
                        <th>Tx</th>
                      </tr>
                    </thead>
                    <tbody>
                      {dashboard.fleetAgents.map((f) => {
                        const executorAddr = extractExecutorAddress(f.profileJson);
                        return (
                          <tr key={f.agentKey}>
                            <td>{f.name}</td>
                            <td className="mono" style={{ fontSize: "0.76rem" }}>
                              {truncateHex(f.agentKey, 8, 6)}
                            </td>
                            <td className="mono" style={{ fontSize: "0.76rem", whiteSpace: "nowrap" }}>
                              {executorAddr ? (
                                <a
                                  href={bscScanAddressUrl(executorAddr)}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="nowrap-link"
                                >
                                  {truncateHex(executorAddr, 6, 4)} ↗
                                </a>
                              ) : (
                                "—"
                              )}
                            </td>
                            <td>
                              <span className="pill pill-green">{f.status}</span>
                            </td>
                            <td className="mono" style={{ fontSize: "0.76rem", whiteSpace: "nowrap" }}>
                              {f.registerTxHash ? (
                                <a
                                  href={bscScanTxUrl(f.registerTxHash)}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="nowrap-link"
                                >
                                  {truncateHex(f.registerTxHash, 6, 4)} ↗
                                </a>
                              ) : (
                                "—"
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              <form onSubmit={handleAddFleet} className="stack-sm">
                <div>
                  <label htmlFor="dash-fleet-name" className="field-label">
                    Register New Fleet Agent
                  </label>
                  <input
                    id="dash-fleet-name"
                    className="input"
                    type="text"
                    placeholder="e.g. atlas-market-maker"
                    value={fleetName}
                    onChange={(e) => setFleetName(e.target.value)}
                    required
                  />
                </div>
                <div>
                  <label htmlFor="dash-fleet-desc" className="field-label">
                    Description
                  </label>
                  <input
                    id="dash-fleet-desc"
                    className="input"
                    type="text"
                    placeholder="Scoped executor role"
                    value={fleetDesc}
                    onChange={(e) => setFleetDesc(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="dash-fleet-caps" className="field-label">
                    Capabilities
                  </label>
                  <input
                    id="dash-fleet-caps"
                    className="input"
                    type="text"
                    value={fleetCaps}
                    onChange={(e) => setFleetCaps(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="dash-fleet-executor" className="field-label">
                    Executor Address (optional) — Dedicated hot wallet distinct from your principal Agentic Wallet (+10 Authority)
                  </label>
                  <input
                    id="dash-fleet-executor"
                    className="input mono"
                    type="text"
                    placeholder="0x..."
                    value={fleetExecutor}
                    onChange={(e) => setFleetExecutor(e.target.value)}
                  />
                </div>
                {fleetError && (
                  <div className="banner-danger" role="alert">
                    {fleetError}
                  </div>
                )}
                {fleetMessage && (
                  <div className="banner-success" role="status">
                    {fleetMessage}
                  </div>
                )}
                <button type="submit" className="btn btn-primary btn-sm" disabled={fleetSubmitting}>
                  Prepare On-Chain Registration
                </button>
              </form>

              {preparedFleet && (
                <div className="kv-item stack-md" aria-label="Prepared fleet on-chain registration">
                  <div className="row-between">
                    <span className="kv-label" style={{ margin: 0 }}>
                      Step 2 · Broadcast &amp; Verify On-Chain · {preparedFleet.name}
                    </span>
                    <div className="row-gap">
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() =>
                          copyToClipboard("dash-fleet-calldata", preparedFleet.payloadJson)
                        }
                      >
                        {copiedId === "dash-fleet-calldata" ? "Copied Calldata" : "Copy Calldata"}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        onClick={() =>
                          copyToClipboard("dash-fleet-prompt", preparedFleet.prompt)
                        }
                      >
                        {copiedId === "dash-fleet-prompt"
                          ? "Copied Agent Register Prompt"
                          : "Copy Agent Register Prompt"}
                      </button>
                    </div>
                  </div>
                  <div className="mono" style={{ fontSize: "0.75rem", color: "var(--ink-secondary)" }}>
                    agentKey: {preparedFleet.agentKey}
                  </div>
                  <div className="mono" style={{ fontSize: "0.75rem", color: "var(--ink-secondary)" }}>
                    profileHash: {preparedFleet.profileHash}
                  </div>
                  <pre className="code-block">{preparedFleet.payloadJson}</pre>

                  <form onSubmit={handleConfirmFleetTxSubmit} className="stack-sm">
                    <label htmlFor="dash-fleet-txhash" className="field-label">
                      Confirmed BSC Transaction Hash (0x...) from baw / Agentic Wallet
                    </label>
                    <div className="row-gap">
                      <input
                        id="dash-fleet-txhash"
                        className="input mono"
                        type="text"
                        placeholder="0x..."
                        value={fleetTxHashInput}
                        onChange={(e) => setFleetTxHashInput(e.target.value)}
                      />
                      <button
                        type="submit"
                        className="btn btn-primary btn-sm"
                        disabled={fleetSubmitting}
                      >
                        {fleetSubmitting ? "Verifying..." : "Verify On-Chain & Save"}
                      </button>
                    </div>
                  </form>

                  <div className="row-gap">
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={handleBroadcastFleetWithWallet}
                      disabled={fleetSubmitting}
                    >
                      {fleetSubmitting ? "Broadcasting..." : "Or Broadcast & Confirm with Browser Wallet"}
                    </button>
                  </div>
                </div>
              )}
            </section>

            <section className="card stack-md" aria-label="Publish signed agent mandate">
              <div className="card-header" style={{ marginBottom: 0 }}>
                <div>
                  <h2 className="card-title">Publish EIP-712 Mandate</h2>
                  <p className="field-hint" style={{ marginTop: "4px" }}>
                    Sign with your Binance Agentic Wallet (<code className="mono">baw</code>).
                    Enable Developer Mode in{" "}
                    <strong>Binance App &rarr; Agentic Wallet &rarr; Settings</strong>.
                  </p>
                </div>
                <span className="pill">+10 Authority</span>
              </div>

              <form onSubmit={handlePublishMandate} className="stack-sm">
                <div>
                  <label htmlFor="mandate-title" className="field-label">
                    Mandate Title
                  </label>
                  <input
                    id="mandate-title"
                    className="input"
                    type="text"
                    value={mandateTitle}
                    onChange={(e) => {
                      setMandateTitle(e.target.value);
                      clearPreparedMandate();
                    }}
                    required
                  />
                </div>
                <div className="grid-3">
                  <div>
                    <label htmlFor="mandate-max-job" className="field-label">
                      Max Per-Job (USD)
                    </label>
                    <input
                      id="mandate-max-job"
                      type="number"
                      min={0}
                      className="input mono"
                      value={mandateMaxPerJob}
                      onChange={(e) => {
                        setMandateMaxPerJob(e.target.value);
                        clearPreparedMandate();
                      }}
                      required
                    />
                  </div>
                  <div>
                    <label htmlFor="mandate-max-mo" className="field-label">
                      Max Monthly (USD)
                    </label>
                    <input
                      id="mandate-max-mo"
                      type="number"
                      min={0}
                      className="input mono"
                      value={mandateMaxMonthly}
                      onChange={(e) => {
                        setMandateMaxMonthly(e.target.value);
                        clearPreparedMandate();
                      }}
                      required
                    />
                  </div>
                  <div>
                    <label htmlFor="mandate-days" className="field-label">
                      Valid Days
                    </label>
                    <input
                      id="mandate-days"
                      type="number"
                      min={1}
                      max={365}
                      className="input mono"
                      value={mandateExpiryDays}
                      onChange={(e) => {
                        setMandateExpiryDays(e.target.value);
                        clearPreparedMandate();
                      }}
                      required
                    />
                  </div>
                </div>
                <div>
                  <label htmlFor="mandate-actions" className="field-label">
                    Allowed Actions (comma-separated)
                  </label>
                  <input
                    id="mandate-actions"
                    className="input"
                    type="text"
                    value={mandateActions}
                    onChange={(e) => {
                      setMandateActions(e.target.value);
                      clearPreparedMandate();
                    }}
                    required
                  />
                </div>
                <div>
                  <label htmlFor="mandate-executor" className="field-label">
                    Scoped Executor Address (optional)
                  </label>
                  <input
                    id="mandate-executor"
                    className="input mono"
                    type="text"
                    placeholder="0x..."
                    value={mandateExecutor}
                    onChange={(e) => {
                      setMandateExecutor(e.target.value);
                      clearPreparedMandate();
                    }}
                  />
                </div>

                <div className="stack-sm">
                  <div className="row-between">
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={handlePrepareMandate}
                      disabled={mandateSubmitting}
                    >
                      Prepare EIP-712 Mandate
                    </button>
                    {preparedMandate && (
                      <span className="pill pill-green mono">
                        Pinned expiresAt: {preparedMandate.expiresAt}
                      </span>
                    )}
                  </div>

                  {preparedMandate && (
                    <div className="stack-sm">
                      <div style={{ fontSize: "0.8rem", color: "var(--ink-secondary)" }}>
                        Expires{" "}
                        <span className="mono">
                          {formatUtcTimestamp(
                            new Date(preparedMandate.expiresAt * 1000).toISOString()
                          )}
                        </span>
                        . Enable Developer Mode in{" "}
                        <span className="mono">
                          Binance App -&gt; Agentic Wallet -&gt; Settings -&gt; Developer Mode
                        </span>
                        .
                      </div>

                      <div className="row-gap">
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() =>
                            copyToClipboard("agent-mandate-prompt", preparedMandate.prompt)
                          }
                        >
                          {copiedId === "agent-mandate-prompt"
                            ? "Copied Agent Mandate Prompt"
                            : "Copy Agent Mandate Prompt"}
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() =>
                            copyToClipboard("mandate-eip712-json", preparedMandate.typedDataJson)
                          }
                        >
                          {copiedId === "mandate-eip712-json"
                            ? "Copied JSON"
                            : "Copy EIP-712 JSON"}
                        </button>
                      </div>

                      <details className="collapsible-box">
                        <summary className="collapsible-summary">
                          <span>Inspect Pinned StandingMandate EIP-712 JSON</span>
                          <span className="pill">Expand</span>
                        </summary>
                        <pre className="code-block" style={{ marginTop: "10px" }}>
                          {preparedMandate.typedDataJson}
                        </pre>
                      </details>

                      <div>
                        <label htmlFor="mandate-sig" className="field-label">
                          Manual Signature Submit (uses exact pinned expiresAt)
                        </label>
                        <input
                          id="mandate-sig"
                          className="input mono"
                          type="text"
                          placeholder="0x..."
                          value={mandateSignature}
                          onChange={(e) => setMandateSignature(e.target.value)}
                        />
                      </div>

                      <div>
                        <button
                          type="submit"
                          className="btn btn-primary btn-sm"
                          disabled={mandateSubmitting || !mandateSignature.trim()}
                        >
                          {mandateSubmitting
                            ? "Publishing..."
                            : "Verify & Publish Pinned Mandate"}
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                <details className="collapsible-box">
                  <summary className="collapsible-summary">
                    <span>External / Local Dev Wallet (MetaMask / Anvil)</span>
                    <span className="pill">Dev fallback</span>
                  </summary>
                  <div className="stack-sm" style={{ marginTop: "10px" }}>
                    <div className="row-between">
                      {wallet.status === "connected" && wallet.address ? (
                        <div className="row-gap" style={{ gap: "8px" }}>
                          <span className="pill pill-green">
                            {walletKindLabel(wallet.kind)} · {truncateHex(wallet.address)}
                          </span>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={handleDisconnectWallet}
                          >
                            Disconnect
                          </button>
                        </div>
                      ) : (
                        <div className="row-gap">
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={handleConnectInjected}
                            disabled={wallet.status === "connecting"}
                          >
                            Connect Local Dev Wallet
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="row-gap">
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={handleSignAndPublishMandate}
                        disabled={mandateSubmitting}
                      >
                        {mandateSubmitting ? "Signing..." : "Sign & Publish with Dev Wallet"}
                      </button>
                    </div>
                  </div>
                </details>

                {mandateError && (
                  <div className="banner-danger" role="alert">
                    {mandateError}
                  </div>
                )}

                {mandateWalletMismatch && (
                  <div className="disclaimer-box stack-sm" role="note">
                    <div>
                      <strong>Connected your main Binance MPC wallet?</strong> Binance binds Agent
                      IDs to your isolated <strong>Agentic Wallet</strong> (Keyless Wallet), not
                      your main MPC wallet. Use <strong>Prepare EIP-712 Mandate</strong> above and
                      sign with your <code className="mono">baw</code> agent instead.
                    </div>
                  </div>
                )}

                {mandateMessage && (
                  <div className="banner-success" role="status">
                    {mandateMessage}
                  </div>
                )}
              </form>
            </section>
          </div>

          <section className="card" aria-label="Watchlist thresholds">
            <div className="card-header">
              <h2 className="card-title">Watchlist Thresholds</h2>
              <span className="pill">{dashboard.watchlist.length} watched agents</span>
            </div>

            {dashboard.watchlist.length === 0 ? (
              <p style={{ margin: 0, color: "var(--ink-muted)", fontSize: "0.88rem" }}>
                No watched agents yet. Visit any agent profile to monitor score drops in this dashboard.
              </p>
            ) : (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Agent</th>
                      <th>Current Score</th>
                      <th>Alert Threshold</th>
                      <th>Status</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {dashboard.watchlist.map((w) => {
                      const triggered =
                        w.triggered ||
                        (typeof w.currentScore === "number" && w.currentScore < w.alertThreshold);
                      return (
                        <tr key={w.id}>
                          <td className="mono">
                            <Link href={`/agents/${encodeURIComponent(w.agentId)}`}>
                              {w.agentName ? `${w.agentName} (#${w.agentId})` : `Agent #${w.agentId}`}
                            </Link>
                          </td>
                          <td>
                            <div className="row-gap">
                              <span className="mono" style={{ fontWeight: 700 }}>
                                {w.currentScore ?? "—"}
                              </span>
                              {w.currentGrade && <GradeBadge grade={w.currentGrade} size="sm" />}
                            </div>
                          </td>
                          <td className="mono">&lt; {w.alertThreshold}</td>
                          <td>
                            <span className={`pill ${triggered ? "pill-red" : "pill-green"}`}>
                              {triggered ? "ALERT TRIGGERED" : "HEALTHY"}
                            </span>
                          </td>
                          <td>
                            <button
                              type="button"
                              className="btn btn-sm btn-danger"
                              onClick={() => handleRemoveWatch(w.agentId)}
                            >
                              Remove
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
