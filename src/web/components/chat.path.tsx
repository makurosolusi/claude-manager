import { useContext, useState, type ReactNode } from "react";
import { words } from "../../lang/lang.ts";
import { ExternalLink, FolderSearch, PanelRight } from "lucide-react";
import { PathPreviews } from "@/components/chat.preview.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { getSession } from "@/lib/api.write.ts";
import { previewFiles, splitPaths, type PathPart } from "@/lib/chat.paths.ts";
import { PathContext, PathInfosContext, useFileInfos } from "@/lib/chat.paths.context.ts";
import { hostOpen, type FileInfo } from "@/lib/chat.paths.lookup.ts";

const ITEM = "flex min-h-8 w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent focus-ring-inset max-sm:min-h-touch disabled:opacity-50";
const isMac = () => typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);

const SAY = words(
  {
    region: "Open file", panel: "Open in Files panel", line: (n: number) => `line ${n}`, finder: "Reveal in Finder", manager: "Show in file manager", open: "Open",
    failed: (why: string) => `Not opened: ${why}`, openName: (label: string) => `Open ${label}`,
  },
  {
    region: "Buka file", panel: "Buka di panel File",line: (n) => `baris ${n}`, finder: "Tampilkan di Finder", manager: "Tampilkan di pengelola file", open: "Buka",
    failed: (why) => `Belum terbuka: ${why}`, openName: (label) => `Buka ${label}`,
  },
);

/** What the menu can offer for this file here: the panel needs a file of this chat's project, the host actions need this very computer. */
export function pathActions(info: FileInfo, ctx: { root: string | undefined; onOpenFile?: unknown }, local: boolean) {
  return {
    panel: !!ctx.onOpenFile && !info.dir && info.project !== null && info.project === ctx.root && info.rel !== null,
    reveal: local,
    open: local && info.open && !info.dir,
  };
}

/** The menu of a path in a chat message: Open in Files panel, Reveal in Finder, Open. */
export function PathMenu({ info, label, line }: { info: FileInfo; label: string; line: number | null }) {
  const ctx = useContext(PathContext);
  const [state, setState] = useState<"idle" | "busy" | string>("idle");
  const can = pathActions(info, ctx, getSession()?.local === true);
  const host = (action: "reveal" | "open") => {
    setState("busy");
    void hostOpen(info.real, action).then((why) => setState(why ?? "idle"));
  };
  return (
    <div role="menu" aria-label={SAY().region}className="flex flex-col p-1">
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
      {state !== "idle" && state !== "busy" && <p role="alert" className="px-2 py-1 text-xs text-destructive">{SAY().failed(state)}</p>}
    </div>
  );
}

/** Text with its paths: a path the server found is a ChatPath, anything else stays the plain text it was. */
export function PathedText({ parts, infos }: { parts: readonly PathPart[]; infos: ReadonlyMap<string, FileInfo> }) {
  return <>{parts.map((p, i) => {
    const info = p.kind === "path" ? infos.get(p.path) : undefined;
    if (p.kind === "text") return p.text;
    return info ? <ChatPath key={i} info={info} label={p.label} line={p.line} /> : p.label;
  })}</>;
}

/** A piece of markdown text (plain or inline code) whose paths link when a PathsProvider above found them; elsewhere it is just the text. */
export function PathText({ text }: { text: string }) {
  const infos = useContext(PathInfosContext);
  return infos.size ? <PathedText parts={splitPaths(text)} infos={infos} /> : text;
}

/** Looks up the paths of a markdown reply once, lets its text link them (PathText) and shows its previews after it. A streaming reply is not looked up. */
export function PathsProvider({ text, caret = false, children }: { text: string; caret?: boolean; children: ReactNode }) {
  const parts = splitPaths(text);
  const infos = useFileInfos(parts, useContext(PathContext).root, !caret);
  return (
    <PathInfosContext.Provider value={infos}>
      {children}
      <PathPreviews infos={previewFiles(parts, infos)} />
    </PathInfosContext.Provider>
  );
}

/** A file path in a chat message that exists under a folder claude-manager serves: a button that opens the menu. With nothing to offer here it is plain text. */
export function ChatPath({ info, label, line }: { info: FileInfo; label: string; line: number | null }) {
  const ctx = useContext(PathContext);
  const can = pathActions(info, ctx, getSession()?.local === true);
  if (!can.panel && !can.reveal && !can.open) return <span className="font-mono text-[0.9em]">{label}</span>;
  return (
    <Popover label={SAY().openName(label)}trigger={({ popoverTarget, "aria-expanded": expanded }) => (
      <button type="button" popoverTarget={popoverTarget} aria-haspopup="menu" aria-expanded={expanded}
        className="break-all rounded-xs font-mono text-[0.9em] text-primary underline decoration-dotted underline-offset-2 hover:opacity-80 focus-ring">{label}</button>
    )}>
      <PathMenu info={info} label={label} line={line} />
    </Popover>
  );
}
