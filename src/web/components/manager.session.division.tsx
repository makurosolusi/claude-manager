import { useCallback, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { words } from "../../lang/lang.ts";
import { fmtInt } from "@/lib/format.ts";
import type { ManagerRecord } from "../../host/host.types.ts";
import type { DivisionView } from "../../server/divisions.types.ts";
import { closeMenu } from "@/components/manager.session.menu.tsx";
import { teamOf } from "@/components/managers.persona.ts";
import { TeamChip } from "@/components/managers.unified.cells.tsx";
import { Toast } from "@/components/toaster.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { botName } from "@/lib/bot.persona.ts";
import { cn } from "@/lib/cn.ts";
import { colorOf, defaultFirst, iconOf } from "@/lib/divisions.view.ts";
import { DEFAULT_DIVISION } from "@/lib/division.choice.ts";
import { call, whyOf } from "@/lib/managers.client.ts";

const ITEM = "flex min-h-11 w-full items-center gap-2 px-3 py-2 text-left text-sm outline-hidden hover:bg-surface-hover focus-visible:bg-surface-hover disabled:opacity-60 sm:min-h-9";

/** The division id a manager agent runs as: `default` for `manager`, the division whose agent it is, else "" (a custom main agent). */
export function divisionOf(agent: string, teams: readonly Pick<DivisionView, "id" | "agent" | "implicit">[]): string {
  if (agent === "manager") return DEFAULT_DIVISION;
  return teams.find((d) => d.agent === agent && !d.implicit)?.id ?? "";
}

const SAY = words(
  {
    byDefault: "Default", switching: (label: string) => `Switching to ${label} after this turn`, failed: (why: string) => `Division not changed: ${why}`, title: "Division",
    change: (name: string) => `Division: ${name}. Change division`, none: "none", menu: "Switch division", hint: "The manager switches after its current turn, on the same conversation.",
    leads: (who: string, size: number) => `${who} leads · ${size} on the team`,
  },
  {
    byDefault: "Bawaan", switching: (label) => `Berganti ke ${label} setelah giliran ini`, failed: (why) => `Divisi tidak diganti: ${why}`, title: "Divisi",
    change: (name) => `Divisi: ${name}. Ganti divisi`, none: "tidak ada", menu: "Ganti divisi", hint: "Manager berganti setelah giliran yang sedang berjalan, di percakapan yang sama.",
    leads: (who, size) => `Dipimpin ${who} · ${fmtInt(size)} anggota tim`,
  },
);
const nameOf = (d: DivisionView) => (d.implicit ? SAY().byDefault : d.name);

interface Props {
  manager: Pick<ManagerRecord, "id" | "agent">;
  teams: readonly DivisionView[];
  /** Read-only dashboards see the chip, not the menu. */
  readOnly: boolean;
  /** The host answered a switch: the caller may read the manager again. */
  onDone?: () => void;
}

/**
 * The manager's division as a chip in its colour; writable dashboards get a menu of every division (with colour, icon and who leads it).
 * Picking one asks the host to switch this manager to that division's manager after its current turn; the result is a toast.
 */
export function DivisionSwitch({ manager: m, teams, readOnly, onDone }: Props) {
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const close = useCallback(() => setNote(null), []);
  const current = teamOf(m.agent, teams);
  const value = divisionOf(m.agent, teams);
  const chip = <TeamChip name={current ? nameOf(current) : null} team={current} />;
  if (readOnly || teams.length < 2) return chip;
  const pick = (division: string) => {
    if (division === value) return;
    setBusy(true);
    call<{ outcome: string; label: string; note: string }>("POST", `/api/managers/${encodeURIComponent(m.id)}/division`, { division })
      .then((r) => { setNote({ text: r.outcome === "scheduled" ? SAY().switching(r.label) : r.note, error: false }); onDone?.(); })
      .catch((e: unknown) => setNote({ text: SAY().failed(whyOf(e)), error: true }))
      .finally(() => setBusy(false));
  };
  return (
    <>
      <Popover label={SAY().title} trigger={(t) => (
        <button type="button" {...t} disabled={busy} aria-label={SAY().change(current ? nameOf(current) : SAY().none)}
          className="inline-flex items-center gap-0.5 rounded-full outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:opacity-60 max-sm:min-h-11">
          {chip}<ChevronDown aria-hidden className="size-3.5 text-muted-foreground" />
        </button>
      )}>
        <div role="menu" aria-label={SAY().menu} className="flex w-72 flex-col py-1">
          <p className="px-3 py-1.5 text-xs text-muted-foreground">{SAY().hint}</p>
          {defaultFirst(teams).map((d) => {
            const Icon = iconOf(d);
            const id = d.implicit ? DEFAULT_DIVISION : d.id;
            return (
              <button key={d.id} type="button" role="menuitemradio" aria-checked={id === value} disabled={busy} className={ITEM} onClick={(e) => closeMenu(e, () => pick(id))}>
                <span aria-hidden className={cn("flex size-6 shrink-0 items-center justify-center rounded-md border", colorOf(d))}><Icon className="size-3.5" /></span>
                <span className="flex min-w-0 flex-1 flex-col leading-tight">
                  <span className="truncate">{nameOf(d)}</span>
                  <span className="truncate text-xs text-muted-foreground">{SAY().leads(d.implicit ? botName(d.manager) : botName(d.agent), d.roster.length)}</span>
                </span>
                {id === value && <Check aria-hidden className="size-4 shrink-0" />}
              </button>
            );
          })}
        </div>
      </Popover>
      {note && <Toast tone={note.error ? "danger" : "info"} onClose={close} autoDismissMs={note.error ? 0 : 8000}>{note.text}</Toast>}
    </>
  );
}
