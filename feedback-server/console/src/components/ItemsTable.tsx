import { fmtDate } from "../lib/format.ts";
import type { Item } from "../lib/types.ts";
import { Badge } from "../ui/badge.tsx";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../ui/table.tsx";

export interface ItemsTableProps {
  items: Item[];
  selected: ReadonlySet<number>;
  onToggle: (id: number) => void;
  onToggleAll: () => void;
  onOpen: (id: number) => void;
}

const STATUS_VARIANT: Record<string, "default" | "secondary" | "outline" | "destructive"> = { new: "default", claimed: "secondary", done: "outline", spam: "destructive", trashed: "destructive" };

/** The item rows with checkboxes. Every report field is rendered as React text, never as HTML. */
export function ItemsTable({ items, selected, onToggle, onToggleAll, onOpen }: ItemsTableProps) {
  const all = items.length > 0 && items.every((i) => selected.has(i.id));
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead className="w-8"><input type="checkbox" role="checkbox" aria-label="Select all" checked={all} onChange={onToggleAll} /></TableHead>
          <TableHead>#</TableHead>
          <TableHead>Title</TableHead>
          <TableHead>Kind</TableHead>
          <TableHead>Status</TableHead>
          <TableHead>Project</TableHead>
          <TableHead>Category</TableHead>
          <TableHead>Priority</TableHead>
          <TableHead>Assignee</TableHead>
          <TableHead>Group</TableHead>
          <TableHead className="text-right">Count</TableHead>
          <TableHead>Created</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {items.length === 0 && (
          <TableRow><TableCell colSpan={12} className="py-6 text-center text-muted-foreground">Nothing here.</TableCell></TableRow>
        )}
        {items.map((i) => (
          <TableRow key={i.id} data-state={selected.has(i.id) ? "selected" : undefined}>
            <TableCell><input type="checkbox" role="checkbox" aria-label={`Select ${i.id}`} checked={selected.has(i.id)} onChange={() => onToggle(i.id)} /></TableCell>
            <TableCell className="text-muted-foreground">{i.id}</TableCell>
            <TableCell className="max-w-[28rem] truncate">
              <button type="button" className="text-left font-medium hover:underline" onClick={() => onOpen(i.id)}>{i.title}</button>
              {i.labels.map((l) => <Badge key={l} variant="outline" className="ml-1">{l}</Badge>)}
            </TableCell>
            <TableCell>{i.kind}</TableCell>
            <TableCell><Badge variant={STATUS_VARIANT[i.status] ?? "secondary"}>{i.status}</Badge></TableCell>
            <TableCell className="text-muted-foreground">{i.project}</TableCell>
            <TableCell>{i.category ?? ""}</TableCell>
            <TableCell>{i.priority && <Badge variant={i.priority === "p1" ? "destructive" : "outline"}>{i.priority}</Badge>}</TableCell>
            <TableCell className="text-muted-foreground">{i.assignedTo ?? ""}</TableCell>
            <TableCell className="text-muted-foreground">{i.groupId ? `#${i.groupId}` : ""}</TableCell>
            <TableCell className="text-right">{i.count}</TableCell>
            <TableCell className="text-muted-foreground">{fmtDate(i.createdAt)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
