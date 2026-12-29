import type { CheckResult } from "../../server/speech.api.ts";
import type { ToneKey } from "@/lib/color.tokens.ts";
import { sendJson } from "@/lib/api.write.ts";
import { fmtUsd } from "@/lib/format.ts";
import { fmtMs, getSpeech, nameOf, orderOf, SPEECH_API, speechError, type ProviderView, type SpeechProviderId, type SpeechRole, type SpeechView } from "@/lib/speech.client.ts";
import { usableIn } from "@/lib/speech.gallery.ts";
import { filesLine, filesTogether, firstOf, gotWords, heardLanguages, HERE, hereCan, hereOf, mb, notYet } from "@/lib/speech.here.ts";
import { playClipHere } from "@/lib/voice.browser.ts";
import { agoText, problemWords, testVoice, type VoiceTestResult, type VoiceView } from "@/lib/voice.client.ts";

// Settings › Voice: the plain words of the status line (heroLine, heroFix, factsOf), "What voice can do" (abilitiesOf) and the
// "Test everything" run (runChecks). Pure where it can be; the network steps take their calls as arguments for tests.

export type { CheckResult };
export const CHECK_PATH = `${SPEECH_API}/check`;
/** The silent check on opening the page runs at most this often per tab. */
export const AUTO_CHECK_GAP_MS = 10 * 60_000;
export const AUTO_CHECK_KEY = "cm.voice.checkedAt";
/** Where a fix for a missing listening key lands: the OpenAI card, its key field opens. */
export const LISTEN_KEY_SPOT = "speech-openai";
/** Where a fix for a missing speaking key lands: the OpenRouter card (listens and speaks). */
export const SPEAK_KEY_SPOT = "speech-openrouter";
export const TELEGRAM_HREF = "#/settings/notifications?focus=telegram";
export const NOT_HEARD = "Didn't catch any words. Try again a bit closer.";
const ANY = "*";

/** "coming": this computer goes first and gets its files by itself; "failed": it could not get them. */
export type HeroState = "loading" | "ready" | "listen" | "speak" | "none" | "covering" | "coming" | "failed";
const HERO: Readonly<Record<Exclude<HeroState, "covering" | "coming" | "failed">, string>> = {
  loading: "Checking voice…",
  ready: "Voice is ready. You can talk and your managers can talk back.",
  listen: "You can talk to your managers. Add a key that speaks so they can talk back.",
  speak: "Your managers can talk to you. Add an OpenAI or OpenRouter key so you can talk to them.",
  none: "Voice needs a key first. One OpenRouter key does both listening and speaking.",
};
const HERO_HERE = "Voice is ready. You can talk and your managers can talk back, all on this computer.";
const BUILT_IN = "Your managers can already speak with this Mac's voice. Add a key so they can hear you too, with better voices.";
const MAC_VOICE = "This Mac's voice";
/** No key speaks or listens, so the Mac's own voice is all there is. */
const builtInAlone = (view: SpeechView): boolean => !view.listenReady && view.builtInVoice?.only === true;
const BAD_WORDS: Readonly<Partial<Record<ProviderView["status"], string>>> = { limit: "at its limit", down: "not answering", refused: "refusing its key" };

/** The first provider of a role that has a key but can't be used now, and the one covering for it. */
function covering(view: SpeechView, role: SpeechRole): { first: ProviderView; other: ProviderView } | null {
  const keyed = orderOf(view, role).map((id) => view.providers.find((p) => p.id === id)!).filter((p) => p.keySaved);
  const first = keyed[0];
  const other = keyed.find((p) => p.status === "ready" && !(p.id === HERE && notYet(view, role)));
  return first && BAD_WORDS[first.status] && other ? { first, other } : null;
}

const ROLES: readonly SpeechRole[] = ["listen", "speak"];
/** This computer leads for `waiting` but has no files yet; nobody else does the job of `stuck` meanwhile; `byMac`: only this
 * Mac's own voice speaks meanwhile. Null = nothing is waited for. */
function waitingHere(view: SpeechView): { files: NonNullable<ReturnType<typeof filesTogether>>; stuck: SpeechRole[]; byMac: boolean } | null {
  const sets = hereOf(view)?.files;
  const waiting = ROLES.filter((r) => firstOf(view, r) === HERE && notYet(view, r));
  const other = (r: SpeechRole) => orderOf(view, r).some((id) => id !== HERE && usableIn(view, id) && view.providers.find((p) => p.id === id)?.status === "ready");
  const stuck = waiting.filter((r) => !((r === "speak" && !!view.builtInVoice) || other(r)));
  const byMac = waiting.includes("speak") && !!view.builtInVoice && !other("speak");
  const files = sets && filesTogether((stuck.length ? stuck : waiting).map((r) => sets[r]));
  if (!files) return null;
  if (files.state === "failed") return { files, stuck, byMac };
  // The size counts every file set this computer is still to get, also for a role someone else does meanwhile.
  const toGet = waiting.map((r) => sets[r]).filter((f) => f.state !== "failed");
  const sum = (key: "done" | "total") => toGet.reduce((n, f) => n + f[key], 0);
  return { files: { ...files, done: sum("done"), total: sum("total") }, stuck, byMac };
}

/** The status sentence while this computer's files are not here: what works meanwhile, then how far they are. They come by themselves, so it asks for nothing. */
function waitingLine({ files, stuck, byMac }: NonNullable<ReturnType<typeof waitingHere>>): { state: HeroState; text: string; tone: ToneKey } {
  const [both, listen, speak] = [stuck.length === 2, stuck[0] === "listen", stuck[0] === "speak"];
  if (files.state === "failed") {
    const talk = byMac ? "Your managers can talk with this Mac's voice for now" : "Your managers can talk to you";
    const lead = both ? "Voice doesn't work yet." : listen ? `${talk}, but you can't talk to them yet.` : speak ? "You can talk to your managers, but they can't talk back yet." : "Voice works, but not with this computer's own files yet.";
    return { state: "failed", text: `${lead} ${filesLine(files, stuck[0] ?? "listen")}`, tone: "warning" };
  }
  const lead = listen && !both ? (byMac ? "Your managers can already talk, with this Mac's voice for now." : "Your managers can talk to you.") : speak ? "You can talk to your managers." : both ? "" : "Voice works.";
  const rest = files.state === "missing" ? `This computer's files come by themselves the first time you use it (${mb(files.total)} MB).`
    : both ? `Voice starts by itself once this computer has its files: ${gotWords(files)}.`
    : listen ? `You can talk to them once this computer has its files: ${gotWords(files)}.`
    : speak ? `They talk back once this computer has its files: ${gotWords(files)}.` : `This computer is getting its own files: ${gotWords(files)}.`;
  return { state: "coming", text: `${lead} ${rest}`.trim(), tone: "info" };
}
/** This computer speaks, but doesn't hear the owner's language and nobody else listens. */
const deafHere = (view: SpeechView): boolean => !view.listenReady && hereCan(view, "speak") && !hereCan(view, "listen");
const HEARS_ONLY = () => `This computer hears ${heardLanguages()}. For your language, add an OpenAI or OpenRouter key.`;

/** A provider that refused its key while no other key works. */
const refusedOnly = (view: SpeechView) => view.providers.find((p) => p.keySaved && p.status === "refused");

/** The status sentence and its state. The server's `notice` is shown under it, not here. */
export function heroLine(view: SpeechView | undefined): { state: HeroState; text: string; tone: ToneKey } {
  if (!view) return { state: "loading", text: HERO.loading, tone: "info" };
  const { listenReady: l, speakReady: s } = view;
  const refused = !l && !s ? refusedOnly(view) : undefined;
  if (refused) return { state: "none", text: `${refused.name} refused its key, so voice doesn't work. Paste a new one.`, tone: "danger" };
  if (!l && !s) return { state: "none", text: HERO.none, tone: "warning" };
  if (builtInAlone(view)) {
    const bad = refusedOnly(view);
    return bad ? { state: "speak", text: `${bad.name} refused its key, so your managers can't hear you; they speak with this Mac's voice. Paste a new one.`, tone: "danger" } : { state: "speak", text: BUILT_IN, tone: "info" };
  }
  const c = covering(view, "listen") ?? covering(view, "speak");
  if (c && l && s) return { state: "covering", text: `Voice works. ${c.first.name} is ${BAD_WORDS[c.first.status]}; ${c.other.id === HERE ? "this computer" : c.other.name} is covering.`, tone: "warning" };
  if (!s) return { state: "listen", text: HERO.listen, tone: "warning" };
  const waiting = waitingHere(view);
  if (deafHere(view)) return { state: "speak", text: `Your managers can talk to you${waiting?.stuck.length ? " once this computer has its files" : ""}. ${HEARS_ONLY()}`, tone: "warning" };
  if (!l) return { state: "speak", text: HERO.speak, tone: "warning" };
  if (waiting) return waitingLine(waiting);
  return { state: "ready", text: ROLES.every((r) => firstOf(view, r) === HERE) ? HERO_HERE : HERO.ready, tone: "success" };
}

/** The one button of the status line: where what is missing gets fixed; null when everything works. */
export function heroFix(view: SpeechView): { label: string; spot: string } | null {
  const { state } = heroLine(view);
  if (state === "none" || builtInAlone(view)) {
    const refused = refusedOnly(view);
    return refused ? { label: `Fix the ${refused.name} key`, spot: `speech-${refused.id}` } : { label: "Add a key", spot: `speech-${START_PROVIDER}` };
  }
  if (state === "listen") return ADD_SPEAK;
  if (state === "speak") return ADD_LISTEN;
  if (state === "failed") return { label: "See this computer", spot: `speech-${HERE}` };
  const c = state === "covering" ? covering(view, "listen") ?? covering(view, "speak") : null;
  return c && { label: `${c.first.status === "refused" ? "Fix" : "Check"} ${c.first.name}`, spot: `speech-${c.first.id}` };
}

/** The three facts under the hero sentence: who hears, who speaks, this month. */
export function factsOf(view: SpeechView, now: number): { label: string; value: string }[] {
  const used = (role: SpeechRole) => {
    const last = view.last?.[role];
    if (!last) return "No one yet";
    const p = view.providers.find((x) => x.id === last.id);
    return [nameOf(view, last.id), fmtMs(p?.health?.p50Ms ?? last.ms), agoText(last.at, now)].filter(Boolean).join(" · ");
  };
  const sum = (pick: (m: ProviderView["health"]["month"]) => number) => view.providers.reduce((n, p) => n + (p.health ? pick(p.health.month) : 0), 0);
  const sec = sum((m) => m.listenSec);
  const chars = sum((m) => m.speakChars);
  const month = [fmtUsd(view.monthUsd ?? 0)];
  if (sec > 0) month.push(`${Math.max(1, Math.round(sec / 60))} min heard`);
  if (chars > 0) month.push(`${chars.toLocaleString("en-US")} characters spoken`);
  return [{ label: "Hears with", value: used("listen") }, { label: "Speaks with", value: view.builtInVoice?.only ? MAC_VOICE : used("speak") }, { label: "This month", value: month.join(" · ") }];
}

export type AbilityId = "mic" | "conversation" | "replies" | "updates" | "telegram";
/** A jump to the exact row: a `data-spot` on this page, or another page's address. */
export type AbilityFix = { label: string; spot: string } | { label: string; href: string };
export interface Ability {
  id: AbilityId; title: string; hint: string;
  /** null: the row shows the Spoken updates switch instead of a badge. */
  badge: { tone: ToneKey; text: string } | null;
  fix?: AbilityFix;
  /** A second line (no recorder in this browser, or what Spoken updates would do now). */
  note?: string;
}
export interface AbilityContext {
  telegramOn: boolean;
  /** Telegram has a working bot and a paired owner; undefined when unknown (host down or not read yet). */ telegramSetUp?: boolean;
  /** Chats with spoken replies on; null when unknown. */ repliesOn: number | null; canRecord: boolean;
  /** summaryLine of Spoken updates. */ updatesLine?: string;
}

const READY = { tone: "success", text: "Ready" } as const;
const NEEDS_LISTEN = { tone: "warning", text: "Needs a voice-to-text key" } as const;
const NEEDS_SPEAK = { tone: "warning", text: "Needs a key that speaks" } as const;
const ADD_LISTEN = { label: "Add a key that listens", spot: LISTEN_KEY_SPOT };
const ADD_SPEAK = { label: "Add a key that speaks", spot: SPEAK_KEY_SPOT };
const SET_UP_TELEGRAM: AbilityFix = { label: "Set up Telegram", href: TELEGRAM_HREF };

/** The provider to start with while no key works: OpenRouter, one key for listening and speaking. */
export const START_PROVIDER: SpeechProviderId = "openrouter";

type Badge = NonNullable<Ability["badge"]>;
/** The state of one role: who does it is named when it is this computer, and its files when they hold it up. */
function roleBadge(view: SpeechView, role: SpeechRole): Badge {
  if (!(role === "listen" ? view.listenReady : view.speakReady)) return role === "listen" ? NEEDS_LISTEN : NEEDS_SPEAK;
  if (firstOf(view, role) !== HERE) return READY;
  const waiting = waitingHere(view);
  const files = hereOf(view)?.files?.[role];
  if (!files || files.state === "ready") return { tone: "success", text: "Ready · this computer" };
  if (!waiting?.stuck.includes(role)) return READY; // someone else does it meanwhile
  return files.state === "fetching" ? { tone: "info", text: `Getting ready · ${gotWords(files)}` } : files.state === "missing" ? { tone: "neutral", text: "Comes by itself" } : { tone: "warning", text: "Not ready yet" };
}

/** What voice can do, each with its state. A row's own fix is only a jump to another page (Telegram); the key fixes the
 * rows share are given once by keyFixes, so the page never repeats an "Add a key" button. */
export function abilitiesOf(view: SpeechView, voice: VoiceView | undefined, c: AbilityContext): Ability[] {
  const l = view.listenReady;
  const s = view.speakReady;
  const [hear, talk] = [roleBadge(view, "listen"), roleBadge(view, "speak")];
  const n = c.repliesOn ?? 0;
  const lacks = view.builtInVoice?.only ? view.builtInVoice.lacks : null;
  return [
    { id: "mic", title: "Mic in chat", hint: "Talk instead of typing in any chat.", badge: hear,
      ...(c.canRecord ? {} : { note: "This browser can't record audio here." }) },
    { id: "conversation", title: "Conversation mode", hint: "Talk back and forth, hands free.", badge: hear.tone !== "success" ? hear : talk.tone !== "success" ? talk : hear.text === talk.text ? hear : READY },
    { id: "replies", title: "Spoken replies", hint: "Managers answer out loud in a chat.",
      badge: talk.tone !== "success" ? talk : n > 0 ? { tone: "success", text: `On in ${n} ${n === 1 ? "chat" : "chats"}` } : { tone: "neutral", text: "Off · turn on in any chat" },
      ...(lacks ? { note: `This Mac has no ${lacks} voice, so it reads with its default one.` } : {}) },
    // Without a key that speaks, that is the reason it stays quiet; the service line would hide it.
    { id: "updates", title: "Spoken updates", hint: "A short spoken note while you're away.", badge: !s ? NEEDS_SPEAK : voice ? null : { tone: "info", text: "Checking…" },
      ...(s && c.updatesLine ? { note: c.updatesLine } : {}) },
    { id: "telegram", title: "Telegram voice notes", hint: "Send a voice note; the answer comes as text and voice.",
      ...(!c.telegramOn ? { badge: { tone: "neutral", text: "Telegram is off" }, fix: SET_UP_TELEGRAM }
        : c.telegramSetUp === false ? { badge: { tone: "neutral", text: "Telegram isn't set up" }, fix: SET_UP_TELEGRAM, note: "Connect a bot in Settings › Notifications › Telegram first." }
        : c.telegramSetUp === undefined && l ? { badge: { tone: "neutral", text: "Can't check Telegram right now" } }
        : { badge: hear }) },
  ];
}

/** The line and the shared key fixes under "What voice can do", each fix once. No key works yet: only a line pointing at
 * step 1. Everything ready: null. */
export function keyFixes(view: SpeechView): { text: string; fixes: AbilityFix[] } | null {
  if (!view.listenReady && !view.speakReady) return { text: "Add a key in step 1 to start; each row says what it still needs.", fixes: [] };
  if (deafHere(view)) return { text: HEARS_ONLY(), fixes: [ADD_LISTEN] };
  if (!view.listenReady) return { text: "Hearing you needs a voice-to-text key, such as OpenAI or OpenRouter.", fixes: [ADD_LISTEN] };
  if (!view.speakReady) return { text: "Talking back needs a key that speaks, such as OpenRouter.", fixes: [ADD_SPEAK] };
  return null;
}

/** One line of the results checklist. */
export interface CheckLine { tone: "ok" | "bad" | "info"; text: string }

/** POST /api/speech/check: every provider with a key, in parallel. */
export const checkSpeech = () => sendJson<{ results: CheckResult[] }>("POST", CHECK_PATH, {}, ANY);

/** The checklist lines of the key checks, in the providers' order. */
export function checkLines(view: SpeechView, results: readonly CheckResult[]): CheckLine[] {
  const worked = (r: CheckResult) => results.find((o) => o.id !== r.id && o.works === true && view.providers.find((p) => p.id === o.id)?.can.some((c) => view.providers.find((p) => p.id === r.id)?.can.includes(c)));
  return results.map((r): CheckLine => {
    const name = nameOf(view, r.id);
    const ms = fmtMs(r.ms);
    if (r.works === true) return { tone: "ok", text: `${name}: ${r.id === "server" ? "reachable" : "key works"}${ms ? ` · ${ms}` : ""}` };
    if (r.works === false) return { tone: "bad", text: `${name}: key refused. Paste a new one.` };
    const other = worked(r);
    return { tone: "bad", text: other ? `${name}: not answering. ${nameOf(view, other.id)} covers.` : `${name}: not answering.` };
  });
}

export interface CheckDeps {
  check: () => Promise<{ results: CheckResult[] }>;
  /** Speaks a test sentence here (testVoice "here", played in this browser). */
  speak: () => Promise<VoiceTestResult>;
  reload: () => Promise<SpeechView>;
}
const playHere = async (): Promise<VoiceTestResult> => {
  const r = await testVoice("here");
  if (r.ok && r.id) playClipHere(r.id);
  return r;
};
export const CHECK_DEPS: CheckDeps = { check: checkSpeech, speak: playHere, reload: () => getSpeech() };

const NO_KEYS = "No keys yet: add one in step 1.";
/** Test everything: the key checks, then (speaking ready and the host running) a spoken test sentence, then the next step
 * (no key saved: add one; hearing works: try the mic).
 * `onLines` gets the list as it grows. Returns the lines and the view read after the test (null when not re-read). */
export async function runChecks(view: SpeechView, hostRunning: boolean, deps: CheckDeps = CHECK_DEPS, onLines: (l: CheckLine[]) => void = () => {}): Promise<{ lines: CheckLine[]; view: SpeechView | null }> {
  const lines: CheckLine[] = [];
  const add = (...l: CheckLine[]) => { lines.push(...l); onLines([...lines]); };
  try {
    add(...checkLines(view, (await deps.check()).results));
  } catch (e) {
    add({ tone: "bad", text: `Couldn't check the keys: ${speechError(e)}` });
  }
  let after: SpeechView | null = null;
  if (view.speakReady && hostRunning) {
    try {
      const r = await deps.speak();
      if (r.ok) {
        after = await deps.reload().catch((e: unknown) => { console.warn(`voice: GET ${SPEECH_API} after the test sentence failed: ${speechError(e)}`); return null; });
        const last = after?.last?.speak;
        const ms = fmtMs(r.ms ?? last?.ms);
        const by = (after ?? view).builtInVoice?.only ? "this Mac's voice" : last && nameOf(after!, last.id);
        add({ tone: "ok", text: `Spoke a test sentence${by ? ` with ${by}` : ""}${ms ? ` · ${ms}` : ""}` });
      } else add({ tone: "bad", text: `Couldn't speak: ${problemWords(r.kind, r.error ?? "no answer")}` });
    } catch (e) {
      add({ tone: "bad", text: `Couldn't speak: ${speechError(e)}` });
    }
  }
  if (!view.providers.some((p) => p.keySaved) && !view.custom?.open) add({ tone: "info", text: NO_KEYS });
  else if (view.listenReady) add({ tone: "info", text: "Now try the mic" });
  return { lines, view: after };
}

/** The Try the mic line: what was heard, by whom and how fast. */
export function heardLine(view: SpeechView | undefined, h: { text: string; via?: SpeechProviderId; ms?: number }): CheckLine {
  const text = h.text.trim();
  if (!text) return { tone: "bad", text: NOT_HEARD };
  const parts = [`Heard: “${text}”`];
  if (h.via) parts.push(view ? nameOf(view, h.via) : h.via);
  if (h.ms !== undefined) parts.push(fmtMs(h.ms));
  return { tone: "ok", text: parts.filter(Boolean).join(" · ") };
}

/** Whole seconds left of a `maxMs` recording: 3, 2, 1. */
export const secondsLeft = (elapsed: number, maxMs: number): number => Math.max(1, Math.ceil((maxMs - elapsed) / 1000));

/** True (and stamped) when the silent check on opening is due: at most once per AUTO_CHECK_GAP_MS per tab. */
export function claimAutoCheck(store: Pick<Storage, "getItem" | "setItem"> | undefined, now: number): boolean {
  if (!store) return false;
  const last = Number(store.getItem(AUTO_CHECK_KEY));
  if (Number.isFinite(last) && last > 0 && now - last < AUTO_CHECK_GAP_MS) return false;
  store.setItem(AUTO_CHECK_KEY, String(now));
  return true;
}
