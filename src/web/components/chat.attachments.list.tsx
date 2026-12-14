import { useEffect, useState } from "react";
import { ATTACHMENTS_API, type AttachmentItem } from "../../attachments/attachments.types.ts";
import { ImageGrid } from "@/components/chat.images.tsx";
import { fmtTime } from "@/lib/format.ts";
import { call, whyOf } from "@/lib/managers.client.ts";

/** Who stored an image, as the list says it. */
export const senderOf = (it: Pick<AttachmentItem, "kind" | "by">): string => (it.kind === "tool" ? "A tool" : it.by === "loopback" || it.by === "owner" ? "You" : "You (another device)");

/** The chat's stored images, newest first; read again whenever `refresh` changes (a new message or tool result). */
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

/** The chat's files: every image sent or returned by a tool, with who and when; each opens in the lightbox. */
export function ChatAttachments({ managerId, refresh }: { managerId: string; refresh: unknown }) {
  const a = useChatAttachments(managerId, refresh);
  if (a.loading) return <p className="text-xs text-muted-foreground">Loading…</p>;
  if (a.error) return <p role="alert" className="text-xs text-tone-danger-fg">Could not list the images: {a.error}</p>;
  if (!a.items.length) return <p className="text-xs text-muted-foreground">No images in this chat yet.</p>;
  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col gap-3" aria-label="Images in this chat">
        {a.items.map((it) => (
          <li key={`${it.uuid}:${it.key}`} className="flex flex-col gap-1">
            <ImageGrid images={[it]} />
            <p className="text-xs text-muted-foreground">{senderOf(it)} · {fmtTime(new Date(it.at).toISOString())}</p>
          </li>
        ))}
      </ul>
      {a.next !== null && <button type="button" onClick={() => void a.more()} className="h-8 rounded-md border text-xs hover:bg-accent max-sm:h-11">Show older</button>}
    </div>
  );
}
