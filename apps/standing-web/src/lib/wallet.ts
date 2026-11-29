import { BSC_CHAIN_ID } from "@standing/core/browser";

export type WalletStatus = "disconnected" | "connecting" | "connected" | "error";

export type WalletKind = "binance_injected" | "injected" | "walletconnect" | null;

export interface WalletSnapshot {
  status: WalletStatus;
  kind: WalletKind;
  address: `0x${string}` | null;
  chainId: number | null;
  error: string | null;
}

export interface Eip1193Provider {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
  on?(event: string, listener: (...args: unknown[]) => void): void;
  removeListener?(event: string, listener: (...args: unknown[]) => void): void;
  disconnect?(): Promise<void>;
  enable?(): Promise<string[]>;
}

export interface WalletTxParams {
  from: `0x${string}`;
  to: `0x${string}`;
  data?: `0x${string}`;
  value?: `0x${string}`;
}

interface BinanceInjectedWindow {
  binancew3w?: {
    ethereum?: Eip1193Provider;
  };
  ethereum?: Eip1193Provider;
}

const BSC_CHAIN_HEX = "0x38";
const BSC_RPC_URL = "https://bsc-dataseed.binance.org";
const BSC_EXPLORER_URL = "https://bscscan.com";
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const HEX_SIG_RE = /^0x[0-9a-fA-F]+$/;
const TX_HASH_RE = /^0x[0-9a-fA-F]{64}$/;
const MAX_LISTENERS = 64;

const INITIAL_SNAPSHOT: WalletSnapshot = {
  status: "disconnected",
  kind: null,
  address: null,
  chainId: null,
  error: null,
};

let activeProvider: Eip1193Provider | null = null;
let currentSnapshot: WalletSnapshot = { ...INITIAL_SNAPSHOT };
const stateListeners = new Set<(snapshot: WalletSnapshot) => void>();
let boundDetach: (() => void) | null = null;

function emitSnapshot(next: WalletSnapshot): WalletSnapshot {
  currentSnapshot = next;
  let notified = 0;
  for (const listener of stateListeners) {
    if (notified >= MAX_LISTENERS) break;
    notified += 1;
    try {
      listener(currentSnapshot);
    } catch {
    }
  }
  return currentSnapshot;
}

function parseChainId(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isInteger(raw) && raw > 0) {
    return raw;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    const parsed = trimmed.startsWith("0x") || trimmed.startsWith("0X")
      ? Number.parseInt(trimmed, 16)
      : Number.parseInt(trimmed, 10);
    if (Number.isInteger(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return null;
}

function extractErrorCode(err: unknown): number | null {
  if (typeof err !== "object" || err === null) return null;
  const rec = err as Record<string, unknown>;
  if (typeof rec.code === "number") return rec.code;
  if (typeof rec.data === "object" && rec.data !== null) {
    const nested = (rec.data as Record<string, unknown>).originalError;
    if (typeof nested === "object" && nested !== null) {
      const code = (nested as Record<string, unknown>).code;
      if (typeof code === "number") return code;
    }
  }
  return null;
}

function extractErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message;
  }
  if (typeof err === "object" && err !== null && "message" in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === "string" && msg.trim().length > 0) {
      return msg;
    }
  }
  return fallback;
}

function detachProviderListeners(): void {
  if (boundDetach !== null) {
    try {
      boundDetach();
    } catch {
    }
    boundDetach = null;
  }
}

function attachProviderListeners(provider: Eip1193Provider): void {
  detachProviderListeners();
  if (typeof provider.on !== "function") return;

  const onAccountsChanged = (accountsRaw: unknown) => {
    const list = Array.isArray(accountsRaw) ? accountsRaw : [];
    const first = typeof list[0] === "string" ? list[0] : null;
    if (first && ADDRESS_RE.test(first)) {
      emitSnapshot({
        ...currentSnapshot,
        status: "connected",
        address: first as `0x${string}`,
        error: null,
      });
    } else {
      activeProvider = null;
      detachProviderListeners();
      emitSnapshot({ ...INITIAL_SNAPSHOT });
    }
  };

  const onChainChanged = (chainRaw: unknown) => {
    const chainId = parseChainId(chainRaw);
    emitSnapshot({
      ...currentSnapshot,
      chainId,
    });
  };

  const onDisconnect = () => {
    activeProvider = null;
    detachProviderListeners();
    emitSnapshot({ ...INITIAL_SNAPSHOT });
  };

  provider.on("accountsChanged", onAccountsChanged);
  provider.on("chainChanged", onChainChanged);
  provider.on("disconnect", onDisconnect);

  boundDetach = () => {
    if (typeof provider.removeListener === "function") {
      provider.removeListener("accountsChanged", onAccountsChanged);
      provider.removeListener("chainChanged", onChainChanged);
      provider.removeListener("disconnect", onDisconnect);
    }
  };
}

export function getWalletSnapshot(): WalletSnapshot {
  return currentSnapshot;
}

export function subscribeWalletState(
  listener: (snapshot: WalletSnapshot) => void
): () => void {
  if (stateListeners.size < MAX_LISTENERS) {
    stateListeners.add(listener);
  }
  return () => {
    stateListeners.delete(listener);
  };
}

export function walletKindLabel(kind: WalletKind): string {
  if (kind === "binance_injected") return "Binance Web3 Wallet";
  if (kind === "walletconnect") return "WalletConnect (Mobile)";
  if (kind === "injected") return "Browser Wallet";
  return "Disconnected";
}

export function detectInjectedProvider(): {
  provider: Eip1193Provider;
  kind: "binance_injected" | "injected";
} | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as BinanceInjectedWindow;
  const binanceProvider = win.binancew3w?.ethereum;
  if (binanceProvider && typeof binanceProvider.request === "function") {
    return { provider: binanceProvider, kind: "binance_injected" };
  }
  const injected = win.ethereum;
  if (injected && typeof injected.request === "function") {
    return { provider: injected, kind: "injected" };
  }
  return null;
}

export function getActiveProvider(): Eip1193Provider | null {
  if (activeProvider !== null) {
    return activeProvider;
  }
  return detectInjectedProvider()?.provider ?? null;
}

export async function ensureBscChain(provider: Eip1193Provider): Promise<void> {
  const chainRaw = await provider.request({ method: "eth_chainId" });
  const currentChainId = parseChainId(chainRaw);
  if (currentChainId === BSC_CHAIN_ID) {
    if (currentSnapshot.status === "connected" && currentSnapshot.chainId !== BSC_CHAIN_ID) {
      emitSnapshot({ ...currentSnapshot, chainId: BSC_CHAIN_ID });
    }
    return;
  }

  try {
    await provider.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: BSC_CHAIN_HEX }],
    });
  } catch (switchErr) {
    const code = extractErrorCode(switchErr);
    if (code === 4902) {
      try {
        await provider.request({
          method: "wallet_addEthereumChain",
          params: [
            {
              chainId: BSC_CHAIN_HEX,
              chainName: "BNB Smart Chain",
              nativeCurrency: {
                name: "BNB",
                symbol: "BNB",
                decimals: 18,
              },
              rpcUrls: [BSC_RPC_URL],
              blockExplorerUrls: [BSC_EXPLORER_URL],
            },
          ],
        });
      } catch {
        throw new Error(
          "Please add and switch to BNB Smart Chain (Chain ID 56) in your wallet."
        );
      }
    } else {
      throw new Error(
        "Please switch your wallet network to BNB Smart Chain (Chain ID 56)."
      );
    }
  }

  const verifiedRaw = await provider.request({ method: "eth_chainId" });
  const verifiedChainId = parseChainId(verifiedRaw);
  if (verifiedChainId !== BSC_CHAIN_ID) {
    throw new Error("Wallet is not on BNB Smart Chain (Chain ID 56).");
  }
  if (currentSnapshot.status === "connected") {
    emitSnapshot({ ...currentSnapshot, chainId: BSC_CHAIN_ID });
  }
}

export async function connectInjectedWallet(): Promise<WalletSnapshot> {
  if (currentSnapshot.status === "connecting") {
    throw new Error("A wallet connection is already in progress.");
  }
  const detected = detectInjectedProvider();
  if (!detected) {
    const msg =
      "No browser or Binance Web3 Wallet detected. Use WalletConnect QR (Binance Mobile) or paste your BSC address.";
    emitSnapshot({
      status: "error",
      kind: null,
      address: null,
      chainId: null,
      error: msg,
    });
    throw new Error(msg);
  }

  emitSnapshot({
    status: "connecting",
    kind: detected.kind,
    address: null,
    chainId: null,
    error: null,
  });

  try {
    const accountsRaw = await detected.provider.request({
      method: "eth_requestAccounts",
    });
    const accounts = Array.isArray(accountsRaw) ? accountsRaw : [];
    const first = typeof accounts[0] === "string" ? accounts[0] : null;
    if (!first || !ADDRESS_RE.test(first)) {
      throw new Error("Wallet returned no valid BSC address.");
    }

    const chainRaw = await detected.provider.request({ method: "eth_chainId" });
    const chainId = parseChainId(chainRaw);

    activeProvider = detected.provider;
    attachProviderListeners(detected.provider);
    return emitSnapshot({
      status: "connected",
      kind: detected.kind,
      address: first as `0x${string}`,
      chainId,
      error: null,
    });
  } catch (err) {
    const msg = extractErrorMessage(err, "Browser wallet connection failed.");
    emitSnapshot({
      status: "error",
      kind: null,
      address: null,
      chainId: null,
      error: msg,
    });
    throw new Error(msg);
  }
}

export async function connectWalletConnect(): Promise<WalletSnapshot> {
  if (typeof window === "undefined") {
    throw new Error("WalletConnect is only available in the browser.");
  }
  if (currentSnapshot.status === "connecting") {
    throw new Error("A wallet connection is already in progress.");
  }

  const projectId = (process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID ?? "").trim();
  if (projectId.length === 0) {
    const msg =
      "WalletConnect is not configured. Set NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID in your environment to enable QR pairing.";
    emitSnapshot({
      status: "error",
      kind: null,
      address: null,
      chainId: null,
      error: msg,
    });
    throw new Error(msg);
  }

  emitSnapshot({
    status: "connecting",
    kind: "walletconnect",
    address: null,
    chainId: null,
    error: null,
  });

  try {
    const wcModule = await import("@walletconnect/ethereum-provider");
    const wcProvider = await wcModule.EthereumProvider.init({
      projectId,
      chains: [BSC_CHAIN_ID],
      showQrModal: true,
      rpcMap: {
        [BSC_CHAIN_ID]: BSC_RPC_URL,
      },
      methods: [
        "eth_sendTransaction",
        "eth_signTypedData_v4",
        "wallet_switchEthereumChain",
        "wallet_addEthereumChain",
      ],
    });

    const accounts = await wcProvider.enable();
    const first = Array.isArray(accounts) && typeof accounts[0] === "string"
      ? accounts[0]
      : null;
    if (!first || !ADDRESS_RE.test(first)) {
      throw new Error("WalletConnect session returned no valid BSC address.");
    }

    const provider = wcProvider as unknown as Eip1193Provider;
    const chainRaw = await provider.request({ method: "eth_chainId" });
    const chainId = parseChainId(chainRaw) ?? BSC_CHAIN_ID;

    activeProvider = provider;
    attachProviderListeners(provider);
    return emitSnapshot({
      status: "connected",
      kind: "walletconnect",
      address: first as `0x${string}`,
      chainId,
      error: null,
    });
  } catch (err) {
    const msg = extractErrorMessage(err, "WalletConnect pairing failed or was cancelled.");
    emitSnapshot({
      status: "error",
      kind: null,
      address: null,
      chainId: null,
      error: msg,
    });
    throw new Error(msg);
  }
}

export async function disconnectWallet(): Promise<void> {
  const provider = activeProvider;
  const kind = currentSnapshot.kind;
  activeProvider = null;
  detachProviderListeners();

  if (kind === "walletconnect" && provider && typeof provider.disconnect === "function") {
    try {
      await provider.disconnect();
    } catch {
    }
  }

  emitSnapshot({ ...INITIAL_SNAPSHOT });
}

export async function requestAccounts(
  providerOverride?: Eip1193Provider
): Promise<`0x${string}`> {
  const provider = providerOverride ?? getActiveProvider();
  if (!provider) {
    throw new Error(
      "No wallet connected. Connect your Browser / Binance Web3 Wallet or pair via WalletConnect QR."
    );
  }
  const accountsRaw = await provider.request({ method: "eth_requestAccounts" });
  const accounts = Array.isArray(accountsRaw) ? accountsRaw : [];
  const first = typeof accounts[0] === "string" ? accounts[0] : null;
  if (!first || !ADDRESS_RE.test(first)) {
    throw new Error("Wallet returned no valid BSC address.");
  }

  if (activeProvider === null) {
    const detected = detectInjectedProvider();
    activeProvider = provider;
    attachProviderListeners(provider);
    const chainRaw = await provider.request({ method: "eth_chainId" });
    emitSnapshot({
      status: "connected",
      kind: detected?.provider === provider ? detected.kind : "injected",
      address: first as `0x${string}`,
      chainId: parseChainId(chainRaw),
      error: null,
    });
  }
  return first as `0x${string}`;
}

export async function signTypedDataV4(
  address: `0x${string}`,
  typedDataJson: string
): Promise<`0x${string}`> {
  if (!ADDRESS_RE.test(address)) {
    throw new Error("Invalid signer address for EIP-712 signing.");
  }
  const provider = getActiveProvider();
  if (!provider) {
    throw new Error(
      "No wallet connected. Connect Browser / Binance Web3 Wallet or WalletConnect QR before signing."
    );
  }

  await ensureBscChain(provider);

  const signature = await provider.request({
    method: "eth_signTypedData_v4",
    params: [address, typedDataJson],
  });

  if (typeof signature !== "string" || !HEX_SIG_RE.test(signature)) {
    throw new Error("Wallet returned an invalid EIP-712 signature.");
  }
  return signature as `0x${string}`;
}

export async function sendTransaction(
  txParams: WalletTxParams
): Promise<`0x${string}`> {
  if (!ADDRESS_RE.test(txParams.from) || !ADDRESS_RE.test(txParams.to)) {
    throw new Error("Invalid transaction sender or recipient address.");
  }
  const provider = getActiveProvider();
  if (!provider) {
    throw new Error(
      "No wallet connected. Connect Browser / Binance Web3 Wallet or WalletConnect QR first."
    );
  }

  await ensureBscChain(provider);

  const txHash = await provider.request({
    method: "eth_sendTransaction",
    params: [txParams],
  });

  if (typeof txHash !== "string" || !TX_HASH_RE.test(txHash)) {
    throw new Error("Wallet returned an invalid transaction hash.");
  }
  return txHash as `0x${string}`;
}
