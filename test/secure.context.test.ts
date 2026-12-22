import { afterEach, describe, expect, test } from "bun:test";
import { DEFAULT_DASHBOARD_PORT, isSecureContext, secureHint, type SecureEnv } from "../src/web/lib/secure.context.ts";

const g = globalThis as unknown as { window?: SecureEnv };
const saved = { window: g.window };
afterEach(() => { g.window = saved.window; });

const LAN: SecureEnv = { isSecureContext: false, location: { hostname: "192.168.1.20", port: "5757" } };
const WORKING = "On the computer that runs claude-manager open http://127.0.0.1:5757; from another computer add it as a remote in claude-manager there (#/remotes), which opens a <name>.localhost or 127.0.0.1 address, or use https.";

describe("secure context helper", () => {
  test("the browser's secure-context flag decides; unknown counts as secure", () => {
    expect(isSecureContext({ isSecureContext: true })).toBe(true);
    expect(isSecureContext({ isSecureContext: false })).toBe(false);
    expect(isSecureContext({})).toBe(true);
    expect(isSecureContext(undefined)).toBe(true);
  });

  test("a secure page gets no hint for the mic, screen or notifications", () => {
    const secure: SecureEnv = { isSecureContext: true, location: { hostname: "192.168.1.20", port: "5757" } };
    for (const what of ["mic", "screen", "notifications"] as const) expect(secureHint(what, secure)).toBeNull();
  });

  test("plain http names the feature, the cause and the working address, never the current LAN address", () => {
    const mic = secureHint("mic", LAN)!;
    expect(mic).toContain("microphone");
    expect(mic).toContain("secure address");
    expect(mic).toContain("plain http");
    expect(mic).toContain(WORKING);
    expect(mic).not.toContain("192.168.1.20");
    expect(mic).not.toContain("Allow it in the address bar");
    expect(secureHint("screen", LAN)).toContain("Screen capture");
    expect(secureHint("screen", LAN)).toContain(WORKING);
    expect(secureHint("notifications", LAN)).toContain("System notifications need a secure address");
    expect(secureHint("notifications", LAN)).toContain(WORKING);
  });

  test("keeps the page's port; a missing port falls back to the dashboard's default", () => {
    expect(secureHint("mic", { isSecureContext: false, location: { hostname: "10.0.0.2", port: "5859" } })).toContain("http://127.0.0.1:5859");
    expect(secureHint("mic", { isSecureContext: false, location: { hostname: "10.0.0.2" } })).toContain(`http://127.0.0.1:${DEFAULT_DASHBOARD_PORT}`);
  });

  test("reads the page's window when no environment is passed", () => {
    g.window = LAN;
    expect(isSecureContext()).toBe(false);
    expect(secureHint("mic")).toContain(WORKING);
  });
});
