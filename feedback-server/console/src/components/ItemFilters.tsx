import type { Filter, SortKey } from "../lib/types.ts";
import { CATEGORIES, KINDS, PRIORITIES, STATUSES } from "../lib/types.ts";
import { Input } from "../ui/input.tsx";

const SELECT = "h-9 rounded-md border border-input bg-transparent px-2 text-sm";

export interface FiltersProps {
  filter: Filter;
  onFilter: (f: Filter) => void;
  /** Sort controls show only when the list gives all three (clean-up has no sort). */
  sort?: SortKey;
  order?: "asc" | "desc";
  onSort?: (sort: SortKey, order: "asc" | "desc") => void;
  /** The trash view fixes the status. */
  hideStatus?: boolean;
}

/** Search, filters and sort of the list. Changes apply at once (the parent reloads from the first page). */
export function ItemFilters({ filter, sort, order, onFilter, onSort, hideStatus }: FiltersProps) {
  const set = (k: keyof Filter) => (v: string) => onFilter({ ...filter, [k]: v });
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Input className="max-w-64" type="search" placeholder="Search title and body" aria-label="Search" value={filter.q} onChange={(e) => set("q")(e.target.value)} />
      {!hideStatus && (
        <select className={SELECT} aria-label="Status" value={filter.status} onChange={(e) => set("status")(e.target.value)}>
          <option value="">Any status</option>
          {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
      )}
      <select className={SELECT} aria-label="Kind" value={filter.kind} onChange={(e) => set("kind")(e.target.value)}>
        <option value="">Any kind</option>
        {KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
      </select>
      <Input className="max-w-36" placeholder="Project" aria-label="Project" value={filter.project} onChange={(e) => set("project")(e.target.value)} />
      <Input className="max-w-32" placeholder="Machine" aria-label="Machine" value={filter.machine} onChange={(e) => set("machine")(e.target.value)} />
      <Input className="max-w-28" placeholder="Label" aria-label="Label" value={filter.label} onChange={(e) => set("label")(e.target.value)} />
      <select className={SELECT} aria-label="Category" value={filter.category} onChange={(e) => set("category")(e.target.value)}>
        <option value="">Any category</option>
        {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
      </select>
      <select className={SELECT} aria-label="Priority" value={filter.priority} onChange={(e) => set("priority")(e.target.value)}>
        <option value="">Any priority</option>
        {PRIORITIES.map((p) => <option key={p} value={p}>{p}</option>)}
      </select>
      <Input className="max-w-28" placeholder="Assignee" aria-label="Assignee" value={filter.assignedTo} onChange={(e) => set("assignedTo")(e.target.value)} />
      <Input className="max-w-24" placeholder="Group #" aria-label="Group" inputMode="numeric" value={filter.groupId} onChange={(e) => set("groupId")(e.target.value.replace(/\D/g, ""))} />
      {sort && order && onSort && (
        <>
          <select className={SELECT} aria-label="Sort" value={sort} onChange={(e) => onSort(e.target.value as SortKey, order)}>
            <option value="createdAt">Created</option>
            <option value="updatedAt">Updated</option>
            <option value="count">Count</option>
          </select>
          <select className={SELECT} aria-label="Order" value={order} onChange={(e) => onSort(sort, e.target.value as "asc" | "desc")}>
            <option value="desc">Newest first</option>
            <option value="asc">Oldest first</option>
          </select>
        </>
      )}
    </div>
  );
}
