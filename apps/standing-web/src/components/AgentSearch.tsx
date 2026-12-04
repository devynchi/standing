"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { usePreferences } from "./PreferencesProvider";

interface AgentSearchProps {
  initialQuery?: string;
  placeholder?: string;
  variant?: "default" | "dock";
}

export function AgentSearch({
  initialQuery = "",
  placeholder,
  variant = "default",
}: AgentSearchProps) {
  const router = useRouter();
  const { t } = usePreferences();
  const [query, setQuery] = useState(initialQuery);
  const resolvedPlaceholder = placeholder ?? t("search.placeholder");

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) {
      router.push("/agents");
      return;
    }
    if (/^\d+$/.test(trimmed)) {
      router.push(`/agents/${encodeURIComponent(trimmed)}`);
      return;
    }
    router.push(`/agents?q=${encodeURIComponent(trimmed)}`);
  }

  if (variant === "dock") {
    return (
      <div className="hero-search-dock">
        <form
          onSubmit={handleSubmit}
          role="search"
          aria-label="Search Standing agent credit directory"
          className="hero-search-form"
        >
          <label htmlFor="standing-agent-search" className="sr-only">
            Search Agent ID, name, or BSC address
          </label>
          <input
            id="standing-agent-search"
            type="search"
            className="hero-search-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={resolvedPlaceholder}
          />
          <button type="submit" className="btn btn-primary">
            {t("search.cta")}
          </button>
        </form>
      </div>
    );
  }

  return (
    <form
      onSubmit={handleSubmit}
      role="search"
      aria-label="Search Standing agent credit directory"
      style={{ display: "flex", gap: "10px", flexWrap: "wrap", maxWidth: "740px" }}
    >
      <label htmlFor="standing-agent-search" className="sr-only">
        Search Agent ID, name, or BSC address
      </label>
      <input
        id="standing-agent-search"
        type="search"
        className="input"
        style={{ flex: "1 1 280px" }}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={resolvedPlaceholder}
      />
      <button type="submit" className="btn btn-primary">
        {t("search.cta")}
      </button>
    </form>
  );
}
