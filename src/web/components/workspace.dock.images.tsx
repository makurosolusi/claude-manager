import { useId, useState } from "react";
import { Bot, FileText, FolderOpen, UserRound } from "lucide-react";
import { ATTACHMENTS_API, type AttachmentItem } from "../../attachments/attachments.types.ts";
import { ChatAttachments } from "@/components/chat.attachments.list.tsx";
import { useExpandedLayer } from "@/components/dock.expand.tsx";
import { Pager, usePager } from "@/components/pager.tsx";
import { ShownList } from "@/components/results.list.tsx";
import { SHOW_MORE_PANEL, SHOW_MORE_WIDGET, ShowMore, useShowMore } from "@/components/show.more.tsx";
import { Tabs, type TabItem } from "@/components/ui/tabs.tsx";
import { cardCount, NothingNow, StaleNote,type CardView } from "@/components/workspace.dock.cards.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { useImagesVersion } from "@/lib/attachments.deleted.ts";
import type { LocateTarget } from "@/lib/chat.locate.ts";
import type { FilesPrefsApi } from "@/lib/files.view.ts";
import { fmtTime } from "@/lib/format.ts";
import type { MadeFile } from "@/lib/made.files.ts";
import { call } from "@/lib/managers.client.ts";
import type { Mention, ShownResult } from "@/lib/results.shown.ts";
import { useShownResults } from "@/lib/results.use.ts";
import { useDockRead } from "@/lib/workspace.dock.read.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    result: "result", results: "results", files: "Files made in this chat", stale: "the images", none: "Nothing yet", noneShown: "Nothing shown yet",
    views: "Results views", tabResults: "From managers", tabYou: "From you", tabOther: "Other", fromTool: "From a tool",
    hint: "What the manager shows you appears here, with the pictures you send.",
  },
  {
    result: "hasil", results: "hasil", files: "File yang dibuat di chat ini", stale: "gambar", none: "Belum ada", noneShown: "Belum ada hasil yang ditunjukkan",
    views: "Tampilan hasil", tabResults: "Dari manager", tabYou: "Dari Anda", tabOther: "Lainnya", fromTool: "Dari tool",
    hint: "Yang ditunjukkan manajer kepada Anda muncul di sini, juga gambar yang Anda kirim.",
  },
);

/** Words of his message kept in a picture's label. */
const LABEL_WORDS = 6;

/** The chat whose results the card lists; `refresh` changes when a message or tool result came in; `onLocate` shows an image in the chat. */
export interface ImagesData {
  managerId: string; refresh: unknown; onLocate?: (t: LocateTarget) => void;
  /** Pages and documents its turns made. */ made?: readonly MadeFile[]; onOpenFile?: (path: string) => void;
  /** The files the manager's replies name, newest first. */ replies?: readonly Mention[];
  /** His messages by uuid: the words a picture he sent is labelled with. */ said?: ReadonlyMap<string, string>;
  /** The chat's project id, for the paths that are relative to it. */ root?: string;
}

/** Whether the chat holds pictures he sent and pictures tools returned (the newest page of each). */
interface ImagesPage { managerId: string; user: number; tool: number }

export function imagesCount(results: number) {
  const t = SAY();
  return cardCount(results, t.result, t.results);
}

/** The card's one line while closed: the newest result's title. `other`: there is something that was not shown. */
export function imagesMeta(shown: readonly Pick<ShownResult, "title">[], other: boolean): string {
  return shown[0]?.title ?? (other ? SAY().noneShown : SAY().none);
}

/** The made files that are not among what was shown. */
export const notShown = (made: readonly MadeFile[], shown: readonly ShownResult[]): MadeFile[] =>
  made.filter((f) => !shown.some((r) => r.info.real === f.path || r.info.real.endsWith(`/${f.path}`)));

/** A picture's name in words: when it was stored, and for his own the first words of the message it came with. */
export function pictureLabel(it: Pick<AttachmentItem, "kind" | "uuid" | "at">, said?: ReadonlyMap<string, string>): string {
  const when = fmtTime(new Date(it.at).toISOString());
  if (it.kind === "tool") return `${SAY().fromTool} · ${when}`;
  const text = (said?.get(it.uuid) ?? "").replace(/\[?\b(?:image|gambar) #?\d+\b\]?/gi, "").trim().split(/\s+/).filter(Boolean);
  if (!text.length) return when;
  return `${text.slice(0, LABEL_WORDS).join(" ")}${text.length > LABEL_WORDS ? "…" : ""} · ${when}`;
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

export type ResultsTab = "results" | "you" | "other";

interface ViewProps {
  files: ImagesData; shown: readonly ShownResult[]; fromYou: boolean; tool: boolean;
  prefs: FilesPrefsApi; inDrawer?: boolean; initial?: ResultsTab;
}

/** What he was shown, with his own pictures and the workbench behind a quiet choice; a choice with nothing in it is not offered. */
export function ResultsView({ files, shown, fromYou, tool, prefs, inDrawer, initial = "results" }: ViewProps) {
  const [tab, setTab] = useState<ResultsTab>(initial);
  const id = useId();
  const t = SAY();
  const unshown = notShown(files.made ?? [], shown);
  // The one he is on stays offered when its last item goes, so an Undo in it is not lost.
  const you = fromYou || tab === "you";
  const other = tool || unshown.length > 0 || tab === "other";
  const tabs: TabItem<ResultsTab>[] = [{ id: "results", label: t.tabResults, icon: Bot }, ...(you ? [{ id: "you" as const, label: t.tabYou, icon: UserRound }] : []), ...(other ? [{ id: "other" as const, label: t.tabOther, icon: FolderOpen }] : [])];
  const choice = tabs.length > 1;
  const pictures = (kind: "user" | "tool") => (
    <ChatAttachments key={kind} kind={kind} labelOf={(it) => pictureLabel(it, files.said)} managerId={files.managerId} refresh={files.refresh} onLocate={files.onLocate} prefs={prefs} inDrawer={inDrawer} />
  );
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {choice && <Tabs items={tabs} value={tab} onChange={setTab} label={t.views} idBase={id} variant="segment" dense />}
      <div {...(choice ? { id: `${id}-panel-${tab}`, role: "tabpanel", "aria-labelledby": `${id}-tab-${tab}` } : {})} className="flex min-w-0 flex-col gap-2">
        {tab === "results" && (shown.length ? <ShownList results={shown} root={files.root} onOpenFile={files.onOpenFile} /> : <NothingNow>{t.noneShown}</NothingNow>)}
        {tab === "you" && pictures("user")}
        {tab === "other" && <>{unshown.length > 0 && <MadeFiles files={unshown} onOpen={files.onOpenFile} />}{tool && pictures("tool")}</>}
      </div>
    </div>
  );
}

/** What was shown and which stored pictures there are. */
function useResults(on: boolean, files: ImagesData | undefined) {
  const version = useImagesVersion();
  const shown = useShownResults(on ? files?.managerId : undefined, files?.replies, files?.root);
  const read = useDockRead(async (): Promise<ImagesPage> => {
    const { managerId } = files!;
    const count = async (kind: "user" | "tool") => (await call<{ items: AttachmentItem[] }>("GET", `${ATTACHMENTS_API}?manager=${encodeURIComponent(managerId)}&kind=${kind}`)).items.length;
    const [user, tool] = await Promise.all([count("user"), count("tool")]);
    return { managerId, user, tool };
  }, { on: on && !!files, ms: 0, key: files?.managerId, stamp: `${version}:${String(files?.refresh)}`, name: "card:images" });
  const page = read.data && read.data.managerId === files?.managerId ? read.data : null;
  const fromYou = (page?.user ?? 0) > 0;
  const tool = (page?.tool ?? 0) > 0;
  const other = fromYou || tool || notShown(files?.made ?? [], shown).length > 0;
  return { read, shown, fromYou, tool, other };
}

/** The expanded view of the card. */
export function Results({ files, prefs, inDrawer }: { files: ImagesData; prefs: FilesPrefsApi; inDrawer?: boolean }) {
  const { shown, fromYou, tool } = useResults(true, files);
  return <ResultsView files={files} shown={shown} fromYou={fromYou} tool={tool} prefs={prefs} inDrawer={inDrawer} />;
}

/** The Results card: shows from the first picture or file on; its number is what he was shown. */
export function useImagesCard(on: boolean, files: ImagesData | undefined, prefs: FilesPrefsApi, inDrawer: boolean): CardView {
  const { read, shown, fromYou, tool, other } = useResults(on, files);
  const some = shown.length > 0 || other;
  const t = SAY();
  const note = <StaleNote what={t.stale} facts={read} onRetry={() => void read.reload()} />;
  return {
    facts: { content: some, loading: on && !!files && read.data === null && !read.fail, fail: read.fail, okAt: read.okAt },
    count: read.fail ? undefined : imagesCount(shown.length),
    meta: imagesMeta(shown, other),
    body: files && some
      ? <>{!fromYou && !tool && note}<ResultsView files={files} shown={shown} fromYou={fromYou} tool={tool} prefs={prefs} inDrawer={inDrawer} /></>
      : <>{note}<NothingNow>{t.hint}</NothingNow></>,
  };
}
