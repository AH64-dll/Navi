// Unit and HTTP tests for lease exclusivity (1 write / N read), domain pinning, and actions.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AddressInfo } from "node:net";

import { parseAriaSnapshot } from "../src/actions.ts";
import { blindFill, DomainPinError, verifyDomainPin } from "../src/blind_fill.ts";
import { createDriverServer } from "../src/index.ts";
import {
  LeaseConflictError,
  LeaseManager,
  type BrowserBackend,
  type BrowserSessionHandle,
  type DriverLocator,
  type DriverPage,
  type LeaseMode,
} from "../src/leases.ts";

interface MockPageState {
  currentUrl: string;
  currentTitle: string;
  ariaTree: string;
  filledCalls: Array<{ target: string; value: string }>;
  clickedTargets: string[];
  pressedKeys: string[];
  scrolledDelta: Array<{ x: number; y: number }>;
  fillError: Error | null;
  screenshotSizeByQuality: Map<number, number>;
  closed: boolean;
}

function createMockPage(initialUrl = "about:blank"): { page: DriverPage; state: MockPageState } {
  const state: MockPageState = {
    currentUrl: initialUrl,
    currentTitle: "Mock Page",
    ariaTree: [
      "- main:",
      '  - heading "Login" [level=1] [ref=e1]',
      '  - textbox "Email" [ref=e2]',
      '  - button "Sign In" [ref=e3]',
      '  - link "Forgot password" [ref=e4]',
      '  - checkbox "Remember me" [checked] [ref=e5]',
      '  - button "Disabled Submit" [disabled] [ref=e6]',
    ].join("\n"),
    filledCalls: [],
    clickedTargets: [],
    pressedKeys: [],
    scrolledDelta: [],
    fillError: null,
    screenshotSizeByQuality: new Map(),
    closed: false,
  };

  const makeLocator = (target: string): DriverLocator => {
    const locator: DriverLocator = {
      first: () => locator,
      click: async () => {
        state.clickedTargets.push(target);
      },
      fill: async (value: string) => {
        if (state.fillError) {
          throw state.fillError;
        }
        state.filledCalls.push({ target, value });
      },
      press: async (key: string) => {
        state.pressedKeys.push(`${target}:${key}`);
      },
      scrollIntoViewIfNeeded: async () => {
        state.scrolledDelta.push({ x: 0, y: 0 });
      },
    };
    return locator;
  };

  const page: DriverPage = {
    url: () => state.currentUrl,
    title: async () => state.currentTitle,
    goto: async (url: string) => {
      state.currentUrl = url;
    },
    ariaSnapshot: async () => state.ariaTree,
    getByRef: (ref: string) => makeLocator(`ref:${ref}`),
    locator: (selector: string) => makeLocator(`css:${selector}`),
    keyboard: {
      press: async (key: string) => {
        state.pressedKeys.push(`keyboard:${key}`);
      },
    },
    mouse: {
      wheel: async (deltaX: number, deltaY: number) => {
        state.scrolledDelta.push({ x: deltaX, y: deltaY });
      },
    },
    screenshot: async (options) => {
      const quality = options?.quality ?? 70;
      const size = state.screenshotSizeByQuality.get(quality) ?? 2048;
      return Buffer.alloc(size, 0xaa);
    },
    close: async () => {
      state.closed = true;
    },
    isClosed: () => state.closed,
  };

  return { page, state };
}

class MockBrowserBackend implements BrowserBackend {
  opened: Array<{ mode: LeaseMode; state: MockPageState; released: boolean }> = [];
  closedWithTimeoutMs: number | null = null;
  openDelayMs = 0;

  async openSession(mode: LeaseMode): Promise<BrowserSessionHandle> {
    if (this.openDelayMs > 0) {
      await new Promise((r) => setTimeout(r, this.openDelayMs));
    }
    const { page, state } = createMockPage();
    const record = { mode, state, released: false };
    this.opened.push(record);
    return {
      page,
      release: async () => {
        record.released = true;
        await page.close();
      },
    };
  }

  async close(timeoutMs: number): Promise<void> {
    this.closedWithTimeoutMs = timeoutMs;
  }
}

describe("LeaseManager: 1 Write Lease + N Read Leases", () => {
  it("allows 1 exclusive write lease alongside N concurrent read leases", async () => {
    const backend = new MockBrowserBackend();
    const manager = new LeaseManager(backend, { maxReadLeases: 4, reapIntervalMs: 0 });

    const write1 = await manager.acquire({ mode: "write", owner: "agent-alpha" });
    assert.equal(write1.mode, "write");

    await assert.rejects(
      () => manager.acquire({ mode: "write", owner: "agent-beta" }),
      (err: unknown) => {
        assert.ok(err instanceof LeaseConflictError);
        assert.equal(err.statusCode, 409);
        assert.equal(err.holder, "agent-alpha");
        return true;
      },
    );

    const read1 = await manager.acquire({ mode: "read", owner: "reader-1" });
    const read2 = await manager.acquire({ mode: "read", owner: "reader-2" });
    const read3 = await manager.acquire({ mode: "read", owner: "reader-3" });
    assert.equal(read1.mode, "read");
    assert.equal(read2.mode, "read");
    assert.equal(read3.mode, "read");

    const health = await manager.getHealth();
    assert.equal(health.ok, true);
    assert.equal(health.active_leases, 4);
    assert.equal(health.write_lease_holder, "agent-alpha");

    await manager.release(write1.lease_id);
    assert.equal(backend.opened[0]?.released, true);

    const write2 = await manager.acquire({ mode: "write", owner: "agent-beta" });
    assert.equal(write2.mode, "write");
    const health2 = await manager.getHealth();
    assert.equal(health2.write_lease_holder, "agent-beta");

    await manager.release(read1.lease_id);
    await manager.release(read2.lease_id);
    await manager.release(read3.lease_id);
    await manager.release(write2.lease_id);

    assert.equal((await manager.getHealth()).active_leases, 0);
    assert.ok(backend.opened.every((item) => item.released));
  });

  it("prevents concurrent async write acquire races", async () => {
    const backend = new MockBrowserBackend();
    backend.openDelayMs = 20;
    const manager = new LeaseManager(backend, { reapIntervalMs: 0 });

    const results = await Promise.allSettled([
      manager.acquire({ mode: "write", owner: "racer-1" }),
      manager.acquire({ mode: "write", owner: "racer-2" }),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.ok(rejected[0]?.reason instanceof LeaseConflictError);
  });

  it("reaps expired write leases so future writers are not blocked", async () => {
    let clock = 1_000_000;
    const backend = new MockBrowserBackend();
    const manager = new LeaseManager(backend, {
      now: () => clock,
      reapIntervalMs: 0,
    });

    const first = await manager.acquire({ mode: "write", owner: "agent-1", ttl_secs: 10 });
    assert.equal((await manager.getHealth()).write_lease_holder, "agent-1");

    clock += 11_000;

    const second = await manager.acquire({ mode: "write", owner: "agent-2", ttl_secs: 30 });
    assert.notEqual(second.lease_id, first.lease_id);
    assert.equal(backend.opened[0]?.released, true);
    assert.equal((await manager.getHealth()).write_lease_holder, "agent-2");
  });

  it("enforces maxReadLeases cap", async () => {
    const backend = new MockBrowserBackend();
    const manager = new LeaseManager(backend, { maxReadLeases: 2, reapIntervalMs: 0 });

    await manager.acquire({ mode: "read", owner: "r1" });
    await manager.acquire({ mode: "read", owner: "r2" });

    await assert.rejects(
      () => manager.acquire({ mode: "read", owner: "r3" }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /Maximum concurrent read leases/);
        return true;
      },
    );
  });
});

describe("blind_fill: domain pinning and secret hygiene", () => {
  it("accepts exact hostname match (case-insensitive, ignoring port/path)", () => {
    const ok1 = verifyDomainPin("https://login.example.com/oauth/authorize?x=1", "login.example.com");
    assert.equal(ok1.ok, true);
    if (ok1.ok) {
      assert.equal(ok1.actualHostname, "login.example.com");
    }

    const ok2 = verifyDomainPin("https://LOGIN.Example.COM:8443/path", "login.example.com.");
    assert.equal(ok2.ok, true);
  });

  it("rejects subdomain, suffix, prefix, non-HTTP protocols, and malformed domains", () => {
    const cases: Array<[string, string]> = [
      ["https://evil.example.com/login", "example.com"],
      ["https://example.com.evil.com/login", "example.com"],
      ["https://myexample.com/login", "example.com"],
      ["about:blank", "example.com"],
      ["file:///etc/passwd", "example.com"],
      ["javascript:alert(1)", "example.com"],
      ["https://example.com/login", "*.example.com"],
      ["https://example.com/login", "https://example.com"],
      ["https://example.com/login", "example.com/login"],
      ["https://example.com/login", "example.com:443"],
      ["https://example.com/login", ".example.com"],
    ];

    for (const [url, expected] of cases) {
      const check = verifyDomainPin(url, expected);
      assert.equal(check.ok, false, `Expected mismatch for url=${url} expected=${expected}`);
    }
  });

  it("fills on pinned domain without returning secret, and blocks mismatched domains", async () => {
    const secret = "s3cr3t-v4ult-token-999";
    const { page, state } = createMockPage("https://vault.example.com/signin");

    const res = await blindFill(page, {
      selector: "#password",
      secret_value: secret,
      expected_domain: "vault.example.com",
    });
    assert.equal(res.ok, true);
    assert.equal(res.domain, "vault.example.com");
    assert.equal(JSON.stringify(res).includes(secret), false);
    assert.deepEqual(state.filledCalls, [{ target: "css:#password", value: secret }]);

    state.currentUrl = "https://phishing.example.com/signin";
    await assert.rejects(
      () =>
        blindFill(page, {
          selector: "#password",
          secret_value: secret,
          expected_domain: "vault.example.com",
        }),
      (err: unknown) => {
        assert.ok(err instanceof DomainPinError);
        assert.equal(err.statusCode, 403);
        assert.equal(err.message.includes(secret), false);
        return true;
      },
    );
    assert.equal(state.filledCalls.length, 1);
  });

  it("redacts secret value if Playwright fill error message echoes it", async () => {
    const secret = "top-secret-password-xyz";
    const { page, state } = createMockPage("https://bank.example.com/login");
    state.fillError = new Error(`Failed while typing "${secret}" into #pwd`);

    await assert.rejects(
      () =>
        blindFill(page, {
          selector: "#pwd",
          secret_value: secret,
          expected_domain: "bank.example.com",
        }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.equal(err.message.includes(secret), false);
        assert.equal(err.message.includes("[REDACTED]"), true);
        return true;
      },
    );
  });
});

describe("parseAriaSnapshot: deterministic interactive refs", () => {
  it("extracts interactive elements and all refs cleanly", () => {
    const tree = [
      "- main:",
      '  - heading "Welcome" [level=1] [ref=e1]',
      '  - textbox "Email" [ref=e2]',
      '  - button "Sign In" [ref=e3]',
      '  - checkbox "Stay signed in" [checked] [ref=e4]',
      '  - button "Delete" [disabled] [ref=e5]',
    ].join("\n");

    const { elements, allRefs } = parseAriaSnapshot(tree);
    assert.deepEqual(Array.from(allRefs), ["e1", "e2", "e3", "e4", "e5"]);
    assert.deepEqual(elements, [
      { ref_id: "e2", role: "textbox", name: "Email" },
      { ref_id: "e3", role: "button", name: "Sign In" },
      { ref_id: "e4", role: "checkbox", name: "Stay signed in", checked: true },
      { ref_id: "e5", role: "button", name: "Delete", disabled: true },
    ]);
  });
});

describe("HTTP JSON server integration", () => {
  it("handles health, lease conflict (409), snapshot/act, blind-fill (403/200), screenshot, and shutdown", async () => {
    const backend = new MockBrowserBackend();
    const manager = new LeaseManager(backend, { reapIntervalMs: 0 });
    const server = createDriverServer(manager, { shutdownTimeoutMs: 5_000 });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const post = async (path: string, body: unknown) => {
      const res = await fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: res.status, text: await res.text() };
    };

    try {
      const health0 = await fetch(`${baseUrl}/health`);
      assert.equal(health0.status, 200);
      const h0 = (await health0.json()) as Record<string, unknown>;
      assert.equal(h0.ok, true);
      assert.equal(h0.active_leases, 0);
      assert.equal(h0.write_lease_holder, null);

      // Acquire write lease
      const acqW1 = await post("/lease/acquire", { mode: "write", owner: "writer-1" });
      assert.equal(acqW1.status, 200);
      const w1 = JSON.parse(acqW1.text) as { lease_id: string };

      // Second write lease returns 409 Conflict
      const acqW2 = await post("/lease/acquire", { mode: "write", owner: "writer-2" });
      assert.equal(acqW2.status, 409);

      // Concurrent read lease succeeds
      const acqR1 = await post("/lease/acquire", { mode: "read", owner: "reader-1" });
      assert.equal(acqR1.status, 200);
      const r1 = JSON.parse(acqR1.text) as { lease_id: string };

      // Navigate + snapshot + act
      const nav = await post("/browser/navigate", {
        lease_id: w1.lease_id,
        url: "https://app.example.com/login",
      });
      assert.equal(nav.status, 200);

      const snap = await post("/browser/snapshot", { lease_id: w1.lease_id });
      assert.equal(snap.status, 200);
      const snapJson = JSON.parse(snap.text) as { elements: Array<{ ref_id: string }> };
      assert.ok(snapJson.elements.some((el) => el.ref_id === "e3"));

      const click = await post("/browser/act", {
        lease_id: w1.lease_id,
        action: "click",
        ref_id: "e3",
      });
      assert.equal(click.status, 200);
      assert.deepEqual(backend.opened[0]?.state.clickedTargets, ["ref:e3"]);

      // Blind-fill domain mismatch -> 403
      const secret = "ultra-secret-token-42";
      const badFill = await post("/browser/blind-fill", {
        lease_id: w1.lease_id,
        selector: "#token",
        secret_value: secret,
        expected_domain: "other.example.com",
      });
      assert.equal(badFill.status, 403);
      assert.equal(badFill.text.includes(secret), false);

      // Blind-fill domain match -> 200 without echoing secret
      const goodFill = await post("/browser/blind-fill", {
        lease_id: w1.lease_id,
        selector: "#token",
        secret_value: secret,
        expected_domain: "app.example.com",
      });
      assert.equal(goodFill.status, 200);
      assert.equal(goodFill.text.includes(secret), false);

      // Bounded screenshot (first quality too large -> steps down to quality 45)
      backend.opened[0]?.state.screenshotSizeByQuality.set(70, 900_000);
      backend.opened[0]?.state.screenshotSizeByQuality.set(45, 120_000);
      const shot = await post("/browser/screenshot", { lease_id: w1.lease_id });
      assert.equal(shot.status, 200);
      const shotJson = JSON.parse(shot.text) as { mime_type: string; quality: number; bytes: number };
      assert.equal(shotJson.mime_type, "image/jpeg");
      assert.equal(shotJson.quality, 45);
      assert.equal(shotJson.bytes, 120_000);

      // Release read lease
      const rel = await post("/lease/release", { lease_id: r1.lease_id });
      assert.equal(rel.status, 200);

      // Graceful shutdown flushes browser with 5s timeout
      const shut = await post("/shutdown", {});
      assert.equal(shut.status, 200);
      assert.equal(backend.closedWithTimeoutMs, 5_000);
    } finally {
      server.close();
    }
  });
});
