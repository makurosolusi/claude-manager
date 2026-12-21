import { useState } from "react";
import { Compass } from "lucide-react";
import { centralHref, centralOf, ensureCentral } from "@/lib/central.ts";
import { SELECTED } from "@/lib/selected.style.ts";
import { whyFailed } from "@/lib/workspace.files.ts";
import type { ManagerRecord } from "../../host/host.types.ts";

// The Central row (T-854), pinned above the project tree: the owner's partner across all projects. A click finds or starts Central
// on this host (POST /api/central), then opens its chat like any project chat. It is always offered; Central runs where it is opened.

export const CENTRAL_TITLE = "Central";
export const CENTRAL_SUBTITLE = "Your partner across all projects";

/** What the row shows: selected while Central's chat is open; `hint` names the action for screen readers. */
export function centralRowView(managers: readonly ManagerRecord[], chatId: string | undefined) {
  const central = centralOf(managers);
  const selected = !!central && central.id === chatId;
  return { central, selected, hint: central ? "Open Central" : "Open Central (starts it)" };
}

interface Props {
  managers: readonly ManagerRecord[]; chatId: string | undefined;
  /** Called after the hash changed to Central's chat (closes the drawer on a phone). */ onNavigate: () => void;
  /** Absent in a read-only dashboard: the row only opens an existing Central. */ editable: boolean;
}

export function CentralRow({ managers, chatId, onNavigate, editable }: Props) {
  const view = centralRowView(managers, chatId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = (id: string) => { location.hash = centralHref(id); onNavigate(); };
  const open = () => {
    if (busy) return;
    if (view.central) return go(view.central.id);
    if (!editable) return setError("Central has not started yet; open it from a dashboard that can make changes.");
    setBusy(true);
    setError(null);
    ensureCentral().then((m) => go(m.id), (e: unknown) => setError(`Could not open Central: ${whyFailed(e)}`)).finally(() => setBusy(false));
  };
  return (
    <div className="px-1.5 pt-1.5" data-central-row="">
      <button type="button" onClick={open} aria-current={view.selected ? "page" : undefined} aria-busy={busy || undefined} aria-label={view.hint}
        className={`flex min-h-11 w-full items-center gap-2.5 rounded-md border px-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-10 ${view.selected ? SELECTED : "border-transparent hover:bg-surface-hover"}`}>
        <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-full bg-tone-info-bg text-tone-info-fg">
          <Compass className="size-4" />
        </span>
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-sm font-medium">{CENTRAL_TITLE}</span>
          <span className="truncate text-xs text-muted-foreground">{busy ? "Starting…" : CENTRAL_SUBTITLE}</span>
        </span>
      </button>
      {error && <p role="alert" className="px-2 pt-1 text-xs text-tone-danger-fg">{error}</p>}
    </div>
  );
}
