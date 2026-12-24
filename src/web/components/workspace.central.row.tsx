import { Compass } from "lucide-react";
import { words } from "../../lang/lang.ts";
import { centralHref, centralOf } from "@/lib/central.ts";
import { SELECTED } from "@/lib/selected.style.ts";
import type { ManagerRecord } from "../../host/host.types.ts";

// The Central row (T-854), pinned above the project tree: the owner's partner across all projects. A click opens Central's own
// page, which finds or starts Central on this host. It is always offered; Central runs where it is opened.

const SAY = words(
  { title: "Central", subtitle: "Your partner across all projects", open: "Open Central", openStarts: "Open Central (starts it)" },
  { title: "Central", subtitle: "Rekan Anda di semua proyek", open: "Buka Central", openStarts: "Buka Central (sekalian memulainya)" },
);
/** The English of the row, the same as SAY's: a name and its line. */
export const CENTRAL_TITLE = SAY("en").title;
export const CENTRAL_SUBTITLE = SAY("en").subtitle;

/** What the row shows: selected while Central's chat is open; `hint` names the action for screen readers. */
export function centralRowView(managers: readonly ManagerRecord[], chatId: string | undefined) {
  const central = centralOf(managers);
  const selected = !!central && central.id === chatId;
  return { central, selected, hint: central ? SAY().open : SAY().openStarts };
}

interface Props {
  managers: readonly ManagerRecord[]; chatId: string | undefined;
  /** Called after the hash changed to Central's page (closes the drawer on a phone). */ onNavigate: () => void;
  /** Not read: Central's page says when a read-only dashboard cannot start it. */ editable: boolean;
}

export function CentralRow({ managers, chatId, onNavigate }: Props) {
  const view = centralRowView(managers, chatId);
  const open = () => { location.hash = centralHref(view.central?.id); onNavigate(); };
  return (
    <div className="px-1.5 pt-1.5" data-central-row="">
      <button type="button" onClick={open} aria-current={view.selected ? "page" : undefined} aria-label={view.hint}
        className={`flex min-h-11 w-full items-center gap-2.5 rounded-md border px-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-10 ${view.selected ? SELECTED : "border-transparent hover:bg-surface-hover"}`}>
        <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-full bg-tone-info-bg text-tone-info-fg">
          <Compass className="size-4" />
        </span>
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-sm font-medium">{SAY().title}</span>
          <span className="truncate text-xs text-muted-foreground">{SAY().subtitle}</span>
        </span>
      </button>
    </div>
  );
}
