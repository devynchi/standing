"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { encodeFunctionData } from "viem";
import {
  BINANCE_AGENT_ID_CONTRACT,
  BSC_CHAIN_ID,
  STANDING_REGISTRY_ABI,
  computeAgentKey,
  computeProfileHash,
  type ClaimNonceResponse,
  type ClaimVerifyResponse,
} from "@standing/core/browser";
import {
  registerFleetAgent,
  requestClaimNonce,
  submitClaimVerify,
} from "@/lib/api";
import { bscScanAddressUrl, formatUtcTimestamp } from "@/lib/format";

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
  } else {
    for (let i = 0; i < 32; i += 1) {
      bytes[i] = (i * 37 + 11) & 0xff;
    }
  }
  let hex = "0x";
  for (let i = 0; i < bytes.length; i += 1) {
    hex += (bytes[i] ?? 0).toString(16).padStart(2, "0");
  }
  return hex as `0x${string}`;
}

export default function ClaimPage() {
  const [address, setAddress] = useState("");
  const [agentIdInput, setAgentIdInput] = useState("");
  const [nonceData, setNonceData] = useState<ClaimNonceResponse | null>(null);
  const [manualSignature, setManualSignature] = useState("");
  const [claimResult, setClaimResult] = useState<ClaimVerifyResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);

  const [fleetName, setFleetName] = useState("");
  const [fleetDesc, setFleetDesc] = useState("");
  const [fleetCaps, setFleetCaps] = useState("trading, settlement");
  const [fleetSalt, setFleetSalt] = useState<string>(() => randomBytes32Hex());
  const [registryAddress, setRegistryAddress] = useState(
    process.env.NEXT_PUBLIC_STANDING_REGISTRY_ADDRESS ?? ""
  );
  const [fleetTxHash, setFleetTxHash] = useState("");
  const [fleetBusy, setFleetBusy] = useState(false);
  const [fleetStatus, setFleetStatus] = useState<string | null>(null);
  const [fleetError, setFleetError] = useState<string | null>(null);

  async function handleConnectWallet() {
    setError(null);
    const provider = getInjectedProvider();
    if (!provider) {
      setError("No injected EIP-1193 wallet detected. Paste your BSC Agent ID wallet address below.");
      return;
    }
    try {
      const accounts = (await provider.request({
        method: "eth_requestAccounts",
      })) as string[];
      if (accounts[0]) {
        setAddress(accounts[0]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Wallet connection failed.");
    }
  }

  async function handleFetchNonce(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNonceData(null);
    const trimmed = address.trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(trimmed)) {
      setError("Enter a valid 42-character BSC wallet address (0x...).");
      return;
    }
    setBusy(true);
    const res = await requestClaimNonce(trimmed, agentIdInput.trim() || undefined);
    setBusy(false);
    if (!res.ok || !res.data) {
      setError(res.error?.message ?? "Failed to issue claim nonce.");
      return;
    }
    setNonceData(res.data);
  }

  async function handleSignWithWallet() {
    if (!nonceData) return;
    setError(null);
    const provider = getInjectedProvider();
    if (!provider) {
      setError("No injected wallet detected. Sign the EIP-712 payload externally and paste the signature.");
      return;
    }
    setBusy(true);
    try {
      const accounts = (await provider.request({
        method: "eth_requestAccounts",
      })) as string[];
      const signer = accounts[0];
      if (!signer || signer.toLowerCase() !== nonceData.address.toLowerCase()) {
        throw new Error(
          `Connected wallet (${signer ?? "none"}) does not match claim address ${nonceData.address}.`
        );
      }

      const chainIdHex = (await provider.request({ method: "eth_chainId" })) as string;
      if (parseInt(chainIdHex, 16) !== BSC_CHAIN_ID) {
        try {
          await provider.request({
            method: "wallet_switchEthereumChain",
            params: [{ chainId: "0x38" }],
          });
        } catch {
          throw new Error("Switch your wallet to BNB Smart Chain (Chain ID 56) for EIP-712 signing.");
        }
      }

      const typedDataWithDomainType = {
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

      const sig = (await provider.request({
        method: "eth_signTypedData_v4",
        params: [signer, JSON.stringify(typedDataWithDomainType)],
      })) as string;

      setManualSignature(sig);
      await verifyClaimSignature(sig);
    } catch (err) {
      setError(err instanceof Error ? err.message : "EIP-712 signature rejected.");
    } finally {
      setBusy(false);
    }
  }

  async function verifyClaimSignature(signatureHex: string) {
    if (!nonceData) return;
    setError(null);
    if (!/^0x[0-9a-fA-F]+$/.test(signatureHex.trim())) {
      setError("Enter a valid hex EIP-712 signature (0x...).");
      return;
    }
    setBusy(true);
    const res = await submitClaimVerify({
      address: nonceData.address,
      agentId: nonceData.agentId,
      nonce: nonceData.nonce,
      issuedAt: nonceData.issuedAt,
      expiresAt: nonceData.expiresAt,
      signature: signatureHex.trim() as `0x${string}`,
    });
    setBusy(false);

    if (!res.ok || !res.data) {
      setError(res.error?.message ?? "Claim verification failed.");
      return;
    }

    setClaimResult(res.data);
    try {
      window.localStorage.setItem("standing_api_key", res.data.apiKey);
    } catch {
    }
  }

  async function handleCopyApiKey() {
    if (!claimResult) return;
    try {
      await navigator.clipboard.writeText(claimResult.apiKey);
      setCopiedKey(true);
      setTimeout(() => setCopiedKey(false), 2000);
    } catch {
      setCopiedKey(false);
    }
  }

  async function handleFleetRegister(e: FormEvent) {
    e.preventDefault();
    if (!claimResult) return;
    setFleetError(null);
    setFleetStatus(null);

    const cleanName = fleetName.trim();
    if (!cleanName) {
      setFleetError("Fleet agent name is required.");
      return;
    }
    const cleanSalt = fleetSalt.trim() as `0x${string}`;
    if (!/^0x[0-9a-fA-F]{64}$/.test(cleanSalt)) {
      setFleetError("Salt must be a non-zero 32-byte hex value (0x...).");
      return;
    }

    const capabilities = fleetCaps
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    const profilePayload = {
      name: cleanName,
      description: fleetDesc.trim(),
      capabilities,
      version: "1",
    };

    const profileHash = computeProfileHash(profilePayload);
    const agentKey = computeAgentKey(claimResult.agentId, claimResult.address, cleanSalt);
    let txHashToRecord = fleetTxHash.trim();

    setFleetBusy(true);
    try {
      if (!txHashToRecord && /^0x[0-9a-fA-F]{40}$/.test(registryAddress.trim())) {
        const provider = getInjectedProvider();
        if (provider) {
          const accounts = (await provider.request({
            method: "eth_requestAccounts",
          })) as string[];
          const from = accounts[0];
          if (from) {
            const data = encodeFunctionData({
              abi: STANDING_REGISTRY_ABI,
              functionName: "registerAgent",
              args: [BigInt(claimResult.agentId), cleanSalt, profileHash],
            });
            const sentHash = (await provider.request({
              method: "eth_sendTransaction",
              params: [{ from, to: registryAddress.trim(), data }],
            })) as string;
            if (typeof sentHash === "string" && /^0x[0-9a-fA-F]{64}$/.test(sentHash)) {
              txHashToRecord = sentHash;
              setFleetTxHash(sentHash);
            }
          }
        }
      }

      const apiRes = await registerFleetAgent(
        {
          agentId: claimResult.agentId,
          name: cleanName,
          description: fleetDesc.trim(),
          capabilities,
          salt: cleanSalt,
          profileHash,
          registerTxHash: /^0x[0-9a-fA-F]{64}$/.test(txHashToRecord)
            ? (txHashToRecord as `0x${string}`)
            : undefined,
        },
        claimResult.apiKey
      );

      if (!apiRes.ok) {
        setFleetError(apiRes.error?.message ?? "Fleet registration API call failed.");
      } else {
        setFleetStatus(`Fleet agent registered. Deterministic agentKey: ${agentKey}`);
      }
    } catch (err) {
      setFleetError(err instanceof Error ? err.message : "Fleet registration failed.");
    } finally {
      setFleetBusy(false);
    }
  }

  return (
    <div className="stack-lg">
      <div className="page-header">
        <div className="page-eyebrow">EIP-712 CLAIM · BINANCE AGENT ID VERIFICATION</div>
        <h1 className="page-title">Claim Your Agent Credit Profile</h1>
        <p className="page-subtitle">
          Prove ownership of your non-transferable Binance Agent ID on BSC using EIP-712{" "}
          <code className="mono">LinkAgent</code> typed data. Standing never accepts{" "}
          <code className="mono">personal_sign</code> and never takes custody of funds.
        </p>
      </div>

      <div className="grid-2">
        <section className="card stack-md" aria-label="Step 1: Connect wallet and request nonce">
          <div className="card-header" style={{ marginBottom: 0 }}>
            <h2 className="card-title">Step 1 · Identify Agent ID Holder</h2>
            <button type="button" className="btn btn-sm" onClick={handleConnectWallet}>
              Connect Wallet
            </button>
          </div>

          <form onSubmit={handleFetchNonce} className="stack-sm">
            <div>
              <label htmlFor="claim-address" className="field-label">
                BSC Principal Wallet Address
              </label>
              <input
                id="claim-address"
                className="input mono"
                type="text"
                placeholder="0x..."
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                required
              />
            </div>

            <div>
              <label htmlFor="claim-agent-id" className="field-label">
                Binance Agent ID Token (optional if auto-resolved)
              </label>
              <input
                id="claim-agent-id"
                className="input mono"
                type="text"
                placeholder="e.g. 101"
                value={agentIdInput}
                onChange={(e) => setAgentIdInput(e.target.value)}
              />
            </div>

            <div style={{ fontSize: "0.8rem", color: "var(--ink-muted)" }}>
              Verifying contract:{" "}
              <a
                href={bscScanAddressUrl(BINANCE_AGENT_ID_CONTRACT)}
                target="_blank"
                rel="noreferrer"
                className="mono"
              >
                {BINANCE_AGENT_ID_CONTRACT}
              </a>
            </div>

            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? "Requesting Nonce..." : "Fetch Nonce & EIP-712 Typed Data"}
            </button>
          </form>

          {error && (
            <div className="banner-danger" role="alert">
              {error}
            </div>
          )}
        </section>

        <section className="card stack-md" aria-label="Step 2: Sign EIP-712 LinkAgent payload">
          <div className="card-header" style={{ marginBottom: 0 }}>
            <h2 className="card-title">Step 2 · Sign EIP-712 LinkAgent</h2>
            <span className="pill">eth_signTypedData_v4</span>
          </div>

          {!nonceData ? (
            <p style={{ margin: 0, color: "var(--ink-muted)", fontSize: "0.88rem" }}>
              Request a single-use nonce in Step 1 to generate the canonical EIP-712{" "}
              <code className="mono">LinkAgent</code> payload (10-minute expiry).
            </p>
          ) : (
            <div className="stack-sm">
              <div className="kv-grid">
                <div className="kv-item">
                  <div className="kv-label">Resolved Agent ID</div>
                  <div className="kv-value">#{nonceData.agentId}</div>
                </div>
                <div className="kv-item">
                  <div className="kv-label">Single-Use Nonce</div>
                  <div className="kv-value">{nonceData.nonce}</div>
                </div>
              </div>

              <pre className="code-block">{JSON.stringify(nonceData.typedData, null, 2)}</pre>

              <button
                type="button"
                className="btn btn-primary"
                onClick={handleSignWithWallet}
                disabled={busy}
              >
                {busy ? "Awaiting Signature..." : "Sign with Wallet (eth_signTypedData_v4)"}
              </button>

              <div
                style={{
                  borderTop: "1px solid var(--border-hairline)",
                  paddingTop: "12px",
                }}
                className="stack-sm"
              >
                <label htmlFor="manual-eip712-sig" className="field-label">
                  Or submit externally signed EIP-712 signature
                </label>
                <input
                  id="manual-eip712-sig"
                  className="input mono"
                  type="text"
                  placeholder="0x..."
                  value={manualSignature}
                  onChange={(e) => setManualSignature(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => verifyClaimSignature(manualSignature)}
                  disabled={busy || !manualSignature.trim()}
                >
                  Submit Signature to /v1/claim/verify
                </button>
              </div>
            </div>
          )}
        </section>
      </div>

      {claimResult && (
        <section className="card-elevated stack-md" aria-label="Claim verified and API key">
          <div className="banner-success" role="status">
            <strong>Claim Verified:</strong> Agent ID #{claimResult.agentId} ({claimResult.address})
            is now authenticated. Session expires {formatUtcTimestamp(claimResult.sessionExpiresAt)}.
          </div>

          <div className="kv-item">
            <div className="row-between" style={{ marginBottom: "6px" }}>
              <span className="kv-label" style={{ margin: 0 }}>
                One-Time Standing API Key (shown once — stored locally for dashboard)
              </span>
              <button type="button" className="btn btn-sm" onClick={handleCopyApiKey}>
                {copiedKey ? "Copied" : "Copy API Key"}
              </button>
            </div>
            <div className="kv-value" style={{ fontSize: "0.95rem", color: "var(--grade-green-text)" }}>
              {claimResult.apiKey}
            </div>
          </div>

          <div className="row-gap">
            <Link href="/dashboard" className="btn btn-primary">
              Open Owner Dashboard →
            </Link>
            <Link href={`/agents/${encodeURIComponent(claimResult.agentId)}`} className="btn">
              View Public Credit Profile
            </Link>
          </div>
        </section>
      )}

      <section className="card stack-md" aria-label="Optional on-chain fleet registration">
        <div className="card-header" style={{ marginBottom: 0 }}>
          <div>
            <h2 className="card-title">Step 3 (Optional) · Register Fleet Agent on StandingRegistry</h2>
            <p style={{ margin: "4px 0 0", fontSize: "0.82rem", color: "var(--ink-secondary)" }}>
              Register one or more logical fleet agents under your Binance Agent ID via{" "}
              <code className="mono">registerAgent(agentId, salt, profileHash)</code>. Always send
              directly from the Agent ID holder wallet (no relayer).
            </p>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setFleetSalt(randomBytes32Hex())}
          >
            New Salt
          </button>
        </div>

        <form onSubmit={handleFleetRegister} className="stack-md">
          <div className="grid-2">
            <div>
              <label htmlFor="fleet-name" className="field-label">
                Fleet Agent Name
              </label>
              <input
                id="fleet-name"
                className="input"
                type="text"
                placeholder="e.g. atlas-settlement-1"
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
              placeholder="Autonomous BSC treasury & x402 settlement executor"
              value={fleetDesc}
              onChange={(e) => setFleetDesc(e.target.value)}
            />
          </div>

          <div className="grid-3">
            <div>
              <label htmlFor="fleet-salt" className="field-label">
                Salt (bytes32)
              </label>
              <input
                id="fleet-salt"
                className="input mono"
                type="text"
                value={fleetSalt}
                onChange={(e) => setFleetSalt(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="fleet-registry" className="field-label">
                StandingRegistry Address (optional for wallet tx)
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
            <div>
              <label htmlFor="fleet-tx" className="field-label">
                Existing Register Tx Hash (optional)
              </label>
              <input
                id="fleet-tx"
                className="input mono"
                type="text"
                placeholder="0x..."
                value={fleetTxHash}
                onChange={(e) => setFleetTxHash(e.target.value)}
              />
            </div>
          </div>

          {fleetError && (
            <div className="banner-danger" role="alert">
              {fleetError}
            </div>
          )}

          {fleetStatus && (
            <div className="banner-success" role="status">
              {fleetStatus}
            </div>
          )}

          <div>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={!claimResult || fleetBusy}
            >
              {fleetBusy
                ? "Registering Fleet Agent..."
                : claimResult
                  ? "Register Fleet Agent"
                  : "Complete Step 2 Claim First"}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
