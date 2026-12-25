import type { CSSProperties } from "react";
import { ChevronDown, ChevronRight, Folder, FolderOpen, Hourglass, House } from "lucide-react";
import { KindBadge } from "@/components/project.cells.tsx";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";
import type { FlatRow } from "@/lib/projects.tree.ts";

/** Indent step per level, in px; phones cap the indent at MOBILE_MAX_LEVEL and show an ellipsis instead. */
const INDENT_PX = 16;
const MOBILE_MAX_LEVEL = 3;
/** Phones indent less per level, so deep rows keep room for the name. */
const MOBILE_INDENT_PX = 10;
const BUCKET_ICON = { temp: Hourglass, missing: Folder, home: House, other: Folder } as const;

/** `text` with the first case-insensitive match of `q` marked. */
export function Highlight({ text, q }: { text: string; q: string }) {
  const i = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1;
  if (i < 0) return <>{text}</>;
  return <>{text.slice(0, i)}<mark className="rounded-xs bg-tone-warning-bg text-tone-warning-fg">{text.slice(i, i + q.length)}</mark>{text.slice(i + q.length)}</>;
}

const SAY = words(
  { collapse: "Collapse", expand: "Expand", count: (n: string) => `${n} projects` },
  { collapse: "Tutup", expand: "Buka", count: (n) => `${n} proyek` },
);
interface Props { r: FlatRow; q: string; href?: string; via?: string | null; onToggle: () => void }

/** Name cell of a tree row: indent, chevron, icon, the (compacted) name, a project count for folders and the kind badge for projects. */
export function TreeName({ r, q, href, via, onToggle }: Props) {
  const { node, level, open } = r;
  const kids = node.children.length > 0;
  const Chevron = open ? ChevronDown : ChevronRight;
  const Icon = node.bucket ? BUCKET_ICON[node.bucket] : open ? FolderOpen : Folder;
  const style = { "--indent": `${level * INDENT_PX}px`, "--indent-sm": `${Math.min(level, MOBILE_MAX_LEVEL) * MOBILE_INDENT_PX}px` } as CSSProperties;
  const name = <Highlight text={node.label} q={q} />;
  return (
    <span className="flex min-w-0 flex-col py-0.5 pl-[var(--indent-sm)] sm:pl-[var(--indent)]" style={style}>
      <span className="flex min-w-0 items-center gap-1.5">
        {level > MOBILE_MAX_LEVEL && <span aria-hidden className="text-muted-foreground sm:hidden">…</span>}
        {kids ? (
          <button
            type="button"
            tabIndex={-1}
            aria-label={`${open ? SAY().collapse : SAY().expand} ${node.display}`}
            onClick={(e) => { e.stopPropagation(); onToggle(); }}
            className="-m-1 shrink-0 rounded-sm p-1 text-muted-foreground hover:text-foreground max-sm:-mx-2 max-sm:-my-3 max-sm:px-[15px] max-sm:py-[15px]"
          >
            <Chevron aria-hidden className="size-3.5" />
          </button>
        ) : <span aria-hidden className="w-3.5 shrink-0" />}
        {!node.row && <Icon aria-hidden className={cn("size-4 shrink-0", node.bucket === "temp" ? TONE_CLASSES.warning.text : "text-muted-foreground")} />}
        {node.row && href ? (
          <a href={href} tabIndex={-1} title={node.row.path_display} className="min-w-0 truncate hover:underline max-sm:-my-3 max-sm:py-3">{name}</a>
        ) : (
          <span title={node.display} className={cn("min-w-0 truncate", !node.row && (node.bucket ? "font-medium" : "font-mono text-xs text-muted-foreground"))}>{name}</span>
        )}
        {kids && <span className="shrink-0 text-xs text-muted-foreground tabular-nums" title={SAY().count(fmtInt(node.agg.count))}>{fmtInt(node.agg.count)}</span>}
        {node.row && node.row.kind !== "project" && <span className="shrink-0 max-sm:hidden"><KindBadge kind={node.row.kind} repo={node.row.repo} /></span>}
      </span>
      {via && <span className="truncate text-[11px] text-muted-foreground">{via}</span>}
    </span>
  );
}
