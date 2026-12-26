import { FileText } from "lucide-react";
import { ATTACHMENTS_API, type AttachmentItem } from "../../attachments/attachments.types.ts";
import { ChatAttachments } from "@/components/chat.attachments.list.tsx";
import { useExpandedLayer } from "@/components/dock.expand.tsx";
import { Pager, usePager } from "@/components/pager.tsx";
import { SHOW_MORE_PANEL, SHOW_MORE_WIDGET, ShowMore, useShowMore } from "@/components/show.more.tsx";
import { cardCount, countedWords, StaleNote, type CardCount, type CardView } from "@/components/workspace.dock.cards.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { useImagesVersion } from "@/lib/attachments.deleted.ts";
import type { LocateTarget } from "@/lib/chat.locate.ts";
import type { FilesPrefsApi } from "@/lib/files.view.ts";
import type { MadeFile } from "@/lib/made.files.ts";
import { call } from "@/lib/managers.client.ts";
import { useDockRead } from "@/lib/workspace.dock.read.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    result: "result", results: "results", picture: "picture", pictures: "pictures", files: "Files made in this chat", stale: "the images", none: "Nothing yet",
    hint: "Pages and documents made here show up, with pictures you send and ones a tool returns.",
  },
  {
    result: "hasil", results: "hasil", picture: "gambar", pictures: "gambar", files: "File yang dibuat di chat ini", stale: "gambar", none: "Belum ada",
    hint: "Halaman dan dokumen yang dibuat di sini akan muncul, juga gambar yang Anda kirim dan yang dihasilkan tool.",
  },
);

/** The chat whose results the card lists; `refresh` changes when a message or tool result came in; `onLocate` shows an image in the chat. */
export interface ImagesData {
  managerId: string; refresh: unknown; onLocate?: (t: LocateTarget) => void;
  /** Pages and documents its turns made. */ made?: readonly MadeFile[]; onOpenFile?: (path: string) => void;
}

/** The newest page of one chat's pictures: how many it holds, and whether older ones are left. */
interface ImagesPage { managerId: string; n: number; more: boolean }

export function imagesCount(page: ImagesPage | null, managerId: string | undefined, files = 0) {
  const own = page && page.managerId === managerId ? page : null;
  const t = SAY();
  return cardCount((own?.n ?? 0) + files, files ? t.result : t.picture, files ? t.results : t.pictures, { more: own?.more });
}

/** The card's one line: the newest file it made, else how many pictures. `made` is newest first. */
export function imagesMeta(page: ImagesPage | null, managerId: string | undefined, made: readonly MadeFile[] = [], count?: CardCount): string {
  if (made[0]) return made[0].name;
  const t = SAY();
  const own = page && page.managerId === managerId ? page : null;
  if (!own?.n) return t.none;
  return own.more ? `${own.n}+ ${t.pictures}` : countedWords(own.n, own.n === 1 ? t.picture : t.pictures, count);
}

/** The files a chat made; a click opens one beside the chat. A name is his or a model's text. */
export function MadeFiles({ files, onOpen }: { files: readonly MadeFile[]; onOpen?: (path: string) => void }) {
  const layer = useExpandedLayer();
  const grown = useShowMore(files, { initial: SHOW_MORE_PANEL });
  const paged = usePager(files, SHOW_MORE_WIDGET);
  const visible = layer ? grown.visible : paged.visible;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <ul aria-label={SAY().files}className="flex min-w-0 flex-col">
        {visible.map((f) => (
          <li key={f.path} className="min-w-0">
            <button type="button" title={f.path} onClick={() => { layer?.close(); onOpen?.(f.path); }} className={`flex min-h-8 w-full min-w-0 items-center gap-2 rounded-sm text-left text-sm hover:bg-accent max-sm:min-h-11 ${FOCUS}`}>
              <FileText aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 truncate">{f.name}</span>
              {f.folder && <span className="ml-auto max-w-[45%] shrink-0 truncate text-xs text-muted-foreground">{f.folder}</span>}
            </button>
          </li>
        ))}
      </ul>
      {layer ? <ShowMore left={grown.left} onMore={grown.more} /> : <Pager {...paged.pager} label={SAY().files} />}
    </div>
  );
}

/** What the chat made and showed: its files, then its pictures. */
export function Results({ files, prefs, inDrawer, pictures = true }: { files: ImagesData; prefs: FilesPrefsApi; inDrawer?: boolean; pictures?: boolean }) {
  return (
    <>
      {!!files.made?.length && <MadeFiles files={files.made} onOpen={files.onOpenFile} />}
      {pictures && <ChatAttachments managerId={files.managerId} refresh={files.refresh} onLocate={files.onLocate} prefs={prefs} inDrawer={inDrawer} />}
    </>
  );
}

/** The Results card: shows from the first picture or file on. It asks after each message, so its number stays the list's. */
export function useImagesCard(on: boolean, files: ImagesData | undefined, prefs: FilesPrefsApi, inDrawer: boolean): CardView {
  const version = useImagesVersion();
  const read = useDockRead(async (): Promise<ImagesPage> => {
    const { managerId } = files!;
    const { items, next } = await call<{ items: AttachmentItem[]; next: string | null }>("GET", `${ATTACHMENTS_API}?manager=${encodeURIComponent(managerId)}`);
    return { managerId, n: items.length, more: next !== null };
  }, { on: on && !!files, ms: 0, key: `${version}:${files?.managerId}:${String(files?.refresh)}` });
  const pictures = (read.data?.n ?? 0) > 0;
  const made = files?.made?.length ?? 0;
  const some = pictures || made > 0;
  const t = SAY();
  const note = <StaleNote what={t.stale} facts={read} onRetry={() => void read.reload()} />;
  const count = read.fail ? undefined : imagesCount(read.data, files?.managerId, made);
  return {
    facts: { content: some, loading: on && !!files && read.data === null && !read.fail, fail: read.fail, okAt: read.okAt },
    count,
    meta: imagesMeta(read.data, files?.managerId, files?.made, count),
    body: files && some
      ? <>{!pictures && note}<Results files={files} prefs={prefs} inDrawer={inDrawer} pictures={pictures} /></>
      : <>{note}<p className="text-xs text-muted-foreground">{t.hint}</p></>,
  };
}
