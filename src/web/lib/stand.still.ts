// A chat that stands still says it once: one strip over the message box, with one button. Everything that can say so is weighed here.
import { words } from "../../lang/lang.ts";
import type { HealthItem } from "../../server/managers.types.ts";
import { sayWarning } from "./host.say.ts";
import { RESTART_SAY } from "./host.words.ts";

const SAY = words(
  {
    send: "Send", resume: "Resume", notSent: "Not sent yet. Send it now?", unsent: "Your message has not been sent yet.",
    restart: "Cut off by a restart.", crashed: "Claude stopped unexpectedly.", stopped: "This chat is stopped.",
    paused: "Paused to free up room.", pausedHow: "Send a message and Claude picks up where you left off.",
    picking: "Picking up where you left off…", terminal: "Running in a terminal. Watch it here; reply there.",
  },
  {
    send: "Kirim", resume: "Lanjutkan", notSent: "Belum terkirim. Kirim sekarang?", unsent: "Pesan Anda belum terkirim.",
    restart: "Terputus karena dimulai ulang.", crashed: "Claude berhenti tiba-tiba.", stopped: "Chat ini berhenti.",
    paused: "Dijeda agar ada ruang.", pausedHow: "Kirim pesan, lalu Claude melanjutkan dari bagian terakhir.",
    picking: "Melanjutkan dari bagian terakhir…", terminal: "Berjalan di terminal. Pantau di sini, balas di sana.",
  },
);

/** Warnings that keep a chat from going on until he does something about them, the worst first. */
const BLOCKED = ["startup-failed", "session-missing-no-vault", "session-missing", "missing-transcript", "session-broken", "crash-loop", "bg-session"];
/** A limit or a connection the chat waits for. */
const WAITING = ["connection-none-usable", "connection-waiting", "connection-failed-terminal", "budget-paused"];
/** Said by the strip for a chat cut off in its work; they are never shown beside it. */
const CUT = ["crash-unsafe", "crash-resuming", "crashed", "host-restart", "message-unsent"];

export type StandAct = { do: "send" } | { do: "resume"; note: boolean };
export type Stand =
  /** The card in the conversation (could not start) or the budget's own strip says it. */
  | { kind: "startup" }
  | { kind: "budget" }
  /** A warning of the host with its own words and button. */
  | { kind: "warning"; item: HealthItem }
  | { kind: "line"; tone: "warning" | "danger" | "info"; text: string; button: { label: string; act: StandAct } | null };

export interface StandInput {
  health: readonly HealthItem[];
  chat: { status: string; exit: { reason: string } | null; outside?: unknown };
  /** It could not start: its card shows in the conversation. */
  startup: boolean;
  budget: boolean;
  /** A message of his is on its way. */
  sending: boolean;
  /** The message box holds words or files. */
  words: boolean;
  /** He pressed Send and it did not go. */
  unsent: boolean;
  /** Claude is not running: the bar that says so is the one strip. */
  hostDown: boolean;
}

/** The one thing that says the chat stands still (null: it does not), and the warnings that are about something else. */
export function standStill(i: StandInput): { stand: Stand | null; rest: HealthItem[] } {
  const rest = i.health.filter((h) => !BLOCKED.includes(h.code) && !WAITING.includes(h.code) && !CUT.includes(h.code));
  return { stand: standOf(i), rest };
}

const first = (health: readonly HealthItem[], codes: readonly string[]): HealthItem | undefined =>
  codes.map((c) => health.find((h) => h.code === c)).find((h) => h !== undefined);

function standOf(i: StandInput): Stand | null {
  if (i.startup) return { kind: "startup" };
  const blocked = first(i.health, BLOCKED);
  if (blocked) return { kind: "warning", item: blocked };
  if (i.budget) return { kind: "budget" };
  const waiting = first(i.health, WAITING);
  if (waiting) return { kind: "warning", item: waiting };
  if (i.hostDown) return null;
  return cutOff(i) ?? atRest(i);
}

/** `text` with the message that waits: in the box, or kept by the host because the chat stopped before reading it. */
function withMessage(i: StandInput, tone: "warning" | "danger" | "info", text: string, button: { label: string; act: StandAct }): Stand {
  const t = SAY();
  const kept = i.health.find((h) => h.code === "message-unsent");
  if (i.words) return { kind: "line", tone, text: `${text} ${t.unsent}`, button: { label: t.send, act: { do: "send" } } };
  if (!kept) return { kind: "line", tone, text, button };
  const said = kept.facts?.said ? ` “${String(kept.facts.said)}”` : "";
  return { kind: "line", tone, text: `${text} ${t.unsent}${said}`, button: { label: t.send, act: { do: "resume", note: true } } };
}

const picking = (i: StandInput): Stand | null =>
  i.chat.status === "suspended" ? { kind: "line", tone: "info", text: SAY().picking, button: null } : null;

/** A restart or a crash in the middle of the work. */
function cutOff(i: StandInput): Stand | null {
  const t = SAY();
  const reason = i.chat.exit?.reason;
  const has = (code: string) => i.health.find((h) => h.code === code);
  const unsafe = has("crash-unsafe");
  const resuming = has("crash-resuming");
  // A resume with no turn to give leaves the host's restart mark standing; a chat at rest again is no longer cut off.
  const restart = (has("host-restart") !== undefined || reason === "host-restart") && i.chat.status !== "idle";
  const crashed = has("crashed") !== undefined || (reason === "crash" && i.chat.status === "exited");
  if (!unsafe && !resuming && !restart && !crashed) return null;
  if (i.sending) return picking(i);
  if (resuming) return { kind: "warning", item: resuming };
  if (unsafe) {
    // Never weakened, and never repeated by itself: the step is checked first, and only his press goes on.
    const say = sayWarning(unsafe);
    return withMessage(i, "warning", say.text, { label: say.action, act: { do: "resume", note: true } });
  }
  if (!restart) return withMessage(i, "danger", t.crashed, { label: t.resume, act: { do: "resume", note: false } });
  const resume = { label: t.resume, act: { do: "resume", note: true } as const };
  const alone = withMessage(i, "warning", RESTART_SAY().cut, resume);
  const waits = i.words || has("message-unsent") !== undefined;
  // "Cut off by a restart." is enough before the sentence about his message.
  return waits && alone.kind === "line" ? { ...alone, text: alone.text.replace(RESTART_SAY().cut, t.restart) } : alone;
}

/** A chat that stopped or paused with nothing cut, or only a message that did not go. */
function atRest(i: StandInput): Stand | null {
  const t = SAY();
  const { status, exit, outside } = i.chat;
  if (outside) return { kind: "line", tone: "info", text: t.terminal, button: null };
  const resume = { label: t.resume, act: { do: "resume", note: false } as const };
  if (status === "suspended" && exit?.reason === "reaped") {
    if (i.sending) return picking(i);
    const paused = withMessage(i, "info", t.paused, resume);
    return paused.kind === "line" && paused.button?.act.do === "resume" && !paused.button.act.note ? { ...paused, text: `${t.paused} ${t.pausedHow}` } : paused;
  }
  if (i.sending) return null;
  if (status === "exited") return withMessage(i, "info", t.stopped, resume);
  const kept = i.health.find((h) => h.code === "message-unsent");
  if (i.words && i.unsent) return { kind: "line", tone: "info", text: t.notSent, button: { label: t.send, act: { do: "send" } } };
  if (!kept) return null;
  return { kind: "line", tone: "warning", text: sayWarning(kept).text, button: { label: t.send, act: { do: "resume", note: true } } };
}
