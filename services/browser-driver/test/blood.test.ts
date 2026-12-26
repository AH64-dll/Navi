import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { PlaywrightBrowserBackend } from "../src/leases.ts";

test("Blood Browser isolates reads and restores the writer cookie", {
  skip: !process.env.BLOOD_BROWSER_BIN, timeout: 30000,
}, async () => {
  const profileDir = await mkdtemp(join(tmpdir(), "navi-blood-"));
  const backend = new PlaywrightBrowserBackend({
    profileDir, executablePath: process.env.BLOOD_BROWSER_BIN, headless: true,
  });
  try {
    for (const [i, mode] of (["write", "read", "write"] as const).entries()) {
      const session = await backend.openSession(mode);
      const page = session.page as unknown as Page;
      await page.route("**/*", route => route.fulfill({
        contentType: "text/html", body: "<title>Sample</title><button>Save</button>",
      }));
      await page.goto("https://fixture.invalid/");
      assert.equal(await page.title(), "Sample");
      const snapshot = await session.page.ariaSnapshot({ mode: "ai" });
      const ref = snapshot.match(/button "Save".*?\[ref=([^\]]+)\]/)?.[1];
      assert.ok(ref, snapshot);
      await page.evaluate("document.querySelector('button').onclick=()=>document.title='Saved'");
      await session.page.getByRef(ref).click({ timeout: 4000 });
      assert.equal(await page.title(), "Saved");
      const png = await session.page.screenshot({ type: "png" });
      assert.equal(png.subarray(1, 4).toString(), "PNG");
      const cookie = await page.evaluate("document.cookie");
      if (mode === "read") {
        assert.equal(cookie, "");
      } else if (i === 2) {
        assert.equal(cookie, "probe=1");
      } else {
        await page.evaluate("document.cookie='probe=1; Max-Age=300'");
        assert.equal(await page.evaluate("document.cookie"), "probe=1");
      }
      await session.release();
      if (mode === "read") await backend.close(5000);
    }
  } finally {
    await backend.close(5000);
    await rm(profileDir, { recursive: true, force: true });
  }
});
