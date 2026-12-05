import { pathToFileURL } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  EthereumAddressSchema,
  GradeSchema,
  MAX_LIST_LIMIT,
  MAX_PREFLIGHT_AMOUNT_USD,
  MAX_PREFLIGHT_PURPOSE_LENGTH,
  ReasonCodeSchema,
  StandingError,
  isStandingError,
} from "@standing/core";
import { authenticateApiKey } from "./auth.js";
import { buildX402Challenge } from "./payment-verifier.js";
import { createStandingApp } from "./server.js";
import type { StandingService } from "./service.js";

function toMcpResult(
  structuredContent: Record<string, unknown>,
  isError: boolean = false
): {
  content: Array<{ type: "text"; text: string }>;
  structuredContent: Record<string, unknown>;
  isError?: boolean;
} {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(structuredContent, null, 2),
      },
    ],
    structuredContent,
    ...(isError ? { isError: true } : {}),
  };
}

function toMcpError(err: unknown): {
  content: Array<{ type: "text"; text: string }>;
  structuredContent: Record<string, unknown>;
  isError: true;
} {
  if (isStandingError(err)) {
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(err.toJSON(), null, 2),
        },
      ],
      structuredContent: {
        error: {
          code: err.code,
          message: err.message,
          ...(err.details !== undefined ? { details: err.details } : {}),
        },
      },
      isError: true,
    };
  }
  const message =
    err instanceof Error ? err.message : "Internal MCP tool error";
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({ error: { code: "INTERNAL_ERROR", message } }),
      },
    ],
    structuredContent: {
      error: {
        code: "INTERNAL_ERROR",
        message,
      },
    },
    isError: true,
  };
}

export function createStandingMcpServer(service: StandingService): McpServer {
  const server = new McpServer({
    name: "standing-credit-bureau",
    version: "0.1.0",
  });

  server.registerTool(
    "standing_get_score",
    {
      title: "Get Standing Agent Credit Score",
      description:
        "Fetch the free Standing credit score summary, grade, confidence, reason codes, and recommended USD exposure limit for an agent.",
      inputSchema: {
        agentId: z.string().min(1).max(128),
      },
    },
    async (args) => {
      try {
        const summary = await service.getAgentScore(args.agentId);
        return toMcpResult(summary as unknown as Record<string, unknown>);
      } catch (err: unknown) {
        return toMcpError(err);
      }
    }
  );

  server.registerTool(
    "standing_guard",
    {
      title: "Standing Preflight Guard",
      description:
        "Decide whether to expose a given USD amount to an agent before paying or hiring it. Returns allow/cap/deny, the approved amount, reason codes, and an Ed25519-signed receipt. Free.",
      inputSchema: {
        agentId: z.string().min(1).max(128),
        amountUsd: z.number().finite().min(0).max(MAX_PREFLIGHT_AMOUNT_USD),
        purpose: z.string().min(1).max(MAX_PREFLIGHT_PURPOSE_LENGTH),
      },
    },
    async (args) => {
      try {
        const result = await service.preflight(args);
        return toMcpResult(result as unknown as Record<string, unknown>);
      } catch (err: unknown) {
        return toMcpError(err);
      }
    }
  );

  server.registerTool(
    "standing_get_report",
    {
      title: "Get Signed Standing Credit Report (Paid x402)",
      description:
        "Retrieve the full Ed25519-signed Agent Credit Report (standing.report.v1). Requires verified BSC USDT x402 paymentProof; omits or fails verification returns a structured PaymentRequired 402 challenge.",
      inputSchema: {
        agentId: z.string().min(1).max(128),
        paymentProof: z.string().max(4096).optional(),
      },
    },
    async (args) => {
      const resourceUrl = `${service.config.publicBaseUrl}/v1/agents/${encodeURIComponent(args.agentId)}/report`;
      try {
        const outcome = await service.getPaidAgentReport({
          identifier: args.agentId,
          paymentHeader: args.paymentProof ?? null,
          resourceUrl,
        });

        if (outcome.status === "payment_required") {
          return toMcpResult(
            {
              code: "PaymentRequired",
              status: 402,
              message:
                "Payment of $0.25 USDT on BSC is required to retrieve the full signed credit report.",
              reportId: outcome.reportId,
              challenge: outcome.challenge,
            },
            true
          );
        }

        return toMcpResult(outcome.report as unknown as Record<string, unknown>);
      } catch (err: unknown) {
        if (isStandingError(err) && err.code === "PAYMENT_REQUIRED") {
          const challenge = buildX402Challenge(
            resourceUrl,
            service.config.reportPriceUsdtUnits,
            service.config.treasuryAddress
          );
          return toMcpResult(
            {
              code: "PaymentRequired",
              status: 402,
              message: err.message,
              challenge,
            },
            true
          );
        }
        return toMcpError(err);
      }
    }
  );

  server.registerTool(
    "standing_verify_report",
    {
      title: "Verify Signed Standing Credit Report",
      description:
        "Recompute canonical RFC 8785 report hash, check 24-hour TTL, and verify the Ed25519 signature against Standing public keys.",
      inputSchema: {
        report: z.record(z.unknown()),
      },
    },
    async (args) => {
      try {
        const result = service.verifyReportPayload(args.report);
        return toMcpResult(result as unknown as Record<string, unknown>);
      } catch (err: unknown) {
        return toMcpError(err);
      }
    }
  );

  server.registerTool(
    "standing_watch_agent",
    {
      title: "Watch Standing Agent Score",
      description:
        "Subscribe a watcher to credit score drop alerts for a target agent. Requires a valid Standing API key (stk_...) or explicit watcherAddress.",
      inputSchema: {
        agentId: z.string().min(1).max(78),
        alertThreshold: z.number().int().min(300).max(850).default(600),
        apiKey: z.string().min(16).max(256).optional(),
        watcherAddress: EthereumAddressSchema.optional(),
      },
    },
    async (args) => {
      try {
        let watcherAddress = args.watcherAddress;
        if (args.apiKey !== undefined) {
          const principal = authenticateApiKey(args.apiKey, service.storage);
          if (principal === null) {
            throw new StandingError("UNAUTHENTICATED", "Invalid or revoked API key");
          }
          watcherAddress = principal.address;
        }
        if (watcherAddress === undefined) {
          throw new StandingError(
            "UNAUTHENTICATED",
            "apiKey or watcherAddress is required to watch an agent"
          );
        }

        const entry = service.addWatch(watcherAddress, {
          agentId: args.agentId,
          alertThreshold: args.alertThreshold,
        });
        return toMcpResult(entry as unknown as Record<string, unknown>);
      } catch (err: unknown) {
        return toMcpError(err);
      }
    }
  );

  server.registerTool(
    "standing_list_agents",
    {
      title: "List Standing Directory Agents",
      description:
        "Search and filter the Standing credit directory by query, score bounds, grade, volume, and age.",
      inputSchema: {
        q: z.string().max(128).optional(),
        minScore: z.number().int().min(300).max(850).optional(),
        maxScore: z.number().int().min(300).max(850).optional(),
        grade: GradeSchema.optional(),
        minVolume: z.number().finite().nonnegative().optional(),
        minAgeDays: z.number().finite().nonnegative().optional(),
        limit: z.number().int().min(1).max(MAX_LIST_LIMIT).default(25),
        offset: z.number().int().min(0).max(10000).default(0),
      },
    },
    async (args) => {
      try {
        const result = service.listAgents(args);
        return toMcpResult(result as unknown as Record<string, unknown>);
      } catch (err: unknown) {
        return toMcpError(err);
      }
    }
  );

  server.registerTool(
    "standing_explain_score",
    {
      title: "Explain Standing Credit Score and Methodology",
      description:
        "Explain reason codes, subscore weights, hard stops, and scoring methodology for an agent or list of reason codes.",
      inputSchema: {
        agentId: z.string().min(1).max(128).optional(),
        reasonCodes: z.array(ReasonCodeSchema).max(32).optional(),
      },
    },
    async (args) => {
      try {
        const explanation = await service.explainScore({
          agentId: args.agentId,
          reasonCodes: args.reasonCodes,
        });
        return toMcpResult(explanation as unknown as Record<string, unknown>);
      } catch (err: unknown) {
        return toMcpError(err);
      }
    }
  );

  return server;
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
  const { storage, service } = createStandingApp();
  const mcpServer = createStandingMcpServer(service);
  const transport = new StdioServerTransport();

  const cleanup = () => {
    void mcpServer.close().finally(() => {
      storage.close();
      process.exit(0);
    });
  };
  process.on("SIGINT", cleanup);
  process.on("SIGTERM", cleanup);

  void mcpServer.connect(transport).catch((err: unknown) => {
    console.error("[standing-mcp] Failed to start MCP server:", err);
    storage.close();
    process.exit(1);
  });
}
