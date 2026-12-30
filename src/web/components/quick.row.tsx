import { Check, LoaderCircle, Square } from "lucide-react";
import { useQuickRow, type QuickRowState } from "@/lib/quick.client.ts";
import { words } from "../../lang/lang.ts";

// What a voice order does on the Mac (T-2373), where the live words stand: what was heard, the steps, the Mac, and Stop while it runs.

const SAY = words(
  { label: "Voice order", on: (mac: string) => `On ${mac}`, stop: "Stop", done: "Done", stopped: "Stopped", lost: "Lost contact, so I can't tell whether it finished.", notDone: "Handed to the manager", unsure: "sent, not sure it worked" },
  { label: "Perintah suara", on: (mac) => `Di ${mac}`, stop: "Hentikan", done: "Selesai", stopped: "Dihentikan", lost: "Sambungan putus, jadi belum pasti apakah selesai.", notDone: "Diteruskan ke manager", unsure: "terkirim, belum pasti berhasil" },
);

const endLine = (end: NonNullable<QuickRowState["end"]>): string => {
  const t = SAY();
  return end.how === "not-done" ? (end.why ? `${t.notDone}: ${end.why}` : t.notDone) : t[end.how];
};

export function QuickRowView({ row }: { row: QuickRowState }) {
  const t = SAY();
  return (
    <section aria-label={t.label} className="flex min-w-0 flex-col gap-1 px-4 pt-3 text-xs text-muted-foreground">
      <div className="flex min-w-0 items-start gap-2">
        <p className="min-w-0 flex-1 text-sm break-words text-foreground line-clamp-2">{row.heard}</p>
        {!row.end && (
          <button type="button" onClick={row.stop} className="inline-flex h-7 flex-none items-center gap-1.5 rounded-md px-2 hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 max-sm:h-11">
            <Square aria-hidden className="size-3 fill-current" />{t.stop}
          </button>
        )}
      </div>
      {row.mac && <p className="min-w-0 truncate">{t.on(row.mac)}</p>}
      {row.did.length + row.unsure.length > 0 && (
        <ul className="max-h-24 overflow-y-auto">
          {row.did.map((step, i) => (
            <li key={i} className="flex min-w-0 items-start gap-1.5"><Check aria-hidden className="mt-0.5 size-3 flex-none" /><span className="min-w-0 break-words">{step}</span></li>
          ))}
          {row.unsure.map((step, i) => (
            <li key={`unsure-${i}`} className="min-w-0 pl-[1.125rem] break-words">{step} <span className="opacity-70">· {t.unsure}</span></li>
          ))}
        </ul>
      )}
      <p role="status" aria-live="polite" className="flex min-w-0 items-start gap-1.5">
        {!row.end && row.step && <><LoaderCircle aria-hidden className="mt-0.5 size-3 flex-none animate-spin motion-reduce:animate-none" /><span className="min-w-0 break-words text-foreground">{row.step}</span></>}
        {row.end && <span className="min-w-0 break-words">{endLine(row.end)}</span>}
      </p>
    </section>
  );
}

/** The row of `managerId`'s chat; nothing while no voice order was given. */
export function QuickRow({ managerId }: { managerId: string }) {
  const row = useQuickRow();
  return row?.managerId === managerId ? <QuickRowView row={row} /> : null;
}
