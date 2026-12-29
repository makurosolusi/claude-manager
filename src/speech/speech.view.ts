import type { Config } from "../config/config.store.ts";
import { SPEECH_PROVIDERS } from "./speech.catalog.ts";
import { type LocalFiles, localFiles } from "./local/local.ready.ts";
import { localHere } from "./local/local.here.ts";
import { choiceOf, ownLang, speakLang, speechSettings } from "./speech.config.ts";
import { liveChosen, liveSource, onlyHere } from "./speech.live.config.ts";
import { localListener, localSpeaker } from "./speech.local.ts";
import { lastRow, monthRows } from "./speech.usage.ts";
import type { LastUse, ProviderHealthView, ProviderStatus, ProviderView, SpeechCant, SpeechRole, SpeechView, UsageRow } from "./speech.types.ts";

// What Settings › Voice shows: whether this computer can listen and speak, why not, its status from the newest usage row (the
// ledger is shared by the host and the dashboard server), its record of the last 7 days and this month's use. A field that
// only made sense with other services keeps a neutral value until stage B of docs/plans/voice-only-here-t2258.md.

const ROLES: readonly SpeechRole[] = ["listen", "speak"];
const RECORD_MS = 7 * 24 * 60 * 60_000;

/** `calls`: this computer's own listening and speaking, tries in Settings left out. */
function statusOf(calls: readonly UsageRow[], now: number): { status: ProviderStatus; until: string | null } {
  const newest = ROLES.map((r) => lastRow(calls, "local", r)).filter((r) => r !== undefined).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  return newest && !newest.ok && newest.until && Date.parse(newest.until) > now ? { status: "down", until: newest.until } : { status: "ready", until: null };
}

function healthOf(calls: readonly UsageRow[], month: readonly UsageRow[], now: number): ProviderHealthView {
  const recent = calls.filter((r) => Date.parse(r.at) >= now - RECORD_MS);
  const ok = recent.filter((r) => r.ok);
  const fail = recent.findLast((r) => !r.ok && r.cls);
  const times = ok.flatMap((r) => (r.ms === undefined ? [] : [r.ms])).sort((a, b) => a - b);
  const sum = (role: SpeechRole, f: (r: UsageRow) => number | undefined) => month.reduce((n, r) => n + (r.ok && r.role === role ? f(r) ?? 0 : 0), 0);
  return {
    lastOkAt: ok.at(-1)?.at ?? null, lastFail: fail ? { at: fail.at, cls: fail.cls! } : null, p50Ms: times[Math.floor((times.length - 1) / 2)] ?? null,
    calls7d: recent.length, okRate7d: recent.length ? ok.length / recent.length : null,
    month: { usd: 0, listenSec: sum("listen", (r) => r.seconds), speakChars: sum("speak", (r) => r.chars), unpriced: 0 },
  };
}

function lastUse(calls: readonly UsageRow[], role: SpeechRole): LastUse | null {
  const r = calls.findLast((x) => x.role === role && x.ok);
  return r ? { id: "local", at: r.at, fallback: false, ms: r.ms ?? null, model: r.model ?? null } : null;
}

/** Why this computer can't do `role` for the owner; null = it can. */
export function cantHere(c: Config, role: SpeechRole): SpeechCant | null {
  if (!localHere()) return "machine";
  return (role === "listen" ? localListener(ownLang(c)) : localSpeaker(speakLang(c))) ? null : "language";
}

/** The Settings view; `rows`: the usage ledger, oldest first. */
export function speechView(c: Config, rows: readonly UsageRow[], now = Date.now(), files: LocalFiles = localFiles, oldKeys: SpeechView["oldKeys"] = []): SpeechView {
  const cant = { listen: cantHere(c, "listen"), speak: cantHere(c, "speak") };
  const mine = rows.filter((r) => r.id === "local" && r.role !== "live");
  const calls = mine.filter((r) => !r.try);
  const month = monthRows(mine, now);
  const place = (role: SpeechRole) => (cant[role] ? null : 0);
  const { name, keyUrl } = SPEECH_PROVIDERS.local;
  const here: ProviderView = {
    id: "local", name, can: ROLES.filter((r) => !cant[r]), listen: place("listen"), speak: place("speak"), keySaved: true, keyUrl, ...statusOf(calls, now), health: healthOf(calls, month, now), free: true,
    files: { listen: files.state("listen", ownLang(c)), speak: files.state("speak", ownLang(c)) },
  };
  const { auto, ...saved } = speechSettings(c);
  return {
    cant, oldKeys, notice: null, retired: null,
    providers: localHere() ? [here] : [], listenReady: !cant.listen, speakReady: !cant.speak,
    auto, saved, last: { listen: lastUse(calls, "listen"), speak: lastUse(calls, "speak") }, monthUsd: 0,
    choice: { listen: choiceOf(c, "listen"), speak: choiceOf(c, "speak") },
    custom: { baseUrl: "", addressProblem: null, open: false },
    monthByRole: { listen: { usd: 0, seconds: here.health.month.listenSec }, speak: { usd: 0, chars: here.health.month.speakChars } },
    live: { source: liveSource(c), onlyHere: onlyHere(c, files), chosen: liveChosen(c), usedUsd: 0, capUsd: 0, reached: false, seconds: 0 },
  };
}
