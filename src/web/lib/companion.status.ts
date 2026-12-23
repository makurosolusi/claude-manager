import { AlertTriangle, AudioLines, CircleCheck, Cpu, FileSearch, Mic, MicOff, PenLine, Power, Send, Users, Volume2, type LucideIcon } from "lucide-react";
import { CONV_SAY, type ConvState } from "@/lib/conversation.vad.ts";

// What the companion's comic balloon says (T-890): one status, a pair of emoji and icons, and a 2 to 3 word label. Pure: every input is state
// the app already holds (the conversation, the manager's row and, when a caller has it, the tool the manager runs).

export type BalloonKind = "listening" | "hearing" | "transcribing" | "sending" | "waking" | "searching" | "thinking" | "team" | "speaking" | "paused" | "error" | "done" | "ready";
/** Animated extra the balloon draws after the label: sound dots, "…" or pulsing bars. */
export type BalloonAnim = "dots" | "ellipsis" | "bars" | null;

export interface BalloonStatus { kind: BalloonKind; emoji: string[]; icons: LucideIcon[]; label: string; anim: BalloonAnim }

export const BALLOON: Record<BalloonKind, BalloonStatus> = {
  listening: { kind: "listening", emoji: ["👂"], icons: [Mic], label: "Listening", anim: "dots" },
  hearing: { kind: "hearing", emoji: ["🗣️"], icons: [AudioLines], label: "Hearing you", anim: "dots" },
  transcribing: { kind: "transcribing", emoji: ["✍️"], icons: [PenLine], label: "Writing down", anim: "ellipsis" },
  sending: { kind: "sending", emoji: ["📤"], icons: [Send], label: "Sending", anim: "ellipsis" },
  /** The label names the manager: wakingOf. */
  waking: { kind: "waking", emoji: ["☕"], icons: [Power], label: "Waking", anim: "ellipsis" },
  searching: { kind: "searching", emoji: ["🔍"], icons: [FileSearch], label: "Searching data", anim: "ellipsis" },
  thinking: { kind: "thinking", emoji: ["🧠"], icons: [Cpu], label: "Processing", anim: "ellipsis" },
  team: { kind: "team", emoji: ["🤝"], icons: [Users], label: "Team at work", anim: "ellipsis" },
  speaking: { kind: "speaking", emoji: ["💬"], icons: [Volume2], label: "Speaking", anim: "bars" },
  paused: { kind: "paused", emoji: ["⏸️"], icons: [MicOff], label: "Paused", anim: null },
  error: { kind: "error", emoji: ["⚠️"], icons: [AlertTriangle], label: "Something failed", anim: null },
  done: { kind: "done", emoji: ["✅"], icons: [CircleCheck], label: "Done", anim: null },
  /** The greeting of a companion that just opened by itself. */
  ready: { kind: "ready", emoji: ["👋"], icons: [Mic], label: "Ready, click me", anim: null },
};

/** Tools of the manager that look something up or read; while one runs the balloon says it is searching. */
export const SEARCH_TOOLS: ReadonlySet<string> = new Set(["Read", "Grep", "Glob", "WebSearch", "WebFetch"]);

/** How long "Done" and an error stay up (ms). */
export const DONE_MS = 2200;
export const ERROR_MS = 6000;

/** Conversation notes that are failures, with the short words the balloon shows for each. */
const ERROR_LABEL: ReadonlyMap<string, string> = new Map([
  [CONV_SAY.notSent, "Couldn't send"],
  [CONV_SAY.errors, "Couldn't hear you"],
  [CONV_SAY.noKeys, "Voice key missing"],
  [CONV_SAY.noListenKey, "Listening key missing"],
  [CONV_SAY.noSpeakKey, "Speaking key missing"],
  [CONV_SAY.unsupported, "Mic unsupported"],
]);

export interface BalloonInput {
  state: ConvState;
  pause: number | null;
  note: { text: string } | null;
  /** Workers of the talked-to manager that still run. */
  workers: number;
  /** The manager's live tool, when the caller knows it. */
  tool?: string | null;
  /** The talked-to manager's name while its row is suspended or starting (wakingOf): a sent turn is waking it. */
  waking?: string | null;
}

/** Row statuses of a manager that has no live session yet: a turn sent now wakes it first. */
const ASLEEP: ReadonlySet<string> = new Set(["suspended", "starting"]);
/** The manager's name when its row says it is asleep or still starting, else null. */
export const wakingOf = (status: string | undefined, name: string): string | null => (status && ASLEEP.has(status) ? name : null);

/** The failure label of a conversation note, or null when the note is no failure. */
export const errorLabel = (note: { text: string } | null): string | null => (note ? ERROR_LABEL.get(note.text) ?? (note.text.startsWith(CONV_SAY.notSent) ? ERROR_LABEL.get(CONV_SAY.notSent)! : null) : null); // a notSent note may carry its reason after the sentence

/** The status for the conversation now, or null when nothing is going on (idle: the balloon hides). */
export function balloonOf(i: BalloonInput): BalloonStatus | null {
  if (i.state === "off") {
    const e = errorLabel(i.note);
    return e ? { ...BALLOON.error, label: e } : null;
  }
  if (i.state === "paused") return BALLOON.paused;
  if (i.state === "speaking") return BALLOON.speaking;
  if (i.state === "transcribing") return BALLOON.transcribing;
  // Sent to a manager with no live session: it is being woken until its row turns working (its first reply event).
  if (i.waking && (i.state === "sending" || i.state === "thinking" || i.state === "adding")) return { ...BALLOON.waking, label: `Waking ${i.waking}` };
  if (i.state === "sending" || i.pause !== null) return BALLOON.sending;
  if (i.state === "thinking" || i.state === "starting") {
    if (i.tool && SEARCH_TOOLS.has(i.tool)) return BALLOON.searching;
    return i.workers > 0 ? BALLOON.team : BALLOON.thinking;
  }
  return i.state === "hearing" ? BALLOON.hearing : BALLOON.listening;
}

/** A timer that shows `done` for DONE_MS after a running conversation ends cleanly, and an error for ERROR_MS: `onChange` gets the status to hold, or null. */
export interface Clock { set: (f: () => void, ms: number) => unknown; clear: (t: unknown) => void }
export function createHold(onChange: (s: BalloonStatus | null) => void, clock: Clock = { set: (f, ms) => setTimeout(f, ms), clear: (t) => clearTimeout(t as ReturnType<typeof setTimeout>) }) {
  let timer: unknown = null;
  const drop = () => { if (timer !== null) clock.clear(timer); timer = null; };
  return {
    /** A live status replaces any held one; null with `ended` (the conversation just ended, no failure) holds "Done"; a failure holds itself. */
    feed(live: BalloonStatus | null, ended: boolean): void {
      drop();
      if (live && live.kind !== "error") { onChange(live); return; }
      const hold = live ?? (ended ? BALLOON.done : null);
      onChange(hold);
      if (hold) timer = clock.set(() => { timer = null; onChange(null); }, hold.kind === "error" ? ERROR_MS : DONE_MS);
    },
    stop: drop,
  };
}
