"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { StandingCredential } from "@standing/core/browser";
import {
  getAgentCredential,
  getPrincipalCredit,
  runPreflight,
  type PreflightApiResponse,
  type PrincipalCreditResponse,
} from "@/lib/api";
import { formatUtcTimestamp, truncateHex } from "@/lib/format";

interface AgentIntegrationPanelProps {
  agentId: string;
  agentName: string;
  principalAddress: `0x${string}`;
  defaultPerJobUsd: number;
}

export function AgentIntegrationPanel({
  agentId,
  agentName,
  principalAddress,
  defaultPerJobUsd,
}: AgentIntegrationPanelProps) {
  const router = useRouter();
  const [amountInput, setAmountInput] = useState(
    String(defaultPerJobUsd > 0 ? defaultPerJobUsd * 2 : 50)
  );
  const [purposeInput, setPurposeInput] = useState("data_purchase");
  const [preflightBusy, setPreflightBusy] = useState(false);
  const [preflightResult, setPreflightResult] = useState<PreflightApiResponse | null>(null);
  const [preflightError, setPreflightError] = useState<string | null>(null);

  const [credBusy, setCredBusy] = useState(false);
  const [credential, setCredential] = useState<StandingCredential | null>(null);
  const [credError, setCredError] = useState<string | null>(null);

  const [creditBusy, setCreditBusy] = useState(false);
  const [principalCredit, setPrincipalCredit] = useState<PrincipalCreditResponse | null>(null);
  const [creditError, setCreditError] = useState<string | null>(null);

  const [copiedLabel, setCopiedLabel] = useState<string | null>(null);

  async function handleRunPreflight() {
    const parsedAmount = Number(amountInput);
    if (!Number.isFinite(parsedAmount) || parsedAmount < 0) {
      setPreflightError("Enter a valid non-negative USD amount.");
      return;
    }
    const cleanPurpose = purposeInput.trim();
    if (cleanPurpose.length === 0) {
      setPreflightError("Purpose is required.");
      return;
    }
    setPreflightBusy(true);
    setPreflightError(null);
    const res = await runPreflight({
      agentId,
      amountUsd: parsedAmount,
      purpose: cleanPurpose,
    });
    setPreflightBusy(false);
    if (!res.ok || !res.data) {
      setPreflightError(res.error?.message ?? "Preflight request failed.");
      return;
    }
    setPreflightResult(res.data);
  }

  async function handleLoadCredential() {
    setCredBusy(true);
    setCredError(null);
    const res = await getAgentCredential(agentId);
    setCredBusy(false);
    if (!res.ok || !res.data) {
      setCredError(res.error?.message ?? "Could not fetch signed credential.");
      return;
    }
    setCredential(res.data);
  }

  async function handleLoadPrincipalCredit() {
    setCreditBusy(true);
    setCreditError(null);
    const res = await getPrincipalCredit(principalAddress);
    setCreditBusy(false);
    if (!res.ok || !res.data) {
      setCreditError(res.error?.message ?? "Could not load principal credit summary.");
      return;
    }
    setPrincipalCredit(res.data);
  }

  async function copyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedLabel(label);
      setTimeout(() => setCopiedLabel(null), 1800);
    } catch {
    }
  }

  function openInVerifier(payload: unknown) {
    try {
      window.sessionStorage.setItem(
        "standing_verify_draft",
        JSON.stringify(payload, null, 2)
      );
    } catch {
    }
    router.push("/verify");
  }

  const decisionPillClass =
    preflightResult?.decision.decision === "allow"
      ? "pill pill-green"
      : preflightResult?.decision.decision === "cap"
        ? "pill pill-amber"
        : "pill pill-red";

  const agentCardSnippet = credential
    ? JSON.stringify(
        {
          name: agentName,
          standing: credential,
        },
        null,
        2
      )
    : "";

  const credentialBytes = credential
    ? new TextEncoder().encode(JSON.stringify(credential)).length
    : 0;

  return (
    <section className="card stack-md" aria-label="Agent integration and preflight tools">
      <div className="card-header" style={{ marginBottom: 0 }}>
        <div>
          <h2 className="card-title">Decision &amp; Portability Layer</h2>
          <div style={{ fontSize: "0.82rem", color: "var(--ink-secondary)", marginTop: "2px" }}>
            Live preflight guard receipts, compact A2A AgentCard credentials, and principal-bounded fleet credit.
          </div>
        </div>
        <span className="pill">FREE · Ed25519 SIGNED</span>
      </div>

      <div
        className="stack-sm"
        style={{ borderTop: "1px solid var(--border-hairline)", paddingTop: "12px" }}
      >
        <div className="row-between">
          <strong style={{ fontSize: "0.9rem" }}>1. Preflight Decision &amp; 5m Receipt</strong>
          <code className="mono" style={{ fontSize: "0.78rem", color: "var(--ink-muted)" }}>
            POST /v1/preflight
          </code>
        </div>
        <div className="grid-2">
          <div>
            <label htmlFor="preflight-amount-usd" className="field-label">
              Requested Exposure (USD)
            </label>
            <input
              id="preflight-amount-usd"
              className="input mono"
              type="number"
              min={0}
              max={1000000}
              step="1"
              value={amountInput}
              onChange={(e) => setAmountInput(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="preflight-purpose" className="field-label">
              Purpose / Action
            </label>
            <input
              id="preflight-purpose"
              className="input mono"
              type="text"
              maxLength={128}
              value={purposeInput}
              onChange={(e) => setPurposeInput(e.target.value)}
            />
          </div>
        </div>
        <div className="row-gap">
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={handleRunPreflight}
            disabled={preflightBusy}
          >
            {preflightBusy ? "Evaluating..." : "Run Preflight Guard"}
          </button>
          {preflightResult && (
            <>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => openInVerifier(preflightResult)}
              >
                Verify Offline →
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  copyText(JSON.stringify(preflightResult, null, 2), "preflight")
                }
              >
                {copiedLabel === "preflight" ? "Copied" : "Copy JSON"}
              </button>
            </>
          )}
        </div>
        {preflightError && (
          <div className="banner-danger" role="alert">
            {preflightError}
          </div>
        )}
        {preflightResult && (
          <div className="kv-grid">
            <div className="kv-item">
              <div className="kv-label">Decision</div>
              <div className="kv-value">
                <span className={decisionPillClass}>
                  {preflightResult.decision.decision.toUpperCase()}
                </span>
              </div>
            </div>
            <div className="kv-item">
              <div className="kv-label">Approved USD</div>
              <div className="kv-value mono">${preflightResult.decision.approvedUsd} USD</div>
            </div>
            <div className="kv-item">
              <div className="kv-label">Mandate Status</div>
              <div className="kv-value mono">{preflightResult.decision.mandateStatus}</div>
            </div>
            <div className="kv-item">
              <div className="kv-label">Receipt Expires</div>
              <div className="kv-value">
                {formatUtcTimestamp(preflightResult.receipt.expiresAt)}
              </div>
            </div>
          </div>
        )}
      </div>

      <div
        className="stack-sm"
        style={{ borderTop: "1px solid var(--border-hairline)", paddingTop: "12px" }}
      >
        <div className="row-between">
          <strong style={{ fontSize: "0.9rem" }}>2. Compact A2A AgentCard Credential</strong>
          <code className="mono" style={{ fontSize: "0.78rem", color: "var(--ink-muted)" }}>
            GET /v1/credential/:agentId
          </code>
        </div>
        <div className="row-gap">
          <button
            type="button"
            className="btn btn-sm"
            onClick={handleLoadCredential}
            disabled={credBusy}
          >
            {credBusy ? "Fetching..." : "Fetch Signed Credential"}
          </button>
          {credential && (
            <>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => openInVerifier(credential)}
              >
                Verify Offline →
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => copyText(agentCardSnippet, "credential")}
              >
                {copiedLabel === "credential" ? "Copied" : "Copy AgentCard Snippet"}
              </button>
              <span className="pill">{credentialBytes} bytes</span>
            </>
          )}
        </div>
        {credError && (
          <div className="banner-danger" role="alert">
            {credError}
          </div>
        )}
        {credential && (
          <textarea
            className="textarea mono"
            rows={10}
            readOnly
            value={agentCardSnippet}
            aria-label="A2A AgentCard credential JSON snippet"
          />
        )}
      </div>

      <div
        className="stack-sm"
        style={{ borderTop: "1px solid var(--border-hairline)", paddingTop: "12px" }}
      >
        <div className="row-between">
          <strong style={{ fontSize: "0.9rem" }}>3. Principal-Bounded Fleet Credit</strong>
          <code className="mono" style={{ fontSize: "0.78rem", color: "var(--ink-muted)" }}>
            GET /v1/principals/:address/credit
          </code>
        </div>
        <div className="row-gap">
          <button
            type="button"
            className="btn btn-sm"
            onClick={handleLoadPrincipalCredit}
            disabled={creditBusy}
          >
            {creditBusy ? "Loading..." : "Load Principal Fleet Credit"}
          </button>
        </div>
        {creditError && (
          <div className="banner-danger" role="alert">
            {creditError}
          </div>
        )}
        {principalCredit && (
          <div className="stack-sm">
            <div className="kv-grid">
              <div className="kv-item">
                <div className="kv-label">Active / Scored Fleet</div>
                <div className="kv-value mono">
                  {principalCredit.activeFleetCount} active · {principalCredit.fleetCount} scored
                </div>
              </div>
              <div className="kv-item">
                <div className="kv-label">Principal Monthly Ceiling</div>
                <div className="kv-value mono">${principalCredit.principalMonthlyUsd} USD</div>
              </div>
              <div className="kv-item">
                <div className="kv-label">Aggregate Monthly (Bounded)</div>
                <div className="kv-value mono">${principalCredit.aggregateMonthlyUsd} USD</div>
              </div>
              <div className="kv-item">
                <div className="kv-label">Allocated Fleet Sum (Diagnostic)</div>
                <div className="kv-value mono">${principalCredit.allocatedMonthlySumUsd} USD</div>
              </div>
            </div>
            {principalCredit.members.length > 0 && (
              <div className="row-gap" style={{ flexWrap: "wrap" }}>
                {principalCredit.members.map((m) => (
                  <span key={m.agentKey} className="pill mono">
                    {m.name} ({truncateHex(m.agentKey, 6, 4)}) · {m.reportBinding}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
