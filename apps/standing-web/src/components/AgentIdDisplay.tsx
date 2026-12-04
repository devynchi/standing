"use client";

import { useState } from "react";
import { truncateAgentId } from "@/lib/format";

interface AgentIdDisplayProps {
  agentId: string;
  prefix?: string;
  head?: number;
  tail?: number;
  copyable?: boolean;
  className?: string;
}

export function AgentIdDisplay({
  agentId,
  prefix = "#",
  head = 6,
  tail = 4,
  copyable = false,
  className = "mono",
}: AgentIdDisplayProps) {
  const [copied, setCopied] = useState(false);
  const formatted = `${prefix}${truncateAgentId(agentId, head, tail)}`;

  if (!copyable) {
    return (
      <span
        className={className}
        title={agentId}
        style={{ whiteSpace: "nowrap" }}
      >
        {formatted}
      </span>
    );
  }

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(agentId);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  }

  return (
    <button
      type="button"
      onClick={handleCopy}
      title={`Click to copy full Agent ID: ${agentId}`}
      className={`agent-id-copy ${className}`}
    >
      <span>{copied ? "Copied ID" : formatted}</span>
    </button>
  );
}
