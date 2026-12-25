// Browser navigation, accessibility snapshots with deterministic refs, actions, and bounded screenshots.

import { DriverHttpError, type ActiveLease, type DriverLocator } from "./leases.ts";

export interface NavigateInput {
  url: string;
}

export interface NavigateResult {
  ok: true;
  url: string;
  title: string;
}

export interface InteractiveElement {
  ref_id: string;
  role: string;
  name: string;
  disabled?: boolean;
  checked?: boolean;
  expanded?: boolean;
}

export interface SnapshotResult {
  ok: true;
  url: string;
  title: string;
  aria_snapshot: string;
  elements: InteractiveElement[];
}

export type BrowserActionKind = "click" | "type" | "press" | "scroll";

export interface ActInput {
  action: BrowserActionKind;
  ref_id?: string;
  selector?: string;
  text?: string;
  key?: string;
  delta_x?: number;
  delta_y?: number;
}

export interface ActResult {
  ok: true;
  action: BrowserActionKind;
  url: string;
}

export interface ScreenshotOptions {
  maxBytes?: number;
  quality?: number;
}

export interface ScreenshotResult {
  ok: true;
  mime_type: "image/jpeg";
  bytes: number;
  quality: number;
  base64: string;
}

const ALLOWED_NAVIGATE_PROTOCOLS = new Set(["http:", "https:"]);
const DEFAULT_NAVIGATE_TIMEOUT_MS = 30_000;
const DEFAULT_SNAPSHOT_TIMEOUT_MS = 15_000;
const DEFAULT_ACTION_TIMEOUT_MS = 10_000;
const DEFAULT_SCREENSHOT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_SCREENSHOT_BYTES = 512 * 1024;
const DEFAULT_SCROLL_DELTA_Y = 500;

const INTERACTIVE_ROLES = new Set([
  "button",
  "checkbox",
  "combobox",
  "gridcell",
  "link",
  "listbox",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "radio",
  "searchbox",
  "slider",
  "spinbutton",
  "switch",
  "tab",
  "textbox",
  "treeitem",
]);

function isPrivateOrMetadataHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "::1" ||
    host === "::" ||
    host === "0.0.0.0" ||
    host.startsWith("::ffff:127.") ||
    host.startsWith("::ffff:169.254.") ||
    host.startsWith("::ffff:10.") ||
    host.startsWith("fc") ||
    host.startsWith("fd") ||
    host.startsWith("fe80:")
  ) {
    return true;
  }
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

/** Validates that a navigation URL is public HTTP(S) or about:blank (blocks loopback/metadata SSRF). */
export function validateNavigationUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (trimmed === "about:blank") {
    return trimmed;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new DriverHttpError(400, "invalid_url", `Invalid URL: "${rawUrl}"`);
  }
  if (!ALLOWED_NAVIGATE_PROTOCOLS.has(parsed.protocol)) {
    throw new DriverHttpError(
      400,
      "disallowed_protocol",
      `Protocol "${parsed.protocol}" is not allowed; only http:, https:, and about:blank are permitted`,
    );
  }
  if (process.env.ALLOW_PRIVATE_URLS !== "1" && isPrivateOrMetadataHost(parsed.hostname)) {
    throw new DriverHttpError(
      403,
      "private_host_blocked",
      `Navigation to private/loopback host "${parsed.hostname}" is blocked`,
    );
  }
  return parsed.toString();
}

/** Navigates the lease's page and clears stale snapshot refs. */
export async function navigate(lease: ActiveLease, input: NavigateInput): Promise<NavigateResult> {
  const validatedUrl = validateNavigationUrl(input.url);
  await lease.page.goto(validatedUrl, {
    waitUntil: "domcontentloaded",
    timeout: DEFAULT_NAVIGATE_TIMEOUT_MS,
  });
  lease.knownRefs.clear();
  return {
    ok: true,
    url: lease.page.url(),
    title: await lease.page.title(),
  };
}

// Matches lines like: `- button "Submit" [disabled] [ref=e3]:` or `- textbox [ref=e2]`
const ARIA_LINE_RE = /^\s*-\s+([a-zA-Z][\w-]*)(?:\s+"((?:\\.|[^"\\])*)")?(.*)$/;
const REF_ATTR_RE = /\[ref=([a-zA-Z0-9_-]+)\]/;

/** Extracts deterministic ref-tagged interactive elements and all known refs from a Playwright AI ariaSnapshot. */
export function parseAriaSnapshot(ariaSnapshot: string): {
  elements: InteractiveElement[];
  allRefs: Set<string>;
} {
  const elements: InteractiveElement[] = [];
  const allRefs = new Set<string>();

  for (const line of ariaSnapshot.split("\n")) {
    const refMatch = REF_ATTR_RE.exec(line);
    if (!refMatch) {
      continue;
    }
    const refId = refMatch[1];
    if (!refId) {
      continue;
    }
    allRefs.add(refId);

    const lineMatch = ARIA_LINE_RE.exec(line);
    if (!lineMatch) {
      continue;
    }
    const role = (lineMatch[1] ?? "").toLowerCase();
    if (!INTERACTIVE_ROLES.has(role)) {
      continue;
    }

    const rawName = lineMatch[2] ?? "";
    const name = rawName.replaceAll('\\"', '"').replaceAll("\\\\", "\\");
    const attrs = lineMatch[3] ?? "";

    const element: InteractiveElement = {
      ref_id: refId,
      role,
      name,
    };
    if (attrs.includes("[disabled]")) {
      element.disabled = true;
    }
    if (attrs.includes("[checked]")) {
      element.checked = true;
    }
    if (attrs.includes("[expanded]")) {
      element.expanded = true;
    }
    elements.push(element);
  }

  return { elements, allRefs };
}

/** Captures Playwright's AI-mode ariaSnapshot and returns deterministic ref IDs for interactive elements. */
export async function snapshot(lease: ActiveLease): Promise<SnapshotResult> {
  const ariaSnapshot = await lease.page.ariaSnapshot({
    mode: "ai",
    timeout: DEFAULT_SNAPSHOT_TIMEOUT_MS,
  });
  const { elements, allRefs } = parseAriaSnapshot(ariaSnapshot);
  lease.knownRefs = allRefs;

  return {
    ok: true,
    url: lease.page.url(),
    title: await lease.page.title(),
    aria_snapshot: ariaSnapshot,
    elements,
  };
}

function resolveTargetLocator(lease: ActiveLease, refId?: string, selector?: string): DriverLocator | null {
  if (refId !== undefined && refId.trim().length > 0) {
    const trimmedRef = refId.trim();
    if (lease.knownRefs.size > 0 && !lease.knownRefs.has(trimmedRef)) {
      throw new DriverHttpError(
        400,
        "unknown_ref",
        `ref_id "${trimmedRef}" was not found in the latest snapshot; call /browser/snapshot again`,
      );
    }
    return lease.page.getByRef(trimmedRef);
  }
  if (selector !== undefined && selector.trim().length > 0) {
    return lease.page.locator(selector.trim()).first();
  }
  return null;
}

/** Executes a click, type, press, or scroll action on the lease's page. */
export async function act(lease: ActiveLease, input: ActInput): Promise<ActResult> {
  const locator = resolveTargetLocator(lease, input.ref_id, input.selector);

  switch (input.action) {
    case "click": {
      if (!locator) {
        throw new DriverHttpError(400, "missing_target", "click requires ref_id or selector");
      }
      await locator.click({ timeout: DEFAULT_ACTION_TIMEOUT_MS });
      break;
    }
    case "type": {
      if (!locator) {
        throw new DriverHttpError(400, "missing_target", "type requires ref_id or selector");
      }
      if (input.text === undefined) {
        throw new DriverHttpError(400, "missing_text", "type requires text");
      }
      await locator.fill(input.text, { timeout: DEFAULT_ACTION_TIMEOUT_MS });
      break;
    }
    case "press": {
      const key = input.key?.trim() ?? "";
      if (key.length === 0) {
        throw new DriverHttpError(400, "missing_key", "press requires key");
      }
      if (locator) {
        await locator.press(key, { timeout: DEFAULT_ACTION_TIMEOUT_MS });
      } else {
        await lease.page.keyboard.press(key);
      }
      break;
    }
    case "scroll": {
      if (locator) {
        await locator.scrollIntoViewIfNeeded({ timeout: DEFAULT_ACTION_TIMEOUT_MS });
      } else {
        const deltaX = input.delta_x ?? 0;
        const deltaY = input.delta_y ?? DEFAULT_SCROLL_DELTA_Y;
        await lease.page.mouse.wheel(deltaX, deltaY);
      }
      break;
    }
    default: {
      throw new DriverHttpError(
        400,
        "invalid_action",
        'action must be one of "click", "type", "press", or "scroll"',
      );
    }
  }

  return {
    ok: true,
    action: input.action,
    url: lease.page.url(),
  };
}

/** Captures a bounded JPEG screenshot, stepping down quality if needed to stay within maxBytes. */
export async function captureScreenshot(
  lease: ActiveLease,
  options: ScreenshotOptions = {},
): Promise<ScreenshotResult> {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_SCREENSHOT_BYTES;
  const initialQuality = clampQuality(options.quality ?? 70);
  const qualitySteps = buildQualitySteps(initialQuality);

  let lastSize = 0;
  for (const quality of qualitySteps) {
    const buffer = await lease.page.screenshot({
      type: "jpeg",
      quality,
      fullPage: false,
      timeout: DEFAULT_SCREENSHOT_TIMEOUT_MS,
    });
    lastSize = buffer.length;
    if (buffer.length <= maxBytes) {
      return {
        ok: true,
        mime_type: "image/jpeg",
        bytes: buffer.length,
        quality,
        base64: buffer.toString("base64"),
      };
    }
  }

  throw new DriverHttpError(
    413,
    "screenshot_too_large",
    `Screenshot (${lastSize} bytes) exceeded maximum bound of ${maxBytes} bytes even at minimum quality`,
  );
}

function clampQuality(quality: number): number {
  if (!Number.isFinite(quality)) {
    return 70;
  }
  return Math.min(85, Math.max(20, Math.round(quality)));
}

function buildQualitySteps(initial: number): number[] {
  const steps = [initial];
  for (const fallback of [45, 25, 15]) {
    if (fallback < (steps[steps.length - 1] ?? initial)) {
      steps.push(fallback);
    }
  }
  return steps;
}
