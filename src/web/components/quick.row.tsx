import { ArrowRight, Check, ChevronDown, CircleAlert, LoaderCircle, Square } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { useQuickRow, type QuickRowState } from "@/lib/quick.client.ts";
import { words } from "../../lang/lang.ts";

// What a voice order does on the Mac (T-2373), where the live words stand: what was heard, the steps, the Mac, and Stop while it runs.

const SAY = words(
  { label: "Voice order", on: (mac: string) => `On ${mac}`, stop: "Stop", done: "Done", stopped: "Stopped", lost: "Lost contact, so I can't tell whether it finished.", notDone: (why: string) => (why ? `The manager takes over: ${why}` : "The manager takes over"), unsure: "sent, not sure it worked", looking: "Looking at the screen", earlier: (n: number) => (n === 1 ? "1 earlier step" : `${n} earlier steps`) },
  { label: "Perintah suara", on: (mac) => `Di ${mac}`, stop: "Hentikan", done: "Selesai", stopped: "Dihentikan", lost: "Sambungan putus, jadi belum pasti apakah selesai.", notDone: (why) => (why ? `Manager melanjutkan: ${why}` : "Manager melanjutkan perintah ini"), unsure: "terkirim, belum pasti berhasil", looking: "Melihat layar", earlier: (n) => `${n} langkah sebelumnya` },
);

const END_ICON = { done: Check, stopped: Square, "not-done": ArrowRight, lost: CircleAlert };

const endLine = (end: NonNullable<QuickRowState["end"]>): string => {
  const t = SAY();
  return end.how === "not-done" ? t.notDone(end.why) : t[end.how];
};

/** More done steps than this are folded to the last FOLDED_STEPS. */
const LISTED_STEPS = 5, FOLDED_STEPS = 4;

/** The done steps, the older ones folded away, and below them the unsure ones, which are always in sight. */
function Steps({ did, unsure }: { did: string[]; unsure: string[] }) {
  const t = SAY();
  const [open, setOpen] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => { if (list.current) list.current.scrollTop = list.current.scrollHeight; }, [did.length]);
  const long = did.length > LISTED_STEPS;
  const from = long && !open ? did.length - FOLDED_STEPS : 0;
  return (
    <div className="min-w-0">
      {long && (
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex min-w-0 items-center gap-1.5 rounded-sm hover:underline focus-ring max-sm:min-h-11">
          <Check aria-hidden className="size-3 flex-none" />{t.earlier(did.length - FOLDED_STEPS)}
          <ChevronDown aria-hidden className={`size-3 flex-none ${open ? "rotate-180" : ""}`} />
        </button>
      )}
      {did.length > 0 && (
        <ul ref={list} className={long && open ? "max-h-40 overflow-y-auto" : undefined}>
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

export function QuickRowView({ row }: { row: QuickRowState }) {
  const t = SAY();
  // The step under way at a stop was sent: whether it worked is not known.
  const unsure = row.end?.how === "stopped" && row.step ? [...row.unsure, row.step] : row.unsure;
  const EndIcon = row.end && END_ICON[row.end.how];
  return (
    <section aria-label={t.label} className="flex min-w-0 flex-col gap-1 px-4 pt-3 text-xs text-muted-foreground">
      <div className="flex min-w-0 items-start gap-2">
        <p className="min-w-0 flex-1 text-sm break-words text-foreground line-clamp-2">{row.heard}</p>
        {!row.end && (
          <Button type="button" variant="outline" size="sm" onClick={row.stop} className="text-foreground max-sm:h-11">
            <Square aria-hidden className="size-3 fill-current" />{t.stop}
          </Button>
        )}
      </div>
      {row.mac && <p className="min-w-0 truncate">{t.on(row.mac)}</p>}
      {row.did.length + unsure.length > 0 && <Steps key={row.heard} did={row.did} unsure={unsure} />}
      <p role="status" aria-live="polite" className="flex min-w-0 items-start gap-1.5">
        {!row.end && <><LoaderCircle aria-hidden className="mt-0.5 size-3 flex-none animate-spin motion-reduce:animate-none" /><span className="min-w-0 break-words text-foreground">{row.step ?? t.looking}</span></>}
        {row.end && EndIcon && <><EndIcon aria-hidden className="mt-0.5 size-3 flex-none text-foreground" /><span className="min-w-0 break-words text-foreground">{endLine(row.end)}</span></>}
      </p>
    </section>
  );
}

/** The row of `managerId`'s chat; nothing while no voice order was given. */
export function QuickRow({ managerId }: { managerId: string }) {
  const row = useQuickRow();
  return row?.managerId === managerId ? <QuickRowView row={row} /> : null;
}
