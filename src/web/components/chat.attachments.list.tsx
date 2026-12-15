import { useEffect, useState } from "react";
import { ATTACHMENTS_API, type AttachmentItem } from "../../attachments/attachments.types.ts";
import { DeleteFlowView, UndoDeleteBar, useImageDelete } from "@/components/chat.attachments.delete.tsx";
import { itemKey, PickBox, pickedItems, SelectBar, useImageSelection } from "@/components/chat.attachments.select.tsx";
import { ImageGrid, imageLabel } from "@/components/chat.images.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { useImagesVersion } from "@/lib/attachments.deleted.ts";
import type { LocateTarget } from "@/lib/chat.locate.ts";
import { fmtTime } from "@/lib/format.ts";
import { call, whyOf } from "@/lib/managers.client.ts";

/** Who stored an image, as the list says it. */
export const senderOf = (it: Pick<AttachmentItem, "kind" | "by">): string => (it.kind === "tool" ? "A tool" : it.by === "loopback" || it.by === "owner" ? "You" : "You (another device)");

/** The chat's stored images, newest first; read again whenever `refresh` changes (a new message or tool result, a delete). */
export function useChatAttachments(managerId: string, refresh: unknown) {
  const [state, setState] = useState<{ items: AttachmentItem[]; next: string | null; error: string | null; loading: boolean }>({ items: [], next: null, error: null, loading: true });
  useEffect(() => {
    let live = true;
    call<{ items: AttachmentItem[]; next: string | null }>("GET", `${ATTACHMENTS_API}?manager=${encodeURIComponent(managerId)}`).then(
      (r) => live && setState({ ...r, error: null, loading: false }),
      (e: unknown) => live && setState((s) => ({ ...s, error: whyOf(e), loading: false })),
    );
    return () => { live = false; };
  }, [managerId, refresh]);
  const more = () => state.next !== null && call<{ items: AttachmentItem[]; next: string | null }>("GET", `${ATTACHMENTS_API}?manager=${encodeURIComponent(managerId)}&before=${encodeURIComponent(state.next)}`).then(
    (r) => setState((s) => ({ ...s, items: [...s.items, ...r.items], next: r.next })),
    (e: unknown) => setState((s) => ({ ...s, error: whyOf(e) })),
  );
  return { ...state, more };
}

/** The Files card's refresh key: the chat's own signal plus the tab's images version. */
export const filesRefresh = (refresh: unknown, imagesVersion: number): string => `${String(refresh)}:${imagesVersion}`;

const LINK = "min-h-6 text-xs underline-offset-2 hover:underline max-sm:min-h-11";

interface RowProps {
  it: AttachmentItem;
  /** Delete and select are offered (the page can write). */
  canWrite: boolean;
  selecting: boolean; picked: boolean; busy: boolean;
  onToggle: () => void; onDelete: () => void; onLocate?: () => void;
}

/** One image of the list: the thumbnail, who and when, Show in chat and Delete; a checkbox in select mode. */
export function FileRow({ it, canWrite, selecting, picked, busy, onToggle, onDelete, onLocate }: RowProps) {
  return (
    <li className="flex items-start gap-2">
      {selecting && canWrite && <PickBox label={imageLabel(it, it.idx)} checked={picked} onToggle={onToggle} />}
      <div className="flex min-w-0 flex-col gap-1">
        <ImageGrid images={[it]} />
        <p className="text-xs text-muted-foreground">{senderOf(it)} · {fmtTime(new Date(it.at).toISOString())}</p>
        {!selecting && (onLocate || canWrite) && (
          <p className="flex gap-3">
            {onLocate && <button type="button" onClick={onLocate} className={LINK}>Show in chat</button>}
            {canWrite && <button type="button" onClick={onDelete} disabled={busy} className={`${LINK} text-tone-danger-fg disabled:opacity-60`}>Delete</button>}
          </p>
        )}
      </div>
    </li>
  );
}

/** The chat's files: every image sent or returned by a tool, with who and when; Show in chat, and Delete (one or a selection) for the owner. */
export function ChatAttachments({ managerId, refresh, onLocate, inDrawer = false }: { managerId: string; refresh: unknown; onLocate?: (t: LocateTarget) => void; /** In the modal drawer: Undo shows here, not as the page toast. */ inDrawer?: boolean }) {
  // Read again after a new message, and after any delete, restore or Undo in this tab (the chat's thumbnails, the toast, this card).
  const changed = useImagesVersion();
  const a = useChatAttachments(managerId, filesRefresh(refresh, changed));
  const canWrite = useWriteMode() === true;
  const sel = useImageSelection();
  const flow = useImageDelete(sel.stop);
  const ask = (items: AttachmentItem[]) => flow.request(items.map(({ uuid, idx }) => ({ uuid, idx })));
  const body = a.loading ? <p className="text-xs text-muted-foreground">Loading…</p>
    : a.error ? <p role="alert" className="text-xs text-tone-danger-fg">Could not list the images: {a.error}</p>
    : !a.items.length ? <p className="text-xs text-muted-foreground">No images in this chat yet.</p>
    : (
      <>
        {canWrite && <SelectBar on={sel.on} count={sel.picked.size} busy={flow.busy} onStart={sel.start} onAll={() => sel.all(a.items)} onDelete={() => ask(pickedItems(a.items, sel.picked))} onCancel={sel.stop} />}
        <ul className="flex flex-col gap-3" aria-label="Images in this chat">
          {a.items.map((it) => (
            <FileRow key={itemKey(it)} it={it} canWrite={canWrite} selecting={sel.on} busy={flow.busy}
              picked={sel.picked.has(itemKey(it))} onToggle={() => sel.toggle(itemKey(it))}
              onDelete={() => ask([it])} onLocate={onLocate && (() => onLocate({ kind: it.kind, uuid: it.uuid }))} />
          ))}
        </ul>
        {a.next !== null && <button type="button" onClick={() => void a.more()} className="h-8 rounded-md border text-xs hover:bg-accent max-sm:h-11">Show older</button>}
      </>
    );
  return (
    <div className="flex flex-col gap-3">
      {canWrite && inDrawer && <UndoDeleteBar />}
      {body}
      {canWrite && <DeleteFlowView flow={flow} />}
    </div>
  );
}
