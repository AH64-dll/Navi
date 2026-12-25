// Domain-pinned secret injection that never logs or returns secret values.

import { DriverHttpError, type DriverPage } from "./leases.ts";

export interface BlindFillInput {
  selector: string;
  secret_value: string;
  expected_domain: string;
}

export interface BlindFillResult {
  ok: true;
  domain: string;
  selector: string;
}

export type DomainPinCheck =
  | { ok: true; actualHostname: string; expectedHostname: string }
  | { ok: false; reason: string; actualHostname: string | null; expectedHostname: string };

export class DomainPinError extends DriverHttpError {
  readonly actualHostname: string | null;
  readonly expectedHostname: string;

  constructor(reason: string, actualHostname: string | null, expectedHostname: string) {
    super(403, "domain_pin_mismatch", reason);
    this.name = "DomainPinError";
    this.actualHostname = actualHostname;
    this.expectedHostname = expectedHostname;
  }
}

const ALLOWED_PROTOCOLS = new Set(["https:"]);
const FORBIDDEN_DOMAIN_CHARS = /[\s/:?#@*\\]/;

/** Normalizes and validates an expected domain hostname (exact host only, no scheme/port/path/wildcards). */
export function normalizeExpectedDomain(raw: string): string | null {
  const trimmed = raw.trim().toLowerCase().replace(/\.+$/, "");
  if (trimmed.length === 0 || trimmed.startsWith(".")) {
    return null;
  }
  if (FORBIDDEN_DOMAIN_CHARS.test(trimmed)) {
    return null;
  }
  try {
    const parsed = new URL(`https://${trimmed}`);
    if (parsed.port !== "" || parsed.pathname !== "/" || parsed.username !== "" || parsed.password !== "") {
      return null;
    }
    const normalized = parsed.hostname.toLowerCase().replace(/\.+$/, "");
    return normalized.length > 0 ? normalized : null;
  } catch {
    return null;
  }
}

/** Verifies that currentUrl uses HTTP(S) and its exact hostname matches expectedDomain. */
export function verifyDomainPin(currentUrl: string, expectedDomain: string): DomainPinCheck {
  const expectedHostname = normalizeExpectedDomain(expectedDomain);
  if (expectedHostname === null) {
    return {
      ok: false,
      reason: "Invalid expected_domain: must be a bare hostname without scheme, port, path, or wildcards",
      actualHostname: null,
      expectedHostname: expectedDomain,
    };
  }

  let parsedCurrent: URL;
  try {
    parsedCurrent = new URL(currentUrl);
  } catch {
    return {
      ok: false,
      reason: `Current page URL is not a valid URL (expected domain "${expectedHostname}")`,
      actualHostname: null,
      expectedHostname,
    };
  }

  if (!ALLOWED_PROTOCOLS.has(parsedCurrent.protocol)) {
    return {
      ok: false,
      reason: `Current page protocol "${parsedCurrent.protocol}" is not permitted for blind-fill`,
      actualHostname: null,
      expectedHostname,
    };
  }

  const actualHostname = parsedCurrent.hostname.toLowerCase().replace(/\.+$/, "");
  if (actualHostname !== expectedHostname) {
    return {
      ok: false,
      reason: `Domain pin mismatch: page is on "${actualHostname}", expected "${expectedHostname}"`,
      actualHostname,
      expectedHostname,
    };
  }

  return {
    ok: true,
    actualHostname,
    expectedHostname,
  };
}

/** Replaces any accidental occurrence of secretValue inside an error message. */
export function redactSecret(message: string, secretValue: string): string {
  if (secretValue.length === 0) {
    return message;
  }
  return message.split(secretValue).join("[REDACTED]");
}

const DEFAULT_BLIND_FILL_TIMEOUT_MS = 10_000;

/** Verifies domain pinning and fills a selector directly without logging or returning the secret. */
export async function blindFill(page: DriverPage, input: BlindFillInput): Promise<BlindFillResult> {
  const selector = input.selector.trim();
  if (selector.length === 0) {
    throw new DriverHttpError(400, "invalid_selector", "selector must be a non-empty string");
  }
  if (input.secret_value.length === 0) {
    throw new DriverHttpError(400, "invalid_secret", "secret_value must be a non-empty string");
  }
  if (input.expected_domain.trim().length === 0) {
    throw new DriverHttpError(400, "invalid_expected_domain", "expected_domain must be a non-empty string");
  }

  const pin = verifyDomainPin(page.url(), input.expected_domain);
  if (!pin.ok) {
    throw new DomainPinError(pin.reason, pin.actualHostname, pin.expectedHostname);
  }

  try {
    await page.locator(selector).first().fill(input.secret_value, {
      timeout: DEFAULT_BLIND_FILL_TIMEOUT_MS,
    });
  } catch (err: unknown) {
    const rawMessage = err instanceof Error ? err.message : String(err);
    const sanitized = redactSecret(rawMessage, input.secret_value);
    throw new DriverHttpError(500, "blind_fill_failed", `Failed to fill selector "${selector}": ${sanitized}`);
  }

  return {
    ok: true,
    domain: pin.actualHostname,
    selector,
  };
}
