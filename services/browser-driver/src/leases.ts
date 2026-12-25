// Single-Chromium lease manager enforcing 1 Write Lease + N Read Leases.

import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";

export type LeaseMode = "read" | "write";

export interface AcquireLeaseInput {
  mode: LeaseMode;
  owner: string;
  ttl_secs?: number;
}

export interface AcquireLeaseResult {
  lease_id: string;
  mode: LeaseMode;
  expires_at: string;
}

export interface HealthStatus {
  ok: boolean;
  active_leases: number;
  write_lease_holder: string | null;
  uptime_secs: number;
}

export interface DriverLocator {
  first(): DriverLocator;
  click(options?: { timeout?: number }): Promise<void>;
  fill(value: string, options?: { timeout?: number }): Promise<void>;
  press(key: string, options?: { timeout?: number }): Promise<void>;
  scrollIntoViewIfNeeded(options?: { timeout?: number }): Promise<void>;
}

export interface DriverPage {
  url(): string;
  title(): Promise<string>;
  goto(
    url: string,
    options?: {
      waitUntil?: "load" | "domcontentloaded" | "networkidle" | "commit";
      timeout?: number;
    },
  ): Promise<unknown>;
  ariaSnapshot(options?: { mode?: "ai" | "default"; timeout?: number }): Promise<string>;
  getByRef(ref: string): DriverLocator;
  locator(selector: string): DriverLocator;
  keyboard: {
    press(key: string, options?: { delay?: number }): Promise<void>;
  };
  mouse: {
    wheel(deltaX: number, deltaY: number): Promise<void>;
  };
  screenshot(options?: {
    type?: "jpeg" | "png";
    quality?: number;
    fullPage?: boolean;
    timeout?: number;
  }): Promise<Buffer>;
  close(): Promise<void>;
  isClosed(): boolean;
}

export interface BrowserSessionHandle {
  page: DriverPage;
  release(): Promise<void>;
}

export interface BrowserBackend {
  openSession(mode: LeaseMode): Promise<BrowserSessionHandle>;
  close(timeoutMs: number): Promise<void>;
}

export interface ActiveLease {
  readonly id: string;
  readonly mode: LeaseMode;
  readonly owner: string;
  readonly acquiredAt: number;
  readonly expiresAt: number;
  readonly page: DriverPage;
  readonly releaseHandle: () => Promise<void>;
  knownRefs: Set<string>;
}

export interface LeaseManagerOptions {
  maxReadLeases?: number;
  defaultTtlSecs?: number;
  minTtlSecs?: number;
  maxTtlSecs?: number;
  now?: () => number;
  reapIntervalMs?: number;
}

export class DriverHttpError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = "DriverHttpError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export class LeaseConflictError extends DriverHttpError {
  readonly holder: string;
  readonly expiresAt: string;

  constructor(holder: string, expiresAtMs: number) {
    const iso = new Date(expiresAtMs).toISOString();
    super(409, "write_lease_held", `Write lease is already held by "${holder}" until ${iso}`);
    this.name = "LeaseConflictError";
    this.holder = holder;
    this.expiresAt = iso;
  }
}

export class LeaseNotFoundError extends DriverHttpError {
  constructor(leaseId: string) {
    super(404, "lease_not_found", `Lease "${leaseId}" does not exist or has expired`);
    this.name = "LeaseNotFoundError";
  }
}

export interface PlaywrightBackendOptions {
  profileDir: string;
  headless: boolean;
  executablePath?: string;
  viewport?: { width: number; height: number };
}

const DEFAULT_VIEWPORT = { width: 1280, height: 800 };

const CHROMIUM_CANDIDATE_PATHS = [
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/google-chrome",
];

function detectChromiumExecutable(): string | undefined {
  for (const candidate of CHROMIUM_CANDIDATE_PATHS) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

/** Shared single-Chromium backend: persistent context for writes, ephemeral contexts for reads. */
export class PlaywrightBrowserBackend implements BrowserBackend {
  private readonly profileDir: string;
  private readonly headless: boolean;
  private readonly executablePath: string | undefined;
  private readonly viewport: { width: number; height: number };

  private persistentContext: BrowserContext | null = null;
  private launchPromise: Promise<BrowserContext> | null = null;
  private anchorPage: Page | null = null;

  constructor(options: PlaywrightBackendOptions) {
    this.profileDir = options.profileDir;
    this.headless = options.headless;
    this.executablePath = options.executablePath ?? detectChromiumExecutable();
    this.viewport = options.viewport ?? DEFAULT_VIEWPORT;
  }

  private async ensurePersistentContext(): Promise<BrowserContext> {
    if (this.persistentContext) {
      return this.persistentContext;
    }
    if (!this.launchPromise) {
      this.launchPromise = this.launch().catch((err: unknown) => {
        this.launchPromise = null;
        throw err;
      });
    }
    return this.launchPromise;
  }

  private async launch(): Promise<BrowserContext> {
    const context = await chromium.launchPersistentContext(this.profileDir, {
      headless: this.headless,
      executablePath: this.executablePath,
      viewport: this.viewport,
      args: [
        "--no-sandbox",
        "--disable-dev-shm-usage",
        "--disable-gpu",
        "--disable-background-networking",
        "--disable-default-apps",
        "--no-first-run",
      ],
    });

    // Keep one anchor tab open so closing a write lease page never terminates Chromium.
    const existingPages = context.pages();
    this.anchorPage = existingPages[0] ?? (await context.newPage());
    this.persistentContext = context;

    context.on("close", () => {
      if (this.persistentContext === context) {
        this.persistentContext = null;
        this.launchPromise = null;
        this.anchorPage = null;
      }
    });

    return context;
  }

  async openSession(mode: LeaseMode): Promise<BrowserSessionHandle> {
    const persistent = await this.ensurePersistentContext();

    if (mode === "write") {
      // Ensure anchor page exists so closing the write page keeps Chromium alive.
      if (!this.anchorPage || this.anchorPage.isClosed()) {
        this.anchorPage = await persistent.newPage();
      }
      const page = await persistent.newPage();
      return {
        page,
        release: async () => {
          if (!page.isClosed()) {
            await page.close();
          }
        },
      };
    }

    // Read leases use an isolated incognito BrowserContext inside the same Chromium binary.
    const browser: Browser | null = persistent.browser();
    if (browser) {
      const readContext = await browser.newContext({ viewport: this.viewport });
      const page = await readContext.newPage();
      return {
        page,
        release: async () => {
          if (!page.isClosed()) {
            await page.close().catch(() => {});
          }
          await readContext.close();
        },
      };
    }

    const fallbackPage = await persistent.newPage();
    return {
      page: fallbackPage,
      release: async () => {
        if (!fallbackPage.isClosed()) {
          await fallbackPage.close();
        }
      },
    };
  }

  async close(timeoutMs: number): Promise<void> {
    const context = this.persistentContext;
    if (!context) {
      return;
    }

    const browser = context.browser();
    this.persistentContext = null;
    this.launchPromise = null;
    this.anchorPage = null;

    const closeTask = (async () => {
      await context.close();
      if (browser && browser.isConnected()) {
        await browser.close();
      }
    })();

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutTask = new Promise<void>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`Browser shutdown timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      timer.unref();
    });

    try {
      await Promise.race([closeTask, timeoutTask]);
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }
}

const DEFAULT_MAX_READ_LEASES = 16;
const DEFAULT_TTL_SECS = 300;
const DEFAULT_MIN_TTL_SECS = 5;
const DEFAULT_MAX_TTL_SECS = 3600;
const DEFAULT_REAP_INTERVAL_MS = 15_000;

/** Coordinates 1 exclusive Write Lease and N concurrent Read Leases over a shared browser backend. */
export class LeaseManager {
  private readonly backend: BrowserBackend;
  private readonly maxReadLeases: number;
  private readonly defaultTtlSecs: number;
  private readonly minTtlSecs: number;
  private readonly maxTtlSecs: number;
  private readonly now: () => number;
  private readonly startedAt: number;

  private readonly leases = new Map<string, ActiveLease>();
  private writeLeaseId: string | null = null;
  private writeLeasePendingOwner: string | null = null;
  private pendingReadLeases = 0;
  private shuttingDown = false;
  private readonly reapTimer: ReturnType<typeof setInterval> | null;

  constructor(backend: BrowserBackend, options: LeaseManagerOptions = {}) {
    this.backend = backend;
    this.maxReadLeases = options.maxReadLeases ?? DEFAULT_MAX_READ_LEASES;
    this.defaultTtlSecs = options.defaultTtlSecs ?? DEFAULT_TTL_SECS;
    this.minTtlSecs = options.minTtlSecs ?? DEFAULT_MIN_TTL_SECS;
    this.maxTtlSecs = options.maxTtlSecs ?? DEFAULT_MAX_TTL_SECS;
    this.now = options.now ?? (() => Date.now());
    this.startedAt = this.now();

    const reapIntervalMs = options.reapIntervalMs ?? DEFAULT_REAP_INTERVAL_MS;
    if (reapIntervalMs > 0) {
      this.reapTimer = setInterval(() => {
        void this.reapExpired();
      }, reapIntervalMs);
      this.reapTimer.unref();
    } else {
      this.reapTimer = null;
    }
  }

  /** Acquires a write lease (exclusive) or read lease (shared up to maxReadLeases). */
  async acquire(input: AcquireLeaseInput): Promise<AcquireLeaseResult> {
    if (this.shuttingDown) {
      throw new DriverHttpError(503, "shutting_down", "Browser driver is shutting down");
    }

    const owner = input.owner.trim();
    if (owner.length === 0) {
      throw new DriverHttpError(400, "invalid_owner", "owner must be a non-empty string");
    }

    if (input.mode !== "read" && input.mode !== "write") {
      throw new DriverHttpError(400, "invalid_mode", 'mode must be "read" or "write"');
    }

    const ttlSecs = this.resolveTtlSecs(input.ttl_secs);

    await this.reapExpired();

    if (input.mode === "write") {
      if (this.writeLeaseId !== null) {
        const existing = this.leases.get(this.writeLeaseId);
        if (existing) {
          throw new LeaseConflictError(existing.owner, existing.expiresAt);
        }
        this.writeLeaseId = null;
      }
      if (this.writeLeasePendingOwner !== null) {
        throw new LeaseConflictError(this.writeLeasePendingOwner, this.now() + ttlSecs * 1000);
      }
      // Reserve the write slot synchronously before awaiting backend session launch.
      this.writeLeasePendingOwner = owner;
    } else {
      const activeReadCount = this.countReadLeases() + this.pendingReadLeases;
      if (activeReadCount >= this.maxReadLeases) {
        throw new DriverHttpError(
          429,
          "read_lease_limit",
          `Maximum concurrent read leases (${this.maxReadLeases}) reached`,
        );
      }
      this.pendingReadLeases += 1;
    }

    let handle: BrowserSessionHandle;
    try {
      handle = await this.backend.openSession(input.mode);
    } catch (err) {
      if (input.mode === "write" && this.writeLeasePendingOwner === owner) {
        this.writeLeasePendingOwner = null;
      } else if (input.mode === "read") {
        this.pendingReadLeases = Math.max(0, this.pendingReadLeases - 1);
      }
      throw err;
    }
    if (input.mode === "read") {
      this.pendingReadLeases = Math.max(0, this.pendingReadLeases - 1);
    }

    const nowMs = this.now();
    const id = `lease_${randomUUID().replaceAll("-", "")}`;
    const expiresAt = nowMs + ttlSecs * 1000;

    const lease: ActiveLease = {
      id,
      mode: input.mode,
      owner,
      acquiredAt: nowMs,
      expiresAt,
      page: handle.page,
      releaseHandle: handle.release,
      knownRefs: new Set(),
    };

    if (input.mode === "write") {
      this.writeLeasePendingOwner = null;
      this.writeLeaseId = id;
    }

    // If shutdown started while awaiting Chromium launch, immediately tear down the new session.
    if (this.shuttingDown) {
      if (this.writeLeaseId === id) {
        this.writeLeaseId = null;
      }
      await handle.release().catch(() => {});
      throw new DriverHttpError(503, "shutting_down", "Browser driver is shutting down");
    }

    this.leases.set(id, lease);

    return {
      lease_id: id,
      mode: lease.mode,
      expires_at: new Date(expiresAt).toISOString(),
    };
  }

  /** Releases a lease and closes its page/context cleanly. */
  async release(leaseId: string): Promise<void> {
    const lease = this.leases.get(leaseId);
    if (!lease) {
      throw new LeaseNotFoundError(leaseId);
    }
    this.leases.delete(leaseId);
    if (this.writeLeaseId === leaseId) {
      this.writeLeaseId = null;
    }
    await lease.releaseHandle();
  }

  /** Returns an active non-expired lease or throws LeaseNotFoundError. */
  async getLease(leaseId: string): Promise<ActiveLease> {
    const lease = this.leases.get(leaseId);
    if (!lease) {
      throw new LeaseNotFoundError(leaseId);
    }
    if (lease.expiresAt <= this.now()) {
      await this.evictLease(lease);
      throw new LeaseNotFoundError(leaseId);
    }
    return lease;
  }

  /** Returns current driver health and active lease metrics. */
  async getHealth(): Promise<HealthStatus> {
    await this.reapExpired();
    const writeLease = this.writeLeaseId ? this.leases.get(this.writeLeaseId) : undefined;
    return {
      ok: !this.shuttingDown,
      active_leases: this.leases.size,
      write_lease_holder: writeLease ? writeLease.owner : null,
      uptime_secs: Math.max(0, Math.floor((this.now() - this.startedAt) / 1000)),
    };
  }

  /** Reaps all expired leases and closes their underlying browser resources. */
  async reapExpired(): Promise<number> {
    const nowMs = this.now();
    const expired: ActiveLease[] = [];
    for (const lease of this.leases.values()) {
      if (lease.expiresAt <= nowMs) {
        expired.push(lease);
      }
    }
    for (const lease of expired) {
      await this.evictLease(lease);
    }
    return expired.length;
  }

  /** Gracefully releases all leases and closes the browser backend within timeoutMs. */
  async shutdown(timeoutMs = 5_000): Promise<void> {
    this.shuttingDown = true;
    if (this.reapTimer) {
      clearInterval(this.reapTimer);
    }

    const active = Array.from(this.leases.values());
    this.leases.clear();
    this.writeLeaseId = null;
    this.writeLeasePendingOwner = null;

    await Promise.allSettled(active.map((lease) => lease.releaseHandle()));
    await this.backend.close(timeoutMs);
  }

  private async evictLease(lease: ActiveLease): Promise<void> {
    if (!this.leases.delete(lease.id)) {
      return;
    }
    if (this.writeLeaseId === lease.id) {
      this.writeLeaseId = null;
    }
    await lease.releaseHandle().catch(() => {});
  }

  private countReadLeases(): number {
    let count = 0;
    for (const lease of this.leases.values()) {
      if (lease.mode === "read") {
        count += 1;
      }
    }
    return count;
  }

  private resolveTtlSecs(ttlSecs: number | undefined): number {
    if (ttlSecs === undefined) {
      return this.defaultTtlSecs;
    }
    if (!Number.isFinite(ttlSecs) || ttlSecs <= 0) {
      throw new DriverHttpError(400, "invalid_ttl", "ttl_secs must be a positive number");
    }
    return Math.min(this.maxTtlSecs, Math.max(this.minTtlSecs, Math.floor(ttlSecs)));
  }
}
