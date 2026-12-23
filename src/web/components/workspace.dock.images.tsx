import { useRef } from "react";
import { ATTACHMENTS_API, type AttachmentItem } from "../../attachments/attachments.types.ts";
import { ChatAttachments } from "@/components/chat.attachments.list.tsx";
import { StaleNote, type CardView } from "@/components/workspace.dock.cards.tsx";
import { useImagesVersion } from "@/lib/attachments.deleted.ts";
import type { LocateTarget } from "@/lib/chat.locate.ts";
import type { FilesPrefsApi } from "@/lib/files.view.ts";
import { call } from "@/lib/managers.client.ts";
import { useDockRead } from "@/lib/workspace.dock.read.ts";

/** The chat whose images the Images card lists; `refresh` changes when a message or tool result came in; `onLocate` shows an image in the chat. */
export interface ImagesData { managerId: string; refresh: unknown; onLocate?: (t: LocateTarget) => void }

/**
 * The Images card: shows from the first picture on. It asks after each message only until there is one: from then on the list itself
 * reads, and only a delete or a restore can change the answer.
 */
export function useImagesCard(on: boolean, files: ImagesData | undefined, prefs: FilesPrefsApi, inDrawer: boolean): CardView {
  const version = useImagesVersion();
  const some = useRef(false);
  const read = useDockRead(async () => {
    const { items } = await call<{ items: AttachmentItem[] }>("GET", `${ATTACHMENTS_API}?manager=${encodeURIComponent(files!.managerId)}`);
    return items.length;
  }, { on: on && !!files, ms: 0, key: `${version}:${some.current ? "" : String(files?.refresh)}` });
  some.current = (read.data ?? 0) > 0;
  return {
    facts: { content: some.current, loading: on && !!files && read.data === null && !read.fail, fail: read.fail, okAt: read.okAt },
    meta: some.current ? undefined : "No images in this chat",
    body: files && some.current
      ? <ChatAttachments managerId={files.managerId} refresh={files.refresh} onLocate={files.onLocate} prefs={prefs} inDrawer={inDrawer} />
      : <><StaleNote what="the images" facts={read} onRetry={() => void read.reload()} /><p className="text-xs text-muted-foreground">Pictures you send, and ones a tool returns, show here.</p></>,
  };
}
