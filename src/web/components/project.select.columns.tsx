import type { ReactNode } from "react";
import type { ProjectRow } from "../../server/dashboard.types.ts";
import type { Column } from "@/components/data.table.tsx";
import { RowHideAction, SelectBox } from "@/components/project.select.tsx";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { select: (name: string) => `Select ${name}`, hide: "Hide", unhide: "Unhide" },
  { select: (name) => `Pilih ${name}`, hide: "Sembunyikan", unhide: "Tampilkan lagi" },
);
interface Opts {
  selected: ReadonlySet<string>;
  /** Header checkbox (all rows on this page). */
  header: ReactNode;
  onPick: (r: ProjectRow, shift: boolean) => void;
  hiddenMode: boolean;
  onAction: (r: ProjectRow) => void;
}

/** Checkbox and Hide / Unhide columns for the List view (write mode only). */
export function listSelectColumns({ selected, header, onPick, hiddenMode, onAction }: Opts): { select: Column<ProjectRow>; action: Column<ProjectRow> } {
  return {
    select: {
      id: "select", header, width: "w-10", hideable: false,
      cell: (r) => <SelectBox state={selected.has(r.project) ? "all" : "none"} label={SAY().select(r.path_display)} onPick={(shift) => onPick(r, shift)} />,
    },
    action: {
      id: "hide", header: <span className="sr-only">{hiddenMode ? SAY().unhide : SAY().hide}</span>, width: "w-20", hideable: false, align: "right",
      cell: (r) => <RowHideAction unhide={hiddenMode} name={r.path_display} onClick={() => onAction(r)} />,
    },
  };
}
