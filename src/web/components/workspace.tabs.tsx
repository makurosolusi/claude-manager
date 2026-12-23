import type { KeyboardEvent } from "react";
import { X } from "lucide-react";
import { FileIcon } from "@/components/workspace.file.icon.tsx";
import { BADGE_LABEL, useBadges, type Badge } from "@/lib/workspace.badges.ts";
import { baseName } from "@/lib/workspace.files.ts";
import { canDragMentions, setMentionDrag } from "@/lib/workspace.mention.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { open: "Open files", unsaved: "(unsaved changes)", close: (name: string) => `Close ${name}` },
  { open: "File terbuka", unsaved: "(perubahan belum disimpan)", close: (name) => `Tutup ${name}` },
);
const FOCUS = "focus-ring-inset";
/** DOM id of a file tab and of its pane. */
export const fileTabId = (base: string, i: number) => `${base}-file-${i}`;

interface Props {
  /** DOM id prefix (tabs are `${idBase}-file-<n>`, panes `${idBase}-file-<n>-pane`). */
  idBase: string;
  files: readonly string[];
  active: string | null;
  dirty: Readonly<Record<string, boolean>>;
  onSelect: (path: string) => void;
  /** Asks to close (the panel confirms when the file has unsaved edits). */
  onClose: (path: string) => void;
}

const TONE: Record<Badge, string> = { conflict: "bg-tone-danger-bg text-tone-danger-fg", error: "bg-tone-danger-bg text-tone-danger-fg", saving: "bg-muted text-muted-foreground", unsaved: "bg-tone-warning-bg text-tone-warning-fg", claude: "bg-tone-info-bg text-tone-info-fg" };

/** A small labelled chip (text plus colour) for a file's save state or "Claude" change; shared by the tabs and the file tree. */
export function BadgeChip({ badge }: { badge: Badge | null }) {
  if (!badge) return null;
  return <span data-badge={badge} className={`flex-none rounded px-1 text-[10px] leading-4 font-medium ${TONE[badge]}`}>{BADGE_LABEL[badge]}</span>;
}

/** Open-file tabs above the editor: icon, name, a dot while unsaved (the close × on hover); arrows move, Delete closes, middle-click closes. */
export function EditorTabs({ idBase, files, active, dirty, onSelect, onClose }: Props) {
  const badgeOf = useBadges();
  if (files.length === 0) return null;
  const draggable = canDragMentions();
  const onKey = (e: KeyboardEvent) => {
    const i = files.indexOf(active ?? "");
    const next = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? files.length - 1 : null;
    if (e.key === "Delete" && active) { e.preventDefault(); onClose(active); return; }
    if (next === null) return;
    e.preventDefault();
    const n = (next + files.length) % files.length;
    onSelect(files[n]!);
    requestAnimationFrame(() => document.getElementById(fileTabId(idBase, n))?.focus());
  };
  const t = SAY();
  return (
    <div role="tablist" aria-label={t.open} onKeyDown={onKey} className="flex h-9 flex-none items-stretch overflow-x-auto border-b bg-muted/30 [scrollbar-width:none]">
      {files.map((p, i) => {
        const on = p === active;
        const name = baseName(p);
        return (
          <div key={p} className={`group/tab relative flex max-w-48 flex-none items-center border-r ${on ? "bg-tone-info-bg" : "hover:bg-accent/50"}`}>
            {on && <span aria-hidden className="absolute inset-x-0 top-0 h-0.5 bg-primary" />}
            <button
              id={fileTabId(idBase, i)} type="button" role="tab" aria-selected={on} aria-controls={`${fileTabId(idBase, i)}-pane`} tabIndex={on ? 0 : -1} title={p}
              draggable={draggable} onDragStart={(e) => setMentionDrag(e.dataTransfer, [{ path: p, kind: "file" }])}
              onClick={() => onSelect(p)} onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); onClose(p); } }}
              className={`flex h-full min-w-0 items-center gap-1.5 pr-1 pl-3 text-[13px] ${on ? "text-tone-info-fg" : "text-muted-foreground"} ${FOCUS}`}
            >
              <FileIcon name={name} />
              <span className="truncate">{name}</span>
              <BadgeChip badge={badgeOf(p)} />
              {dirty[p] && <span className="sr-only">{t.unsaved}</span>}
            </button>
            <button type="button" tabIndex={-1} aria-label={t.close(name)} title={t.close(name)} onClick={() => onClose(p)}
              className="group/x mr-1.5 inline-flex size-5 flex-none items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground max-sm:size-9">
              {dirty[p]
                ? <><span aria-hidden className="size-2 rounded-full bg-foreground/70 group-hover/x:hidden" /><X aria-hidden className="hidden size-3.5 group-hover/x:block" /></>
                : <X aria-hidden className={`size-3.5 ${on ? "" : "[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/tab:opacity-100"}`} />}
            </button>
          </div>
        );
      })}
    </div>
  );
}
