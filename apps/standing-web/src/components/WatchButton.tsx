"use client";

import { useState } from "react";
import { addWatch, removeWatch } from "@/lib/api";
import { truncateAgentId } from "@/lib/format";

interface WatchButtonProps {
  agentId: string;
  initialWatching?: boolean;
  defaultThreshold?: number;
}

export function WatchButton({
  agentId,
  initialWatching = false,
  defaultThreshold = 600,
}: WatchButtonProps) {
  const [watching, setWatching] = useState(initialWatching);
  const [threshold, setThreshold] = useState(defaultThreshold);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [isError, setIsError] = useState(false);

  function readStoredApiKey(): string | null {
    if (typeof window === "undefined") return null;
    try {
      return window.localStorage.getItem("standing_api_key");
    } catch {
      return null;
    }
  }

  async function handleToggle() {
    setBusy(true);
    setFeedback(null);
    setIsError(false);
    const apiKey = readStoredApiKey();

    if (watching) {
      const res = await removeWatch(agentId, apiKey);
      if (res.ok) {
        setWatching(false);
        setFeedback("Removed from watchlist.");
      } else {
        setIsError(true);
        setFeedback(
          res.status === 401
            ? "Sign in via /claim or configure an API key in /dashboard to manage watches."
            : res.error?.message ?? "Failed to update watchlist."
        );
      }
    } else {
      const res = await addWatch(agentId, threshold, apiKey);
      if (res.ok) {
        setWatching(true);
        setFeedback(`Watching agent #${truncateAgentId(agentId)} (alert below ${threshold}).`);
      } else {
        setIsError(true);
        setFeedback(
          res.status === 401
            ? "Sign in via /claim or configure an API key in /dashboard to watch agents."
            : res.error?.message ?? "Failed to add watch."
        );
      }
    }
    setBusy(false);
  }

  return (
    <div className="stack-sm no-print" style={{ gap: "6px" }}>
      <div className="row-gap">
        {!watching && (
          <label
            htmlFor={`watch-threshold-${agentId}`}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
              fontSize: "0.8rem",
              color: "var(--ink-secondary)",
            }}
          >
            <span>Alert &lt;</span>
            <input
              id={`watch-threshold-${agentId}`}
              name="alertThreshold"
              type="number"
              min={300}
              max={850}
              step={10}
              value={threshold}
              onChange={(e) => setThreshold(Number(e.target.value) || 600)}
              className="input mono"
              style={{ width: "80px", padding: "5px 8px", fontSize: "0.8rem" }}
              aria-label="Alert score threshold"
            />
          </label>
        )}
        <button
          type="button"
          className={watching ? "btn btn-danger btn-sm" : "btn btn-sm"}
          onClick={handleToggle}
          disabled={busy}
        >
          {busy ? "Updating..." : watching ? "Unwatch Agent" : "Watch Score"}
        </button>
      </div>
      {feedback && (
        <div
          style={{
            fontSize: "0.78rem",
            color: isError ? "var(--grade-amber-text)" : "var(--grade-green-text)",
          }}
          role="status"
        >
          {feedback}
        </div>
      )}
    </div>
  );
}
