import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  StandingError,
  toStandingErrorResponse,
  type StandingErrorPayload,
} from "@standing/core";
import {
  authenticateRequest,
  buildSessionCookieHeader,
  createDefaultRateLimiters,
  type ApiRateLimiters,
  type AuthenticatedPrincipal,
} from "./auth.js";
import { BADGE_CACHE_CONTROL, renderStandingBadgeSvg } from "./badge.js";
import { createStandingMcpServer } from "./mcp.js";
import type { StandingService } from "./service.js";

const MAX_BODY_BYTES = 65_536;
const MAX_URL_LENGTH = 2048;

export interface StandingHttpServerOptions {
  rateLimiters?: ApiRateLimiters;
  trustProxy?: boolean;
}

function getHeader(
  req: IncomingMessage,
  name: string
): string | undefined {
  const value = req.headers[name.toLowerCase()];
  if (Array.isArray(value)) {
    return value[0];
  }
  return value;
}

function getClientIp(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const forwarded = getHeader(req, "x-forwarded-for");
    if (forwarded !== undefined && forwarded.length > 0) {
      const first = forwarded.split(",")[0]?.trim();
      if (first !== undefined && first.length > 0) {
        return first;
      }
    }
  }
  return req.socket.remoteAddress ?? "unknown";
}

function isRequestHttps(req: IncomingMessage, publicBaseUrl: string): boolean {
  const forwardedProto = getHeader(req, "x-forwarded-proto");
  if (forwardedProto !== undefined) {
    return forwardedProto.split(",")[0]?.trim().toLowerCase() === "https";
  }
  return publicBaseUrl.startsWith("https://");
}

function applySecurityHeaders(
  req: IncomingMessage,
  res: ServerResponse,
  corsOrigins: readonly string[],
  isSvgBadge: boolean = false,
  isDemoMode: boolean = false
): void {
  const origin = getHeader(req, "origin");
  if (origin !== undefined) {
    const normalized = origin.trim().replace(/\/+$/, "");
    if (corsOrigins.includes("*") || corsOrigins.includes(normalized)) {
      res.setHeader("Access-Control-Allow-Origin", normalized);
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader(
        "Access-Control-Allow-Methods",
        "GET, POST, DELETE, OPTIONS"
      );
      res.setHeader(
        "Access-Control-Allow-Headers",
        "Content-Type, Accept, Authorization, X-API-Key, X-PAYMENT, b402-receipt, Mcp-Session-Id, X-Standing-Handoff-Secret"
      );
      res.setHeader(
        "Access-Control-Expose-Headers",
        "X-Standing-Demo, Mcp-Session-Id"
      );
      res.setHeader("Vary", "Origin");
    }
  }

  if (isDemoMode) {
    res.setHeader("X-Standing-Demo", "true");
  }

  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader(
    "Strict-Transport-Security",
    "max-age=31536000; includeSubDomains"
  );
  res.setHeader(
    "Content-Security-Policy",
    isSvgBadge
      ? "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors *"
      : "default-src 'none'; frame-ancestors 'none'"
  );
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  body: unknown
): void {
  const payload = JSON.stringify(body);
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Content-Length", Buffer.byteLength(payload, "utf8"));
  res.end(payload);
}

function sendError(res: ServerResponse, err: unknown): void {
  const mapped = toStandingErrorResponse(err);
  sendJson(res, mapped.statusCode, mapped.body);
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const fail = (error: StandingError) => {
      if (!settled) {
        settled = true;
        reject(error);
      }
    };

    req.on("data", (chunk: Buffer) => {
      if (settled) {
        return;
      }
      totalBytes += chunk.byteLength;
      if (totalBytes > MAX_BODY_BYTES) {
        req.destroy();
        fail(
          new StandingError(
            "INVALID_INPUT",
            "Request body exceeds 64KB limit",
            { maxBytes: MAX_BODY_BYTES },
            400
          )
        );
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      if (settled) {
        return;
      }
      settled = true;
      if (totalBytes === 0) {
        resolve(undefined);
        return;
      }
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (raw.length === 0) {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(raw) as unknown);
      } catch {
        reject(new StandingError("INVALID_INPUT", "Malformed JSON request body"));
      }
    });

    req.on("error", () => {
      fail(new StandingError("INVALID_INPUT", "Failed to read request body"));
    });
  });
}

function requireAuth(
  req: IncomingMessage,
  service: StandingService
): AuthenticatedPrincipal {
  const principal = authenticateRequest(
    req.headers,
    service.config.sessionSecret,
    service.storage
  );
  if (principal === null) {
    throw new StandingError("UNAUTHENTICATED", "Authentication required");
  }
  return principal;
}

function extractPaymentHeader(req: IncomingMessage): string | null {
  const xPayment = getHeader(req, "x-payment");
  if (xPayment !== undefined && xPayment.trim().length > 0) {
    return xPayment.trim();
  }
  const b402 = getHeader(req, "b402-receipt");
  if (b402 !== undefined && b402.trim().length > 0) {
    return b402.trim();
  }
  return null;
}

function decodePathSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new StandingError("INVALID_INPUT", "Malformed URL path segment");
  }
}

export function createStandingHttpServer(
  service: StandingService,
  options: StandingHttpServerOptions = {}
): Server {
  const limiters =
    options.rateLimiters ??
    createDefaultRateLimiters({
      claimDailyLimit: service.config.claimDailyLimit,
    });
  const trustProxy = options.trustProxy ?? service.config.trustProxy;

  return createServer((req, res) => {
    void handleRequest(req, res, service, limiters, trustProxy);
  });
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  service: StandingService,
  limiters: ApiRateLimiters,
  trustProxy: boolean
): Promise<void> {
  const rawUrl = req.url ?? "/";
  const method = (req.method ?? "GET").toUpperCase();
  const isBadgePath = rawUrl.startsWith("/badge/");

  applySecurityHeaders(
    req,
    res,
    service.config.corsOrigins,
    isBadgePath,
    service.isDemoMode()
  );

  if (method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }

  if (rawUrl.length > MAX_URL_LENGTH) {
    sendError(
      res,
      new StandingError("INVALID_INPUT", "Request URL exceeds maximum length")
    );
    return;
  }

  const clientIp = getClientIp(req, trustProxy);
  const ipLimit = limiters.ip.consume(clientIp);
  res.setHeader("X-RateLimit-Remaining", String(ipLimit.remaining));
  if (!ipLimit.allowed) {
    const retryAfterSec = Math.max(
      1,
      Math.ceil((ipLimit.resetAtMs - Date.now()) / 1000)
    );
    res.setHeader("Retry-After", String(retryAfterSec));
    const body: StandingErrorPayload = {
      error: {
        code: "RATE_LIMITED",
        message: "Too many requests from this IP address",
        details: { retryAfterSec },
      },
    };
    sendJson(res, 429, body);
    return;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl, service.config.publicBaseUrl);
  } catch {
    sendError(res, new StandingError("INVALID_INPUT", "Malformed request URL"));
    return;
  }

  const pathname = parsedUrl.pathname.replace(/\/+$/, "") || "/";

  try {
    if (method === "GET" && pathname === "/health") {
      sendJson(res, 200, {
        status: "ok",
        service: "standing-api",
        version: "0.1.0",
        demoMode: service.isDemoMode(),
        timestamp: new Date().toISOString(),
      });
      return;
    }

    if (pathname === "/mcp") {
      if (method !== "POST") {
        res.setHeader("Allow", "POST, OPTIONS");
        sendJson(res, 405, {
          error: {
            code: "METHOD_NOT_ALLOWED",
            message: "Method not allowed; use POST /mcp",
          },
        });
        return;
      }

      const parsedBody = await readJsonBody(req);
      const mcpServer = createStandingMcpServer(service);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });

      let closed = false;
      const cleanup = () => {
        if (closed) {
          return;
        }
        closed = true;
        void transport.close();
        void mcpServer.close();
      };
      res.once("close", cleanup);

      try {
        await mcpServer.connect(transport);
        await transport.handleRequest(req, res, parsedBody);
      } finally {
        if (res.writableEnded) {
          cleanup();
        }
      }
      return;
    }

    if (method === "GET" && pathname === "/.well-known/standing-keys.json") {
      sendJson(res, 200, service.getWellKnownKeys());
      return;
    }

    if (method === "GET" && pathname === "/.well-known/standing.json") {
      res.setHeader("Cache-Control", "public, max-age=300");
      sendJson(res, 200, service.getServiceDescriptor());
      return;
    }

    if (method === "GET" && pathname === "/llms.txt") {
      const text = service.getLlmsTxt();
      res.statusCode = 200;
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.setHeader("Cache-Control", "public, max-age=300");
      res.setHeader("Content-Length", Buffer.byteLength(text, "utf8"));
      res.end(text);
      return;
    }

    if (method === "GET" && pathname === "/v1/methodology") {
      sendJson(res, 200, service.getMethodology());
      return;
    }

    if (method === "GET" && pathname === "/v1/stats") {
      sendJson(res, 200, await service.getVerifiedStatsProof());
      return;
    }

    if (method === "POST" && pathname === "/v1/preflight") {
      const body = await readJsonBody(req);
      sendJson(res, 200, await service.preflight(body));
      return;
    }

    if (method === "POST" && pathname === "/v1/preflight/verify") {
      const body = await readJsonBody(req);
      sendJson(res, 200, service.verifyPreflightReceipt(body));
      return;
    }

    if (method === "POST" && pathname === "/v1/policy/evaluate") {
      const body = await readJsonBody(req);
      sendJson(res, 200, service.evaluatePolicy(body));
      return;
    }

    if (method === "POST" && pathname === "/v1/credential/verify") {
      const body = await readJsonBody(req);
      sendJson(res, 200, service.verifyCredentialPayload(body));
      return;
    }

    const credentialMatch = /^\/v1\/credential\/([^/]+)$/.exec(pathname);
    if (
      method === "GET" &&
      credentialMatch !== null &&
      credentialMatch[1] !== undefined
    ) {
      const agentId = decodePathSegment(credentialMatch[1]);
      sendJson(res, 200, await service.getCredential(agentId));
      return;
    }

    if (method === "GET" && pathname === "/v1/agents") {
      const queryObj: Record<string, string> = {};
      for (const [k, v] of parsedUrl.searchParams.entries()) {
        queryObj[k] = v;
      }
      sendJson(res, 200, service.listAgents(queryObj));
      return;
    }

    const agentScoreMatch = /^\/v1\/agents\/([^/]+)\/score$/.exec(pathname);
    if (method === "GET" && agentScoreMatch !== null && agentScoreMatch[1] !== undefined) {
      const agentId = decodePathSegment(agentScoreMatch[1]);
      const summary = await service.getAgentScore(agentId);
      sendJson(res, 200, summary);
      return;
    }

    const agentReportMatch = /^\/v1\/agents\/([^/]+)\/report$/.exec(pathname);
    if (method === "GET" && agentReportMatch !== null && agentReportMatch[1] !== undefined) {
      const agentId = decodePathSegment(agentReportMatch[1]);
      const paymentHeader = extractPaymentHeader(req);
      const resourceUrl = `${service.config.publicBaseUrl}/v1/agents/${encodeURIComponent(agentId)}/report`;
      const outcome = await service.getPaidAgentReport({
        identifier: agentId,
        paymentHeader,
        resourceUrl,
      });
      if (outcome.status === "payment_required") {
        sendJson(res, 402, outcome.challenge);
        return;
      }
      sendJson(res, 200, outcome.report);
      return;
    }

    const agentProfileMatch = /^\/v1\/agents\/([^/]+)$/.exec(pathname);
    if (method === "GET" && agentProfileMatch !== null && agentProfileMatch[1] !== undefined) {
      const agentId = decodePathSegment(agentProfileMatch[1]);
      const profile = await service.getAgentProfile(agentId);
      sendJson(res, 200, profile);
      return;
    }

    const reportPreviewMatch = /^\/v1\/reports\/([^/]+)\/preview$/.exec(pathname);
    if (method === "GET" && reportPreviewMatch !== null && reportPreviewMatch[1] !== undefined) {
      const reportId = decodePathSegment(reportPreviewMatch[1]);
      sendJson(res, 200, service.getReportPreview(reportId));
      return;
    }

    if (method === "POST" && pathname === "/v1/reports/verify") {
      const body = await readJsonBody(req);
      const candidate =
        typeof body === "object" && body !== null && "report" in body
          ? (body as { report: unknown }).report
          : body;
      sendJson(res, 200, service.verifyReportPayload(candidate));
      return;
    }

    const reportCheckMatch = /^\/v1\/reports\/([^/]+)\/check$/.exec(pathname);
    if (method === "POST" && reportCheckMatch !== null && reportCheckMatch[1] !== undefined) {
      const reportId = decodePathSegment(reportCheckMatch[1]);
      const body = await readJsonBody(req);
      sendJson(res, 201, await service.verifyAndRecordReportCheck(reportId, body));
      return;
    }

    const reportVerifyMatch = /^\/v1\/reports\/([^/]+)\/verify$/.exec(pathname);
    if (method === "POST" && reportVerifyMatch !== null && reportVerifyMatch[1] !== undefined) {
      const reportId = decodePathSegment(reportVerifyMatch[1]);
      const body = await readJsonBody(req);
      const candidate =
        typeof body === "object" && body !== null && "report" in body
          ? (body as { report: unknown }).report
          : body;
      sendJson(res, 200, service.verifyReportPayload(candidate, reportId));
      return;
    }

    const reportGetMatch = /^\/v1\/reports\/([^/]+)$/.exec(pathname);
    if (method === "GET" && reportGetMatch !== null && reportGetMatch[1] !== undefined) {
      const reportId = decodePathSegment(reportGetMatch[1]);
      const paymentHeader = extractPaymentHeader(req);
      const resourceUrl = `${service.config.publicBaseUrl}/v1/reports/${encodeURIComponent(reportId)}`;
      const outcome = await service.getPaidReportById({
        reportId,
        paymentHeader,
        resourceUrl,
      });
      if (outcome.status === "payment_required") {
        sendJson(res, 402, outcome.challenge);
        return;
      }
      sendJson(res, 200, outcome.report);
      return;
    }

    if (method === "POST" && pathname === "/v1/claim/handoff") {
      const created = service.claimHandoffs.create();
      sendJson(res, 201, created);
      return;
    }

    const claimHandoffMatch = /^\/v1\/claim\/handoff\/([^/]+)$/.exec(pathname);
    if (
      method === "GET" &&
      claimHandoffMatch !== null &&
      claimHandoffMatch[1] !== undefined
    ) {
      const handoffId = decodePathSegment(claimHandoffMatch[1]);
      const pollSecret = getHeader(req, "x-standing-handoff-secret");
      const polled = service.claimHandoffs.poll(handoffId, pollSecret);
      if (polled.status === "completed") {
        const cookieHeader = buildSessionCookieHeader(
          polled.sessionToken,
          isRequestHttps(req, service.config.publicBaseUrl)
        );
        res.setHeader("Set-Cookie", cookieHeader);
        sendJson(res, 200, {
          status: "completed",
          agentId: polled.agentId,
          address: polled.address,
          sessionExpiresAt: polled.sessionExpiresAt,
          sessionToken: polled.sessionToken,
        });
        return;
      }
      sendJson(res, 200, polled);
      return;
    }

    if (method === "POST" && pathname === "/v1/claim/nonce") {
      const body = await readJsonBody(req);
      const result = await service.createClaimNonce(body);
      sendJson(res, 200, result);
      return;
    }

    if (method === "POST" && pathname === "/v1/claim/verify") {
      const body = await readJsonBody(req);
      const rawAddress =
        typeof body === "object" &&
        body !== null &&
        "address" in body &&
        typeof (body as { address?: unknown }).address === "string"
          ? (body as { address: string }).address.toLowerCase()
          : null;

      if (rawAddress !== null) {
        const peek = limiters.claimByAddress.peek(rawAddress);
        if (!peek.allowed) {
          const retryAfterSec = Math.max(
            1,
            Math.ceil((peek.resetAtMs - Date.now()) / 1000)
          );
          res.setHeader("Retry-After", String(retryAfterSec));
          throw new StandingError(
            "RATE_LIMITED",
            "Daily claim limit reached for this address",
            { retryAfterSec }
          );
        }
      }

      const verified = await service.verifyClaim(body);
      limiters.claimByAddress.consume(verified.response.address);
      const cookieHeader = buildSessionCookieHeader(
        verified.sessionToken,
        isRequestHttps(req, service.config.publicBaseUrl)
      );
      res.setHeader("Set-Cookie", cookieHeader);
      sendJson(res, 200, verified.response);
      return;
    }

    if (method === "POST" && pathname === "/v1/fleet/register") {
      const principal = requireAuth(req, service);
      const body = await readJsonBody(req);
      const result = await service.registerFleetAgent(principal, body);
      sendJson(res, 201, result);
      return;
    }

    const principalCreditMatch = /^\/v1\/principals\/([^/]+)\/credit$/.exec(
      pathname
    );
    if (
      method === "GET" &&
      principalCreditMatch !== null &&
      principalCreditMatch[1] !== undefined
    ) {
      const address = decodePathSegment(principalCreditMatch[1]);
      sendJson(res, 200, service.getPrincipalCredit(address));
      return;
    }

    const principalFleetMatch = /^\/v1\/principals\/([^/]+)\/fleet$/.exec(pathname);
    if (
      method === "GET" &&
      principalFleetMatch !== null &&
      principalFleetMatch[1] !== undefined
    ) {
      const address = decodePathSegment(principalFleetMatch[1]);
      sendJson(res, 200, service.listPrincipalFleet(address));
      return;
    }

    const fleetAgentMatch = /^\/v1\/fleet\/([^/]+)$/.exec(pathname);
    if (method === "GET" && fleetAgentMatch !== null && fleetAgentMatch[1] !== undefined) {
      const agentKey = decodePathSegment(fleetAgentMatch[1]);
      sendJson(res, 200, service.getFleetAgent(agentKey));
      return;
    }

    if (method === "POST" && pathname === "/v1/watch") {
      const principal = requireAuth(req, service);
      const body = await readJsonBody(req);
      const entry = service.addWatch(principal.address, body);
      sendJson(res, 201, entry);
      return;
    }

    const deleteWatchMatch = /^\/v1\/watch\/([^/]+)$/.exec(pathname);
    if (
      method === "DELETE" &&
      deleteWatchMatch !== null &&
      deleteWatchMatch[1] !== undefined
    ) {
      const principal = requireAuth(req, service);
      const agentId = decodePathSegment(deleteWatchMatch[1]);
      sendJson(res, 200, service.removeWatch(principal.address, agentId));
      return;
    }

    if (method === "GET" && pathname === "/v1/watchlist") {
      const principal = requireAuth(req, service);
      sendJson(res, 200, {
        watcherAddress: principal.address,
        items: service.listWatchlist(principal.address),
      });
      return;
    }

    if (method === "GET" && pathname === "/v1/dashboard") {
      const principal = requireAuth(req, service);
      const dashboard = await service.getDashboard(principal);
      sendJson(res, 200, dashboard);
      return;
    }

    if (method === "POST" && pathname === "/v1/mandate") {
      const principal = requireAuth(req, service);
      const body = await readJsonBody(req);
      const result = await service.publishMandate(principal, body);
      sendJson(res, 200, result);
      return;
    }

    const badgeMatch = /^\/badge\/([^/]+)\.svg$/.exec(pathname);
    if (method === "GET" && badgeMatch !== null && badgeMatch[1] !== undefined) {
      const agentId = decodePathSegment(badgeMatch[1]);
      const summary = await service.getAgentScore(agentId);
      const svg = renderStandingBadgeSvg({
        agentId: summary.agentId,
        agentName: summary.agentName,
        score: summary.score,
        grade: summary.grade,
        perJobUsd: summary.exposureLimit.perJobUsd,
        confidence: summary.confidence,
      });
      const lastModified = new Date(summary.updatedAt).toUTCString();
      res.statusCode = 200;
      res.setHeader("Content-Type", "image/svg+xml; charset=utf-8");
      res.setHeader("Cache-Control", BADGE_CACHE_CONTROL);
      res.setHeader("Last-Modified", lastModified);
      res.setHeader("Content-Length", Buffer.byteLength(svg, "utf8"));
      res.end(svg);
      return;
    }

    throw new StandingError("NOT_FOUND", "Endpoint not found", {
      method,
      path: pathname,
    });
  } catch (err: unknown) {
    sendError(res, err);
  }
}
