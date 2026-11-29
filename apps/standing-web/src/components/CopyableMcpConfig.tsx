"use client";

import { useState } from "react";
import { getApiBaseUrl } from "@/lib/api";

export function CopyableMcpConfig() {
  const [copied, setCopied] = useState(false);
  const mcpUrl = `${getApiBaseUrl()}/mcp`;
  const snippet = JSON.stringify(
    {
      mcpServers: {
        standing: {
          url: mcpUrl,
        },
      },
    },
    null,
    2
  );

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(snippet);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <section className="card stack-md" aria-label="Remote MCP server configuration">
      <div className="card-header" style={{ marginBottom: 0 }}>
        <h2 className="card-title">Remote MCP Integration (Streamable HTTP)</h2>
        <span className="pill">POST /mcp</span>
      </div>
      <p style={{ margin: 0, color: "var(--ink-secondary)", fontSize: "0.88rem" }}>
        Connect any MCP-compatible agent client directly to the stateless Streamable HTTP
        endpoint to query scores, verify signed reports, and trigger x402 paid report flows.
      </p>
      <pre className="code-block">{snippet}</pre>
      <div className="row">
        <button type="button" className="btn btn-primary" onClick={handleCopy}>
          {copied ? "Copied MCP Config" : "Copy Remote MCP Config"}
        </button>
        <span className="mono" style={{ fontSize: "0.8rem", color: "var(--ink-muted)" }}>
          Endpoint: {mcpUrl}
        </span>
      </div>
    </section>
  );
}
