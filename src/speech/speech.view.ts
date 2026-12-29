import type { Config } from "../config/config.store.ts";
import { accessPrint, providerAddress } from "./speech.address.ts";
import { isProviderId, NO_KEY, providerIds, RETIRED_PROVIDER, SPEECH_PROVIDERS } from "./speech.catalog.ts";
import { voiceSettings } from "../voice/voice.config.ts";
import { type LocalFiles, localFiles } from "./local/local.ready.ts";
import { localHere } from "./local/local.here.ts";
import { choiceOf, customOpen, hereFirst, namesRetired, ownLang, RETIRED_NOTICE, savedOrder, speakLang, speechSettings } from "./speech.config.ts";
import { liveUse } from "./speech.live.meter.ts";
import { localListener, localSpeaker } from "./speech.local.ts";
import { statsOf } from "./speech.rank.ts";
import { lastRow, monthRows, summariseUsage } from "./speech.usage.ts";
import type { LastUse, ProviderHealthView, ProviderStatus, ProviderView, SpeechCant, SpeechProviderId, SpeechRole, SpeechView, UsageRow } from "./speech.types.ts";

// What Settings › Speech providers shows: each provider's place in the two lists in effect (automatic or the owner's),
// whether a key is saved, its status from the newest usage row of that provider (the ledger is shared by the host and the
// dashboard server), its 7-day record and this month's use.

const ROLES: readonly SpeechRole[] = ["listen", "speak"];

/** `print`: the key and address in use, null = no key and one is needed. */
function statusOf(id: SpeechProviderId, print: string | null, all: readonly UsageRow[], now: number): { status: ProviderStatus; until: string | null } {
  if (print === null) return { status: "needs-key", until: null };
  // A failure with another key or at another address does not hold for the saved ones, and a Settings try says nothing about health.
  const rows = all.filter((r) => !r.try && r.print === print);
  const newest = ROLES.map((r) => lastRow(rows, id, r)).filter((r) => r !== undefined).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  if (!newest || newest.ok) return { status: "ready", until: null };
  if (newest.cls === "auth") return { status: "refused", until: null };
  if (newest.until && Date.parse(newest.until) > now) return { status: newest.cls === "rate" || newest.cls === "billing" ? "limit" : "down", until: newest.until };
  return { status: "ready", until: null };
}

function lastUse(rows: readonly UsageRow[], role: SpeechRole): LastUse | null {
  const r = rows.findLast((x) => x.role === role && x.ok && !x.try && isProviderId(x.id)); // older rows may name a retired provider
  return r ? { id: r.id, at: r.at, fallback: r.fallback === true, ms: r.ms ?? null, model: r.model ?? null } : null;
}

/** This month's spend and amount per role, tries included. */
function byRole(rows: readonly UsageRow[]): NonNullable<SpeechView["monthByRole"]> {
  const sum = (role: SpeechRole, f: (r: UsageRow) => number | undefined | null) => rows.filter((r) => r.role === role).reduce((n, r) => n + (f(r) ?? 0), 0);
  return {
    listen: { usd: sum("listen", (r) => r.usd), seconds: sum("listen", (r) => (r.ok ? r.seconds : 0)) },
    speak: { usd: sum("speak", (r) => r.usd), chars: sum("speak", (r) => (r.ok ? r.chars : 0)) },
  };
}

/** Why this computer can't do `role` for the owner; null = it can. */
export function cantHere(c: Config, role: SpeechRole): SpeechCant | null {
  if (!localHere()) return "machine";
  return (role === "listen" ? localListener(ownLang(c)) : localSpeaker(speakLang(c))) ? null : "language";
}

/** The Settings view. `printOf` is the fingerprint of the provider's saved key and address (`accessPrint`), null when no key is saved; `retiredKey`: the retired provider still has a saved key. */
export function speechView(c: Config, printOf: (id: SpeechProviderId) => string | null, rows: readonly UsageRow[], now = Date.now(), retiredKey = false, files: LocalFiles = localFiles, oldKeys: SpeechView["oldKeys"] = []): SpeechView {
  const open = customOpen(c);
  /** The key and address calls are made with; Custom with "No key needed" on and no key saved is called without one. */
  const inUse = (id: SpeechProviderId) => printOf(id) ?? (id === "server" && open ? accessPrint(id, NO_KEY, providerAddress(id, c).baseUrl) : null);
  // The automatic order comes from the rows given here, so the view matches what the ledger says.
  const order = speechSettings(c, (id, role) => {
    const s = statsOf(rows, id, role, now, inUse(id));
    return s.calls ? s : undefined;
  });
  const thisMonth = monthRows(rows, now);
  const month = summariseUsage(thisMonth);
  const calls = rows.filter((r) => r.role !== "live"); // a live session is no call: it says nothing about a provider's health
  const providers: ProviderView[] = providerIds().map((id) => {
    const p = SPEECH_PROVIDERS[id];
    const print = printOf(id);
    const place = (role: SpeechRole) => (p.can.includes(role) && order[role].includes(id) ? order[role].indexOf(id) : null);
    const s = statsOf(calls, id, null, now, inUse(id));
    const m = month.providers.find((x) => x.id === id);
    const health: ProviderHealthView = {
      lastOkAt: s.lastOkAt, lastFail: s.lastFail, p50Ms: s.p50Ms, calls7d: s.calls, okRate7d: s.calls ? s.ok / s.calls : null,
      month: { usd: m?.usd ?? 0, listenSec: m?.listen.seconds ?? 0, speakChars: m?.speak.chars ?? 0, unpriced: m?.unpriced ?? 0 },
    };
    return { id, name: p.name, can: [...p.can], listen: place("listen"), speak: place("speak"), keySaved: print !== null, keyUrl: p.keyUrl, ...statusOf(id, inUse(id), rows, now), health, free: p.free === true, ...(id === "local" ? { files: { listen: files.state("listen", ownLang(c)), speak: files.state("speak", ownLang(c)) } } : { address: providerAddress(id, c) }) };
  });
  const voice = voiceSettings(c);
  const ready = (role: SpeechRole) => providers.some((v) => v[role] !== null && v.keySaved && v.status !== "refused");
  const usable = (role: SpeechRole) => providers.some((v) => v[role] !== null && (v.keySaved || (v.id === "server" && open)));
  const stuck = (retiredKey || namesRetired(c)) && !(usable("listen") && usable("speak"));
  return {
    cant: { listen: cantHere(c, "listen"), speak: cantHere(c, "speak") }, oldKeys,
    notice: stuck ? RETIRED_NOTICE : null, retired: retiredKey ? { id: RETIRED_PROVIDER.id, name: RETIRED_PROVIDER.name } : null,
    providers, listenReady: ready("listen"), speakReady: ready("speak"),
    auto: order.auto, saved: savedOrder(c), last: { listen: lastUse(rows, "listen"), speak: lastUse(rows, "speak") }, monthUsd: month.totalUsd,
    choice: { listen: choiceOf(c, "listen"), speak: choiceOf(c, "speak") },
    custom: { baseUrl: voice.baseUrl, addressProblem: voice.addressProblem, open },
    monthByRole: byRole(thisMonth),
    live: liveUse(rows, c, now, files, hereFirst(c, "listen", (id) => printOf(id) !== null || (id === "server" && open), order.listen)),
  };
}
