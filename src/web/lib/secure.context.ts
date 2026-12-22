// Browsers allow the microphone, screen capture and system notifications only in a secure context: https, or a loopback
// address (127.0.0.1, localhost, <name>.localhost). The dashboard itself is served over plain http, so a LAN address
// gets a hint that names the real cause and an address that works instead of a misleading permission denial.

/** The dashboard's default port, used when the address bar has none (matches DEFAULT_DASHBOARD_PORT). */
export const DEFAULT_DASHBOARD_PORT = 5757;

export type SecureWhat = "mic" | "screen" | "notifications";

/** The slice of the page the helper reads; tests pass one instead of touching globals. */
export interface SecureEnv {
  isSecureContext?: boolean;
  location?: { hostname?: string; port?: string };
}

const NEEDS: Readonly<Record<SecureWhat, string>> = {
  mic: "The microphone needs",
  screen: "Screen capture needs",
  notifications: "System notifications need",
};

const current = (): SecureEnv | undefined =>
  typeof window === "undefined" ? (globalThis as SecureEnv) : (window as SecureEnv);

/** True unless the browser reports this page as not a secure context. */
export const isSecureContext = (w: SecureEnv | undefined = current()): boolean => w?.isSecureContext !== false;

/** One plain line with the cause and a way in that works from either computer, or null when this page is already a secure context. */
export function secureHint(what: SecureWhat, w: SecureEnv | undefined = current()): string | null {
  if (isSecureContext(w)) return null;
  const loc = w?.location ?? (globalThis as SecureEnv).location;
  const port = loc?.port || String(DEFAULT_DASHBOARD_PORT);
  return `${NEEDS[what]} a secure address, and this plain http address is not one. On the computer that runs claude-manager open http://127.0.0.1:${port}; from another computer add it as a remote in claude-manager there (#/remotes), which opens a <name>.localhost or 127.0.0.1 address, or use https.`;
}
