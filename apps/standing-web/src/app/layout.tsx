import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Inter, JetBrains_Mono, Newsreader } from "next/font/google";
import "katex/dist/katex.min.css";
import "../design/tokens.css";
import "./globals.css";
import { NavBar } from "@/components/NavBar";
import { FooterDisclaimer } from "@/components/FooterDisclaimer";

const newsreader = Newsreader({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-newsreader",
  display: "swap",
});

const inter = Inter({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-inter",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-jetbrains-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Standing — Agent ID Credit Bureau on BSC",
  description:
    "Identity you can't fake. History you can't erase. A limit you can act on. Transparent, signed, offline-verifiable agent credit reports on BNB Smart Chain.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="en"
      className={`${newsreader.variable} ${inter.variable} ${jetbrainsMono.variable}`}
    >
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
