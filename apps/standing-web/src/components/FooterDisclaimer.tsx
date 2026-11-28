import Link from "next/link";
import { BINANCE_AGENT_ID_CONTRACT, METHODOLOGY_VERSION } from "@standing/core/browser";
import { bscScanAddressUrl, truncateHex } from "@/lib/format";

export function FooterDisclaimer() {
  return (
    <footer className="footer-shell">
      <div className="container stack-md">
        <div className="disclaimer-box" role="note" aria-label="Credit bureau legal disclaimer">
          <strong>Disclaimer:</strong> Risk information, not investment advice. Scores are
          opinions based on public data. No guarantee.
        </div>

        <div className="footer-grid">
          <div className="stack-sm">
            <div className="mono" style={{ fontSize: "0.8rem", color: "var(--ink-secondary)" }}>
              STANDING CREDIT BUREAU · {METHODOLOGY_VERSION} · BSC MAINNET (CHAIN 56)
            </div>
            <div style={{ fontSize: "0.8rem", color: "var(--ink-muted)" }}>
              Binance Agent ID Contract:{" "}
              <a
                href={bscScanAddressUrl(BINANCE_AGENT_ID_CONTRACT)}
                target="_blank"
                rel="noreferrer"
                className="mono"
              >
                {truncateHex(BINANCE_AGENT_ID_CONTRACT, 10, 8)}
              </a>
              {" · "}Zero custody · Signed offline-verifiable reports
            </div>
          </div>

          <div className="row-gap no-print" style={{ fontSize: "0.82rem" }}>
            <Link href="/agents">Directory</Link>
            <Link href="/methodology">Methodology</Link>
            <Link href="/verify">Offline Verifier</Link>
            <Link href="/stats">Public Proof</Link>
            <Link href="/claim">Claim Profile</Link>
          </div>
        </div>
      </div>
    </footer>
  );
}
