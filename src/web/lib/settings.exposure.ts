import type { SettingChange } from "./settings.client.ts";
import { PHONE_UI_ENABLED } from "./settings.registry.ts";

const LOOPBACK_HOST = /^(localhost|127(\.\d{1,3}){3}|::1|\[::1\])$/;
const WILDCARD_HOSTS = ["0.0.0.0", "::"];
const ALLOW_KEYS = ["allowedHosts", "allowedOrigins"];
const PAIR_NOTE = " Each one must be added first, under Other devices.";
/** Whether an address reaches this computer only. */
export const isLoopbackAddress = (host: string): boolean => LOOPBACK_HOST.test(host.trim());
const asList = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);

/** What the owner must confirm before this change is saved: it makes the dashboard reachable from other devices; null = nothing to confirm. */
export function exposureWarning(key: string, change: SettingChange, current: unknown): string | null {
  if (!("value" in change)) return null;
  const to = change.value;
  if (key === "dashboardHost" && typeof to === "string" && !isLoopbackAddress(to)) {
    return WILDCARD_HOSTS.includes(to.trim())
      ? `${to.trim()} listens on every network interface: the dashboard will be reachable from other devices on your network.${PAIR_NOTE}`
      : `The dashboard will listen on ${to.trim()} and will be reachable from other devices on your network.${PAIR_NOTE}`;
  }
  if (key === "terminalInput" && to === "paired") return `${PHONE_UI_ENABLED ? "Paired devices" : "Other devices"} will be able to type into your terminal managers from other devices.`;
  if (ALLOW_KEYS.includes(key)) {
    const before = new Set(asList(current));
    const added = asList(to).filter((x) => !before.has(x));
    if (added.length) return `The dashboard will answer to ${added.join(", ")}: it will be reachable from other devices through that ${key === "allowedHosts" ? "name" : "origin"}.${PAIR_NOTE}`;
  }
  return null;
}
