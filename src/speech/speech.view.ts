import type { Config } from "../config/config.store.ts";
import { SPEECH_PROVIDER_IDS, SPEECH_PROVIDERS } from "./speech.catalog.ts";
import { savedOrder, speechSettings } from "./speech.config.ts";
import { statsOf } from "./speech.rank.ts";
import { lastRow, summariseUsage } from "./speech.usage.ts";
import type { LastUse, ProviderHealthView, ProviderStatus, ProviderView, SpeechProviderId, SpeechRole, SpeechView, UsageRow } from "./speech.types.ts";

// What Settings › Speech providers shows: each provider's place in the two lists in effect (automatic or the owner's),
// whether a key is saved, its status from the newest usage row of that provider (the ledger is shared by the host and the
// dashboard server), its 7-day record and this month's use.

const ROLES: readonly SpeechRole[] = ["listen", "speak"];

function statusOf(id: SpeechProviderId, print: string | null, rows: readonly UsageRow[], now: number): { status: ProviderStatus; until: string | null } {
  if (print === null) return { status: "needs-key", until: null };
  const newest = ROLES.map((r) => lastRow(rows, id, r)).filter((r) => r !== undefined).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  if (!newest || newest.ok) return { status: "ready", until: null };
  // A refusal of another key does not hold for the saved one (rows from before fingerprints count for any key).
  if (newest.cls === "auth" && (newest.print === undefined || newest.print === print)) return { status: "refused", until: null };
  if (newest.until && Date.parse(newest.until) > now) return { status: newest.cls === "rate" || newest.cls === "billing" ? "limit" : "down", until: newest.until };
  return { status: "ready", until: null };
}

/** Rows of the calendar month (local time) that holds `now`. */
const monthRows = (rows: readonly UsageRow[], now: number): UsageRow[] => {
  const d = new Date(now);
  const start = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  return rows.filter((r) => Date.parse(r.at) >= start);
};

function lastUse(rows: readonly UsageRow[], role: SpeechRole): LastUse | null {
  const r = rows.findLast((x) => x.role === role && x.ok);
  return r ? { id: r.id, at: r.at, fallback: r.fallback === true, ms: r.ms ?? null } : null;
}

/** The Settings view. `keyPrint` is the fingerprint of the provider's saved key, null when none (never the key itself). */
export function speechView(c: Config, keyPrint: (id: SpeechProviderId) => string | null, rows: readonly UsageRow[], now = Date.now()): SpeechView {
  // The automatic order comes from the rows given here, so the view matches what the ledger says.
  const order = speechSettings(c, (id, role) => {
    const s = statsOf(rows, id, role, now);
    return s.calls ? s : undefined;
  });
  const month = summariseUsage(monthRows(rows, now));
  const providers: ProviderView[] = SPEECH_PROVIDER_IDS.map((id) => {
    const p = SPEECH_PROVIDERS[id];
    const print = keyPrint(id);
    const place = (role: SpeechRole) => (p.can.includes(role) && order[role].includes(id) ? order[role].indexOf(id) : null);
    const s = statsOf(rows, id, null, now);
    const m = month.providers.find((x) => x.id === id);
    const health: ProviderHealthView = {
      lastOkAt: s.lastOkAt, lastFail: s.lastFail, p50Ms: s.p50Ms, calls7d: s.calls, okRate7d: s.calls ? s.ok / s.calls : null,
      month: { usd: m?.usd ?? 0, listenSec: m?.listen.seconds ?? 0, speakChars: m?.speak.chars ?? 0, unpriced: m?.unpriced ?? 0 },
    };
    return { id, name: p.name, can: [...p.can], listen: place("listen"), speak: place("speak"), keySaved: print !== null, keyUrl: p.keyUrl, ...statusOf(id, print, rows, now), health, free: p.free === true };
  });
  const ready = (role: SpeechRole) => providers.some((v) => v[role] !== null && v.keySaved && v.status !== "refused");
  return {
    providers, listenReady: ready("listen"), speakReady: ready("speak"),
    auto: order.auto, saved: savedOrder(c), last: { listen: lastUse(rows, "listen"), speak: lastUse(rows, "speak") }, monthUsd: month.totalUsd,
  };
}
