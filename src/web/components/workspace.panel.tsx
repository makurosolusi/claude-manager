import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { X } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { ChangesTab } from "@/components/workspace.changes.tsx";
import { EditorPane, NoFileOpen } from "@/components/workspace.editor.tsx";
import { IconButton, PanelToast, type ToastSpec } from "@/components/workspace.panel.ui.tsx";
import { EditorTabs, fileTabId } from "@/components/workspace.tabs.tsx";
import { FileTree } from "@/components/workspace.tree.tsx";
import { ShellTab } from "@/components/workspace.shell.tsx";
import { PreviewTab } from "@/components/workspace.preview.tsx";
import { SuggestStrip, useSuggestions } from "@/components/workspace.suggest.tsx";
import { onDiskChange } from "@/lib/workspace.badges.ts";
import { usePreviews } from "@/lib/workspace.preview.ts";
import { stopWhy, type SuggestAct } from "@/lib/workspace.suggest.ts";
import { useDirtyGuard } from "@/lib/use.dirty.guard.ts";
import type { ChangesState } from "@/lib/workspace.changes.ts";
import { baseName } from "@/lib/workspace.files.ts";
import { isUnder, renamedPath, withoutTabs, withTab, type PanelController, type PanelTab } from "@/lib/workspace.panel.ts";
import { pathProblem, type Mention } from "@/lib/workspace.mention.ts";
import { useWide } from "@/lib/workspace.use.ts";
import { useManagersSocket } from "@/lib/use.managers.ts";
import { useShells } from "@/lib/workspace.shells.ts";
import { Z } from "@/lib/layers.ts";

/** DOM ids shared with the header toggle in the frame. */
export const PANEL_ID = "workspace-panel";
export const PANEL_TOGGLE_ID = "workspace-panel-toggle";
const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
const TABS: { id: PanelTab; label: string }[] = [{ id: "files", label: "Files" }, { id: "editor", label: "Editor" }, { id: "changes", label: "Changes" }, { id: "terminal", label: "Terminal" }, { id: "preview", label: "Preview" }];
/** How long "Start and preview" waits for the dev server's first port, and how often it looks. */
const START_WAIT_MS = 60_000;
const START_POLL_MS = 400;
/** Above this the Changes badge reads "99+". */
const BADGE_MAX = 99;

interface Props { ctl: PanelController; rootId: string; changes: ChangesState; onMention: (path: string) => void; /** A selection's "Mention in chat": chips in the composer. */ onMentionItems: (items: Mention[]) => void; /** "Ask Claude to fix": puts the text in the chat box; the owner presses send. */ onAsk: (text: string) => void }

/** Files / Editor / Changes beside the chat from 1024 px, a full-screen sheet below. It is built on first open and then only hidden,
 *  and every open file keeps its own editor, so unsaved edits survive closing the panel and switching files. */
export function WorkspacePanel({ ctl, rootId, changes, onMention, onMentionItems, onAsk }: Props) {
  const wide = useWide();
  const [built, setBuilt] = useState(ctl.open);
  const [files, setFiles] = useState<string[]>([]);
  const [dirtyMap, setDirtyMap] = useState<Record<string, boolean>>({});
  const [closing, setClosing] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastSpec | null>(null);
  const [reveal, setReveal] = useState<{ path: string; line: number; n: number } | null>(null);
  const [previewError, setPreviewError] = useState(false);
  const tabs = useRef<HTMLDivElement>(null);
  const dirty = Object.values(dirtyMap).some(Boolean);
  const guard = useDirtyGuard(dirty);
  const { open, setOpen, tab, setTab, file, setFile } = ctl;
  const socket = useManagersSocket();
  const shells = useShells(socket, rootId, built, open && tab === "terminal");
  const unseenShell = Object.keys(shells.state.activity).length > 0;
  const onToast = useCallback((t: string) => setToast({ text: t }), []);
  const hideToast = useCallback(() => setToast(null), []);
  const pv = usePreviews(rootId, built && open, open && tab === "preview");
  const suggestions = useSuggestions(socket, rootId, built, { detect: pv.detect, previews: pv.items, shells: shells.state.items });
  const previewUp = pv.items.some((p) => p.state === "up");
  const setDirtyFor = useCallback((p: string, d: boolean) => setDirtyMap((m) => (!!m[p] === d ? m : { ...m, [p]: d })), []);

  useEffect(() => { if (open) setBuilt(true); }, [open]);
  // Notices: a task that crashed, and an open file that changed on disk (or met unsaved edits).
  const seenRunning = useRef(new Set<string>());
  useEffect(() => {
    for (const s of shells.state.items) {
      if (s.state === "running") { seenRunning.current.add(s.id); continue; }
      // Only a shell watched running that then exited toasts; ones already dead when the panel opened stay quiet.
      if (s.command === null || !(s.exit?.code || s.exit?.signal) || !seenRunning.current.delete(s.id)) continue;
      const command = s.command;
      setToast({ tone: "danger", text: `\`${command}\` ${stopWhy(s)}.`, action: { label: "Restart", onClick: () => { void shells.create(command); setTab("terminal"); } }, also: { label: "Show terminal", onClick: () => { shells.select(s.id); setTab("terminal"); } } });
    }
  }, [shells.state.items]);
  useEffect(() => onDiskChange((path, conflict) => setToast({
    tone: conflict ? "warning" : "info",
    text: conflict ? `${baseName(path)} changed on disk while you have unsaved edits.` : `${baseName(path)} changed on disk and was reloaded.`,
    action: { label: "Open", onClick: () => openFile(path) },
  })), [rootId]);
  useEffect(() => { if (open && tab === "preview") setPreviewError(false); }, [open, tab]);
  useEffect(() => { if (file) setFiles((f) => withTab(f, file)); }, [file]);
  // Saves, creates, deletes and uploads close their entry without a socket event, so opening the tab reads the list again.
  const reloadChanges = changes.reload;
  useEffect(() => { if (open && tab === "changes") reloadChanges(); }, [open, tab]);
  const close = () => { setOpen(false); document.getElementById(PANEL_TOGGLE_ID)?.focus(); };
  useEffect(() => {
    if (!open) return;
    if (!wide) tabs.current?.querySelector<HTMLElement>("[aria-selected=true]")?.focus();
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape" && !wide && !e.defaultPrevented && !(e.target as HTMLElement | null)?.closest?.("dialog,.monaco-editor,[popover]")) close();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, wide]);

  /** Opens a file in its own Editor tab (or shows the tab it already has). */
  const openFile = (path: string) => { setFile(path); setTab("editor"); };
  const mention = (path: string) => {
    const why = pathProblem(path);
    if (why) { onToast(`This path can't be mentioned: ${why}.`); return; }
    onMention(path);
    if (!wide) setOpen(false);
  };
  const ask = (text: string) => { onAsk(text); if (!wide) setOpen(false); };
  const itemsNow = useRef(shells.state.items);
  itemsNow.current = shells.state.items;
  /** One click: run the task, wait for its first port, preview that port and show it; no port in time (or it exited) offers the terminal. */
  const startAndPreview = async (command: string) => {
    const id = await shells.create(command);
    if (!id) return;
    const deadline = Date.now() + START_WAIT_MS;
    let port: number | undefined;
    for (;;) {
      const s = itemsNow.current.find((i) => i.id === id);
      port = s?.ports[0];
      if (port !== undefined || !s || s.state === "exited" || Date.now() > deadline) break;
      await new Promise((r) => setTimeout(r, START_POLL_MS));
    }
    const made = port !== undefined ? await pv.add({ kind: "port", port }) : null;
    if (made) { setTab("preview"); return; }
    setToast({ tone: "warning", text: `\`${command}\` did not report a port, so there is nothing to preview yet.`, action: { label: "Show terminal", onClick: () => { shells.select(id); setTab("terminal"); } } });
  };
  /** A suggestion's button. */
  const act = (a: SuggestAct, key: string) => {
    if (a.kind === "start") void startAndPreview(a.command);
    else if (a.kind === "restart") { void shells.create(a.command); setTab("terminal"); }
    else if (a.kind === "static" || a.kind === "port") void pv.add(a.kind === "static" ? { kind: "static" } : { kind: "port", port: a.port }).then((i) => { if (i) setTab("preview"); });
    else if (a.kind === "open") showLine(a.file, a.line);
    else ask(a.text);
    if (a.kind === "open" || a.kind === "ask" || a.kind === "restart") suggestions.dismiss(key);
  };
  const showLine = (path: string, line: number) => { openFile(path); setReveal((r) => ({ path, line, n: (r?.n ?? 0) + 1 })); };
  const onPreviewError = (m: { text: string }, f: string | null, line?: number) => {
    if (!(open && tab === "preview")) setPreviewError(true);
    setToast({ tone: "danger", text: `Preview error: ${m.text.slice(0, 160)}`, action: f && line ? { label: `Open ${f} line ${line}`, onClick: () => showLine(f, line) } : undefined });
  };
  const mentionItems = (items: Mention[]) => { onMentionItems(items); if (!wide) setOpen(false); };
  /** Drops the tabs at or under `path` without asking (closed with ×, or the file was deleted). */
  const dropTabs = (path: string) => {
    const next = withoutTabs(files, file, path);
    setFiles(next.files);
    setDirtyMap((m) => Object.fromEntries(Object.entries(m).filter(([p]) => !isUnder(p, path))));
    if (next.active !== file) setFile(next.active);
  };
  const askClose = (path: string) => (dirtyMap[path] ? setClosing(path) : dropTabs(path));
  const onRenamed = (from: string, to: string) => {
    setFiles((f) => f.map((p) => renamedPath(p, from, to)));
    setDirtyMap((m) => Object.fromEntries(Object.entries(m).map(([p, d]) => [renamedPath(p, from, to), d])));
    if (file && isUnder(file, from)) setFile(renamedPath(file, from, to));
  };

  const onTabKey = (e: KeyboardEvent) => {
    const i = TABS.findIndex((t) => t.id === tab);
    const next = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? TABS.length - 1 : null;
    if (next === null) return;
    e.preventDefault();
    const t = TABS[(next + TABS.length) % TABS.length]!;
    setTab(t.id);
    requestAnimationFrame(() => document.getElementById(`${PANEL_ID}-tab-${t.id}`)?.focus());
  };

  const count = changes.entries.length;
  // From 1024 px the panel fills the box PanelSplit sizes (width, border, drag handle); below, it is its own full-screen sheet.
  const shell = wide ? "relative min-w-0 flex-1" : `fixed inset-0 ${Z.overlay} bg-background`;
  return (
    <aside id={PANEL_ID} aria-label="Files and changes" hidden={!open} className={`flex min-h-0 flex-col bg-background pt-[env(safe-area-inset-top)] ${shell}`}>
      <div className="flex h-11 flex-none items-center gap-2 border-b px-2 max-sm:h-14">
        <div ref={tabs} role="tablist" aria-label="Panel" onKeyDown={onTabKey} className="flex min-w-0 flex-1 gap-0.5 rounded-lg bg-muted p-0.5">
          {TABS.map((t) => (
            <button key={t.id} id={`${PANEL_ID}-tab-${t.id}`} type="button" role="tab" aria-selected={tab === t.id} aria-controls={`${PANEL_ID}-pane-${t.id}`} tabIndex={tab === t.id ? 0 : -1} onClick={() => setTab(t.id)}
              className={`inline-flex h-7 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-md px-2 text-[13px] transition-colors motion-reduce:transition-none max-sm:min-h-11 ${FOCUS} ${tab === t.id ? "bg-background font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground"}`}>
              {t.label}
              {t.id === "editor" && files.length > 0 && <span className="text-xs text-muted-foreground tabular-nums">{files.length}</span>}
              {t.id === "editor" && dirty && <><span aria-hidden className="size-1.5 rounded-full bg-tone-warning-fg" /><span className="sr-only">(unsaved changes)</span></>}
              {t.id === "preview" && (previewError || (previewUp && tab !== "preview")) && <><span aria-hidden data-marker={previewError ? "error" : "up"} className={`size-1.5 rounded-full ${previewError ? "bg-tone-danger-fg" : "bg-tone-success-fg"}`} /><span className="sr-only">{previewError ? "(preview error)" : "(preview running)"}</span></>}
              {t.id === "terminal" && unseenShell && <><span aria-hidden data-marker="activity" className="size-1.5 rounded-full bg-primary" /><span className="sr-only">(new output)</span></>}
              {t.id === "changes" && count > 0 && <span className="rounded-full bg-primary/15 px-1.5 text-[11px] leading-4 font-medium text-foreground tabular-nums">{count > BADGE_MAX ? `${BADGE_MAX}+` : count}<span className="sr-only"> entries</span></span>}
            </button>
          ))}
        </div>
        <IconButton label="Close panel" onClick={close}><X aria-hidden /></IconButton>
      </div>
      {built && TABS.map((t) => (
        <div key={t.id} id={`${PANEL_ID}-pane-${t.id}`} role="tabpanel" aria-labelledby={`${PANEL_ID}-tab-${t.id}`} hidden={tab !== t.id} className="flex min-h-0 flex-1 flex-col [&[hidden]]:hidden">
          {t.id === "files" && <FileTree root={rootId} current={file} onOpenFile={openFile} onMention={mention} onMentionItems={mentionItems} onRenamed={onRenamed} onDeleted={dropTabs} onToast={onToast} />}
          {t.id === "editor" && (
            <>
              <EditorTabs idBase={PANEL_ID} files={files} active={file} dirty={dirtyMap} onSelect={setFile} onClose={askClose} />
              {files.length === 0 && <NoFileOpen />}
              {files.map((p, i) => (
                <div key={p} id={`${fileTabId(PANEL_ID, i)}-pane`} role="tabpanel" aria-labelledby={fileTabId(PANEL_ID, i)} hidden={p !== file} className="flex min-h-0 flex-1 flex-col [&[hidden]]:hidden">
                  <EditorPane root={rootId} path={p} active={open && tab === "editor" && p === file} reveal={reveal?.path === p ? reveal : undefined} onDirty={(d) => setDirtyFor(p, d)} onMention={mention} onToast={onToast} />
                </div>
              ))}
            </>
          )}
          {t.id === "terminal" && <ShellTab socket={socket} shells={shells} />}
          {t.id === "preview" && <PreviewTab pv={pv} entry={pv.detect?.staticEntry ?? null} onError={(m, f) => onPreviewError(m, f, m.source?.line)} onOpenFile={showLine} onAsk={ask} />}
          {t.id === "changes" && <ChangesTab root={rootId} state={changes} focusEntry={ctl.entry} onToast={onToast} />}
        </div>
      ))}
      <SuggestStrip items={suggestions.items} onAct={(a, s) => act(a, s.key)} onDismiss={suggestions.dismiss} />
      <PanelToast {...toast} onClose={hideToast} />
      <ConfirmDialog
        open={closing !== null}
        destructive
        title={`Close "${closing ? baseName(closing) : ""}" without saving?`}
        body="Your edits to this file will be lost."
        confirmLabel="Close without saving"
        cancelLabel="Keep editing"
        onConfirm={() => { const p = closing; setClosing(null); if (p) dropTabs(p); }}
        onCancel={() => setClosing(null)}
      />
      <ConfirmDialog open={guard.pending !== null} destructive title="Leave without saving?" body="You have unsaved edits in the Editor tab. They will be lost." confirmLabel="Discard edits" cancelLabel="Keep editing" onConfirm={guard.confirmDiscard} onCancel={guard.keepEditing} />
    </aside>
  );
}
