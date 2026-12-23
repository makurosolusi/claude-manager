import { ATTACHMENTS_API, type AttachmentItem } from "../../attachments/attachments.types.ts";
import { ChatAttachments } from "@/components/chat.attachments.list.tsx";
import { cardCount, StaleNote, type CardView } from "@/components/workspace.dock.cards.tsx";
import { useImagesVersion } from "@/lib/attachments.deleted.ts";
import type { LocateTarget } from "@/lib/chat.locate.ts";
import type { FilesPrefsApi } from "@/lib/files.view.ts";
import { call } from "@/lib/managers.client.ts";
import { useDockRead } from "@/lib/workspace.dock.read.ts";

/** The chat whose images the Images card lists; `refresh` changes when a message or tool result came in; `onLocate` shows an image in the chat. */
export interface ImagesData { managerId: string; refresh: unknown; onLocate?: (t: LocateTarget) => void }

/** The newest page of one chat's pictures: how many it holds, and whether older ones are left. */
interface ImagesPage { managerId: string; n: number; more: boolean }

export const imagesCount = (page: ImagesPage | null, managerId: string | undefined) =>
  cardCount(page && page.managerId === managerId ? page.n : 0, "picture", "pictures", { more: page?.more });

/** The Images card: shows from the first picture on. It asks after each message, so its number stays the list's. */
export function useImagesCard(on: boolean, files: ImagesData | undefined, prefs: FilesPrefsApi, inDrawer: boolean): CardView {
  const version = useImagesVersion();
  const read = useDockRead(async (): Promise<ImagesPage> => {
    const { managerId } = files!;
    const { items, next } = await call<{ items: AttachmentItem[]; next: string | null }>("GET", `${ATTACHMENTS_API}?manager=${encodeURIComponent(managerId)}`);
    return { managerId, n: items.length, more: next !== null };
  }, { on: on && !!files, ms: 0, key: `${version}:${files?.managerId}:${String(files?.refresh)}` });
  const some = (read.data?.n ?? 0) > 0;
  return {
    facts: { content: some, loading: on && !!files && read.data === null && !read.fail, fail: read.fail, okAt: read.okAt },
    count: read.fail ? undefined : imagesCount(read.data, files?.managerId),
    meta: some ? undefined : "No images in this chat",
    body: files && some
      ? <ChatAttachments managerId={files.managerId} refresh={files.refresh} onLocate={files.onLocate} prefs={prefs} inDrawer={inDrawer} />
      : <><StaleNote what="the images" facts={read} onRetry={() => void read.reload()} /><p className="text-xs text-muted-foreground">Pictures you send, and ones a tool returns, show here.</p></>,
  };
}
