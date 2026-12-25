import { words } from "../../lang/lang.ts";
import type { SettingChange } from "./settings.client.ts";
import { PHONE_UI_ENABLED } from "./settings.registry.ts";

const LOOPBACK_HOST = /^(localhost|127(\.\d{1,3}){3}|::1|\[::1\])$/;
const WILDCARD_HOSTS = ["0.0.0.0", "::"];
const ALLOW_KEYS = ["allowedHosts", "allowedOrigins"];

const SAY = words(
  {
    pairNote: " Each one must be added first, under Other devices.",
    everyNetwork: (host: string) => `${host} listens on every network interface: the dashboard will be reachable from other devices on your network.`,
    oneAddress: (host: string) => `The dashboard will listen on ${host} and will be reachable from other devices on your network.`,
    typing: (phone: boolean) => `${phone ? "Paired devices" : "Other devices"} will be able to type into your terminal managers from other devices.`,
    answers: (added: string, byName: boolean) => `The dashboard will answer to ${added}: it will be reachable from other devices through that ${byName ? "name" : "origin"}.`,
  },
  {
    pairNote: " Setiap perangkat harus ditambahkan dulu, di Perangkat lain.",
    everyNetwork: (host) => `${host} mendengarkan di semua antarmuka jaringan: dashboard akan bisa dijangkau dari perangkat lain di jaringan Anda.`,
    oneAddress: (host) => `Dashboard akan mendengarkan di ${host} dan bisa dijangkau dari perangkat lain di jaringan Anda.`,
    typing: (phone) => `${phone ? "Perangkat yang sudah dipasangkan" : "Perangkat lain"} akan bisa mengetik ke terminal manager Anda dari perangkat lain.`,
    answers: (added, byName) => `Dashboard akan menjawab untuk ${added}: ia akan bisa dijangkau dari perangkat lain lewat ${byName ? "nama" : "origin"} itu.`,
  },
);

/** Whether an address reaches this computer only. */
export const isLoopbackAddress = (host: string): boolean => LOOPBACK_HOST.test(host.trim());
const asList = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);

/** What the owner must confirm before this change is saved: it makes the dashboard reachable from other devices; null = nothing to confirm. */
export function exposureWarning(key: string, change: SettingChange, current: unknown): string | null {
  if (!("value" in change)) return null;
  const to = change.value;
  const t = SAY();
  if (key === "dashboardHost" && typeof to === "string" && !isLoopbackAddress(to)) {
    const host = to.trim();
    return `${WILDCARD_HOSTS.includes(host) ? t.everyNetwork(host) : t.oneAddress(host)}${t.pairNote}`;
  }
  if (key === "terminalInput" && to === "paired") return t.typing(PHONE_UI_ENABLED);
  if (ALLOW_KEYS.includes(key)) {
    const before = new Set(asList(current));
    const added = asList(to).filter((x) => !before.has(x));
    if (added.length) return `${t.answers(added.join(", "), key === "allowedHosts")}${t.pairNote}`;
  }
  return null;
}
