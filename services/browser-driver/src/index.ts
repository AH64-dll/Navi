// Local HTTP JSON server for the Tier 2 Playwright browser driver.

import { chmodSync, existsSync, mkdirSync, unlinkSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  act,
  captureScreenshot,
  navigate,
  snapshot,
  type BrowserActionKind,
} from "./actions.ts";
import { blindFill, DomainPinError } from "./blind_fill.ts";
import {
  DriverHttpError,
  LeaseConflictError,
  LeaseManager,
  PlaywrightBrowserBackend,
  type LeaseMode,
} from "./leases.ts";

export interface DriverServerOptions {
  shutdownTimeoutMs?: number;
  authToken?: string;
  onShutdownComplete?: () => void;
}

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 5_000;

type JsonObject = Record<string, unknown>;

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireString(obj: JsonObject, field: string): string {
  const value = obj[field];
  if (typeof value !== "string") {
    throw new DriverHttpError(400, "invalid_field", `Field "${field}" must be a string`);
  }
  return value;
}

function optionalString(obj: JsonObject, field: string): string | undefined {
  const value = obj[field];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new DriverHttpError(400, "invalid_field", `Field "${field}" must be a string`);
  }
  return value;
}

function optionalNumber(obj: JsonObject, field: string): number | undefined {
  const value = obj[field];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new DriverHttpError(400, "invalid_field", `Field "${field}" must be a finite number`);
  }
  return value;
}

function parseLeaseMode(obj: JsonObject): LeaseMode {
  const mode = requireString(obj, "mode");
  if (mode !== "read" && mode !== "write") {
    throw new DriverHttpError(400, "invalid_mode", 'Field "mode" must be "read" or "write"');
  }
  return mode;
}

function parseActionKind(obj: JsonObject): BrowserActionKind {
  const action = requireString(obj, "action");
  if (action !== "click" && action !== "type" && action !== "press" && action !== "scroll") {
    throw new DriverHttpError(
      400,
      "invalid_action",
      'Field "action" must be one of "click", "type", "press", or "scroll"',
    );
  }
  return action;
}

async function readJsonBody(req: IncomingMessage): Promise<JsonObject> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer);
    totalBytes += buf.length;
    if (totalBytes > MAX_BODY_BYTES) {
      throw new DriverHttpError(413, "payload_too_large", "Request body exceeds 2 MiB limit");
    }
    chunks.push(buf);
  }

  if (totalBytes === 0) {
    return {};
  }

  const raw = Buffer.concat(chunks).toString("utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new DriverHttpError(400, "invalid_json", "Request body must be valid JSON");
  }
  if (!isJsonObject(parsed)) {
    throw new DriverHttpError(400, "invalid_json", "Request body must be a JSON object");
  }
  return parsed;
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  });
  res.end(body);
}

/** Creates the local HTTP JSON server wired to the given LeaseManager. */
export function createDriverServer(
  leaseManager: LeaseManager,
  options: DriverServerOptions = {},
): Server {
  const shutdownTimeoutMs = options.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
  const authToken = options.authToken?.trim() || "";

  const server = createServer((req, res) => {
    void handleRequest(req, res, server);
  });

  async function handleRequest(
    req: IncomingMessage,
    res: ServerResponse,
    httpServer: Server,
  ): Promise<void> {
    const method = req.method ?? "GET";
    const pathname = (req.url ?? "/").split("?")[0] ?? "/";

    // Defeat DNS rebinding & cross-site browser requests against loopback port 9229.
    const hostHeader = (req.headers.host ?? "").trim().toLowerCase();
    if (
      hostHeader &&
      !hostHeader.startsWith("127.0.0.1") &&
      !hostHeader.startsWith("localhost") &&
      !hostHeader.startsWith("[::1]")
    ) {
      sendJson(res, 403, { error: "forbidden_host", message: "Non-loopback Host header rejected" });
      return;
    }
    if (req.headers.origin) {
      sendJson(res, 403, { error: "forbidden_origin", message: "Cross-origin browser requests rejected" });
      return;
    }
    if (authToken && pathname !== "/health") {
      const provided = (req.headers.authorization ?? "").replace(/^Bearer\s+/i, "").trim();
      if (provided !== authToken) {
        sendJson(res, 401, { error: "unauthorized", message: "Missing or invalid driver bearer token" });
        return;
      }
    }

    try {
      if (pathname === "/health") {
        if (method !== "GET") {
          sendJson(res, 405, { error: "method_not_allowed", message: "Use GET for /health" });
          return;
        }
        const health = await leaseManager.getHealth();
        sendJson(res, 200, health);
        return;
      }

      if (method !== "POST") {
        sendJson(res, 405, { error: "method_not_allowed", message: `Use POST for ${pathname}` });
        return;
      }

      const body = await readJsonBody(req);

      switch (pathname) {
        case "/lease/acquire": {
          const result = await leaseManager.acquire({
            mode: parseLeaseMode(body),
            owner: requireString(body, "owner"),
            ttl_secs: optionalNumber(body, "ttl_secs"),
          });
          sendJson(res, 200, result);
          return;
        }

        case "/lease/release": {
          const leaseId = requireString(body, "lease_id");
          await leaseManager.release(leaseId);
          sendJson(res, 200, { ok: true, lease_id: leaseId });
          return;
        }

        case "/browser/navigate": {
          const lease = await leaseManager.getLease(requireString(body, "lease_id"));
          const result = await navigate(lease, { url: requireString(body, "url") });
          sendJson(res, 200, result);
          return;
        }

        case "/browser/snapshot": {
          const lease = await leaseManager.getLease(requireString(body, "lease_id"));
          const result = await snapshot(lease);
          sendJson(res, 200, result);
          return;
        }

        case "/browser/act": {
          const lease = await leaseManager.getLease(requireString(body, "lease_id"));
          const result = await act(lease, {
            action: parseActionKind(body),
            ref_id: optionalString(body, "ref_id"),
            selector: optionalString(body, "selector"),
            text: optionalString(body, "text"),
            key: optionalString(body, "key"),
            delta_x: optionalNumber(body, "delta_x"),
            delta_y: optionalNumber(body, "delta_y"),
          });
          sendJson(res, 200, result);
          return;
        }

        case "/browser/blind-fill": {
          const lease = await leaseManager.getLease(requireString(body, "lease_id"));
          const result = await blindFill(lease.page, {
            selector: requireString(body, "selector"),
            secret_value: requireString(body, "secret_value"),
            expected_domain: requireString(body, "expected_domain"),
          });
          sendJson(res, 200, result);
          return;
        }

        case "/browser/screenshot": {
          const lease = await leaseManager.getLease(requireString(body, "lease_id"));
          const result = await captureScreenshot(lease, {
            quality: optionalNumber(body, "quality"),
            maxBytes: optionalNumber(body, "max_bytes"),
          });
          sendJson(res, 200, result);
          return;
        }

        case "/shutdown": {
          // Close Chromium cleanly before replying so callers know profile cookies are flushed.
          await leaseManager.shutdown(shutdownTimeoutMs);
          sendJson(res, 200, { ok: true, shutdown: "completed" });
          httpServer.close(() => {
            options.onShutdownComplete?.();
          });
          return;
        }

        default: {
          sendJson(res, 404, { error: "not_found", message: `Unknown route: ${pathname}` });
          return;
        }
      }
    } catch (err: unknown) {
      if (err instanceof LeaseConflictError) {
        sendJson(res, err.statusCode, {
          error: err.code,
          message: err.message,
          holder: err.holder,
          expires_at: err.expiresAt,
        });
        return;
      }
      if (err instanceof DomainPinError) {
        sendJson(res, err.statusCode, {
          error: err.code,
          message: err.message,
          actual_domain: err.actualHostname,
          expected_domain: err.expectedHostname,
        });
        return;
      }
      if (err instanceof DriverHttpError) {
        sendJson(res, err.statusCode, {
          error: err.code,
          message: err.message,
        });
        return;
      }
      const message = err instanceof Error ? err.message : "Internal browser driver error";
      sendJson(res, 500, { error: "internal_error", message });
    }
  }

  return server;
}

function parseBoolEnv(raw: string | undefined, defaultValue: boolean): boolean {
  if (raw === undefined) {
    return defaultValue;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === "false" || normalized === "0" || normalized === "no") {
    return false;
  }
  if (normalized === "true" || normalized === "1" || normalized === "yes") {
    return true;
  }
  return defaultValue;
}

function parseIntEnv(raw: string | undefined, defaultValue: number): number {
  if (raw === undefined) {
    return defaultValue;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : defaultValue;
}

async function startCliServer(): Promise<void> {
  const host = process.env.HOST ?? "127.0.0.1";
  const port = parseIntEnv(process.env.PORT, 9229);
  const socketPath = process.env.BROWSER_DRIVER_SOCKET?.trim() || undefined;
  const profileDir = process.env.BROWSER_PROFILE_DIR ?? "/data/profile";
  const headless = parseBoolEnv(process.env.BROWSER_HEADLESS, true);
  const executablePath = process.env.CHROMIUM_EXECUTABLE_PATH?.trim() || undefined;
  const maxReadLeases = parseIntEnv(process.env.MAX_READ_LEASES, 16);
  const shutdownTimeoutMs = parseIntEnv(process.env.SHUTDOWN_TIMEOUT_MS, DEFAULT_SHUTDOWN_TIMEOUT_MS);

  mkdirSync(profileDir, { recursive: true });

  const backend = new PlaywrightBrowserBackend({
    profileDir,
    headless,
    executablePath,
  });
  const leaseManager = new LeaseManager(backend, { maxReadLeases });

  const cleanupSocket = (): void => {
    if (socketPath && existsSync(socketPath)) {
      try {
        unlinkSync(socketPath);
      } catch {
        // Ignore cleanup errors on shutdown.
      }
    }
  };

  let exiting = false;
  const finishExit = (): void => {
    if (exiting) {
      return;
    }
    exiting = true;
    cleanupSocket();
    process.exit(0);
  };

  const server = createDriverServer(leaseManager, {
    shutdownTimeoutMs,
    authToken: process.env.BROWSER_DRIVER_TOKEN,
    onShutdownComplete: finishExit,
  });

  const handleSignal = (signal: string): void => {
    process.stderr.write(`[browser-driver] received ${signal}, shutting down cleanly...\n`);
    void leaseManager
      .shutdown(shutdownTimeoutMs)
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        process.stderr.write(`[browser-driver] shutdown warning: ${msg}\n`);
      })
      .finally(() => {
        server.close(() => {
          finishExit();
        });
        setTimeout(() => finishExit(), 500).unref();
      });
  };

  process.on("SIGINT", () => handleSignal("SIGINT"));
  process.on("SIGTERM", () => handleSignal("SIGTERM"));

  if (socketPath) {
    mkdirSync(dirname(socketPath), { recursive: true });
    cleanupSocket();
    server.listen(socketPath, () => {
      chmodSync(socketPath, 0o600);
      process.stderr.write(
        `[browser-driver] listening on unix://${socketPath} (headless=${headless}, profile=${profileDir})\n`,
      );
    });
  } else {
    server.listen(port, host, () => {
      process.stderr.write(
        `[browser-driver] listening on http://${host}:${port} (headless=${headless}, profile=${profileDir})\n`,
      );
    });
  }
}

const currentFile = fileURLToPath(import.meta.url);
const entryArg = process.argv[1] ? resolve(process.argv[1]) : "";
if (entryArg === currentFile) {
  void startCliServer();
}
