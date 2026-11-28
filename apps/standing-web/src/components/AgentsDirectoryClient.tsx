"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { GRADES, type Grade } from "@standing/core/browser";
import type { DirectoryAgentItem } from "@/lib/api";
import { GradeBadge } from "./GradeBadge";
import { computeFreshnessStatus, formatUsd, truncateHex } from "@/lib/format";

interface AgentsDirectoryClientProps {
  agents: DirectoryAgentItem[];
  total: number;
  demoMode: boolean;
  offlineError: string | null;
  initialFilters: {
    q: string;
    minScore: string;
    grade: string;
    minVolume: string;
    minAgeDays: string;
  };
}

export function AgentsDirectoryClient({
  agents,
  total,
  demoMode,
  offlineError,
  initialFilters,
}: AgentsDirectoryClientProps) {
  const router = useRouter();
  const [q, setQ] = useState(initialFilters.q);
  const [minScore, setMinScore] = useState(initialFilters.minScore);
  const [grade, setGrade] = useState(initialFilters.grade);
  const [minVolume, setMinVolume] = useState(initialFilters.minVolume);
  const [minAgeDays, setMinAgeDays] = useState(initialFilters.minAgeDays);

  function applyFilters(e: FormEvent) {
    e.preventDefault();
    const params = new URLSearchParams();
    if (q.trim()) params.set("q", q.trim());
    if (minScore.trim()) params.set("minScore", minScore.trim());
    if (grade) params.set("grade", grade);
    if (minVolume.trim()) params.set("minVolume", minVolume.trim());
    if (minAgeDays.trim()) params.set("minAgeDays", minAgeDays.trim());
    const qs = params.toString();
    router.push(`/agents${qs ? `?${qs}` : ""}`);
  }

  function resetFilters() {
    setQ("");
    setMinScore("");
    setGrade("");
    setMinVolume("");
    setMinAgeDays("");
    router.push("/agents");
  }

  return (
    <div className="stack-lg">
      {demoMode && (
        <div className="banner-demo" role="status">
          <span>
            <strong>DEMO DATA:</strong> Directory is showing seeded demonstration agents from the
            local API.
          </span>
        </div>
      )}

      {offlineError && (
        <div className="banner-offline" role="alert">
          <strong>API Unreachable:</strong> {offlineError}
        </div>
      )}

      <form onSubmit={applyFilters} className="card stack-md" aria-label="Filter agent directory">
        <div className="card-header" style={{ marginBottom: 0 }}>
          <h2 className="card-title">Directory Filters</h2>
          <span className="pill">{total} matching agents</span>
        </div>

        <div className="grid-4">
          <div>
            <label htmlFor="filter-q" className="field-label">
              Search (ID / Name / 0x)
            </label>
            <input
              id="filter-q"
              type="search"
              className="input"
              placeholder="atlas.ai, 101, 0x..."
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </div>

          <div>
            <label htmlFor="filter-grade" className="field-label">
              Credit Grade
            </label>
            <select
              id="filter-grade"
              className="select"
              value={grade}
              onChange={(e) => setGrade(e.target.value)}
            >
              <option value="">All grades</option>
              {GRADES.map((g: Grade) => (
                <option key={g} value={g}>
                  {g}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="filter-min-score" className="field-label">
              Min Score (300–850)
            </label>
            <input
              id="filter-min-score"
              type="number"
              min={300}
              max={850}
              className="input mono"
              placeholder="e.g. 700"
              value={minScore}
              onChange={(e) => setMinScore(e.target.value)}
            />
          </div>

          <div>
            <label htmlFor="filter-min-volume" className="field-label">
              Min x402 Volume (USD)
            </label>
            <input
              id="filter-min-volume"
              type="number"
              min={0}
              className="input mono"
              placeholder="e.g. 500"
              value={minVolume}
              onChange={(e) => setMinVolume(e.target.value)}
            />
          </div>
        </div>

        <div className="row-between">
          <div style={{ width: "220px" }}>
            <label htmlFor="filter-min-age" className="field-label">
              Min Age (Days)
            </label>
            <input
              id="filter-min-age"
              type="number"
              min={0}
              className="input mono"
              placeholder="e.g. 30"
              value={minAgeDays}
              onChange={(e) => setMinAgeDays(e.target.value)}
            />
          </div>

          <div className="row-gap" style={{ alignSelf: "flex-end" }}>
            <button type="button" className="btn" onClick={resetFilters}>
              Reset
            </button>
            <button type="submit" className="btn btn-primary">
              Apply Filters
            </button>
          </div>
        </div>
      </form>

      <section className="card" aria-label="Agent directory results">
        {agents.length === 0 ? (
          <p style={{ margin: 0, color: "var(--ink-secondary)" }}>
            No agents matched the active filters.
          </p>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Agent Identity</th>
                  <th>Score</th>
                  <th>Grade</th>
                  <th>Confidence</th>
                  <th>Per-Job Limit</th>
                  <th>Monthly Cap</th>
                  <th>Volume / Age</th>
                  <th>Freshness</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {agents.map((item) => {
                  const freshness = computeFreshnessStatus(item.lastIndexedAt ?? item.updatedAt);
                  return (
                    <tr key={item.agentId}>
                      <td>
                        <div className="stack-sm" style={{ gap: "2px" }}>
                          <Link
                            href={`/agents/${encodeURIComponent(item.agentId)}`}
                            style={{ fontWeight: 600 }}
                          >
                            {item.agentName ?? `Agent #${item.agentId}`}
                          </Link>
                          <span className="mono" style={{ fontSize: "0.75rem", color: "var(--ink-muted)" }}>
                            #{item.agentId} · {truncateHex(item.address, 6, 4)}
                          </span>
                        </div>
                      </td>
                      <td className="mono" style={{ fontWeight: 700, fontSize: "1rem" }}>
                        {item.score}
                      </td>
                      <td>
                        <GradeBadge grade={item.grade} size="sm" />
                      </td>
                      <td className="mono">{item.confidence}%</td>
                      <td className="mono">{formatUsd(item.exposureLimit.perJobUsd)}</td>
                      <td className="mono">{formatUsd(item.exposureLimit.monthlyUsd)}</td>
                      <td className="mono" style={{ fontSize: "0.8rem", color: "var(--ink-secondary)" }}>
                        {typeof item.volumeUsd === "number" ? formatUsd(item.volumeUsd) : "—"} ·{" "}
                        {typeof item.ageDays === "number" ? `${Math.round(item.ageDays)}d` : "—"}
                      </td>
                      <td>
                        <span className={`pill pill-${freshness.tier}`}>{freshness.label}</span>
                      </td>
                      <td>
                        <Link
                          href={`/agents/${encodeURIComponent(item.agentId)}`}
                          className="btn btn-sm"
                        >
                          Profile
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
