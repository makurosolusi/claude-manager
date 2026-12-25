import { useEffect, useRef, type ReactNode } from "react";
import { FunnelX } from "lucide-react";
import { SearchField } from "@/components/search.field.tsx";
import { ChoiceMenu } from "@/components/choice.menu.tsx";
import { ColumnMenu, type ColumnMenuProps } from "@/components/column.menu.tsx";
import { FacetFilter, type FacetDef } from "@/components/facet.filter.tsx";
import { ScrollFade } from "@/components/ui/scroll.fade.tsx";
import { words } from "../../lang/lang.ts";

const SAY = words({ reset: "Reset", group: "Group" }, { reset: "Atur ulang", group: "Kelompok" });

const SEARCH_DEBOUNCE_MS = 250;

export interface TableToolbarProps {
  search?: { value: string; onChange(v: string): void; placeholder: string; label: string };
  facets?: FacetDef[];
  group?: { value: string; options: { value: string; label: string }[]; onChange(v: string): void };
  view?: ColumnMenuProps;
  onReset?: () => void;
  summary?: ReactNode;
  /** Extra controls at the start of the right-hand cluster (before Group), e.g. a sort menu. */
  actions?: ReactNode;
  /** Controls after the View menu, e.g. a ⋯ menu. */
  more?: ReactNode;
}

/** The table's search: debounced, and "/" moves to it. */
function ToolbarSearch(props: NonNullable<TableToolbarProps["search"]>) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey || el?.closest("input,textarea,select,[contenteditable]")) return;
      e.preventDefault();
      ref.current?.focus();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);
  return <SearchField ref={ref} {...props} shortcut debounce={SEARCH_DEBOUNCE_MS} className="w-full sm:h-8 sm:w-64" />;
}

/** Search, facet filters, group menu, View menu and a Reset shown only when filters are active. */
export function TableToolbar({ search, facets, group, view, onReset, summary, actions, more }: TableToolbarProps) {
  const active = (search?.value ?? "") !== "" || !!facets?.some((f) => f.selected.length) || (!!group && group.options[0]?.value !== group.value);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        {search && <ToolbarSearch {...search} />}
        {facets && facets.length > 0 && (
          <ScrollFade className="-mx-4 px-4 sm:mx-0 sm:overflow-visible sm:px-0">
            <div className="flex gap-2 sm:flex-wrap">{facets.map((f) => <FacetFilter key={f.id} facet={f} />)}</div>
          </ScrollFade>
        )}
        {onReset && active && (
          <button type="button" onClick={onReset} className="inline-flex h-11 items-center gap-1.5 self-start rounded-md px-2.5 text-sm hover:bg-accent sm:h-8">
            <FunnelX aria-hidden className="size-4" />
            {SAY().reset}
          </button>
        )}
        <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
          {actions}
          {group && (
            <ChoiceMenu label={SAY().group} showLabel value={group.value} options={group.options} onChange={group.onChange} className="sm:h-8" />
          )}
          {view && <ColumnMenu {...view} />}
          {more}
        </div>
      </div>
      {summary && <p className="text-sm text-muted-foreground">{summary}</p>}
    </div>
  );
}
