import { Check } from "lucide-react";
import type { DesktopStatus, Which } from "../../desktop/desktop.types.ts";
import { Button } from "@/components/ui/button.tsx";
import { deadPermission, SAY, saysLost, type DesktopView, type Run } from "@/lib/desktop.ts";
import { LOGO_URL } from "@/lib/tab.status.apply.ts";

/** The permissions that need him: both during setup, else only the one macOS turned off. */
export function setupRows(s: DesktopStatus): Which[] {
  if (s.state === "needs-grant") return ["ax", "screen"];
  return s.lost && s.state !== "off" && s.state !== "unsupported" ? [s.lost] : [];
}

export function DesktopSetup({ status, view, run }: { status: DesktopStatus; view: DesktopView; run: Run }) {
  const t = SAY();
  const rows = setupRows(status);
  if (!rows.length) return null;
  const dead = status.hint === "dead" ? deadPermission(status, view.opened) : null;
  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col divide-y">
        {rows.map((which) => {
          const name = t.permission[which];
          // A lost permission is off, whatever the last grant read said.
          const on = status.grants[which] && status.lost !== which;
          return (
            <li key={which} className="flex flex-wrap items-center gap-3 py-3">
              <div className="min-w-0 flex-1 basis-56">
                <p className="font-medium">{name}</p>
                <p className="text-xs text-muted-foreground">{status.lost === which && !saysLost(status.state) ? t.lost(name) : t.purpose[which]}</p>
              </div>
              <span role="status" className={on ? "flex items-center gap-1 text-sm font-medium text-tone-success-fg" : "text-sm text-muted-foreground"}>
                {on && <Check aria-hidden className="size-4" />}{on ? t.on : t.offState}
              </span>
              {!on && (dead === which
                ? <Button size="sm" aria-label={t.repairFor(name)} busy={view.pending.has("repair") && "run"} onClick={() => run("repair", { which })}>{t.repair}</Button>
                : <Button size="sm" variant="outline" aria-label={t.openFor(name)} busy={view.pending.has("open") && "run"} onClick={() => run("open", { which })}>{t.open}</Button>)}
            </li>
          );
        })}
      </ul>
      <p className="flex items-center gap-2 text-xs text-muted-foreground">
        <img src={LOGO_URL} alt="" className={status.hint === "old-row" ? "size-10 shrink-0" : "size-5 shrink-0"} />
        {t.findRow}
      </p>
    </div>
  );
}
