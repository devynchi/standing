"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { encodeFunctionData } from "viem";
import {
  BINANCE_AGENT_ID_CONTRACT,
  STANDING_REGISTRY_ABI,
  computeAgentKey,
  computeProfileHash,
  type ClaimNonceResponse,
  type ClaimVerifyResponse,
} from "@standing/core/browser";
import {
  createClaimHandoff,
  getApiBaseUrl,
  pollClaimHandoff,
  registerFleetAgent,
  requestClaimNonce,
  submitClaimVerify,
} from "@/lib/api";
import { bscScanTxUrl, truncateAgentId, truncateHex } from "@/lib/format";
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

type HandoffMode = "prompt" | "cli";
type HandoffState =
  | { status: "initializing" }
  | {
      status: "pending";
      handoffId: string;
      pollSecret: string;
      expiresAtMs: number;
    }
  | {
      status: "completed";
      agentId: string;
      address: `0x${string}`;
      sessionExpiresAt: string;
    }
  | { status: "expired"; message: string }
  | { status: "error"; message: string };

const POLL_INTERVAL_MS = 2000;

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

function formatCountdown(remainingMs: number): string {
  const totalSec = Math.max(0, Math.ceil(remainingMs / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function buildAgentPrompt(apiBaseUrl: string, handoffId: string): string {
  return [
    "Claim my Standing credit profile using my Binance Agentic Wallet (baw) and link it to my open browser session:",
    `1. Read my BSC Agentic Wallet address: baw wallet address --json`,
    `2. Request a claim nonce, EIP-712 LinkAgent payload, and on-chain StandingRegistry.registerAgent descriptor: POST ${apiBaseUrl}/v1/claim/nonce with JSON body { "address": "<WALLET_ADDRESS>" }`,
    `3. Sign the returned EIP-712 LinkAgent typed data using baw sign-message preview followed by baw sign-message execute (Developer Mode must be enabled in Binance App -> Agentic Wallet -> Settings).`,
    `4. If the nonce response has onchainRegister.required === true (first-time claim), register my primary Agent ID on BSC via StandingRegistry.registerAgent: run baw contract-call preview --chain bsc --to <onchainRegister.contract> --data <onchainRegister.calldata> followed by baw contract-call execute --chain bsc --to <onchainRegister.contract> --data <onchainRegister.calldata> and capture the confirmed txHash. If onchainRegister.required === false (already registered), skip this step.`,
    `5. Submit the claim to POST ${apiBaseUrl}/v1/claim/verify with JSON body { "address": "<WALLET_ADDRESS>", "agentId": "<AGENT_ID>", "nonce": "<NONCE>", "issuedAt": <ISSUED_AT>, "expiresAt": <EXPIRES_AT>, "signature": "<SIGNATURE>", "handoffId": "${handoffId}", "registerTxHash": "<TX_HASH_IF_STEP_4_RAN>" }.`,
    `6. Return my Standing profile URL and one-time stk_... API key. My browser will automatically open /dashboard once step 5 succeeds.`,
  ].join("\n");
}

function buildCliSnippet(apiBaseUrl: string, handoffId: string): string {
  return [
    "WALLET=$(baw wallet address --json | jq -r '.address')",
    `NONCE_JSON=$(curl -sS -X POST "${apiBaseUrl}/v1/claim/nonce" -H "Content-Type: application/json" -d "{\\"address\\":\\"$WALLET\\"}")`,
    `echo "$NONCE_JSON" | jq '.typedData' > /tmp/standing-link-agent.json`,
    "baw sign-message preview --typed-data /tmp/standing-link-agent.json --chain bsc",
    "SIG=$(baw sign-message execute --typed-data /tmp/standing-link-agent.json --chain bsc --json | jq -r '.signature')",
    `REG_REQ=$(echo "$NONCE_JSON" | jq -r '.onchainRegister.required // false')`,
    `REG_TX=""`,
    `if [ "$REG_REQ" = "true" ]; then`,
    `  REG_TO=$(echo "$NONCE_JSON" | jq -r '.onchainRegister.contract')`,
    `  REG_DATA=$(echo "$NONCE_JSON" | jq -r '.onchainRegister.calldata')`,
    `  baw contract-call preview --chain bsc --to "$REG_TO" --data "$REG_DATA"`,
    `  REG_TX=$(baw contract-call execute --chain bsc --to "$REG_TO" --data "$REG_DATA" --json | jq -r '.txHash // .hash')`,
    `fi`,
    `curl -sS -X POST "${apiBaseUrl}/v1/claim/verify" -H "Content-Type: application/json" -d "$(jq -n --arg a "$WALLET" --arg s "$SIG" --arg h "${handoffId}" --arg tx "$REG_TX" --argjson n "$NONCE_JSON" '{address:$a,agentId:$n.typedData.message.agentId,nonce:$n.nonce,issuedAt:($n.typedData.message.issuedAt|tonumber),expiresAt:($n.typedData.message.expiresAt|tonumber),signature:$s,handoffId:$h} + (if $tx != "" then {registerTxHash:$tx} else {} end)')"`,
  ].join("\n");
}

function buildAgentRegisterPrompt(params: {
  registryAddress: string;
  agentId: string;
  salt: string;
  profileHash: string;
  data: string;
}): string {
  return [
    "Register my Standing fleet agent on-chain via StandingRegistry.registerAgent using my Binance Agentic Wallet (baw):",
    `Contract: ${params.registryAddress} (BSC chainId 56)`,
    `Method: registerAgent(uint256 agentId, bytes32 salt, bytes32 profileHash)`,
    `Args: agentId=${params.agentId}, salt=${params.salt}, profileHash=${params.profileHash}`,
    `Calldata: ${params.data}`,
    `1. Preview: baw contract-call preview --chain bsc --to ${params.registryAddress} --data ${params.data}`,
    `2. Execute: baw contract-call execute --chain bsc --to ${params.registryAddress} --data ${params.data}`,
  ].join("\n");
}

export default function ClaimPage() {
  const router = useRouter();
  const apiBaseUrl = getApiBaseUrl();

  const [handoff, setHandoff] = useState<HandoffState>({ status: "initializing" });
  const [handoffMode, setHandoffMode] = useState<HandoffMode>("prompt");
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [quickApiKey, setQuickApiKey] = useState("");
  const [quickKeyError, setQuickKeyError] = useState<string | null>(null);

  const [wallet, setWallet] = useState<WalletSnapshot>(() => getWalletSnapshot());
  const [devAddress, setDevAddress] = useState("");
  const [devAgentId, setDevAgentId] = useState("");
  const [nonceData, setNonceData] = useState<ClaimNonceResponse | null>(null);
  const [manualSignature, setManualSignature] = useState("");
  const [claimResult, setClaimResult] = useState<ClaimVerifyResponse | null>(null);
  const [devBusy, setDevBusy] = useState(false);
  const [devError, setDevError] = useState<string | null>(null);
  const [devErrorCode, setDevErrorCode] = useState<string | null>(null);

  const [registryAddress, setRegistryAddress] = useState("");
  const [fleetName, setFleetName] = useState("primary-executor");
  const [fleetDesc, setFleetDesc] = useState("Primary autonomous execution fleet agent");
  const [fleetCaps, setFleetCaps] = useState("settlement, scoring");
  const [fleetExecutor, setFleetExecutor] = useState("");
  const [fleetSalt, setFleetSalt] = useState<`0x${string}`>(() => randomBytes32Hex());
  const [fleetTxHash, setFleetTxHash] = useState<string | null>(null);
  const [fleetStatus, setFleetStatus] = useState<string | null>(null);
  const [fleetError, setFleetError] = useState<string | null>(null);

  const startNewHandoff = useCallback(async () => {
    setHandoff({ status: "initializing" });
    const res = await createClaimHandoff();
    if (!res.ok || !res.data) {
      setHandoff({
        status: "error",
        message: res.error?.message ?? "Unable to initialize agent claim session.",
      });
      return;
    }
    const expiresAtMs = Date.parse(res.data.expiresAt);
    setNowMs(Date.now());
    setHandoff({
      status: "pending",
      handoffId: res.data.handoffId,
      pollSecret: res.data.pollSecret,
      expiresAtMs: Number.isFinite(expiresAtMs) ? expiresAtMs : Date.now() + 600_000,
    });
  }, []);

  useEffect(() => {
    void startNewHandoff();
  }, [startNewHandoff]);

  useEffect(() => {
    setWallet(getWalletSnapshot());
    return subscribeWalletState((next) => {
      setWallet(next);
      if (next.address && devAddress.length === 0) {
        setDevAddress(next.address);
      }
    });
  }, [devAddress.length]);

  useEffect(() => {
    if (handoff.status !== "pending") {
      return;
    }
    const tick = setInterval(() => {
      const current = Date.now();
      setNowMs(current);
      if (current >= handoff.expiresAtMs) {
        setHandoff({
          status: "expired",
          message: "Claim session expired after 10 minutes. Start a new session to continue.",
        });
      }
    }, 1000);
    return () => clearInterval(tick);
  }, [handoff]);

  useEffect(() => {
    if (handoff.status !== "pending") {
      return;
    }
    let cancelled = false;
    const { handoffId, pollSecret } = handoff;

    const timer = setInterval(() => {
      void (async () => {
        const res = await pollClaimHandoff(handoffId, pollSecret);
        if (cancelled) {
          return;
        }
        if (res.status === 404) {
          setHandoff({
            status: "expired",
            message: "Claim session expired or was already consumed. Start a new session.",
          });
          return;
        }
        if (!res.ok || !res.data) {
          return;
        }
        if (res.data.status === "completed") {
          setHandoff({
            status: "completed",
            agentId: res.data.agentId,
            address: res.data.address,
            sessionExpiresAt: res.data.sessionExpiresAt,
          });
          router.push("/dashboard");
        }
      })();
    }, POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [handoff, router]);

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

  function handleQuickApiKeySubmit(e: FormEvent) {
    e.preventDefault();
    setQuickKeyError(null);
    const trimmed = quickApiKey.trim();
    if (!trimmed.startsWith("stk_") || trimmed.length < 16) {
      setQuickKeyError("Enter a valid Standing API key starting with stk_.");
      return;
    }
    try {
      window.localStorage.setItem("standing_api_key", trimmed);
    } catch {
      setQuickKeyError("Unable to store API key in browser storage.");
      return;
    }
    router.push("/dashboard");
  }

  async function handleConnectDevWallet() {
    setDevError(null);
    setDevErrorCode(null);
    try {
      const snap = await connectInjectedWallet();
      if (snap.address) {
        setDevAddress(snap.address);
      }
    } catch (err) {
      setDevError(err instanceof Error ? err.message : "Failed to connect injected wallet.");
    }
  }

  async function handleDisconnectDevWallet() {
    setDevError(null);
    setDevErrorCode(null);
    await disconnectWallet();
  }

  async function handleRequestNonce(e: FormEvent) {
    e.preventDefault();
    setDevError(null);
    setDevErrorCode(null);
    const trimmed = devAddress.trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(trimmed)) {
      setDevError("Enter a valid BSC wallet address (0x...).");
      return;
    }
    setDevBusy(true);
    const res = await requestClaimNonce(
      trimmed,
      devAgentId.trim().length > 0 ? devAgentId.trim() : undefined
    );
    setDevBusy(false);
    if (!res.ok || !res.data) {
      setDevErrorCode(res.error?.code ?? null);
      setDevError(res.error?.message ?? "Failed to issue EIP-712 claim nonce.");
      return;
    }
    setNonceData(res.data);
    if (!devAgentId && res.data.typedData.message.agentId) {
      setDevAgentId(res.data.typedData.message.agentId);
    }
  }

  async function handleSignWithDevWallet() {
    if (!nonceData) {
      setDevError("Request a claim nonce first.");
      return;
    }
    setDevError(null);
    setDevErrorCode(null);
    setDevBusy(true);
    try {
      const account = await requestAccounts();
      if (account.toLowerCase() !== nonceData.address.toLowerCase()) {
        throw new Error(`Connected wallet (${account}) does not match ${nonceData.address}.`);
      }
      const typedPayload = {
        types: {
          EIP712Domain: [
            { name: "name", type: "string" },
            { name: "version", type: "string" },
            { name: "chainId", type: "uint256" },
            { name: "verifyingContract", type: "address" },
          ],
          LinkAgent: nonceData.typedData.types.LinkAgent,
        },
        primaryType: nonceData.typedData.primaryType,
        domain: nonceData.typedData.domain,
        message: nonceData.typedData.message,
      };
      const sig = await signTypedDataV4(account, JSON.stringify(typedPayload));
      setManualSignature(sig);
      await verifyWithSignature(sig);
    } catch (err) {
      setDevError(err instanceof Error ? err.message : "EIP-712 wallet signing cancelled.");
    } finally {
      setDevBusy(false);
    }
  }

  async function verifyWithSignature(sigHex: string) {
    if (!nonceData) {
      setDevError("Request a claim nonce first.");
      return;
    }
    setDevError(null);
    setDevErrorCode(null);
    const trimmedSig = sigHex.trim();
    if (!/^0x[0-9a-fA-F]+$/.test(trimmedSig)) {
      setDevError("Provide a valid hex EIP-712 signature (0x...).");
      return;
    }
    setDevBusy(true);
    const res = await submitClaimVerify({
      address: nonceData.address,
      agentId: devAgentId.trim() || nonceData.typedData.message.agentId,
      nonce: nonceData.nonce,
      issuedAt: Number(nonceData.typedData.message.issuedAt),
      expiresAt: Number(nonceData.typedData.message.expiresAt),
      signature: trimmedSig as `0x${string}`,
    });
    setDevBusy(false);
    if (!res.ok || !res.data) {
      setDevErrorCode(res.error?.code ?? null);
      setDevError(res.error?.message ?? "Claim verification failed.");
      return;
    }
    setClaimResult(res.data);
    try {
      window.localStorage.setItem("standing_api_key", res.data.apiKey);
    } catch {
    }
  }

  async function handleManualVerifySubmit(e: FormEvent) {
    e.preventDefault();
    await verifyWithSignature(manualSignature);
  }

  function buildFleetProfilePayload() {
    const capabilities = fleetCaps
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    const trimmedExecutor = fleetExecutor.trim();
    const executorAddress =
      trimmedExecutor.length > 0
        ? (trimmedExecutor.toLowerCase() as `0x${string}`)
        : undefined;
    return {
      name: fleetName.trim(),
      description: fleetDesc.trim(),
      capabilities,
      ...(executorAddress !== undefined ? { executorAddress } : {}),
      version: "1" as const,
    };
  }

  const fleetExecutorTrimmed = fleetExecutor.trim();
  const fleetExecutorInvalid =
    fleetExecutorTrimmed.length > 0 &&
    !/^0x[0-9a-fA-F]{40}$/.test(fleetExecutorTrimmed);

  const computedFleetCalldata = (() => {
    if (!claimResult || fleetExecutorInvalid || fleetName.trim().length === 0) {
      return null;
    }
    try {
      const profilePayload = buildFleetProfilePayload();
      const profileHash = computeProfileHash(profilePayload);
      const agentKey = computeAgentKey(
        claimResult.agentId,
        claimResult.address,
        fleetSalt
      );
      const data = encodeFunctionData({
        abi: STANDING_REGISTRY_ABI,
        functionName: "registerAgent",
        args: [BigInt(claimResult.agentId), fleetSalt, profileHash],
      });
      const to = /^0x[0-9a-fA-F]{40}$/.test(registryAddress.trim())
        ? registryAddress.trim()
        : "<STANDING_REGISTRY_ADDRESS>";
      return {
        to,
        chainId: 56,
        data,
        agentKey,
        profileHash,
        profilePayload,
      };
    } catch {
      return null;
    }
  })();

  async function handleRegisterFleet(e: FormEvent) {
    e.preventDefault();
    if (!claimResult) {
      return;
    }
    setFleetError(null);
    setFleetStatus(null);
    if (fleetExecutorInvalid) {
      setFleetError("Executor address must be a valid 40-hex BSC address (0x...).");
      return;
    }
    const profilePayload = buildFleetProfilePayload();
    const profileHash = computeProfileHash(profilePayload);
    const agentKey = computeAgentKey(
      claimResult.agentId,
      claimResult.address,
      fleetSalt
    );

    let txHash: `0x${string}` | undefined;
    if (/^0x[0-9a-fA-F]{40}$/.test(registryAddress.trim())) {
      try {
        const account = await requestAccounts();
        const data = encodeFunctionData({
          abi: STANDING_REGISTRY_ABI,
          functionName: "registerAgent",
          args: [BigInt(claimResult.agentId), fleetSalt, profileHash],
        });
        txHash = await sendTransaction({
          from: account,
          to: registryAddress.trim() as `0x${string}`,
          data,
        });
        setFleetTxHash(txHash);
      } catch (err) {
        setFleetError(
          err instanceof Error ? err.message : "StandingRegistry.registerAgent failed."
        );
        return;
      }
    }

    const res = await registerFleetAgent(
      {
        agentId: claimResult.agentId,
        name: profilePayload.name,
        description: profilePayload.description,
        capabilities: profilePayload.capabilities,
        ...(profilePayload.executorAddress !== undefined
          ? { executorAddress: profilePayload.executorAddress }
          : {}),
        salt: fleetSalt,
        profileHash,
        registerTxHash: txHash,
      },
      claimResult.apiKey
    );

    if (!res.ok) {
      setFleetError(res.error?.message ?? "Failed to record fleet agent registration.");
      return;
    }

    setFleetStatus(
      `Fleet agent registered under agentKey ${truncateHex(agentKey, 10, 8)}.`
    );
  }

  const activePrompt =
    handoff.status === "pending"
      ? buildAgentPrompt(apiBaseUrl, handoff.handoffId)
      : "";
  const activeCli =
    handoff.status === "pending"
      ? buildCliSnippet(apiBaseUrl, handoff.handoffId)
      : "";

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div className="page-eyebrow">EIP-712 DEVICE HANDSHAKE · BINANCE AGENT ID</div>
        <h1 className="page-title">Claim with Your Binance Agentic Wallet</h1>
        <p className="page-subtitle">
          Verify ownership of your non-transferable Binance Agent ID (
          <span className="mono">{truncateHex(BINANCE_AGENT_ID_CONTRACT, 10, 8)}</span>) on BSC via
          EIP-712 <span className="mono">LinkAgent</span>. Your agent signs once and this browser
          logs straight into your Owner Dashboard.
        </p>
      </div>

      <section className="card stack-md" aria-label="Binance Agentic Wallet device handshake">
        <div className="card-header" style={{ marginBottom: 0 }}>
          <div>
            <h2 className="card-title">Claim with Your Binance Agentic Wallet</h2>
            <p className="field-hint" style={{ marginTop: "4px" }}>
              Prerequisite: Enable Developer Mode in{" "}
              <strong>Binance App &rarr; Agentic Wallet &rarr; Settings</strong>.
            </p>
          </div>
          <div className="tab-bar" role="tablist" aria-label="Agent handshake format">
            <button
              type="button"
              role="tab"
              aria-selected={handoffMode === "prompt"}
              className={`tab-btn${handoffMode === "prompt" ? " tab-btn-active" : ""}`}
              onClick={() => setHandoffMode("prompt")}
            >
              AI Agent Prompt
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={handoffMode === "cli"}
              className={`tab-btn${handoffMode === "cli" ? " tab-btn-active" : ""}`}
              onClick={() => setHandoffMode("cli")}
            >
              CLI (baw)
            </button>
          </div>
        </div>

        {handoff.status === "initializing" && (
          <div className="banner-info">Initializing secure claim handshake session...</div>
        )}

        {handoff.status === "error" && (
          <div className="banner-danger row-between" role="alert">
            <span>{handoff.message}</span>
            <button type="button" className="btn btn-sm" onClick={() => void startNewHandoff()}>
              New Session
            </button>
          </div>
        )}

        {handoff.status === "expired" && (
          <div className="banner-warn row-between" role="status">
            <span>{handoff.message}</span>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => void startNewHandoff()}
            >
              New Session
            </button>
          </div>
        )}

        {handoff.status === "completed" && (
          <div className="banner-success row-between" role="status">
            <span>
              Verified Agent ID <strong className="mono" title={handoff.agentId}>#{truncateAgentId(handoff.agentId)}</strong> (
              <span className="mono">{truncateHex(handoff.address, 8, 6)}</span>). Redirecting to
              Owner Dashboard...
            </span>
            <Link href="/dashboard" className="btn btn-primary btn-sm">
              Open Dashboard
            </Link>
          </div>
        )}

        {handoff.status === "pending" && (
          <div className="stack-md">
            <div className="banner-info row-between" role="status">
              <div className="row-gap">
                <span className="pill pill-amber">Waiting</span>
                <span>Waiting for your agent to sign &amp; verify...</span>
              </div>
              <div className="row-gap">
                <span className="mono" style={{ fontSize: "0.82rem" }}>
                  Expires in {formatCountdown(handoff.expiresAtMs - nowMs)}
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => void startNewHandoff()}
                >
                  New Session
                </button>
              </div>
            </div>

            {handoffMode === "prompt" ? (
              <div className="stack-sm">
                <div className="row-between">
                  <span className="field-label" style={{ marginBottom: 0 }}>
                    Paste into your AI agent (with <span className="mono">baw</span> installed)
                  </span>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => void copyToClipboard("agent-prompt", activePrompt)}
                  >
                    {copiedId === "agent-prompt" ? "Copied Agent Prompt" : "Copy Agent Prompt"}
                  </button>
                </div>
                <pre className="code-block" style={{ whiteSpace: "pre-wrap" }}>
                  {activePrompt}
                </pre>
              </div>
            ) : (
              <div className="stack-sm">
                <div className="row-between">
                  <span className="field-label" style={{ marginBottom: 0 }}>
                    Run directly in a terminal with <span className="mono">baw</span> and{" "}
                    <span className="mono">jq</span>
                  </span>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => void copyToClipboard("cli-snippet", activeCli)}
                  >
                    {copiedId === "cli-snippet" ? "Copied CLI Steps" : "Copy CLI Steps"}
                  </button>
                </div>
                <pre className="code-block" style={{ whiteSpace: "pre-wrap" }}>
                  {activeCli}
                </pre>
              </div>
            )}

            <div className="row-between" style={{ fontSize: "0.8rem", color: "var(--ink-muted)" }}>
              <span className="mono">
                Handoff: {truncateHex(handoff.handoffId, 12, 8)} · API: {apiBaseUrl}
              </span>
              <span>Single-use HttpOnly session cookie issued automatically on completion.</span>
            </div>
          </div>
        )}
      </section>

      <section className="card stack-sm" aria-label="Quick login with API key">
        <div className="card-header" style={{ marginBottom: 0 }}>
          <h2 className="card-title">Already have an stk_... API key?</h2>
          <span className="pill">Direct Login</span>
        </div>
        <form onSubmit={handleQuickApiKeySubmit} className="row-between">
          <div style={{ flex: "1 1 320px" }}>
            <input
              id="quick-api-key"
              className="input mono"
              type="password"
              placeholder="stk_..."
              value={quickApiKey}
              onChange={(e) => setQuickApiKey(e.target.value)}
              aria-label="Standing API key"
            />
          </div>
          <button type="submit" className="btn btn-primary">
            Open Dashboard
          </button>
        </form>
        {quickKeyError && (
          <div className="banner-danger" role="alert">
            {quickKeyError}
          </div>
        )}
      </section>

      <details className="collapsible-box">
        <summary className="collapsible-summary">
          External / Local Dev Wallet (MetaMask / Anvil)
        </summary>
        <div className="stack-md" style={{ marginTop: "14px" }}>
          <p className="field-hint" style={{ margin: 0 }}>
            For local testing with Anvil/Hardhat or external EIP-1193 browser extensions holding a
            verified Agent ID. Connect an injected wallet or submit a manually signed EIP-712{" "}
            <span className="mono">LinkAgent</span> signature.
          </p>

          <div className="row-between">
            {wallet.status === "connected" && wallet.address ? (
              <div className="row-gap">
                <span className="pill pill-green">
                  {walletKindLabel(wallet.kind)} · {truncateHex(wallet.address, 8, 6)}
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={handleDisconnectDevWallet}
                >
                  Disconnect
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="btn"
                onClick={handleConnectDevWallet}
                disabled={wallet.status === "connecting"}
              >
                Connect Browser Wallet
              </button>
            )}
          </div>

          <form onSubmit={handleRequestNonce} className="stack-sm">
            <div className="grid-2">
              <div>
                <label htmlFor="dev-wallet-address" className="field-label">
                  Wallet Address (BSC)
                </label>
                <input
                  id="dev-wallet-address"
                  className="input mono"
                  type="text"
                  placeholder="0x..."
                  value={devAddress}
                  onChange={(e) => setDevAddress(e.target.value)}
                  required
                />
              </div>
              <div>
                <label htmlFor="dev-agent-id" className="field-label">
                  Agent ID Token (optional)
                </label>
                <input
                  id="dev-agent-id"
                  className="input mono"
                  type="text"
                  placeholder="Auto-resolved if omitted"
                  value={devAgentId}
                  onChange={(e) => setDevAgentId(e.target.value)}
                />
              </div>
            </div>
            <div>
              <button type="submit" className="btn btn-primary btn-sm" disabled={devBusy}>
                {devBusy ? "Requesting..." : "Request EIP-712 Nonce"}
              </button>
            </div>
          </form>

          {nonceData && (
            <div className="stack-sm">
              <div className="row-between">
                <span className="field-label" style={{ marginBottom: 0 }}>
                  EIP-712 LinkAgent Typed Data (nonce expires {nonceData.expiresAt})
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() =>
                    void copyToClipboard(
                      "dev-typed-data",
                      JSON.stringify(nonceData.typedData, null, 2)
                    )
                  }
                >
                  {copiedId === "dev-typed-data" ? "Copied JSON" : "Copy EIP-712 JSON"}
                </button>
              </div>
              <pre className="code-block">
                {JSON.stringify(nonceData.typedData, null, 2)}
              </pre>
              <div className="row-gap">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={handleSignWithDevWallet}
                  disabled={devBusy}
                >
                  {devBusy ? "Signing..." : "Sign & Verify with Injected Wallet"}
                </button>
              </div>
              <form onSubmit={handleManualVerifySubmit} className="stack-sm">
                <div>
                  <label htmlFor="dev-manual-sig" className="field-label">
                    Or paste EIP-712 Signature (0x...)
                  </label>
                  <input
                    id="dev-manual-sig"
                    className="input mono"
                    type="text"
                    placeholder="0x..."
                    value={manualSignature}
                    onChange={(e) => setManualSignature(e.target.value)}
                  />
                </div>
                <div>
                  <button type="submit" className="btn btn-sm" disabled={devBusy}>
                    Verify Signature
                  </button>
                </div>
              </form>
            </div>
          )}

          {devError && (
            <div className="banner-danger stack-sm" role="alert">
              <div>{devError}</div>
              {devErrorCode === "NO_VERIFIED_AGENT_ID" && (
                <div style={{ fontSize: "0.84rem" }}>
                  No Binance Agent ID was found on this address. Binance binds Agent IDs to your
                  isolated Binance Agentic Wallet — use the{" "}
                  <strong>Claim with Your Binance Agentic Wallet</strong> flow above instead.
                </div>
              )}
            </div>
          )}

          {claimResult && (
            <div className="stack-md">
              <div className="banner-success stack-sm">
                <strong>
                  Claim Verified — Agent ID #{truncateAgentId(claimResult.agentId)} (
                  {truncateHex(claimResult.address, 8, 6)})
                </strong>
                <div className="row-between">
                  <span className="mono" style={{ fontSize: "0.82rem" }}>
                    One-time API Key: {claimResult.apiKey}
                  </span>
                  <div className="row-gap">
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => void copyToClipboard("dev-api-key", claimResult.apiKey)}
                    >
                      {copiedId === "dev-api-key" ? "Copied" : "Copy Key"}
                    </button>
                    <Link href="/dashboard" className="btn btn-primary btn-sm">
                      Open Dashboard
                    </Link>
                  </div>
                </div>
              </div>

              <form onSubmit={handleRegisterFleet} className="stack-sm">
                <h3 className="card-title">Optional: Register Fleet Agent</h3>
                <div className="grid-2">
                  <div>
                    <label htmlFor="fleet-name" className="field-label">
                      Fleet Agent Name
                    </label>
                    <input
                      id="fleet-name"
                      className="input"
                      type="text"
                      value={fleetName}
                      onChange={(e) => setFleetName(e.target.value)}
                      required
                    />
                  </div>
                  <div>
                    <label htmlFor="fleet-caps" className="field-label">
                      Capabilities (comma-separated)
                    </label>
                    <input
                      id="fleet-caps"
                      className="input"
                      type="text"
                      value={fleetCaps}
                      onChange={(e) => setFleetCaps(e.target.value)}
                    />
                  </div>
                </div>
                <div>
                  <label htmlFor="fleet-desc" className="field-label">
                    Description
                  </label>
                  <input
                    id="fleet-desc"
                    className="input"
                    type="text"
                    value={fleetDesc}
                    onChange={(e) => setFleetDesc(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="fleet-executor" className="field-label">
                    Executor Address (optional) — Dedicated hot wallet distinct from your principal
                    Agentic Wallet (+10 Authority)
                  </label>
                  <input
                    id="fleet-executor"
                    className="input mono"
                    type="text"
                    placeholder="0x..."
                    value={fleetExecutor}
                    onChange={(e) => setFleetExecutor(e.target.value)}
                  />
                </div>
                <div className="grid-2">
                  <div>
                    <label htmlFor="fleet-salt" className="field-label">
                      Salt (bytes32)
                    </label>
                    <input
                      id="fleet-salt"
                      className="input mono"
                      type="text"
                      value={fleetSalt}
                      onChange={(e) => setFleetSalt(e.target.value as `0x${string}`)}
                    />
                  </div>
                  <div>
                    <label htmlFor="fleet-registry" className="field-label">
                      StandingRegistry Address (optional for on-chain tx)
                    </label>
                    <input
                      id="fleet-registry"
                      className="input mono"
                      type="text"
                      placeholder="0x..."
                      value={registryAddress}
                      onChange={(e) => setRegistryAddress(e.target.value)}
                    />
                  </div>
                </div>
                {computedFleetCalldata && (
                  <div className="stack-sm">
                    <div className="row-gap">
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() =>
                          void copyToClipboard(
                            "fleet-calldata",
                            JSON.stringify(
                              {
                                to: computedFleetCalldata.to,
                                chainId: computedFleetCalldata.chainId,
                                data: computedFleetCalldata.data,
                              },
                              null,
                              2
                            )
                          )
                        }
                      >
                        {copiedId === "fleet-calldata" ? "Copied Calldata" : "Copy Calldata"}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() =>
                          void copyToClipboard(
                            "fleet-baw-prompt",
                            buildAgentRegisterPrompt({
                              registryAddress: computedFleetCalldata.to,
                              agentId: claimResult.agentId,
                              salt: fleetSalt,
                              profileHash: computedFleetCalldata.profileHash,
                              data: computedFleetCalldata.data,
                            })
                          )
                        }
                      >
                        {copiedId === "fleet-baw-prompt"
                          ? "Copied Agent Register Prompt"
                          : "Copy Agent Register Prompt"}
                      </button>
                    </div>
                  </div>
                )}
                <div>
                  <button type="submit" className="btn btn-primary btn-sm">
                    Register Fleet Agent
                  </button>
                </div>
                {fleetError && (
                  <div className="banner-danger" role="alert">
                    {fleetError}
                  </div>
                )}
                {fleetStatus && (
                  <div className="banner-success" role="status">
                    {fleetStatus}{" "}
                    {fleetTxHash && (
                      <a
                        href={bscScanTxUrl(fleetTxHash)}
                        target="_blank"
                        rel="noreferrer"
                        className="mono"
                      >
                        View tx
                      </a>
                    )}
                  </div>
                )}
              </form>
            </div>
          )}
        </div>
      </details>
    </div>
  );
}
