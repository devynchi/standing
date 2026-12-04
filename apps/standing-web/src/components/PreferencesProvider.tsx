"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { usePathname } from "next/navigation";
import { translateTextToZh } from "@/lib/translations";

export type ThemeMode = "light" | "dark";
export type Locale = "en" | "zh";

const THEME_STORAGE_KEY = "standing_theme";
const LOCALE_STORAGE_KEY = "standing_lang";
const MAX_DOM_NODES_PER_PASS = 4000;

const DICTIONARY = {
  en: {
    "nav.directory": "Directory",
    "nav.dashboard": "Dashboard",
    "nav.verify": "Verify",
    "nav.methodology": "Methodology",
    "nav.stats": "Stats",
    "nav.github": "GitHub",
    "nav.claim": "Claim Agent",
    "nav.switchTheme": "Toggle light or dark theme",
    "nav.switchLang": "Switch to Chinese (中文)",
    "search.placeholder": "Search Agent ID (1001), name (ikwuoz.ai), or 0x address...",
    "search.cta": "Check Standing",
    "dir.identity": "Agent Identity",
    "dir.score": "Score",
    "dir.grade": "Grade",
    "dir.confidence": "Confidence",
    "dir.perJob": "Per-Job Limit",
    "dir.monthly": "Monthly Cap",
    "dir.volAge": "Volume / Age",
    "dir.freshness": "Freshness",
    "dir.action": "Profile",
    "dir.view": "View",
    "footer.tagline": "Agent ID-native credit bureau on BNB Smart Chain.",
    "footer.disclaimer":
      "Standing scores are deterministic, signed informational risk indicators based on public BSC activity and verified attestations — not financial advice or a credit guarantee.",
  },
  zh: {
    "nav.directory": "代理目录",
    "nav.dashboard": "控制台",
    "nav.verify": "离线验证",
    "nav.methodology": "评分方法",
    "nav.stats": "链上证明",
    "nav.github": "GitHub",
    "nav.claim": "认领代理",
    "nav.switchTheme": "切换浅色/深色主题",
    "nav.switchLang": "Switch to English (EN)",
    "search.placeholder": "搜索 Agent ID、名称（ikwuoz.ai）或 0x 地址...",
    "search.cta": "查询信用",
    "dir.identity": "代理身份",
    "dir.score": "信用分",
    "dir.grade": "评级",
    "dir.confidence": "置信度",
    "dir.perJob": "单笔限额",
    "dir.monthly": "月度限额",
    "dir.volAge": "交易量 / 账龄",
    "dir.freshness": "数据新鲜度",
    "dir.action": "详情",
    "dir.view": "查看",
    "footer.tagline": "BNB Smart Chain 上原生的 Agent ID 信用评估机构。",
    "footer.disclaimer":
      "Standing 信用评分基于公开 BSC 链上行为与已验证证明确定性计算并签名，仅作为风险参考指标，不构成投资建议或信用担保。",
  },
} as const;

export type TranslationKey = keyof (typeof DICTIONARY)["en"];

interface PreferencesContextValue {
  theme: ThemeMode;
  locale: Locale;
  toggleTheme: () => void;
  toggleLocale: () => void;
  t: (key: TranslationKey) => string;
}

const PreferencesContext = createContext<PreferencesContextValue>({
  theme: "light",
  locale: "en",
  toggleTheme: () => {},
  toggleLocale: () => {},
  t: (key) => DICTIONARY.en[key],
});

function shouldSkipElement(el: Element | null): boolean {
  if (el === null) return true;
  const tag = el.tagName;
  if (
    tag === "SCRIPT" ||
    tag === "STYLE" ||
    tag === "CODE" ||
    tag === "PRE" ||
    tag === "TEXTAREA" ||
    tag === "SVG"
  ) {
    return true;
  }
  if (
    el.closest("code, pre, .katex, [data-no-translate='true']") !== null
  ) {
    return true;
  }
  return false;
}

export function PreferencesProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [theme, setTheme] = useState<ThemeMode>("light");
  const [locale, setLocale] = useState<Locale>("en");
  const originalTextMapRef = useRef<WeakMap<Text, string>>(new WeakMap());
  const translatedNodesRef = useRef<Set<Text>>(new Set());

  useEffect(() => {
    try {
      const savedTheme = window.localStorage.getItem(THEME_STORAGE_KEY);
      if (savedTheme === "dark" || savedTheme === "light") {
        setTheme(savedTheme);
        document.documentElement.dataset.theme = savedTheme;
      } else if (
        window.matchMedia &&
        window.matchMedia("(prefers-color-scheme: dark)").matches
      ) {
        setTheme("dark");
        document.documentElement.dataset.theme = "dark";
      } else {
        document.documentElement.dataset.theme = "light";
      }

      const savedLang = window.localStorage.getItem(LOCALE_STORAGE_KEY);
      if (savedLang === "zh") {
        setLocale("zh");
        document.documentElement.lang = "zh-CN";
      } else {
        setLocale("en");
        document.documentElement.lang = "en";
      }
    } catch {
    }
  }, []);

  const applyDomLocale = useCallback((targetLocale: Locale) => {
    const root = document.querySelector("main");
    if (root === null) return;

    const originals = originalTextMapRef.current;
    const tracked = translatedNodesRef.current;

    if (targetLocale === "en") {
      tracked.forEach((node) => {
        const orig = originals.get(node);
        if (orig !== undefined && node.nodeValue !== orig) {
          node.nodeValue = orig;
        }
      });
      tracked.clear();
      return;
    }

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let visited = 0;
    let current = walker.nextNode();
    while (current !== null && visited < MAX_DOM_NODES_PER_PASS) {
      visited += 1;
      const textNode = current as Text;
      const parentEl = textNode.parentElement;
      if (!shouldSkipElement(parentEl)) {
        const sourceText = originals.get(textNode) ?? textNode.nodeValue ?? "";
        const translated = translateTextToZh(sourceText);
        if (translated !== null && textNode.nodeValue !== translated) {
          if (!originals.has(textNode)) {
            originals.set(textNode, sourceText);
          }
          textNode.nodeValue = translated;
          tracked.add(textNode);
        }
      }
      current = walker.nextNode();
    }
  }, []);

  useEffect(() => {
    applyDomLocale(locale);
    if (locale !== "zh") {
      return;
    }
    const root = document.querySelector("main");
    if (root === null) {
      return;
    }
    let scheduled = false;
    const observer = new MutationObserver(() => {
      if (scheduled) return;
      scheduled = true;
      window.requestAnimationFrame(() => {
        scheduled = false;
        applyDomLocale("zh");
      });
    });
    observer.observe(root, {
      childList: true,
      subtree: true,
    });
    return () => {
      observer.disconnect();
    };
  }, [locale, pathname, applyDomLocale]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next: ThemeMode = prev === "dark" ? "light" : "dark";
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, next);
      } catch {
      }
      document.documentElement.dataset.theme = next;
      return next;
    });
  }, []);

  const toggleLocale = useCallback(() => {
    setLocale((prev) => {
      const next: Locale = prev === "en" ? "zh" : "en";
      try {
        window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
      } catch {
      }
      document.documentElement.lang = next === "zh" ? "zh-CN" : "en";
      return next;
    });
  }, []);

  const t = useCallback(
    (key: TranslationKey) => DICTIONARY[locale][key],
    [locale]
  );

  const value = useMemo(
    () => ({ theme, locale, toggleTheme, toggleLocale, t }),
    [theme, locale, toggleTheme, toggleLocale, t]
  );

  return (
    <PreferencesContext.Provider value={value}>
      {children}
    </PreferencesContext.Provider>
  );
}

export function usePreferences(): PreferencesContextValue {
  return useContext(PreferencesContext);
}
