import { useState, type ReactNode } from "react";
import { closeMenu } from "@/components/manager.session.menu.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { fromLocalInput, presetDue, snoozePresets, toLocalInput, TOMORROW_MORNING } from "@/lib/reminder.form.model.ts";
import { dueChip } from "@/lib/reminders.view.ts";
import { words } from "../../lang/lang.ts";

export const MENU_ITEM = "flex min-h-11 w-full items-center gap-2 px-3 py-2 text-left text-sm outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring sm:min-h-9";
const HOUR = 3_600_000;

/** When a snooze lands, as the due chip would say it ("Today 18:00", "Tue 09:00"). */
export const snoozeLabel = (at: string, now: number) => dueChip({ due: at, status: "open" }, now).label;

type Trigger = (t: { popoverTarget: string; "aria-expanded": boolean }) => ReactNode;

const SAY = words(
  { until: "Snooze until", back: "Back", snooze: "Snooze", pick: "Pick a date and time…" },
  { until: "Tunda sampai", back: "Kembali", snooze: "Tunda", pick: "Pilih tanggal dan waktu…" },
);

/** Snooze menu: Tomorrow morning (the main choice), 1 hour, This evening, Next week, or Pick… a date and time. `onPick` gets the ISO time and its label. */
export function SnoozeMenu({ trigger, onPick, label = SAY().until }: { trigger: Trigger; onPick: (at: string, label: string) => void; label?: string }) {
  const t = SAY();
  const [picking, setPicking] = useState(false);
  const [when, setWhen] = useState("");
  const now = new Date();
  const pick = (at: string) => onPick(at, snoozeLabel(at, Date.now()));
  const picked = fromLocalInput(when);
  const custom = picked && Date.parse(picked) > Date.now() ? picked : null; // a passed time is no snooze
  return (
    <Popover label={label} align="end" trigger={trigger}>
      {picking ? (
        <form className="flex w-64 flex-col gap-2 p-3" onSubmit={(e) => { e.preventDefault(); if (custom) closeMenu(e, () => { setPicking(false); pick(custom); }); }}>
          <label className="flex flex-col gap-1.5 text-sm font-medium">{t.until}
            <input type="datetime-local" autoFocus value={when} min={toLocalInput(now.toISOString())} onChange={(e) => setWhen(e.target.value)}
              className="min-h-11 rounded-md border border-input bg-transparent px-2 text-base outline-hidden focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:min-h-9 sm:text-sm dark:bg-input/30" />
          </label>
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => setPicking(false)}>{t.back}</Button>
            <Button type="submit" size="sm" disabled={!custom}>{t.snooze}</Button>
          </div>
        </form>
      ) : (
        <div role="menu" aria-label={label} className="flex w-56 flex-col py-1">
          {snoozePresets(now).map((p) => {
            const at = presetDue(p, now);
            return (
              <button key={p.id} type="button" role="menuitem" className={p === TOMORROW_MORNING ? `${MENU_ITEM} font-medium` : MENU_ITEM} onClick={(e) => closeMenu(e, () => pick(at))}>
                <span className="flex-1">{p.label}</span>
                <span className="text-xs text-muted-foreground tabular-nums">{snoozeLabel(at, now.getTime())}</span>
              </button>
            );
          })}
          <button type="button" role="menuitem" className={`${MENU_ITEM} border-t`} onClick={() => { setWhen(toLocalInput(new Date(Date.now() + HOUR).toISOString())); setPicking(true); }}>{t.pick}</button>
        </div>
      )}
    </Popover>
  );
}
