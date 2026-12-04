import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Inter, JetBrains_Mono, Newsreader } from "next/font/google";
import "katex/dist/katex.min.css";
import "../design/tokens.css";
import "./globals.css";
import { NavBar } from "@/components/NavBar";
import { FooterDisclaimer } from "@/components/FooterDisclaimer";
import { PreferencesProvider } from "@/components/PreferencesProvider";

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
  const initThemeScript =
    "try{var t=localStorage.getItem('standing_theme');if(t==='dark'||t==='light'){document.documentElement.dataset.theme=t;}else if(window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches){document.documentElement.dataset.theme='dark';}var l=localStorage.getItem('standing_lang');if(l==='zh'){document.documentElement.lang='zh-CN';}}catch(e){}";
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${newsreader.variable} ${inter.variable} ${jetbrainsMono.variable}`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: initThemeScript }} />
      </head>
      <body>
        <PreferencesProvider>
          <NavBar />
          <main className="main-shell">
            <div className="container">{children}</div>
          </main>
          <FooterDisclaimer />
        </PreferencesProvider>
      </body>
    </html>
  );
}
