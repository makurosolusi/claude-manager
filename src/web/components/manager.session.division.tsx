import { useState } from "react";
import type { ManagerRecord } from "../../host/host.types.ts";
import type { DivisionChoices } from "../../server/managers.types.ts";
import { DEFAULT_DIVISION } from "@/lib/division.choice.ts";
import { useApi } from "@/lib/api.client.ts";
import { call, whyOf } from "@/lib/managers.client.ts";

const SUFFIX = "-manager";
const OTHER = "";
const CONTROL = "h-11 rounded-md border border-input bg-background px-2 text-xs outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:opacity-60 sm:h-7 dark:bg-input/30";

/** The division a manager runs as, from its agent: `manager` = Default, `<id>-manager` = that division, else none (a custom agent). */
export function divisionOf(agent: string, choices: Pick<DivisionChoices, "divisions">): string {
  if (agent === "manager") return DEFAULT_DIVISION;
  const id = agent.endsWith(SUFFIX) ? agent.slice(0, -SUFFIX.length) : null;
  return id && choices.divisions.some((d) => d.id === id) ? id : OTHER;
}

/** "Division" select: the host restarts this manager as the picked division's manager after its current turn. Hidden while no division exists. */
export function DivisionSwitch({ manager: m }: { manager: Pick<ManagerRecord, "id" | "cwd" | "agent"> }) {
  const { data } = useApi<DivisionChoices>("/api/managers/divisions", { cwd: m.cwd });
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  if (!data || data.divisions.length === 0) return null;
  const value = divisionOf(m.agent, data);
  const pick = (division: string) => {
    setBusy(true);
    call<{ outcome: string; label: string; note: string }>("POST", `/api/managers/${encodeURIComponent(m.id)}/division`, { division })
      .then((r) => setNote({ text: r.outcome === "scheduled" ? `Switching to ${r.label} after this turn` : r.note, error: false }))
      .catch((e: unknown) => setNote({ text: `Division not changed: ${whyOf(e)}`, error: true }))
      .finally(() => setBusy(false));
  };
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
      <label className="inline-flex items-center gap-1">
        Division
        <select value={value} disabled={busy} onChange={(e) => pick(e.target.value)} className={CONTROL}>
          {value === OTHER && <option value={OTHER} disabled>{m.agent}</option>}
          <option value={DEFAULT_DIVISION}>Default</option>
          {data.divisions.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
      </label>
      {note && <span role={note.error ? "alert" : "status"} className={note.error ? "break-words text-tone-danger-fg" : undefined}>{note.text}</span>}
    </span>
  );
}
