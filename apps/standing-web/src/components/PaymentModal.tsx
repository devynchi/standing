"use client";

import { useEffect, useState, type FormEvent } from "react";
import { encodeFunctionData } from "viem";
import {
  BSC_CHAIN_ID,
  BSC_USDT_CONTRACT,
  REPORT_PRICE_USDT_UNITS,
  type PaymentProof,
  type X402Challenge,
} from "@standing/core/browser";
import { bscScanAddressUrl, formatUsdtUnits, truncateHex } from "@/lib/format";
import {
  connectInjectedWallet,
  connectWalletConnect,
  disconnectWallet,
  getWalletSnapshot,
  requestAccounts,
  sendTransaction,
  subscribeWalletState,
  walletKindLabel,
  type WalletSnapshot,
} from "@/lib/wallet";

const ERC20_TRANSFER_FN_ABI = [
  {
    type: "function",
    name: "transfer",
    stateMutability: "nonpayable",
    inputs: [
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
] as const;

interface PaymentModalProps {
  open: boolean;
  onClose: () => void;
  challenge: X402Challenge | null;
  resourceLabel: string;
  onSubmitProof: (proof: PaymentProof) => Promise<void>;
  submitting?: boolean;
  errorMessage?: string | null;
}

export function PaymentModal({
  open,
  onClose,
  challenge,
  resourceLabel,
  onSubmitProof,
  submitting = false,
  errorMessage = null,
}: PaymentModalProps) {
  const accept = challenge?.accepts[0];
  const payTo = accept?.payTo ?? "0x0000000000000000000000000000000000000000";
  const asset = accept?.asset ?? BSC_USDT_CONTRACT;
  const amountUnits = accept?.maxAmountRequired ?? REPORT_PRICE_USDT_UNITS;
  const timeoutSec = accept?.maxTimeoutSeconds ?? 300;

  const [wallet, setWallet] = useState<WalletSnapshot>(() => getWalletSnapshot());
  const [txHash, setTxHash] = useState("");
  const [payer, setPayer] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const [walletSending, setWalletSending] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  useEffect(() => {
    const initial = getWalletSnapshot();
    setWallet(initial);
    if (initial.address) {
      setPayer((prev) => (prev ? prev : initial.address ?? ""));
    }
    return subscribeWalletState((next) => {
      setWallet(next);
      if (next.status === "connected" && next.address) {
        setPayer(next.address);
      }
    });
  }, []);

  if (!open) return null;

  async function handleCopy(label: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(label);
      setTimeout(() => setCopiedField(null), 1800);
    } catch {
      setLocalError("Clipboard copy failed. Copy the address manually.");
    }
  }

  async function handleConnectInjected() {
    setLocalError(null);
    try {
      const snap = await connectInjectedWallet();
      if (snap.address) {
        setPayer(snap.address);
      }
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : "Wallet connection failed.");
    }
  }

  async function handleConnectWalletConnect() {
    setLocalError(null);
    try {
      const snap = await connectWalletConnect();
      if (snap.address) {
        setPayer(snap.address);
      }
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : "WalletConnect pairing failed.");
    }
  }

  async function handleDisconnectWallet() {
    setLocalError(null);
    await disconnectWallet();
  }

  async function handleSendWithWallet() {
    setLocalError(null);
    setWalletSending(true);
    try {
      const from = await requestAccounts();
      setPayer(from);

      const data = encodeFunctionData({
        abi: ERC20_TRANSFER_FN_ABI,
        functionName: "transfer",
        args: [payTo as `0x${string}`, BigInt(amountUnits)],
      });

      const sentHash = await sendTransaction({
        from,
        to: asset as `0x${string}`,
        data,
      });

      setTxHash(sentHash);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : "Wallet transaction cancelled.");
    } finally {
      setWalletSending(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setLocalError(null);
    const cleanTx = txHash.trim();
    const cleanPayer = payer.trim();
    if (!/^0x[0-9a-fA-F]{64}$/.test(cleanTx)) {
      setLocalError("Enter a valid 66-character BSC transaction hash (0x...).");
      return;
    }
    if (!/^0x[0-9a-fA-F]{40}$/.test(cleanPayer)) {
      setLocalError("Enter a valid 42-character payer wallet address (0x...).");
      return;
    }

    const proof: PaymentProof = {
      x402Version: 1,
      scheme: "exact",
      network: "bsc",
      txHash: cleanTx.toLowerCase() as `0x${string}`,
      payer: cleanPayer.toLowerCase() as `0x${string}`,
      asset: asset.toLowerCase() as `0x${string}`,
      amount: amountUnits,
      payTo: payTo.toLowerCase() as `0x${string}`,
      chainId: BSC_CHAIN_ID,
    };

    await onSubmitProof(proof);
  }

  return (
    <div
      className="modal-backdrop no-print"
      role="dialog"
      aria-modal="true"
      aria-labelledby="x402-modal-title"
    >
      <div className="modal-panel stack-md">
        <div className="row-between">
          <div>
            <div className="page-eyebrow">HTTP 402 · x402 ON-CHAIN SETTLEMENT</div>
            <h2
              id="x402-modal-title"
              className="editorial-heading"
              style={{ margin: 0, fontSize: "1.55rem" }}
            >
              Unlock Signed Credit Report
            </h2>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onClose}
            aria-label="Close payment modal"
          >
            Close
          </button>
        </div>

        <p style={{ margin: 0, fontSize: "0.86rem", color: "var(--ink-secondary)" }}>
          Standing verifies every payment directly on BNB Smart Chain (Chain ID 56, minimum 3
          confirmations, unique transaction hash). Request headers are never trusted without
          on-chain ERC-20 <code className="mono">Transfer</code> receipt verification.
        </p>

        <div className="kv-grid">
          <div className="kv-item">
            <div className="kv-label">Amount Required</div>
            <div className="kv-value">{formatUsdtUnits(amountUnits)}</div>
            <div style={{ fontSize: "0.72rem", color: "var(--ink-muted)" }}>
              {amountUnits} base units
            </div>
          </div>
          <div className="kv-item">
            <div className="kv-label">Network & Scheme</div>
            <div className="kv-value">BSC (56) · exact</div>
            <div style={{ fontSize: "0.72rem", color: "var(--ink-muted)" }}>
              Timeout {timeoutSec}s
            </div>
          </div>
          <div className="kv-item kv-span-full">
            <div className="kv-label">Resource</div>
            <div className="kv-value">{resourceLabel}</div>
          </div>
        </div>

        <div className="stack-sm">
          <div className="kv-item">
            <div className="row-between" style={{ marginBottom: "4px" }}>
              <span className="kv-label" style={{ margin: 0 }}>
                Treasury PayTo Address (BSC)
              </span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => handleCopy("payTo", payTo)}
              >
                {copiedField === "payTo" ? "Copied" : "Copy"}
              </button>
            </div>
            <div className="kv-value">
              <a href={bscScanAddressUrl(payTo)} target="_blank" rel="noreferrer">
                {payTo}
              </a>
            </div>
          </div>

          <div className="kv-item">
            <div className="row-between" style={{ marginBottom: "4px" }}>
              <span className="kv-label" style={{ margin: 0 }}>
                BSC USDT Asset Contract
              </span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => handleCopy("asset", asset)}
              >
                {copiedField === "asset" ? "Copied" : "Copy"}
              </button>
            </div>
            <div className="kv-value">
              <a href={bscScanAddressUrl(asset)} target="_blank" rel="noreferrer">
                {asset}
              </a>
            </div>
          </div>
        </div>

        <div className="stack-sm">
          <div className="row-between">
            <span style={{ fontSize: "0.82rem", color: "var(--ink-secondary)" }}>
              Step 1: Transfer {formatUsdtUnits(amountUnits)} on BSC to treasury
            </span>
            {wallet.status === "connected" && wallet.address && (
              <div className="row-gap" style={{ gap: "6px" }}>
                <span className="pill pill-green">
                  {walletKindLabel(wallet.kind)} · {truncateHex(wallet.address)}
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={handleDisconnectWallet}
                  disabled={walletSending || submitting}
                >
                  Disconnect
                </button>
              </div>
            )}
          </div>

          <div className="row-gap">
            {wallet.status !== "connected" && (
              <>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={handleConnectInjected}
                  disabled={wallet.status === "connecting" || walletSending || submitting}
                >
                  Connect Browser / Binance App Wallet
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={handleConnectWalletConnect}
                  disabled={wallet.status === "connecting" || walletSending || submitting}
                >
                  WalletConnect QR (Binance Mobile)
                </button>
              </>
            )}
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={handleSendWithWallet}
              disabled={walletSending || submitting}
            >
              {walletSending ? "Sending via Wallet..." : "Pay with Connected Wallet"}
            </button>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="stack-sm">
          <div>
            <label htmlFor="x402-payer-input" className="field-label">
              Payer Wallet Address (Agent ID holder)
            </label>
            <input
              id="x402-payer-input"
              className="input mono"
              type="text"
              placeholder="0x..."
              value={payer}
              onChange={(e) => setPayer(e.target.value)}
              required
            />
          </div>

          <div>
            <label htmlFor="x402-txhash-input" className="field-label">
              BSC Transfer Transaction Hash (submitted via X-PAYMENT header)
            </label>
            <input
              id="x402-txhash-input"
              className="input mono"
              type="text"
              placeholder="0x..."
              value={txHash}
              onChange={(e) => setTxHash(e.target.value)}
              required
            />
          </div>

          {(localError || errorMessage) && (
            <div className="banner-danger" role="alert">
              {localError ?? errorMessage}
            </div>
          )}

          <div className="row-between" style={{ marginTop: "6px" }}>
            <span style={{ fontSize: "0.76rem", color: "var(--ink-muted)" }}>
              Encoded as base64 JSON in <code className="mono">X-PAYMENT</code>
            </span>
            <button type="submit" className="btn btn-primary" disabled={submitting}>
              {submitting ? "Verifying On-Chain..." : "Verify & Unlock Report"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
