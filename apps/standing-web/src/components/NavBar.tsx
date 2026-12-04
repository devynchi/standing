"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { StandingLogo } from "./StandingLogo";
import { usePreferences, type TranslationKey } from "./PreferencesProvider";

const GITHUB_URL = "https://github.com/devynchi/standing";

const NAV_ITEMS: readonly { href: string; key: TranslationKey }[] = [
  { href: "/agents", key: "nav.directory" },
  { href: "/dashboard", key: "nav.dashboard" },
  { href: "/verify", key: "nav.verify" },
  { href: "/methodology", key: "nav.methodology" },
  { href: "/stats", key: "nav.stats" },
] as const;

export function NavBar() {
  const pathname = usePathname();
  const { theme, locale, toggleTheme, toggleLocale, t } = usePreferences();

  return (
    <header className="nav-header no-print">
      <div className="container nav-pill-wrap">
        <nav className="nav-pill" aria-label="Primary Navigation">
          <Link
            href="/"
            className="nav-pill-brand"
            aria-label="Standing Credit Bureau Home"
          >
            <span className="nav-pill-mark">
              <StandingLogo size={22} />
            </span>
            <span className="nav-pill-wordmark">Standing</span>
          </Link>

          <div className="nav-pill-links">
            {NAV_ITEMS.map((item) => {
              const active =
                pathname === item.href ||
                pathname.startsWith(item.href + "/");
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`nav-pill-link${active ? " nav-pill-link-active" : ""}`}
                  aria-current={active ? "page" : undefined}
                >
                  {t(item.key)}
                </Link>
              );
            })}
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noreferrer"
              className="nav-pill-link"
            >
              {t("nav.github")}
            </a>
          </div>

          <div className="nav-pill-actions">
            <button
              type="button"
              onClick={toggleLocale}
              className="nav-icon-chip nav-lang-chip"
              aria-label={t("nav.switchLang")}
              title={t("nav.switchLang")}
            >
              {locale === "en" ? "EN" : "中文"}
            </button>

            <button
              type="button"
              onClick={toggleTheme}
              className="nav-icon-chip"
              aria-label={t("nav.switchTheme")}
              title={t("nav.switchTheme")}
              data-theme-mode={theme}
            >
              <svg
                width="15"
                height="15"
                viewBox="0 0 16 16"
                fill="none"
                aria-hidden="true"
              >
                <circle
                  cx="8"
                  cy="8"
                  r="6.25"
                  stroke="currentColor"
                  strokeWidth="1.5"
                />
                <path d="M8 1.75A6.25 6.25 0 0 1 8 14.25V1.75Z" fill="currentColor" />
              </svg>
            </button>

            <Link
              href="/claim"
              className={`nav-pill-cta${pathname === "/claim" ? " nav-pill-cta-active" : ""}`}
              aria-current={pathname === "/claim" ? "page" : undefined}
            >
              {t("nav.claim")}
            </Link>
          </div>
        </nav>
      </div>
    </header>
  );
}
