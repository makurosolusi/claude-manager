import { useEffect } from "react";
import { Ear } from "lucide-react";
import { composerSeen, usePageLook } from "@/components/talk.pill.tsx";
import { cn } from "@/lib/cn.ts";
import { isRunning, useAppConversation } from "@/lib/conversation.app.ts";
import { ariaKeys, hears, useKeyLabel } from "@/lib/shortcuts.keys.ts";
import { useManagerRows } from "@/lib/managers.list.store.ts";
import { toggleWake, turnOffWake, useHearer, useWake, type Wake, type WakeState } from "@/lib/wake.app.ts";
import { words } from "../../lang/lang.ts";

// "Hai manager" in the header (T-2760): where no message box shows the lit ear, this is the sign that the page listens, with Turn off.
// It also hears the key: every page has one of the two headers.

export const WAKE_SAY = words(
  {
    name: "Call the manager", offTip: "Listen for “hai manager”", offQuiet: "Say “hai manager”, or just “manager” after a pause, then your request. While it is on, the answers in this chat are read aloud.",
    onTip: "Waiting for “hai manager”. The answers in this chat are read aloud. Click to turn off.", mutedTip: "Waiting for “hai manager”. Answers are not read, because the speaker is off. Click to turn off.", waiting: "Waiting for “hai manager”", called: "Go ahead, I'm listening",
    writing: "Writing down…", sending: "Sending…", waitingBy: (who: string) => `${who} waits for “hai manager”`, calledBy: (who: string) => `Go ahead, ${who} is listening`,
    sendingTo: (who: string) => `Sending to ${who}…`, click: "Click once to listen", aside: "Waits while the microphone is in use", elsewhere: "Another tab is listening",
    failed: "Not listening", turnOff: "Turn off",
  },
  {
    name: "Panggil manager", offTip: "Dengarkan “hai manager”", offQuiet: "Ucapkan “hai manager”, atau cukup “manager” setelah jeda, lalu permintaan Anda. Selama menyala, jawaban di chat ini dibacakan.",
    onTip: "Menunggu “hai manager”. Jawaban di chat ini dibacakan. Klik untuk mematikan.", mutedTip: "Menunggu “hai manager”. Jawaban tidak dibacakan karena pengeras suaranya mati. Klik untuk mematikan.", waiting: "Menunggu “hai manager”", called: "Silakan, saya mendengarkan",
    writing: "Menulis…", sending: "Mengirim…", waitingBy: (who) => `${who} menunggu “hai manager”`, calledBy: (who) => `Silakan, ${who} mendengarkan`,
    sendingTo: (who) => `Mengirim ke ${who}…`, click: "Klik sekali untuk mendengarkan", aside: "Menunggu selama mikrofon dipakai", elsewhere: "Tab lain sedang mendengarkan",
    failed: "Tidak mendengarkan", turnOff: "Matikan",
  },
);

/** The words shown for a state that needs them; waiting for the call shows none beside the ear. `who`: the manager who hears him, where the page does not show it. */
export function wakeChip(state: WakeState, who: string | null = null): string | null {
  const t = WAKE_SAY();
  if (who && state === "called") return t.calledBy(who);
  if (who && state === "sending") return t.sendingTo(who);
  return state === "called" || state === "writing" || state === "sending" || state === "click" ? t[state] : null;
}

/** On, but no call can be heard here now. */
export const wakeQuiet = (state: WakeState): "aside" | "elsewhere" | "failed" | null =>
  state === "aside" || state === "elsewhere" || state === "failed" ? state : null;

/** The pill from plain values: the ear, who waits for him, the state, and the button that turns it off. A phone shows the ear and the button. */
export function WakeSign({ wake: { state, note }, who = null, onOff }: { wake: Pick<Wake, "state" | "note">; who?: string | null; onOff: () => void }) {
  useKeyLabel("wake"); // drawn again when the key changes, for `aria-keyshortcuts`
  const t = WAKE_SAY(), quiet = wakeQuiet(state);
  return (
    <div role="group" aria-label={t.name} data-wake-pill="" className={cn("inline-flex h-8 flex-none items-center gap-2 rounded-full pl-3 text-xs font-medium whitespace-nowrap text-foreground max-sm:h-11", quiet ? "bg-foreground/[0.04]" : "bg-tone-info/10")}>
      <Ear aria-hidden className={cn("size-4", quiet ? "opacity-50" : "text-tone-info-fg", state === "called" && "motion-safe:animate-pulse")} />
      <span role="status" aria-live="polite" title={state === "failed" ? note?.text : undefined} className="max-w-72 truncate max-sm:sr-only">{wakeChip(state, who) ?? (quiet ? t[quiet] : who ? t.waitingBy(who) : t.waiting)}</span>
      <button type="button" data-focus-skip="" aria-keyshortcuts={ariaKeys("wake")} onClick={onOff} className="h-full rounded-full px-3 outline-hidden hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50">
        {t.turnOff}<span className="sr-only">: {t.name}</span>
      </button>
    </div>
  );
}

let keyUsers = 0;
function onKey(e: KeyboardEvent): void {
  if (e.repeat || !hears("wake", e)) return;
  e.preventDefault();
  toggleWake();
}

/** One listener for the page, however many headers are mounted (kept chat pages keep theirs). */
function useWakeKey(): void {
  useEffect(() => {
    if (!keyUsers++) window.addEventListener("keydown", onKey);
    return () => { if (!--keyUsers) window.removeEventListener("keydown", onKey); };
  }, []);
}

function LiveSign() {
  useManagerRows(); // the name follows the list
  return <WakeSign wake={useWake()} who={useHearer()} onOff={turnOffWake} />;
}

/** The sign while it is on, no message box is in sight and no Conversation runs. */
export function WakePill() {
  useWakeKey();
  const { on } = useWake();
  const talking = isRunning(useAppConversation());
  const watching = on && !talking;
  const boxSeen = usePageLook(watching, () => watching && composerSeen(), false);
  return watching && !boxSeen ? <LiveSign /> : null;
}
