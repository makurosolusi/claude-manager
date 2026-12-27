import { ChevronRight } from "lucide-react";
import { words } from "../../lang/lang.ts";
import { centralHref, centralOf } from "@/lib/central.ts";
import { fmtInt, plural } from "@/lib/format.ts";
import { useNeeds } from "@/lib/needs.store.ts";
import { stateOfRow } from "@/lib/workspace.sidebar.model.ts";
import { chatWords, markOf } from "@/lib/workspace.sidebar.words.ts";
import { CURRENT } from "@/components/workspace.projects.box.ts";
import { faceStateOf, StateWords } from "@/components/workspace.projects.mark.tsx";
import { hasFace, ManagerAvatar } from "@/components/manager.avatar.tsx";
import { ManagerPortrait } from "@/managers/manager.face.tsx";
import { HOUSE_LOOK } from "@/managers/manager.looks.ts";
import { cn } from "@/lib/cn.ts";
import type { ManagerRow } from "../../server/managers.types.ts";

// The Central row (T-854), above the projects and apart from them: it is not one of them. A click opens Central's own page, which
// finds or starts Central on this host. It is always offered; Central runs where it is opened.

const SAY = words(
  {
    title: "Central", subtitle: "Ask about all your projects at once", open: "Open Central", openStarts: "Open Central (starts it)",
    waits: (n: number) => `${plural(n, "thing")} ${n === 1 ? "waits" : "wait"} for you`,
  },
  {
    title: "Central", subtitle: "Tanya soal semua proyek sekaligus", open: "Buka Central", openStarts: "Buka Central (sekalian memulainya)",
    waits: (n) => `${fmtInt(n)} hal menunggu Anda`,
  },
);
/** The face fills the 28 px the row keeps for it. */
const FACE_PX = 28;
/** The English of the row, the same as SAY's: a name and its line. */
export const CENTRAL_TITLE = SAY("en").title;
export const CENTRAL_SUBTITLE = SAY("en").subtitle;

/**
 * What the row shows: selected while Central's chat is open; `hint` names the action for screen readers. Under its purpose,
 * `fact` says what goes on: how much waits for him there (`waiting`, from the page's list), else what its chat does now.
 */
export function centralRowView(managers: readonly ManagerRow[], chatId: string | undefined, waiting = 0) {
  const central = centralOf(managers) as ManagerRow | undefined;
  const selected = !!central && central.id === chatId;
  const state = central && stateOfRow(central);
  const mark = waiting > 0 ? "waiting" as const : state ? markOf(state) : null;
  const fact = mark ? { mark, words: waiting > 0 ? SAY().waits(waiting) : chatWords(state!) } : undefined;
  const face = waiting > 0 ? "waiting" as const : state ? faceStateOf(state) : "still" as const;
  return { central, selected, face, hint: central ? SAY().open : SAY().openStarts, fact };
}

interface Props {
  managers: readonly ManagerRow[]; chatId: string | undefined;
  /** Called after the hash changed to Central's page (closes the drawer on a phone). */ onNavigate: () => void;
}

export function CentralRow({ managers, chatId, onNavigate }: Props) {
  const items = useNeeds().view?.items ?? [];
  const id = centralOf(managers)?.id;
  const view = centralRowView(managers, chatId, id ? items.filter((i) => i.managerId === id).length : 0);
  const open = () => { location.hash = centralHref(view.central?.id); onNavigate(); };
  const animal = view.central?.animal;
  return (
    <div className="px-1.5 py-1.5" data-central-row="">
      <button type="button" onClick={open} aria-current={view.selected ? "page" : undefined} aria-label={`${view.hint}: ${[SAY().subtitle, view.fact?.words].filter(Boolean).join(", ")}`} title={SAY().subtitle}
        className={cn("relative flex min-h-11 w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring", view.selected ? CURRENT : "hover:bg-surface-hover")}>
        <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center">
          {hasFace(animal) ? <ManagerAvatar animal={animal} size={FACE_PX} state={view.face} decorative /> : <ManagerPortrait look={HOUSE_LOOK} size={FACE_PX} state={view.face} />}
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className={cn("truncate text-sm", view.selected ? "font-semibold" : "font-medium")}>{SAY().title}</span>
          <span className="line-clamp-2 text-xs leading-tight text-muted-foreground">{SAY().subtitle}</span>
          {view.fact && <span data-slot="fact" className="mt-0.5 flex min-w-0 text-xs"><StateWords mark={view.fact.mark} words={view.fact.words} /></span>}
        </span>
        <ChevronRight aria-hidden className="size-4 flex-none text-muted-foreground" />
      </button>
    </div>
  );
}
