// The voice keys while another app is in front (T-2496): the server says one was pressed (`vkey`), this page does what the key does here
// and answers with what runs now (`vkeyed`), for the sign the host shows. Nobody watches such a recording on screen, so it ends when the
// host says the key is lost, or stops sending beats.
import { OUTSIDE_ACTIONS, type OutsideAction } from "../../shortcuts/shortcuts.defaults.ts";
import type { ServerFrame, VoiceFrame } from "../../server/managers.types.ts";
import { words } from "../../lang/lang.ts";
import { getAppConversation, isRunning, stopConversation } from "./conversation.app.ts";
import type { ManagersSocket } from "./managers.socket.ts";
import { micNote } from "./mic.record.ts";
import { anyMicBusy, dropVoicePress, HOLD_MS, pressVoiceReplies, voicePress, voiceTaker, type VoiceOffer } from "./voice.keys.ts";

const SAY = words(
  {
    dictating: "Dictating", writing: "Writing it in the dashboard's message box", conv: "Conversation", paused: "Conversation paused",
    ended: "Conversation ended", repliesOn: "Voice replies on", repliesOff: "Voice replies off", notSetUp: "Voice is not set up yet. Click to see why",
    notAllowed: "Microphone not allowed. Click to open the dashboard", clickOnce: "Click the dashboard once, then press again",
    openChat: "Open a chat in the dashboard first", stopped: "Dictation stopped", still: "Still writing your last words. Press again",
  },
  {
    dictating: "Mendikte", writing: "Menulis di kotak pesan dashboard", conv: "Percakapan", paused: "Percakapan dijeda",
    ended: "Percakapan selesai", repliesOn: "Balasan suara menyala", repliesOff: "Balasan suara mati", notSetUp: "Suara belum siap. Klik untuk melihat sebabnya",
    notAllowed: "Mikrofon belum diizinkan. Klik untuk membuka dashboard", clickOnce: "Klik dashboard sekali, lalu tekan lagi",
    openChat: "Buka satu chat di dashboard dulu", stopped: "Dikte berhenti", still: "Masih menulis ucapan tadi. Tekan sekali lagi",
  },
);

/** How often it looks at what runs; a hidden tab runs no timer faster than this. */
const CHECK_MS = 1000;
/** Without a beat for longer than this, the sign is taken to be gone. */
const BEAT_LOST_MS = 6000;

type Line = Pick<ManagersSocket, "on" | "sendVoice">;
type Press = Extract<ServerFrame, { type: "vkey" }>;
type State = Extract<VoiceFrame, { type: "vkeyed" }>["state"];
type Running = "dictate" | "conversation" | null;

const dictating = (): boolean => voiceTaker()?.dictate.running() === true;
const running = (): Running => (isRunning() ? "conversation" : dictating() ? "dictate" : null);
/** What a mic last told the user, short enough for the sign. */
const saidBy = (mic: VoiceOffer | null): string | null => {
  const said = mic?.said?.();
  return said ? micNote(said).split(/[.;] /)[0]!.replace(/\.$/, "") : null;
};
const inFront = (): boolean => document.visibilityState === "visible" && document.hasFocus();

/** Why the microphone can't be opened from here, in the user's words; null when it can. */
async function refusal(action: OutsideAction): Promise<string | null> {
  try {
    const mic = await navigator.permissions.query({ name: "microphone" as PermissionName });
    if (mic.state !== "granted") return SAY().notAllowed; // nobody is here to answer the browser's question
  } catch (err) {
    console.warn(`outside keys: the microphone permission can't be read here: ${(err as Error).message}`);
    if (!document.hasFocus()) return SAY().clickOnce;
  }
  // A conversation plays sound, which a browser allows only on a page that was clicked.
  return action === "conversation" && navigator.userActivation?.hasBeenActive === false ? SAY().clickOnce : null;
}

/** Acts on the outside keys this page is given; returns the stop. Mounted once. */
export function listenOutside(socket: Line): () => void {
  let press = "";
  let held: { press: string; at: number } | null = null; // the dictate down that reached the key, so its up may, and when it arrived
  let ran: Running = null; // what the last answer was about
  let by: VoiceOffer | null = null; // the mic that dictates
  let sent = "";
  let begun = false; // what runs was begun from outside
  let beat = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  let queue = Promise.resolve();
  let gone = false;

  const watch = (on: boolean) => {
    if (on) timer ??= setInterval(tick, CHECK_MS);
    else {
      if (timer) clearInterval(timer);
      timer = null;
      begun = false;
    }
  };

  const tell = (state: State, say?: string, changed = false) => {
    if (state !== "on" && state !== "paused") { ran = null; watch(false); } // a later look must not replace this answer
    const next = `${state}|${say ?? ""}`;
    if (changed && next === sent) return;
    sent = next;
    socket.sendVoice({ type: "vkeyed", press, state, ...(say ? { say } : {}) });
  };

  /** Tells what runs now. `was`: what ran before. `ended`: the dictation is over though the recorder is still stopping;
   *  `byKey`: an outside key ended it and the words are being written. `changed`: only when it differs from the last answer.
   *  `why`: what to say of a dictation that is over. */
  function report(was: Running, { ended = false, byKey = false, changed = false, why = undefined as string | undefined } = {}): void {
    const now = running();
    ran = ended && now === "dictate" ? null : now;
    watch(ran !== null);
    const t = SAY();
    if (ran === "conversation") return getAppConversation().state === "paused" ? tell("paused", t.paused, changed) : tell("on", t.conv, changed);
    if (ran === "dictate") {
      by = voiceTaker();
      return tell("on", t.dictating, changed);
    }
    tell("off", why ?? (byKey ? t.writing : was === "conversation" ? t.ended : undefined), changed);
  }

  /** Why a dictation that no key ended is over, for a user who can't see the page. */
  function whyOver(): string {
    return by?.busy?.() ? SAY().writing : saidBy(by) ?? SAY().stopped;
  }

  /** A press that found nothing running and started nothing: never without a reason, for a user who would talk to nobody. */
  function nothing(action: OutsideAction): void {
    dropVoicePress(); // its up ends nothing, and the next press is a new one
    const mic = voiceTaker();
    if (action === "conversation" ? anyMicBusy() : mic?.busy?.()) return tell("blocked", SAY().still);
    const said = action === "dictate" ? saidBy(mic) : null;
    return said ? tell("blocked", said) : tell("none", SAY().openChat);
  }

  /** Ends whatever runs, a dictation the way its key would: written down, never dropped. */
  function end(): void {
    if (isRunning()) stopConversation();
    else if (dictating() && !voicePress("dictate", false, true)) { // true: it was held, and letting go ended it
      voicePress("dictate", true); // a second tap
      voicePress("dictate", false);
    }
    held = null;
    dropVoicePress(); // else the next press would do nothing
  }

  function tick(): void {
    const missed = begun && Date.now() - beat > BEAT_LOST_MS && !inFront();
    const was = missed ? running() : ran;
    if (missed) end();
    const why = !missed && was === "dictate" && !running() && !inFront() ? whyOver() : undefined;
    report(was, { ended: missed, changed: true, why });
  }

  /** `at`: when the frame arrived; the queue may reach it much later. */
  async function down(action: OutsideAction, at: number): Promise<void> {
    if (action === "dictate" && held) { // the up of the earlier press never came: it counts as a tap
      held = null;
      dropVoicePress();
    }
    const before = running();
    if (!before && (action === "dictate" || action === "conversation")) {
      const why = await refusal(action);
      if (gone) return;
      if (why) return tell("blocked", why);
    }
    if (action === "replies") {
      const { taken, now } = pressVoiceReplies();
      if (!taken) return tell("none", SAY().openChat);
      if (now === null) return tell("blocked", SAY().notSetUp);
      if (now !== undefined) return tell("off", now ? SAY().repliesOn : SAY().repliesOff); // it switches only while nothing runs
      return running() ? report(before) : nothing(action);
    }
    if (!voicePress(action, true)) return tell("none", SAY().openChat);
    if (action !== "endConversation" && !before && !running()) return nothing(action);
    if (action === "dictate") held = { press, at };
    if (!before && running()) begun = true;
    // A second tap stops the dictation; a microphone still being asked for is given up at once, with nothing to write.
    const stopped = action === "dictate" && before === "dictate";
    report(before, { ended: stopped, byKey: stopped && dictating() });
  }

  function up(action: OutsideAction, at: number, of: string): void {
    if (action !== "dictate" || held?.press !== of) return;
    const long = at - held.at >= HOLD_MS; // held that long, also when both were acted on together
    held = null;
    const before = running();
    if (!voicePress("dictate", false, long)) return; // a tap: nothing changed
    report(before, { ended: true, byKey: before === "dictate" && dictating(), changed: true });
  }

  async function handle(f: Press, at: number): Promise<void> {
    if (f.down || f.lost) press = f.press; // the host reads only answers for its newest down, which an older key's up is not
    if (f.lost) {
      const before = running();
      end();
      return report(before, { ended: true });
    }
    if (f.down) await down(f.action, at);
    else up(f.action, at, f.press);
  }

  const offs = [
    socket.on("vkey", (f: Press) => {
      if (typeof f.press !== "string" || !OUTSIDE_ACTIONS.includes(f.action) || typeof f.down !== "boolean") return;
      const at = Date.now();
      if (f.down) beat = at; // the count starts at the press
      // One after the other: an up that comes while the permission is still being read waits for its down.
      queue = queue.then(() => (gone ? undefined : handle(f, at))).catch((err: unknown) => console.warn(`outside keys: press ${f.press} (${f.action}) failed: ${(err as Error).message}`));
    }),
    socket.on("vbeat", () => { beat = Date.now(); }),
  ];
  return () => {
    gone = true;
    for (const off of offs) off();
    watch(false);
  };
}
