import type { ToneKey } from "@/lib/color.tokens.ts";
import { languageName } from "@/lib/languages.ts";
import { fmtMs, getSpeech, SPEECH_API, speechError, type SpeechProviderId, type SpeechRole, type SpeechView } from "@/lib/speech.client.ts";
import { cantHearLine, cantOf, CANT_RUN, cantRun, filesLine, filesTogether, gotWords, HERE, heardLanguages, hereCan, hereOf, mb, notYet } from "@/lib/speech.here.ts";
import { playClipHere } from "@/lib/voice.browser.ts";
import { agoText, problemWords, testVoice, type VoiceTestResult, type VoiceView } from "@/lib/voice.client.ts";

// Settings › Voice: the plain words of the status line (heroLine, factsOf), "What voice can do" (abilitiesOf) and the
// "Test everything" run (runChecks). Pure where it can be; the network steps take their calls as arguments for tests.

export const TELEGRAM_HREF = "#/settings/notifications?focus=telegram";
export const NOT_HEARD = "Didn't catch any words. Try again a bit closer.";

/** "coming": this computer gets its files by itself; "failed": it could not get them; "language": it can't do a role in the owner's language; "machine": nothing runs here. */
export type HeroState = "loading" | "ready" | "coming" | "failed" | "language" | "machine";
interface Hero { state: HeroState; text: string; tone: ToneKey }
const HERO_READY = "Voice is ready. You can talk and your managers can talk back, all on this computer.";
const MAC_VOICE = "This Mac's voice";
const ROLES: readonly SpeechRole[] = ["listen", "speak"];

/** What waits for files: `stuck` = the roles nothing does meanwhile; `byMac`: this Mac's own voice speaks meanwhile. Null = nothing is waited for. */
function waitingHere(view: SpeechView): { files: NonNullable<ReturnType<typeof filesTogether>>; stuck: SpeechRole[]; byMac: boolean } | null {
  const sets = hereOf(view)?.files;
  const waiting = ROLES.filter((r) => hereCan(view, r) && notYet(view, r));
  const byMac = waiting.includes("speak") && !!view.builtInVoice;
  const stuck = waiting.filter((r) => !(r === "speak" && byMac));
  const files = sets && filesTogether((stuck.length ? stuck : waiting).map((r) => sets[r]));
  if (!files) return null;
  if (files.state === "failed") return { files, stuck, byMac };
  const toGet = waiting.map((r) => sets[r]).filter((f) => f.state !== "failed");
  const sum = (key: "done" | "total") => toGet.reduce((n, f) => n + f[key], 0);
  return { files: { ...files, done: sum("done"), total: sum("total") }, stuck, byMac };
}

/** The status sentence while this computer's files are not here: what works meanwhile, then how far they are. They come by themselves, so it asks for nothing. */
function waitingLine({ files, stuck, byMac }: NonNullable<ReturnType<typeof waitingHere>>): Hero {
  const [both, listen, speak] = [stuck.length === 2, stuck[0] === "listen", stuck[0] === "speak"];
  if (files.state === "failed") {
    const talk = byMac ? "Your managers can talk with this Mac's voice for now" : "Your managers can talk to you";
    const lead = both ? "Voice doesn't work yet." : listen ? `${talk}, but you can't talk to them yet.` : speak ? "You can talk to your managers, but they can't talk back yet." : "Voice works, but not with this computer's own files yet.";
    return { state: "failed", text: `${lead} ${filesLine(files, stuck[0] ?? "listen")}`, tone: "info" };
  }
  const lead = listen && !both ? (byMac ? "Your managers can already talk, with this Mac's voice for now." : "Your managers can talk to you.") : speak ? "You can talk to your managers." : both ? "" : "Voice works.";
  const rest = files.state === "missing" ? `This computer's files come by themselves the first time you use it (${mb(files.total)} MB).`
    : both ? `Voice starts by itself once this computer has its files: ${gotWords(files)}.`
    : listen ? `You can talk to them once this computer has its files: ${gotWords(files)}.`
    : speak ? `They talk back once this computer has its files: ${gotWords(files)}.` : `This computer is getting its own files: ${gotWords(files)}.`;
  return { state: "coming", text: `${lead} ${rest}`.trim(), tone: "info" };
}

/** The status sentence and its state. `lang`: what the owner speaks, `spoken`: what the voice reads in; null = not known. */
export function heroLine(view: SpeechView | undefined, lang: string | null = null, spoken: string | null = null): Hero {
  if (!view) return { state: "loading", text: "Checking voice…", tone: "info" };
  if (cantRun(view)) return { state: "machine", text: CANT_RUN, tone: "info" };
  const waiting = waitingHere(view);
  const named = (l: string | null) => (l ? languageName(l) : "your language");
  if (cantOf(view, "listen")) {
    if (cantOf(view, "speak")) return { state: "language", text: `Voice doesn't work in ${named(lang)} yet. Text works as always. It hears ${heardLanguages()}.`, tone: "info" };
    const talk = `Your managers can talk to you${waiting?.stuck.includes("speak") ? " once this computer has its files" : ""}.`;
    return { state: "language", text: `${talk} ${cantHearLine(lang)}`, tone: "info" };
  }
  if (cantOf(view, "speak")) return { state: "language", text: `You can talk to your managers. This computer can't speak ${named(spoken)} yet.`, tone: "info" };
  return waiting ? waitingLine(waiting) : { state: "ready", text: HERO_READY, tone: "success" };
}

/** The facts under the checks: who hears, who speaks, this month. */
export function factsOf(view: SpeechView, now: number): { label: string; value: string }[] {
  const here = hereOf(view);
  const used = (role: SpeechRole) => {
    const last = view.last?.[role];
    if (last?.id !== HERE) return "Not used yet"; // an older call through a service says nothing about today
    return ["This computer", last.model, fmtMs(here?.health?.p50Ms ?? last.ms), agoText(last.at, now)].filter(Boolean).join(" · ");
  };
  const { listenSec: sec = 0, speakChars: chars = 0 } = here?.health?.month ?? {};
  const month = [sec > 0 ? `${Math.max(1, Math.round(sec / 60))} min heard` : "", chars > 0 ? `${chars.toLocaleString("en-US")} characters spoken` : ""].filter(Boolean);
  return [{ label: "Hears with", value: used("listen") }, { label: "Speaks with", value: view.builtInVoice?.only ? MAC_VOICE : used("speak") }, { label: "This month", value: month.join(" · ") || "Nothing yet" }];
}

export type AbilityId = "mic" | "conversation" | "replies" | "updates" | "telegram";
export interface Ability {
  id: AbilityId; title: string; hint: string;
  /** null: the row shows the Spoken updates switch instead of a badge. */
  badge: { tone: ToneKey; text: string } | null;
  /** A jump to the page that sets it up. */ fix?: { label: string; href: string };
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
const SET_UP_TELEGRAM = { label: "Set up Telegram", href: TELEGRAM_HREF };

type Badge = NonNullable<Ability["badge"]>;
/** The state of one role, and its files when they hold it up. */
function roleBadge(view: SpeechView, role: SpeechRole): Badge {
  const cant = cantOf(view, role);
  if (cant) return { tone: "neutral", text: cant === "machine" ? "Not on this computer" : "Not in this language yet" };
  const files = hereOf(view)?.files?.[role];
  if (!files || files.state === "ready" || !waitingHere(view)?.stuck.includes(role)) return READY;
  return files.state === "fetching" ? { tone: "info", text: `Getting ready · ${gotWords(files)}` } : { tone: "neutral", text: files.state === "missing" ? "Comes by itself" : "Not ready yet" };
}

/** What voice can do, each with its state. A row's own fix is only a jump to another page (Telegram). */
export function abilitiesOf(view: SpeechView, voice: VoiceView | undefined, c: AbilityContext): Ability[] {
  const [hear, talk] = [roleBadge(view, "listen"), roleBadge(view, "speak")];
  const n = c.repliesOn ?? 0;
  const lacks = view.builtInVoice?.only ? view.builtInVoice.lacks : null;
  return [
    { id: "mic", title: "Mic in chat", hint: "Talk instead of typing in any chat.", badge: hear,
      ...(c.canRecord ? {} : { note: "This browser can't record audio here." }) },
    { id: "conversation", title: "Conversation mode", hint: "Talk back and forth, hands free.", badge: hear.tone !== "success" ? hear : talk },
    { id: "replies", title: "Spoken replies", hint: "Managers answer out loud in a chat.",
      badge: talk.tone !== "success" ? talk : n > 0 ? { tone: "success", text: `On in ${n} ${n === 1 ? "chat" : "chats"}` } : { tone: "neutral", text: "Off · turn on in any chat" },
      ...(lacks ? { note: `This Mac has no ${lacks} voice, so it reads with its default one.` } : {}) },
    { id: "updates", title: "Spoken updates", hint: "A short spoken note while you're away.", badge: cantOf(view, "speak") ? talk : voice ? null : { tone: "info", text: "Checking…" },
      ...(c.updatesLine ? { note: c.updatesLine } : {}) },
    { id: "telegram", title: "Telegram voice notes", hint: "Send a voice note; the answer comes as text and voice.",
      ...(!c.telegramOn ? { badge: { tone: "neutral", text: "Telegram is off" }, fix: SET_UP_TELEGRAM }
        : c.telegramSetUp === false ? { badge: { tone: "neutral", text: "Telegram isn't set up" }, fix: SET_UP_TELEGRAM, note: "Connect a bot in Settings › Notifications › Telegram first." }
        : c.telegramSetUp === undefined && hear.tone === "success" ? { badge: { tone: "neutral", text: "Can't check Telegram right now" } }
        : { badge: hear }) },
  ];
}

/** One line of the results checklist. */
export interface CheckLine { tone: "ok" | "bad" | "info"; text: string }

export interface CheckDeps {
  /** Speaks a test sentence here (testVoice "here", played in this browser). */
  speak: () => Promise<VoiceTestResult>;
  reload: () => Promise<SpeechView>;
}
const playHere = async (): Promise<VoiceTestResult> => {
  const r = await testVoice("here");
  if (r.ok && r.id) playClipHere(r.id);
  return r;
};
export const CHECK_DEPS: CheckDeps = { speak: playHere, reload: () => getSpeech() };

/** Whether each role has its files, as a line of the checklist. */
export function fileLines(view: SpeechView, lang: string | null = null): CheckLine[] {
  return ROLES.map((role): CheckLine => {
    const name = role === "listen" ? "Listening" : "Speaking";
    if (cantOf(view, role)) return { tone: "info", text: role === "listen" ? cantHearLine(lang) : `${name}: not in your language yet.` };
    const f = hereOf(view)?.files?.[role];
    return { tone: f?.state === "failed" ? "bad" : f && f.state !== "ready" ? "info" : "ok", text: `${name}: ${f ? filesLine(f, role) : "ready"}` };
  });
}

/** Test everything: the files, then (speaking ready and the host running) a spoken test sentence, then the next step.
 * `onLines` gets the list as it grows. Returns the lines and the view read after the test (null when not re-read). */
export async function runChecks(view: SpeechView, hostRunning: boolean, deps: CheckDeps = CHECK_DEPS, onLines: (l: CheckLine[]) => void = () => {}, lang: string | null = null): Promise<{ lines: CheckLine[]; view: SpeechView | null }> {
  const lines: CheckLine[] = [];
  const add = (...l: CheckLine[]) => { lines.push(...l); onLines([...lines]); };
  add(...fileLines(view, lang));
  let after: SpeechView | null = null;
  if (view.speakReady && hostRunning) {
    try {
      const r = await deps.speak();
      if (r.ok) {
        after = await deps.reload().catch((e: unknown) => { console.warn(`voice: GET ${SPEECH_API} after the test sentence failed: ${speechError(e)}`); return null; });
        const ms = fmtMs(r.ms ?? after?.last?.speak?.ms);
        add({ tone: "ok", text: `Spoke a test sentence${(after ?? view).builtInVoice?.only ? " with this Mac's voice" : ""}${ms ? ` · ${ms}` : ""}` });
      } else add({ tone: "bad", text: `Couldn't speak: ${problemWords(r.kind, r.error ?? "no answer")}` });
    } catch (e) {
      add({ tone: "bad", text: `Couldn't speak: ${speechError(e)}` });
    }
  }
  if (view.listenReady) add({ tone: "info", text: "Now try the mic" });
  return { lines, view: after };
}

/** The Try the mic line: what was heard and how fast. */
export function heardLine(h: { text: string; via?: SpeechProviderId; ms?: number }): CheckLine {
  const text = h.text.trim();
  if (!text) return { tone: "bad", text: NOT_HEARD };
  return { tone: "ok", text: [`Heard: “${text}”`, h.ms === undefined ? "" : fmtMs(h.ms)].filter(Boolean).join(" · ") };
}

/** Whole seconds left of a `maxMs` recording: 3, 2, 1. */
export const secondsLeft = (elapsed: number, maxMs: number): number => Math.max(1, Math.ceil((maxMs - elapsed) / 1000));
