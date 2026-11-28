import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import { NavBar } from "@/components/NavBar";
import { FooterDisclaimer } from "@/components/FooterDisclaimer";

export const metadata: Metadata = {
  title: "Standing — Agent ID Credit Bureau on BSC",
  description:
    "Identity you can't fake. History you can't erase. A limit you can act on. Transparent, signed, offline-verifiable agent credit reports on BNB Smart Chain.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <NavBar />
        <main className="main-shell">
          <div className="container">{children}</div>
        </main>
        <FooterDisclaimer />
      </body>
    </html>
  );
}
