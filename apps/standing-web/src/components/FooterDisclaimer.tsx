"use client";

import Link from "next/link";
import { BINANCE_AGENT_ID_CONTRACT, METHODOLOGY_VERSION } from "@standing/core/browser";
import { bscScanAddressUrl, truncateHex } from "@/lib/format";
import { usePreferences } from "./PreferencesProvider";

const GITHUB_URL = "https://github.com/devynchi/standing";

export function FooterDisclaimer() {
  const { t } = usePreferences();

  return (
    <footer className="footer-shell">
      <div className="container stack-md">
        <div className="disclaimer-box" role="note" aria-label="Credit bureau legal disclaimer">
          {t("footer.disclaimer")}
        </div>

        <div className="footer-grid">
          <div className="stack-sm">
            <div className="mono" style={{ fontSize: "0.8rem", color: "var(--ink-secondary)" }}>
              STANDING CREDIT BUREAU · {METHODOLOGY_VERSION} · BSC MAINNET (CHAIN 56)
            </div>
            <div style={{ fontSize: "0.8rem", color: "var(--ink-muted)" }}>
              Binance Agent ID:{" "}
              <a
                href={bscScanAddressUrl(BINANCE_AGENT_ID_CONTRACT)}
                target="_blank"
                rel="noreferrer"
                className="mono"
              >
                {truncateHex(BINANCE_AGENT_ID_CONTRACT, 10, 8)}
              </a>
              {" · "}
              {t("footer.tagline")}
            </div>
          </div>

          <div className="row-gap no-print" style={{ fontSize: "0.82rem" }}>
            <Link href="/agents">{t("nav.directory")}</Link>
            <Link href="/methodology">{t("nav.methodology")}</Link>
            <Link href="/verify">{t("nav.verify")}</Link>
            <Link href="/stats">{t("nav.stats")}</Link>
            <a href={GITHUB_URL} target="_blank" rel="noreferrer">
              {t("nav.github")}
            </a>
            <Link href="/claim">{t("nav.claim")}</Link>
          </div>
        </div>
      </div>
    </footer>
  );
}
