"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";

interface AgentSearchProps {
  initialQuery?: string;
  placeholder?: string;
}

export function AgentSearch({
  initialQuery = "",
  placeholder = "Search by Agent ID (e.g. 101), agent name (atlas.ai), or BSC address (0x...)",
}: AgentSearchProps) {
  const router = useRouter();
  const [query, setQuery] = useState(initialQuery);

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
        placeholder={placeholder}
      />
      <button type="submit" className="btn btn-primary">
        Check Standing
      </button>
    </form>
  );
}
