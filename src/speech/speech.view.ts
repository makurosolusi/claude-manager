import type { Config } from "../config/config.store.ts";
import { SPEECH_PROVIDER_IDS, SPEECH_PROVIDERS } from "./speech.catalog.ts";
import { speechSettings } from "./speech.config.ts";
import { lastRow } from "./speech.usage.ts";
import type { ProviderStatus, ProviderView, SpeechProviderId, SpeechRole, SpeechView, UsageRow } from "./speech.types.ts";

// What Settings › Speech providers shows: each provider's place in the two lists, whether a key is saved, and its status
// from the newest usage row of that provider (the ledger is shared by the host and the dashboard server).

function statusOf(id: SpeechProviderId, keySaved: boolean, rows: readonly UsageRow[], now: number): { status: ProviderStatus; until: string | null } {
  if (!keySaved) return { status: "needs-key", until: null };
  const newest = (["listen", "speak"] as SpeechRole[]).map((r) => lastRow(rows, id, r)).filter((r) => r !== undefined).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  if (!newest || newest.ok) return { status: "ready", until: null };
  if (newest.cls === "auth") return { status: "refused", until: null };
  if (newest.until && Date.parse(newest.until) > now) return { status: newest.cls === "rate" || newest.cls === "billing" ? "limit" : "down", until: newest.until };
  return { status: "ready", until: null };
}

/** The Settings view. `keySaved` says whether the vault holds the provider's key (never its value). */
export function speechView(c: Config, keySaved: (id: SpeechProviderId) => boolean, rows: readonly UsageRow[], now = Date.now()): SpeechView {
  const order = speechSettings(c);
  const providers: ProviderView[] = SPEECH_PROVIDER_IDS.map((id) => {
    const p = SPEECH_PROVIDERS[id];
    const saved = keySaved(id);
    const place = (role: SpeechRole) => (p.can.includes(role) && order[role].includes(id) ? order[role].indexOf(id) : null);
    return { id, name: p.name, can: [...p.can], listen: place("listen"), speak: place("speak"), keySaved: saved, keyUrl: p.keyUrl, ...statusOf(id, saved, rows, now) };
  });
  const ready = (role: SpeechRole) => providers.some((v) => v[role] !== null && v.keySaved && v.status !== "refused");
  return { providers, listenReady: ready("listen"), speakReady: ready("speak") };
}
