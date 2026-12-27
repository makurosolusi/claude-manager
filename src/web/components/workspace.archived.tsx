import { useState } from "react";
import { Archive, ArchiveRestore, Trash2 } from "lucide-react";
import { ChatMenuButton } from "@/components/workspace.chat.menu.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { openMenu, ROW } from "@/components/workspace.recents.tsx";
import { ROW_ROOM } from "@/components/workspace.recents.parts.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtInt, plural } from "@/lib/format.ts";
import { whyOf } from "@/lib/managers.client.ts";
import { words } from "../../lang/lang.ts";
import { cleanupPreview, forGoodNote } from "@/lib/workspace.chats.clean.ts";
import { restoreChats, useArchived } from "@/lib/workspace.recents.ts";
import type { HistoryItem } from "@/lib/workspace.client.ts";

const SAY = words(
  {
    restore: "Restore", restoreOne: (title: string) => `Restore ${title}`, restoreFailed: (why: string) => `Could not restore the chat: ${why}`, countFailed: (why: string) => `Could not count the archived chats: ${why}`,
    region: "Archived chats", heading: "Archived", about: "Out of your chat list, saved on this computer. Restore brings one back.", loading: "Loading archived chats", empty: "Nothing is archived in this project.",
    noMatch: (q: string) => `No archived chat matches “${q}”.`, more: "Show more", deleteAll: "Delete all archived for good…", loadFailed: (error: string) => `Could not load archived chats: ${error}`,
    askTitle: (n: number) => `Delete ${plural(n, "archived chat")} for good?`, del: "Delete for good", cancel: "Cancel", every: (project: string) => `Every archived chat of ${project}. `,
  },
  {
    restore: "Pulihkan", restoreOne: (title) => `Pulihkan ${title}`, restoreFailed: (why) => `Chat tidak bisa dipulihkan: ${why}`, countFailed: (why) => `Chat di Archive tidak bisa dihitung: ${why}`,
    region: "Chat yang diarsipkan", heading: "Archive", about: "Tidak ada di list chat, tersimpan di komputer ini. Pulihkan untuk mengembalikannya.", loading: "Memuat Archive", empty: "Archive proyek ini masih kosong.",
    noMatch: (q) => `Tidak ada di Archive yang cocok dengan “${q}”.`, more: "Tampilkan lagi", deleteAll: "Hapus semua isi Archive selamanya…", loadFailed: (error) => `Archive tidak bisa dimuat: ${error}`,
    askTitle: (n) => `Hapus ${fmtInt(n)} chat di Archive selamanya?`, del: "Hapus selamanya", cancel: "Tidak jadi", every: (project) => `Semua chat di Archive proyek ${project}. `,
  },
);

/** One archived chat: Restore beside the title, and the chat's menu. `onRestore` and `onDelete` are absent in a read-only dashboard. */
export function ArchivedRow({ title, lastTs, onRestore, onDelete }: { title: string; lastTs: string | null; onRestore?: () => void; onDelete?: () => void }) {
  const t = SAY();
  return (
    <li className="group/row relative" onContextMenu={openMenu}>
      <div className={cn(ROW, "h-11", onRestore && ROW_ROOM)}>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5 leading-tight">
          <span className="truncate" title={title}>{title}</span>
          {lastTs && <span className="text-xs text-muted-foreground"><RelativeTime iso={lastTs} /></span>}
        </span>
        {onRestore && (
          <button type="button" onClick={onRestore} aria-label={t.restoreOne(title)}
            className={`inline-flex h-6 flex-none items-center gap-1 rounded px-1.5 text-xs text-foreground hover:bg-background max-sm:h-11 max-sm:px-3 ${FOCUS}`}>
            <ArchiveRestore aria-hidden className="size-3.5" />{t.restore}
          </button>
        )}
      </div>
      {onRestore && <ChatMenuButton title={title} chat={{ onRestore, onDelete }} />}
    </li>
  );
}

interface Props {
  root: string | undefined; projectName: string | undefined; names: Readonly<Record<string, string>>; query: string; editable: boolean; onRestored: () => void;
  /** Deletes one archived chat for good, after the question here (the rail shows the Undo). */ onDelete: (id: string, title: string) => void;
  /** The same for every archived chat of the project. */ onDeleteAll: () => void;
}

/** The rail's Archived view: each chat with Restore and Delete for good, and Delete for good for all of them at once. */
export function ArchivedList({ root, projectName, names, query, editable, onRestored, onDelete, onDeleteAll }: Props) {
  const t = SAY();
  const { items, error, more, loadMore, reload } = useArchived(root, true);
  const [failure, setFailure] = useState<string | null>(null);
  /** How many go with "Delete all archived for good…", while it asks. */
  const [all, setAll] = useState<number | null>(null);
  const restore = (h: HistoryItem) => {
    setFailure(null);
    restoreChats([h.sessionId]).then(() => { reload(); onRestored(); }, (e: unknown) => setFailure(SAY().restoreFailed(whyOf(e))));
  };
  const askAll = () => {
    setFailure(null);
    if (root) cleanupPreview(root).then((p) => setAll(p.archived), (e: unknown) => setFailure(SAY().countFailed(whyOf(e))));
  };
  const needle = query.trim().toLowerCase();
  const shown = (items ?? []).map((h) => ({ ...h, title: names[h.sessionId] ?? h.title })).filter((h) => h.title.toLowerCase().includes(needle));
  return (
    <section aria-label={t.region} className="pt-3">
      <h3 className="flex items-center gap-1.5 px-2 pb-1 text-xs font-medium text-fg-subtle"><Archive aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />{t.heading}</h3>
      <p className="px-2 pb-2 text-xs text-muted-foreground">{t.about}</p>
      {items === null && !error && <div role="status" aria-label={t.loading} className="h-6 animate-pulse rounded-md bg-muted motion-reduce:animate-none" />}
      {items?.length === 0 && <p className="px-2 py-2 text-sm text-muted-foreground">{t.empty}</p>}
      {items && items.length > 0 && shown.length === 0 && <p className="px-2 py-2 text-sm text-muted-foreground">{t.noMatch(query.trim())}</p>}
      <ul className="flex flex-col gap-px">
        {shown.map((h) => <ArchivedRow key={h.sessionId} title={h.title} lastTs={h.lastTs} {...(editable && { onRestore: () => restore(h), onDelete: () => onDelete(h.sessionId, h.title) })} />)}
      </ul>
      {more && <button type="button" onClick={loadMore} className={cn(ROW, "mt-1 text-muted-foreground")}>{t.more}</button>}
      {editable && !needle && shown.length > 0 && <button type="button" aria-haspopup="dialog" onClick={askAll} className={cn(ROW, "mt-2 text-tone-danger-fg")}><Trash2 aria-hidden className="size-4 flex-none" />{t.deleteAll}</button>}
      {(error || failure) && <p role="alert" className="px-2 pt-2 text-xs text-tone-danger-fg">{failure ?? t.loadFailed(String(error))}</p>}
      <ConfirmDialog open={all !== null} destructive title={t.askTitle(all ?? 0)} confirmLabel={t.del} cancelLabel={t.cancel} onCancel={() => setAll(null)}
        body={`${projectName ? t.every(projectName) : ""}${forGoodNote()}`}
        onConfirm={() => { setAll(null); onDeleteAll(); }} />
    </section>
  );
}
