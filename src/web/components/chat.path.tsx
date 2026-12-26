import { createContext, Fragment, useContext, useState, type ReactNode } from "react";
import { words } from "../../lang/lang.ts";
import { Copy, Download, Ellipsis, ExternalLink, FolderSearch, PanelRight } from "lucide-react";
import { fmtBytes } from "@/components/chat.images.tsx";
import { BlobLightbox, enlargeLabel, type BlobPicture } from "@/components/chat.lightbox.tsx";
import { PathPreview, PathPreviews, tooBig } from "@/components/chat.preview.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { getSession } from "@/lib/api.write.ts";
import { splitPaths, type PathPart } from "@/lib/chat.paths.ts";
import { MarkdownPlaceContext, PathContext, PathInfosContext, useFileInfos } from "@/lib/chat.paths.context.ts";
import { fetchServed, hostOpen, type FileInfo } from "@/lib/chat.paths.lookup.ts";
import { planPreviews, standsAlone } from "@/lib/chat.paths.place.ts";
import { captionBefore, machineMade, replyPictures } from "@/lib/picture.words.ts";

const ITEM = "flex min-h-8 w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent focus-ring-inset max-sm:min-h-touch disabled:opacity-50";
const NAME = "break-all rounded-xs font-mono text-[0.9em] text-primary underline decoration-dotted underline-offset-2 hover:opacity-80 focus-ring";
const MORE = "-my-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground focus-ring max-sm:size-11";
const isMac = () => typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);

const SAY = words(
  {
    region: "Open file", panel: "Open in Files panel", line: (n: number) => `line ${n}`, finder: "Reveal in Finder", manager: "Show in file manager", open: "Open",
    download: "Download", copyPath: "Copy path", copied: "Copied",
    failed: (why: string) => `Not opened: ${why}`, openName: (label: string) => `Open ${label}`, more: (label: string) => `More about ${label}`, picture: "picture",
  },
  {
    region: "Buka file", panel: "Buka di panel File",line: (n) => `baris ${n}`, finder: "Tampilkan di Finder", manager: "Tampilkan di pengelola file", open: "Buka",
    download: "Download", copyPath: "Salin path", copied: "Disalin",
    failed: (why) => `Belum terbuka: ${why}`, openName: (label) => `Buka ${label}`, more: (label) => `Selengkapnya tentang ${label}`, picture: "gambar",
  },
);

const baseName = (path: string) => path.split(/[\\/]/).pop() || path;

/** What the menu can offer for this file here: the panel needs a file of this chat's project, the host actions need this very computer. */
export function pathActions(info: FileInfo, ctx: { root: string | undefined; onOpenFile?: unknown }, local: boolean) {
  return {
    panel: !!ctx.onOpenFile && !info.dir && info.project !== null && info.project === ctx.root && info.rel !== null,
    reveal: local,
    open: local && info.open && !info.dir,
  };
}

/** Saves the served file through the browser; the serve route needs the page token, so a plain link cannot. */
async function download(real: string): Promise<void> {
  const url = URL.createObjectURL(await fetchServed(real));
  const a = document.createElement("a");
  a.href = url;
  a.download = baseName(real);
  a.click();
  URL.revokeObjectURL(url);
}

/** The menu of a path in a chat message: Open in Files panel, Reveal in Finder, Open; where none of those work, Download (a folder: Copy path). */
export function PathMenu({ info, label, line }: { info: FileInfo; label: string; line: number | null }) {
  const ctx = useContext(PathContext);
  const [state, setState] = useState<"idle" | "busy" | "copied" | string>("idle");
  const can = pathActions(info, ctx, getSession()?.local === true);
  const none = !can.panel && !can.reveal && !can.open;
  const run = (job: Promise<string | null>, done = "idle") => {
    setState("busy");
    void job.then((why) => setState(why ?? done), (err: unknown) => setState((err as Error).message));
  };
  const host = (action: "reveal" | "open") => run(hostOpen(info.real, action));
  return (
    <div role="menu" aria-label={SAY().region}className="flex flex-col p-1 font-sans whitespace-normal">
      <p className="truncate px-2 py-1 text-xs text-muted-foreground" title={info.real}>{label}</p>
      {can.panel && (
        <button type="button" role="menuitem" onClick={() => ctx.onOpenFile?.(info.rel!)} className={ITEM}>
          <PanelRight aria-hidden className="size-4 shrink-0" />{SAY().panel}{line !== null && <span className="text-xs text-muted-foreground">{SAY().line(line)}</span>}
        </button>
      )}
      {can.reveal && (
        <button type="button" role="menuitem" disabled={state === "busy"} onClick={() => host("reveal")} className={ITEM}>
          <FolderSearch aria-hidden className="size-4 shrink-0" />{isMac() ? SAY().finder : SAY().manager}
        </button>
      )}
      {can.open && (
        <button type="button" role="menuitem" disabled={state === "busy"} onClick={() => host("open")} className={ITEM}>
          <ExternalLink aria-hidden className="size-4 shrink-0" />{SAY().open}
        </button>
      )}
      {none && !info.dir && (
        <button type="button" role="menuitem" disabled={state === "busy"} onClick={() => run(download(info.real).then(() => null))} className={ITEM}>
          <Download aria-hidden className="size-4 shrink-0" />{SAY().download}
        </button>
      )}
      {none && info.dir && (
        <button type="button" role="menuitem" onClick={() => run(navigator.clipboard.writeText(info.real).then(() => null), "copied")} className={ITEM}>
          <Copy aria-hidden className="size-4 shrink-0" />{state === "copied" ? SAY().copied : SAY().copyPath}
        </button>
      )}
      {state !== "idle" && state !== "busy" && state !== "copied" && <p role="alert" className="px-2 py-1 text-xs text-destructive">{SAY().failed(state)}</p>}
    </div>
  );
}

/** Text with its paths: a path the server found is a ChatPath, anything else stays the plain text it was. An absolute or ~/ path shows its file name, unless `full`. */
export function PathedText({ parts, infos, full = false }: { parts: readonly PathPart[]; infos: ReadonlyMap<string, FileInfo>; full?: boolean }) {
  return <>{parts.map((p, i) => {
    if (p.kind === "text") return p.text;
    const info = infos.get(p.path);
    if (!info) return p.label;
    const short = !full && /^~?\//.test(p.path);
    const label = info.preview === "image" && machineMade(info.real) ? pictureLabel(parts, i) : short ? p.label.slice(p.path.lastIndexOf("/") + 1) : p.label;
    return <ChatPath key={i} info={info} label={label} line={p.line} />;
  })}</>;
}

/** What a sentence calls a picture whose file name says nothing: the title its line gives it, else "picture". */
function pictureLabel(parts: readonly PathPart[], at: number): string {
  const before = parts[at - 1];
  const path = (parts[at] as { path: string }).path;
  const linked = before?.kind === "text" ? captionBefore(before.text) : undefined;
  return linked ?? replyPictures(parts.map((p) => (p.kind === "text" ? p.text : p.label)).join("")).words.get(path)?.title ?? SAY().picture;
}

/** True inside a table, where a path is shown as written. */
export const FullPathContext = createContext(false);

/** A piece of markdown text (plain or inline code) whose paths link when a PathsProvider above found them; elsewhere it is just the text. */
export function PathText({ text }: { text: string }) {
  const infos = useContext(PathInfosContext);
  const full = useContext(FullPathContext);
  return infos.size ? <PathedText parts={splitPaths(text)} infos={infos} full={full} /> : text;
}

/** The blocks of a message with each file's preview at the block that first names it. */
export function placedBlocks(nodes: ReactNode[], sources: readonly string[], infos: ReadonlyMap<string, FileInfo>): ReactNode[] {
  return planPreviews(sources, infos).map((p, i) => (
    <Fragment key={i}>
      {!p.hidden && nodes[i]}
      {p.previews.length > 0 && <PathPreviews infos={p.previews} words={p.words} />}
    </Fragment>
  ));
}

/** Looks up the paths of a markdown reply once, lets its text link them (PathText) and shows each preview where the file is named (not with `noPreviews`). A streaming reply is not looked up. */
export function PathsProvider({ text, caret = false, noPreviews = false, children }: { text: string; caret?: boolean; noPreviews?: boolean; children: ReactNode }) {
  const infos = useFileInfos(splitPaths(text), useContext(PathContext).root, !caret);
  const place = infos.size && !noPreviews ? { alone: (line: string) => standsAlone(line, infos), wrap: (nodes: ReactNode[], sources: string[]) => placedBlocks(nodes, sources, infos) } : undefined;
  return (
    <PathInfosContext.Provider value={infos}>
      <MarkdownPlaceContext.Provider value={place}>{children}</MarkdownPlaceContext.Provider>
    </PathInfosContext.Provider>
  );
}

/** A picture's name in a sentence: opens the picture in the viewer. */
function PictureName({ info, label }: { info: FileInfo; label: string }) {
  const [shown, setShown] = useState<readonly BlobPicture[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const show = () => {
    setFailed(null);
    void fetchServed(info.real).then(
      (blob) => setShown([{ key: info.real, blob, label, file: baseName(info.real), size: info.size }]),
      (err: unknown) => setFailed((err as Error).message),
    );
  };
  return (
    <>
      <button type="button" onClick={show} title={info.real} data-card="path" data-card-value={info.real} aria-label={enlargeLabel(label)} className={NAME}>{label}</button>
      {failed && <span role="alert" className="ml-1 text-xs text-destructive">{SAY().failed(failed)}</span>}
      {shown && <BlobLightbox pictures={shown} start={info.real} onClose={() => setShown(null)} />}
    </>
  );
}

/** A file path in a chat message that exists under a folder claude-manager serves: a picture opens in the viewer, another file in a popover with its preview and menu. */
export function ChatPath({ info, label, line }: { info: FileInfo; label: string; line: number | null }) {
  if (info.preview === "image" && !tooBig(info)) return <PictureName info={info} label={label} />;
  return (
    <Popover label={SAY().openName(label)}trigger={({ popoverTarget, "aria-expanded": expanded }) => (
      <button type="button" popoverTarget={popoverTarget} aria-haspopup={info.preview ? "dialog" : "menu"} aria-expanded={expanded} title={info.real} data-card="path" data-card-value={info.real} className={NAME}>{label}</button>
    )}>
      {info.preview && <div className="w-[min(36rem,calc(100vw-1rem))] p-1 font-sans"><PathPreview info={info} menu={false} /></div>}
      <PathMenu info={info} label={label} line={line} />
    </Popover>
  );
}

/** The "..." on a preview card's head: the file's name, size and path, and what can be done with it here. */
export function PathMore({ info }: { info: FileInfo }) {
  const label = baseName(info.real);
  return (
    <Popover label={SAY().openName(label)} trigger={({ popoverTarget, "aria-expanded": expanded }) => (
      <button type="button" popoverTarget={popoverTarget} aria-haspopup="menu" aria-expanded={expanded} aria-label={SAY().more(label)} title={info.real} className={MORE}>
        <Ellipsis aria-hidden className="size-4" />
      </button>
    )}>
      <div className="max-w-80 px-3 pt-2 text-xs break-all text-muted-foreground">
        <span className="block">{fmtBytes(info.size)}</span>
        <span className="block">{info.real}</span>
      </div>
      <PathMenu info={info} label={label} line={null} />
    </Popover>
  );
}
