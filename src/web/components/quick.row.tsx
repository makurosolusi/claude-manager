import { ArrowRight, Check, ChevronDown, CircleAlert, LoaderCircle, Square } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import type { QuickRowState } from "@/lib/quick.client.ts";
import { useVoiceOrders } from "@/lib/quick.past.ts";
import { words } from "../../lang/lang.ts";

// What a voice order does on the Mac (T-2373), where the live words stand: what was heard, the steps, the Mac, and Stop while it runs.

const SAY = words(
  { label: "Voice order", typed: "On screen", on: (mac: string) => `On ${mac}`, stop: "Stop", done: "Done", stopped: "Stopped", lost: "Lost contact, so I can't tell whether it finished.", manager: "The manager", nothingDone: (why: string, who: string) => (why ? `${why}, so nothing was done yet. ${who} carries on.` : `Nothing was done yet. ${who} carries on.`), rest: (why: string, who: string) => (why ? `${why}. ${who} does the rest.` : `${who} does the rest.`), unsure: "sent, not sure it worked", looking: "Looking at the screen", earlier: (n: number) => (n === 1 ? "1 earlier step" : `${n} earlier steps`) },
  { label: "Perintah suara", typed: "Di layar", on: (mac) => `Di ${mac}`, stop: "Hentikan", done: "Selesai", stopped: "Dihentikan", lost: "Sambungan putus, jadi belum pasti apakah selesai.", manager: "Manager", nothingDone: (why, who) => (why ? `${why}, belum ada yang dijalankan. ${who} melanjutkan.` : `Belum ada yang dijalankan. ${who} melanjutkan.`), rest: (why, who) => (why ? `${why}. ${who} melanjutkan sisanya.` : `${who} melanjutkan sisanya.`), unsure: "terkirim, belum pasti berhasil", looking: "Melihat layar", earlier: (n) => `${n} langkah sebelumnya` },
);

export const END_ICON = { done: Check, stopped: Square, "not-done": ArrowRight, lost: CircleAlert };

/** A sentence's first letter; a quote and "macOS" stay as they are. */
export const capital = (s: string): string => (s.startsWith("macOS") ? s : s.charAt(0).toUpperCase() + s.slice(1));

export const endLine = (end: NonNullable<QuickRowState["end"]>, moved: boolean, name?: string): string => {
  const t = SAY();
  if (end.how !== "not-done") return t[end.how];
  return (moved ? t.rest : t.nothingDone)(capital(end.why), name || t.manager);
};

/** More done steps than this are folded to the last FOLDED_STEPS. */
const LISTED_STEPS = 5, FOLDED_STEPS = 4;

/** The done steps, the older ones folded away, and below them the unsure ones, which are always in sight. `all`: every done step
 *  from the first, for a list the caller folds; it has no height limit, so no step is cut off unseen. */
export function Steps({ did, unsure, all = false }: { did: string[]; unsure: string[]; all?: boolean }) {
  const t = SAY();
  const [unfolded, setOpen] = useState(false);
  const open = all || unfolded;
  const list = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => { if (list.current && !all) list.current.scrollTop = list.current.scrollHeight; }, [did.length]);
  const long = did.length > LISTED_STEPS;
  const from = long && !open ? did.length - FOLDED_STEPS : 0;
  return (
    <div className="min-w-0">
      {long && !all && (
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex min-w-0 items-center gap-1.5 rounded-sm hover:underline focus-ring max-sm:min-h-11">
          <Check aria-hidden className="size-3 flex-none" />{t.earlier(did.length - FOLDED_STEPS)}
          <ChevronDown aria-hidden className={`size-3 flex-none ${open ? "rotate-180" : ""}`} />
        </button>
      )}
      {did.length > 0 && (
        <ul ref={list} className={long && unfolded && !all ? "max-h-40 overflow-y-auto" : undefined}>
          {did.slice(from).map((step, i) => (
            <li key={from + i} className="flex min-w-0 items-start gap-1.5"><Check aria-hidden className="mt-0.5 size-3 flex-none" /><span className="min-w-0 break-words">{step}</span></li>
          ))}
        </ul>
      )}
      {unsure.length > 0 && (
        <ul>
          {unsure.map((step, i) => (
            <li key={i} className="min-w-0 pl-[1.125rem] break-words">{step} <span className="opacity-70">· {t.unsure}</span></li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function QuickRowView({ row, name }: { row: QuickRowState; name?: string }) {
  const t = SAY();
  // The step under way at a stop was sent: whether it worked is not known.
  const unsure = row.end?.how === "stopped" && row.step ? [...row.unsure, row.step] : row.unsure;
  const EndIcon = row.end && END_ICON[row.end.how];
  const stop = !row.end && (
    <Button type="button" variant="outline" size="sm" onClick={row.stop} className="text-foreground max-sm:h-11">
      <Square aria-hidden className="size-3 fill-current" />{t.stop}
    </Button>
  );
  const status = (
    <p role="status" aria-live="polite" className={`flex min-w-0 items-start gap-1.5${row.typed ? " flex-1" : ""}`}>
      {!row.end && <><LoaderCircle aria-hidden className="mt-0.5 size-3 flex-none animate-spin motion-reduce:animate-none" /><span className="min-w-0 break-words text-foreground">{row.step ?? t.looking}</span></>}
      {row.end && EndIcon && <><EndIcon aria-hidden className={`mt-0.5 size-3 flex-none text-foreground ${row.end.how === "stopped" ? "fill-current" : ""}`} /><span className="min-w-0 break-words text-foreground">{endLine(row.end, row.did.length + unsure.length > 0, name)}</span></>}
    </p>
  );
  return (
    <section aria-label={row.typed ? t.typed : t.label} className="flex min-w-0 flex-col gap-1 px-4 pt-3 text-xs text-muted-foreground">
      {/* What he typed already stands in the chat, and the chip below names the mode and the Mac. */}
      {!row.typed && (
        <div className="flex min-w-0 items-start gap-2">
          <p className="min-w-0 flex-1 text-sm break-words text-foreground max-h-32 overflow-y-auto">{row.heard}</p>
          {stop}
        </div>
      )}
      {!row.typed && row.mac && <p className="min-w-0 truncate">{t.on(row.mac)}</p>}
      {row.did.length + unsure.length > 0 && <Steps key={row.turn} did={row.did} unsure={unsure} />}
      {row.typed ? <div className="flex min-w-0 items-center gap-2">{status}{stop}</div> : status}
      {/* Always there, so a screen reader reads the answer when it comes. */}
      <div aria-live="polite" className="min-w-0 empty:-mt-1">{row.said && <p className="max-h-32 overflow-y-auto text-sm break-words whitespace-pre-wrap text-foreground">{row.said}</p>}</div>
    </section>
  );
}

/** The row of `managerId`'s chat; nothing while no voice order was given. */
export function QuickRow({ managerId, name }: { managerId: string; name?: string }) {
  const { row } = useVoiceOrders(managerId);
  return row ? <QuickRowView row={row} name={name} /> : null;
}
