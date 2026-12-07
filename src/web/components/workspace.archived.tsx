import { useState } from "react";
import { ArchiveRestore, Trash2 } from "lucide-react";
import { KEPT_NOTE } from "@/lib/workspace.chats.clean.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { ROW } from "@/components/workspace.recents.tsx";
import { cn } from "@/lib/cn.ts";
import { whyOf } from "@/lib/managers.client.ts";
import { restoreChats, useArchived } from "@/lib/workspace.recents.ts";

interface Props { root: string | undefined; names: Readonly<Record<string, string>>; query: string; onRestored: () => void; /** Moves one archived chat to the trash (the rail shows the Undo). */ onTrash: (id: string, title: string) => void }

/** The rail's Archived view: chats removed from Recents, each with Restore and Delete (to the trash). */
export function ArchivedList({ root, names, query, onRestored, onTrash }: Props) {
  const { items, error, more, loadMore, reload } = useArchived(root, true);
  const [failure, setFailure] = useState<string | null>(null);
  const [asking, setAsking] = useState<{ id: string; title: string } | null>(null);
  const restore = (id: string) => {
    setFailure(null);
    restoreChats([id]).then(() => { reload(); onRestored(); }, (e: unknown) => setFailure(`Could not restore the chat: ${whyOf(e)}`));
  };
  const needle = query.trim().toLowerCase();
  const shown = (items ?? []).map((h) => ({ ...h, title: names[h.sessionId] ?? h.title })).filter((h) => h.title.toLowerCase().includes(needle));
  return (
    <section aria-label="Archived chats" className="pt-3">
      <h3 className="px-2 pb-1 text-xs font-medium text-fg-subtle">Archived</h3>
      <p className="px-2 pb-2 text-xs text-muted-foreground">These chats are hidden from Recents. They stay saved on this computer; Restore brings one back.</p>
      {items === null && !error && <div role="status" aria-label="Loading archived chats" className="h-6 animate-pulse rounded-md bg-muted motion-reduce:animate-none" />}
      {items?.length === 0 && <p className="px-2 py-2 text-sm text-muted-foreground">Nothing is archived in this project.</p>}
      {items && items.length > 0 && shown.length === 0 && <p className="px-2 py-2 text-sm text-muted-foreground">No archived chat matches “{query.trim()}”.</p>}
      <ul className="flex flex-col gap-px">
        {shown.map((h) => (
          <li key={h.sessionId} className={cn(ROW, "pr-1")}>
            <span className="min-w-0 flex-1 truncate" title={h.title}>{h.title}</span>
            {h.lastTs && <span className="flex-none text-xs text-fg-subtle"><RelativeTime iso={h.lastTs} /></span>}
            <button type="button" onClick={() => restore(h.sessionId)} aria-label={`Restore ${h.title}`}
              className={`inline-flex h-6 flex-none items-center gap-1 rounded px-1.5 text-xs text-foreground hover:bg-background max-sm:h-11 max-sm:px-3 ${FOCUS}`}>
              <ArchiveRestore aria-hidden className="size-3.5" />Restore
            </button>
            <button type="button" onClick={() => setAsking({ id: h.sessionId, title: h.title })} aria-label={`Delete ${h.title}`}
              className={`inline-flex h-6 flex-none items-center rounded px-1.5 text-tone-danger-fg hover:bg-background max-sm:h-11 max-sm:px-3 ${FOCUS}`}>
              <Trash2 aria-hidden className="size-3.5" />
            </button>
          </li>
        ))}
      </ul>
      {more && <button type="button" onClick={loadMore} className={cn(ROW, "mt-1 text-muted-foreground")}>Show more</button>}
      {(error || failure) && <p role="alert" className="px-2 pt-2 text-xs text-tone-danger-fg">{failure ?? `Could not load archived chats: ${error}`}</p>}
      <ConfirmDialog open={asking !== null} destructive title="Delete this archived chat?" confirmLabel="Delete chat" onCancel={() => setAsking(null)}
        body={`“${asking?.title ?? ""}” leaves the archive. ${KEPT_NOTE}`}
        onConfirm={() => { const a = asking; setAsking(null); if (a) onTrash(a.id, a.title); }} />
    </section>
  );
}
