"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { StandingLogo } from "./StandingLogo";

const NAV_ITEMS = [
  { href: "/agents", label: "Directory" },
  { href: "/dashboard", label: "Dashboard" },
  { href: "/verify", label: "Verify" },
  { href: "/methodology", label: "Methodology" },
  { href: "/stats", label: "Stats Proof" },
] as const;

export function NavBar() {
  const pathname = usePathname();

  return (
    <header className="nav-header no-print">
      <div className="container nav-inner">
        <Link href="/" className="brand-link" aria-label="Standing Credit Bureau Home">
          <span className="brand-mark">
            <StandingLogo size={30} />
          </span>
          <span className="brand-wordmark">Standing</span>
          <span className="brand-tag">Agent Credit Bureau</span>
        </Link>

        <nav className="nav-dock" aria-label="Primary Navigation">
          <div className="nav-links">
            {NAV_ITEMS.map((item) => {
              const active =
                pathname === item.href ||
                pathname.startsWith(item.href + "/");
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`nav-link${active ? " nav-link-active" : ""}`}
                  aria-current={active ? "page" : undefined}
                >
                  {item.label}
                </Link>
              );
            })}
            <Link
              href="/claim"
              className={`nav-link nav-cta${pathname === "/claim" ? " nav-link-active" : ""}`}
              aria-current={pathname === "/claim" ? "page" : undefined}
            >
              Claim Agent ID
            </Link>
          </div>
        </nav>
      </div>
    </header>
  );
}
