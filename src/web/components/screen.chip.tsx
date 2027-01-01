import { useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { MousePointer2, X } from "lucide-react";
import { capital } from "@/components/quick.row.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { createDesktopStore, SAY as DESKTOP_SAY } from "@/lib/desktop.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { loadPast } from "@/lib/quick.past.ts";
import { whySay } from "@/lib/quick.say.ts";
import { useScreenMode } from "@/lib/screen.mode.ts";
import { turnScreen } from "@/lib/screen.typed.ts";
import { words } from "../../lang/lang.ts";
import type { QuickMode } from "../../voice/quick.types.ts";
import { DESKTOP_NAME } from "../../desktop/desktop.name.ts";

// The on screen mode at the message box (T-2674): which program his next words go to, the way out, and why it could not be turned on.

const SAY = words(
  {
    name: "On screen", leave: "Leave On screen", busy: (who: string) => `Waiting: ${who} is using the mouse`, other: "another agent",
    locked: "Waiting: the Mac is locked", settings: `Open ${DESKTOP_NAME}`, failedOn: "On screen could not be turned on just now.",
    failedOff: "On screen could not be left just now.",
  },
  {
    name: "Di layar", leave: "Keluar dari Di layar", busy: (who) => `Menunggu: ${who} sedang memakai mouse`, other: "agent lain",
    locked: "Menunggu: Mac terkunci", settings: `Buka ${DESKTOP_NAME}`, failedOn: "Di layar belum bisa dinyalakan.",
    failedOff: "Belum bisa keluar dari Di layar.",
  },
);

/** How long the sentence about a refused try stays. */
export const REFUSED_MS = 6_000;

interface Refusal { managerId: string; say: string; settings: boolean }

let refusal: Refusal | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
/** The newest try: an older answer says nothing. */
let tries = 0;
const subs = new Set<() => void>();
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
const get = (): Refusal | null => refusal;

function refuse(next: Refusal | null): void {
  clearTimeout(timer);
  timer = next ? setTimeout(() => refuse(null), REFUSED_MS) : undefined;
  refusal = next;
  subs.forEach((f) => f());
}

/** Turns the mode on or off by hand; a try that does not take is said where the chip stands. */
export async function switchScreen(managerId: string, on: boolean): Promise<void> {
  const n = ++tries;
  refuse(null);
  const t = SAY();
  // A call that never got through answers `late`; it does not reject.
  const out = await turnScreen(managerId, on);
  if (n !== tries || (!out.late && (!on || out.mode))) return;
  const why = whySay(out.why, out.who);
  refuse({ managerId, say: why ? `${capital(why)}.` : on ? t.failedOn : t.failedOff, settings: out.why === "off" });
}

/** Why no step can run now, when that is worth a line: his own hand is not, he knows, and it would blink with every key. */
function waiting(mode: QuickMode): string {
  const t = SAY();
  if (mode.waits === "busy") return t.busy(mode.who || t.other);
  if (mode.waits === "stopped") return DESKTOP_SAY().stopped;
  return mode.waits === "locked" ? t.locked : "";
}

/** The way back after Stop: the button of the Hands-free page, its call and its words. */
function AllowAgain({ managerId }: { managerId: string }) {
  const t = DESKTOP_SAY();
  const [store] = useState(() => createDesktopStore());
  const { pending, note } = useSyncExternalStore(store.subscribe, store.get, store.get);
  // The chip follows the mode as read; it need not wait for the next read.
  const allow = () => void store.run("allow").then(() => loadPast(managerId));
  return (
    <>
      <Button type="button" variant="outline" size="sm" busy={pending.has("allow") && "run"} onClick={allow} className="flex-none max-sm:h-11">{t.allowAgain}</Button>
      <p role="status" className="min-w-0 basis-full break-words text-muted-foreground empty:hidden">{note && t.note[note]}</p>
    </>
  );
}

/** `onLeft` puts focus back into the message box. */
export function ScreenChip({ managerId, onLeft }: { managerId: string; onLeft: () => void }) {
  const t = SAY();
  const mode = useScreenMode(managerId);
  const last = useSyncExternalStore(subscribe, get, get);
  const refused = last?.managerId === managerId ? last : null;
  if (!mode && !refused) return null;
  const where = mode ? [mode.app, mode.mac].filter(Boolean).join(" · ") : "";
  const line = mode ? waiting(mode) : "";
  const leave = () => { onLeft(); void switchScreen(managerId, false); };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    leave();
  };
  return (
    // The right padding follows the composer bar's, so the X ends where the send button does.
    <div className="flex min-w-0 flex-col gap-1.5 pt-2 pr-2 pl-4 @[26rem]/box:pr-4">
      {mode && (
        <div onKeyDown={onKey} className="flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
          <MousePointer2 aria-hidden className="size-3.5 flex-none" />
          <p title={where ? `${t.name} · ${where}` : t.name} className="min-w-0 flex-1 truncate">
            <span className="font-medium text-foreground">{t.name}</span>{where && ` · ${where}`}
          </p>
          <Tooltip side="top" content={t.leave}>
            <button type="button" aria-label={t.leave} onClick={leave} className="inline-flex size-8 flex-none items-center justify-center rounded-md outline-hidden hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:size-11 [@media(hover:none)]:size-11">
              <X aria-hidden className="size-4" />
            </button>
          </Tooltip>
        </div>
      )}
      {/* Always there, so a screen reader reads the line when it comes. */}
      {mode && (
        <div className={`flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground${line ? "" : " -mt-1.5"}`}>
          <p role="status" className="min-w-0 flex-1 basis-52 break-words">{line}</p>
          {mode.waits === "stopped" && <AllowAgain managerId={managerId} />}
        </div>
      )}
      {refused && (
        <p role="alert" className="flex flex-wrap items-center gap-x-2 text-xs break-words text-tone-danger-fg">
          {refused.say}
          {refused.settings && <a href={hashHref("/desktop")} className="text-muted-foreground underline focus-ring max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">{t.settings}</a>}
        </p>
      )}
    </div>
  );
}
