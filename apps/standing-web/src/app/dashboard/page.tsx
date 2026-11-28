"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { getAddress, keccak256, toBytes } from "viem";
import {
  BSC_CHAIN_ID,
  STANDING_EIP712_DOMAIN,
  canonicalizeJson,
  computeProfileHash,
} from "@standing/core/browser";
import {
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
import { bscScanTxUrl, truncateHex } from "@/lib/format";

interface EthereumProvider {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
}

function getInjectedProvider(): EthereumProvider | null {
  if (typeof window === "undefined") return null;
  const candidate = (window as unknown as { ethereum?: EthereumProvider }).ethereum;
  return candidate && typeof candidate.request === "function" ? candidate : null;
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

export default function DashboardPage() {
  const [apiKey, setApiKey] = useState("");
  const [dashboard, setDashboard] = useState<DashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [fleetName, setFleetName] = useState("");
  const [fleetDesc, setFleetDesc] = useState("");
  const [fleetCaps, setFleetCaps] = useState("settlement, scoring");
  const [fleetMessage, setFleetMessage] = useState<string | null>(null);
  const [fleetSubmitting, setFleetSubmitting] = useState(false);

  const [mandateTitle, setMandateTitle] = useState("Scoped BSC Operational Mandate v1");
  const [mandateMaxPerJob, setMandateMaxPerJob] = useState("250");
  const [mandateMaxMonthly, setMandateMaxMonthly] = useState("1000");
  const [mandateActions, setMandateActions] = useState("x402_payment, bsc_usdt_settlement");
  const [mandateExecutor, setMandateExecutor] = useState("");
  const [mandateExpiryDays, setMandateExpiryDays] = useState("90");
  const [mandateSignature, setMandateSignature] = useState("");
  const [mandateMessage, setMandateMessage] = useState<string | null>(null);
  const [mandateError, setMandateError] = useState<string | null>(null);
  const [mandateSubmitting, setMandateSubmitting] = useState(false);

  const loadDashboard = useCallback(async (keyOverride?: string) => {
    setLoading(true);
    setError(null);
    const activeKey = keyOverride !== undefined ? keyOverride : apiKey;
    const res = await getDashboard(activeKey || null);
    setLoading(false);
    if (!res.ok || !res.data) {
      setDashboard(null);
      setError(
        res.status === 401
          ? "Not authenticated. Claim your Agent ID on /claim or paste your stk_... bearer API key below."
          : res.error?.message ?? "Unable to load owner dashboard."
      );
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
    setFleetSubmitting(true);
    const salt = randomBytes32Hex();
    const capabilities = fleetCaps
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    const profileHash = computeProfileHash({
      name: fleetName.trim(),
      description: fleetDesc.trim(),
      capabilities,
      version: "1",
    });

    const res = await registerFleetAgent(
      {
        name: fleetName.trim(),
        description: fleetDesc.trim(),
        capabilities,
        salt,
        profileHash,
      },
      apiKey || null
    );
    setFleetSubmitting(false);

    if (!res.ok) {
      setFleetMessage(res.error?.message ?? "Failed to register fleet agent.");
      return;
    }
    setFleetName("");
    setFleetDesc("");
    setFleetMessage("Fleet agent registered and added to your principal profile.");
    await loadDashboard();
  }

  function computeMandateParams() {
    const allowedActions = mandateActions
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    const maxPerJobUsd = Math.max(0, Math.round(Number(mandateMaxPerJob) || 0));
    const maxMonthlyUsd = Math.max(0, Math.round(Number(mandateMaxMonthly) || 0));
    const days = Math.max(1, Math.min(365, Math.round(Number(mandateExpiryDays) || 90)));
    const expiresAt = Math.floor(Date.now() / 1000) + days * 86400;
    const allowedActionsHash = keccak256(
      toBytes(canonicalizeJson(allowedActions))
    ).toLowerCase() as `0x${string}`;
    return {
      title: mandateTitle.trim() || "Scoped Operational Mandate",
      allowedActions,
      allowedActionsHash,
      maxPerJobUsd,
      maxMonthlyUsd,
      expiresAt,
    };
  }

  async function handleSignAndPublishMandate() {
    if (!dashboard) return;
    setMandateError(null);
    setMandateMessage(null);
    const provider = getInjectedProvider();
    if (!provider) {
      setMandateError("No injected wallet found. Sign StandingMandate externally and paste the 0x signature below.");
      return;
    }
    const params = computeMandateParams();
    if (params.allowedActions.length === 0) {
      setMandateError("Specify at least one allowed action.");
      return;
    }

    setMandateSubmitting(true);
    try {
      const accounts = (await provider.request({
        method: "eth_requestAccounts",
      })) as string[];
      const signer = accounts[0];
      if (!signer || signer.toLowerCase() !== dashboard.address.toLowerCase()) {
        throw new Error(`Connect principal wallet ${dashboard.address} to sign your mandate.`);
      }

      const chainIdHex = (await provider.request({ method: "eth_chainId" })) as string;
      if (parseInt(chainIdHex, 16) !== BSC_CHAIN_ID) {
        await provider.request({
          method: "wallet_switchEthereumChain",
          params: [{ chainId: "0x38" }],
        });
      }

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
          title: params.title,
          maxPerJobUsd: String(params.maxPerJobUsd),
          maxMonthlyUsd: String(params.maxMonthlyUsd),
          allowedActionsHash: params.allowedActionsHash,
          expiresAt: String(params.expiresAt),
        },
      };

      const sig = (await provider.request({
        method: "eth_signTypedData_v4",
        params: [signer, JSON.stringify(typedData)],
      })) as `0x${string}`;
      setMandateSignature(sig);

      const res = await publishMandate(
        {
          title: params.title,
          maxPerJobUsd: params.maxPerJobUsd,
          maxMonthlyUsd: params.maxMonthlyUsd,
          allowedActions: params.allowedActions,
          executorAddress: /^0x[0-9a-fA-F]{40}$/.test(mandateExecutor.trim())
            ? (mandateExecutor.trim().toLowerCase() as `0x${string}`)
            : undefined,
          expiresAt: params.expiresAt,
          signature: sig,
        },
        apiKey || null
      );

      if (!res.ok) {
        setMandateError(res.error?.message ?? "Failed to publish signed mandate.");
      } else {
        setMandateMessage("EIP-712 mandate verified and published. Authority subscore updated.");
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
    const params = computeMandateParams();
    if (!/^0x[0-9a-fA-F]+$/.test(mandateSignature.trim())) {
      setMandateError("Provide a valid hex EIP-712 StandingMandate signature (0x...).");
      return;
    }

    setMandateSubmitting(true);
    const res = await publishMandate(
      {
        title: params.title,
        maxPerJobUsd: params.maxPerJobUsd,
        maxMonthlyUsd: params.maxMonthlyUsd,
        allowedActions: params.allowedActions,
        executorAddress: /^0x[0-9a-fA-F]{40}$/.test(mandateExecutor.trim())
          ? (mandateExecutor.trim().toLowerCase() as `0x${string}`)
          : undefined,
        expiresAt: params.expiresAt,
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
          manage fleet agents, publish EIP-712 scoped mandates, and track watchlist alerts.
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
            type="password"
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
                        <th>Status</th>
                        <th>Tx</th>
                      </tr>
                    </thead>
                    <tbody>
                      {dashboard.fleetAgents.map((f) => (
                        <tr key={f.agentKey}>
                          <td>{f.name}</td>
                          <td className="mono" style={{ fontSize: "0.76rem" }}>
                            {truncateHex(f.agentKey, 8, 6)}
                          </td>
                          <td>
                            <span className="pill pill-green">{f.status}</span>
                          </td>
                          <td className="mono" style={{ fontSize: "0.76rem" }}>
                            {f.registerTxHash ? (
                              <a href={bscScanTxUrl(f.registerTxHash)} target="_blank" rel="noreferrer">
                                {truncateHex(f.registerTxHash, 6, 4)} ↗
                              </a>
                            ) : (
                              "—"
                            )}
                          </td>
                        </tr>
                      ))}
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
                {fleetMessage && (
                  <div className="pill pill-green" role="status">
                    {fleetMessage}
                  </div>
                )}
                <button type="submit" className="btn btn-primary btn-sm" disabled={fleetSubmitting}>
                  {fleetSubmitting ? "Registering..." : "Add Fleet Agent"}
                </button>
              </form>
            </section>

            <section className="card stack-md" aria-label="Publish signed agent mandate">
              <div className="card-header" style={{ marginBottom: 0 }}>
                <h2 className="card-title">Publish EIP-712 Mandate</h2>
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
                    onChange={(e) => setMandateTitle(e.target.value)}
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
                      onChange={(e) => setMandateMaxPerJob(e.target.value)}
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
                      onChange={(e) => setMandateMaxMonthly(e.target.value)}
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
                      onChange={(e) => setMandateExpiryDays(e.target.value)}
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
                    onChange={(e) => setMandateActions(e.target.value)}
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
                    onChange={(e) => setMandateExecutor(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="mandate-sig" className="field-label">
                    EIP-712 StandingMandate Signature (0x...)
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
                {mandateError && (
                  <div className="banner-danger" role="alert">
                    {mandateError}
                  </div>
                )}
                {mandateMessage && (
                  <div className="banner-success" role="status">
                    {mandateMessage}
                  </div>
                )}
                <div className="row-gap">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={handleSignAndPublishMandate}
                    disabled={mandateSubmitting}
                  >
                    {mandateSubmitting ? "Signing..." : "Sign & Publish with Wallet"}
                  </button>
                  <button
                    type="submit"
                    className="btn btn-sm"
                    disabled={mandateSubmitting || !mandateSignature.trim()}
                  >
                    Submit Pasted Signature
                  </button>
                </div>
              </form>
            </section>
          </div>

          <section className="card" aria-label="Watchlist alerts">
            <div className="card-header">
              <h2 className="card-title">Watchlist Alerts</h2>
              <span className="pill">{dashboard.watchlist.length} watched agents</span>
            </div>

            {dashboard.watchlist.length === 0 ? (
              <p style={{ margin: 0, color: "var(--ink-muted)", fontSize: "0.88rem" }}>
                No watched agents yet. Visit any agent profile to subscribe to score-drop alerts.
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
