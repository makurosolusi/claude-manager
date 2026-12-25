import { memo, type MouseEvent } from "react";
import { CopyButton } from "@/components/agent.copy.tsx";
import type { Column } from "@/components/data.table.tsx";
import { colClass } from "@/components/data.table.body.tsx";
import { RowHideAction, SelectBox } from "@/components/project.select.tsx";
import { TreeName } from "@/components/project.tree.name.tsx";
import { cn } from "@/lib/cn.ts";
import { words } from "../../lang/lang.ts";
import { useLang } from "@/lib/lang.use.ts";
import { checkState, type FlatRow, type TreeNode } from "@/lib/projects.tree.ts";

const SAY = words(
  { select: (name: string) => `Select ${name}`, copyPath: (name: string) => `Copy path of ${name}` },
  { select: (name) => `Pilih ${name}`, copyPath: (name) => `Salin path ${name}` },
);
/** What every tree row shares; built once per render of the tree. */
export interface TreeRowCtx {
  columns: Column<FlatRow>[];
  q: string;
  rowH: string;
  /** Checkboxes and Hide actions (write mode only). */
  selectable: boolean;
  /** The Hidden view: rows offer Unhide. */
  hiddenMode: boolean;
  selected: ReadonlySet<string>;
  hrefOf: (n: TreeNode) => string | undefined;
  viaOf: (n: TreeNode) => string | null;
  onToggle: (id: string) => void;
  onPick: (i: number, shift: boolean) => void;
  onAction: (n: TreeNode) => void;
}

/** Phone widths of the usage columns (they hold their content, the name column takes the rest); classes are literal so Tailwind sees them. */
export const MOBILE_COL_W: Record<string, string> = { cost: "max-sm:w-[4.75rem]", last: "max-sm:w-14" };

const isControl =(e: MouseEvent) => !!(e.target as Element).closest("a,button,input,select,textarea");

/** One treegrid row: checkbox, name, usage cells and the row actions (copy path, Hide / Unhide). */
export const TreeRow = memo(function TreeRow({ r, i, focused, ctx, onFocusRow }: { r: FlatRow; i: number; focused: boolean; ctx: TreeRowCtx; onFocusRow: (i: number) => void }) {
  useLang();
  const { node } = r;
  const kids = node.children.length > 0;
  const state = checkState(node, ctx.selected);
  const href = ctx.hrefOf(node);
  const onClick = (e: MouseEvent) => {
    onFocusRow(i);
    if (isControl(e)) return;
    if (href) { if (e.metaKey || e.ctrlKey) window.open(href, "_blank"); else location.href = href; }
    else if (kids) ctx.onToggle(node.id);
  };
  return (
    <tr
      role="row"
      data-idx={i}
      aria-level={r.level + 1}
      aria-expanded={kids ? r.open : undefined}
      aria-selected={ctx.selectable ? state === "all" : undefined}
      tabIndex={focused ? 0 : -1}
      onClick={onClick}
      className={cn(
        "group/row cursor-pointer border-b outline-hidden -outline-offset-2 hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring",
        ctx.rowH, state !== "none" && "bg-accent/50", node.bucket && "bg-muted/40",
      )}
    >
      {ctx.selectable && (
        <td role="gridcell" className="w-10 px-3 max-sm:w-8 max-sm:px-1.5">
          <SelectBox roving state={state} label={SAY().select(node.display)} onPick={(shift) => ctx.onPick(i, shift)} />
        </td>
      )}
      <td role="gridcell" className="w-full max-w-0 px-3 text-[13px] max-sm:px-1.5">
        <TreeName r={r} q={ctx.q} href={href} via={ctx.viaOf(node)} onToggle={() => ctx.onToggle(node.id)} />
      </td>
      {ctx.columns.map((c) => (
        // Phones: cost / last-active shrink to their content so the name keeps the remaining width.
        <td key={c.id} role="gridcell" className={cn("px-3 text-[13px] max-sm:px-1.5 max-sm:text-xs", colClass(c), MOBILE_COL_W[c.id], !node.row && "text-xs text-muted-foreground")}>{c.cell(r)}</td>
      ))}
      <td role="gridcell" className="w-20 px-2 max-sm:w-9 max-sm:px-0">
        <span className="flex items-center justify-end gap-0.5">
          {node.path && <span className="max-sm:hidden"><CopyButton text={node.path} label={SAY().copyPath(node.display)} /></span>}
          {ctx.selectable && <RowHideAction roving unhide={ctx.hiddenMode} name={node.display} onClick={() => ctx.onAction(node)} />}
        </span>
      </td>
    </tr>
  );
});
