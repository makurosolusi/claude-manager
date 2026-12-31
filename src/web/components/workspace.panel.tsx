import { useCallback, useEffect, useRef, useState } from "react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { ChangesTab } from "@/components/workspace.changes.tsx";
import { EditorPane, NoFileOpen } from "@/components/workspace.editor.tsx";
import { ChevronsLeft, Maximize2, Minimize2, Minus } from "lucide-react";
import { IconButton, PANEL_ID, PANEL_TOGGLE_ID, PanelToast, type ToastSpec } from "@/components/workspace.panel.ui.tsx";
import { PANEL_TABS, PanelTabBar } from "@/components/workspace.panel.tabbar.tsx";
import { EditorTabs, fileTabId } from "@/components/workspace.tabs.tsx";
import { FileTree } from "@/components/workspace.tree.tsx";
import { ShellTab } from "@/components/workspace.shell.tsx";
import { WorkspaceBrowser } from "@/components/workspace.browser.tsx";
import { SuggestStrip, useSuggestions } from "@/components/workspace.suggest.tsx";
import { onConflictSolved, onDiskChange } from "@/lib/workspace.badges.ts";
import { usePreviews } from "@/lib/workspace.preview.ts";
import type { SuggestAct } from "@/lib/workspace.suggest.ts";
import { useAgentInputToast, useShellCrashToast } from "@/lib/workspace.panel.notices.ts";
import { useWorkspaceBrowser } from "@/lib/use.workspace.browser.ts";
import { useDirtyGuard } from "@/lib/use.dirty.guard.ts";
import type { ChangesState } from "@/lib/workspace.changes.ts";
import { baseName } from "@/lib/workspace.files.ts";
import { isUnder, panelSummary, renamedPath, withoutTabs, withTab, type PanelController } from "@/lib/workspace.panel.ts";
import { usePanelShortcuts } from "@/lib/workspace.panel.use.ts";
import { pathProblem, type Mention } from "@/lib/workspace.mention.ts";
import { useWide } from "@/lib/workspace.use.ts";
import { warmMonaco } from "@/lib/workspace.monaco.load.ts";
import { useManagersSocket } from "@/lib/use.managers.ts";
import { useShells } from "@/lib/workspace.shells.ts";
import { takeEscape } from "@/lib/escape.ts";
import { Z } from "@/lib/layers.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    dirtyChanged: (name: string) => `${name} changed on disk while you have unsaved edits.`,
    reloaded: (name: string) => `${name} changed on disk and was reloaded.`,
    open: "Open",
    noMention: (why: string) => `This path can't be mentioned: ${why}.`,
    noPort: (command: string) => `\`${command}\` did not report a port, so there is nothing to preview yet.`,
    showTerminal: "Show terminal",
    previewError: (text: string) => `Preview error: ${text}`,
    openLine: (file: string, line: number) => `Open ${file} line ${line}`,
    aside: "Files and changes",
    restoreTerminal: "Restore terminal",
    minimize: "Minimize terminal", restoreSize: "Restore terminal size", maximize: "Maximize terminal",
    closeTitle: (name: string) => `Close "${name}" without saving?`,
    closeBody: "Your edits to this file will be lost.",
    closeConfirm: "Close without saving",
    keepEditing: "Keep editing",
    leaveTitle: "Leave without saving?",
    leaveBody: "You have unsaved edits in the Editor tab. They will be lost.",
    discard: "Discard edits",
  },
  {
    dirtyChanged: (name) => `${name} berubah di disk, sementara editan Anda belum disimpan.`,
    reloaded: (name) => `${name} berubah di disk dan sudah dimuat ulang.`,
    open: "Buka",
    noMention: (why) => `Lokasi ini tidak bisa disebut: ${why}.`,
    noPort: (command) => `\`${command}\` tidak melaporkan port, jadi belum ada yang bisa di-preview.`,
    showTerminal: "Buka terminal",
    previewError: (text) => `Error preview: ${text}`,
    openLine: (file, line) => `Buka ${file} baris ${line}`,
    aside: "File dan perubahan",
    restoreTerminal: "Kembalikan terminal",
    minimize: "Kecilkan terminal", restoreSize: "Kembalikan ukuran terminal", maximize: "Besarkan terminal",
    closeTitle: (name) => `Tutup "${name}" tanpa menyimpan?`,
    closeBody: "Editan Anda di file ini akan hilang.",
    closeConfirm: "Tutup tanpa menyimpan",
    keepEditing: "Lanjut mengedit",
    leaveTitle: "Pergi tanpa menyimpan?",
    leaveBody: "Ada editan yang belum disimpan di tab Editor. Editan itu akan hilang.",
    discard: "Buang editan",
  },
);

/** DOM ids shared with the header toggle in the frame. */
export { PANEL_ID, PANEL_TOGGLE_ID };
/** How long "Start and preview" waits for the dev server's first port, and how often it looks. */
const START_WAIT_MS = 60_000;
const START_POLL_MS = 400;

interface Props { ctl: PanelController; rootId: string; /** The open chat: the agent browser of this chat is the one the Browser tab follows. */ chatId?: string | null; changes: ChangesState; onMention: (path: string) => void; /** A selection's "Mention in chat": chips in the composer. */ onMentionItems: (items: Mention[]) => void; /** "Ask Claude to fix": puts the text in the chat box; the owner presses send. */ onAsk: (text: string) => void; /** "Go to terminal" asked for this one; kept until the panel has it. */ wantShell?: string | null; onWantedShell?: () => void }

/** Files / Editor / Changes beside the chat from 1024 px, a full-screen sheet below. It is built on first open and then only hidden,
 *  and every open file keeps its own editor, so unsaved edits survive closing the panel and switching files. */
export function WorkspacePanel({ ctl, rootId, chatId = null, changes, onMention, onMentionItems, onAsk, wantShell = null, onWantedShell }: Props) {
  const wide = useWide();
  const [built, setBuilt] = useState(ctl.open);
  const [files, setFiles] = useState<string[]>([]);
  const [dirtyMap, setDirtyMap] = useState<Record<string, boolean>>({});
  /** Tabs waiting for their save before they close, and those whose save did not work: asked about one at a time. */
  const [leaving, setLeaving] = useState<string[]>([]);
  const [asking, setAsking] = useState<string[]>([]);
  const [toast, setToast] = useState<ToastSpec | null>(null);
  const [reveal, setReveal] = useState<{ path: string; line: number; n: number } | null>(null);
  const [previewError, setPreviewError] = useState(false);
  const tabs = useRef<HTMLDivElement>(null);
  const dirty = Object.values(dirtyMap).some(Boolean);
  const guard = useDirtyGuard(dirty);
  const { open, setOpen, tab, setTab, file, setFile } = ctl;
  const socket = useManagersSocket();
  const shells = useShells(socket, rootId, built, open && tab === "terminal");
  /** A notice's "Show terminal": where the terminal is now. */
  const showShell = (id: string) => { if (!shells.toFront(id)) { shells.select(id); setTab("terminal"); } };
  const unseenShell = Object.keys(shells.state.activity).length > 0;
  const onToast = useCallback((t: string) => setToast({ text: t }), []);
  const hideToast = useCallback(() => setToast(null), []);
  const pv = usePreviews(rootId, built && open, open && tab === "preview");
  const suggestions = useSuggestions(socket, rootId, built, { detect: pv.detect, previews: pv.items, shells: shells.state.items });
  const previewUp = pv.items.some((p) => p.state === "up");
  const agentShown = ctl.source === "agent";
  const browser = useWorkspaceBrowser({ chatId, on: built && open && agentShown, keys: open && tab === "preview" && agentShown });
  const setDirtyFor = useCallback((p: string, d: boolean) => setDirtyMap((m) => (!!m[p] === d ? m : { ...m, [p]: d })), []);

  usePanelShortcuts(ctl, () => void shells.create());
  useEffect(() => { if (wantShell) { shells.select(wantShell); onWantedShell?.(); } }, [wantShell]);
  useEffect(() => { if (open) setBuilt(true); }, [open]);
  useEffect(() => { if (built) warmMonaco(); }, [built]);
  useAgentInputToast(socket, built, setToast);
  useShellCrashToast(shells.state.items, setToast, { restart: (c) => { void shells.create(c); setTab("terminal"); }, show: showShell });
  // Notice: an open file that changed on disk (or met unsaved edits).
  useEffect(() => onDiskChange((path, conflict) => setToast({
    tone: conflict ? "warning" : "info",
    ...(conflict ? { conflict: path } : {}),
    text: conflict ? SAY().dirtyChanged(baseName(path)) : SAY().reloaded(baseName(path)),
    action: { label: SAY().open, onClick: () => openFile(path) },
  })), [rootId]);
  useEffect(() => onConflictSolved((path) => setToast((t) => (t?.conflict === path ? null : t))), []);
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
      if (!wide && !(e.target as HTMLElement | null)?.closest?.("dialog,.monaco-editor,[popover]") && takeEscape(e)) close();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, wide]);

  /** Opens a file in its own Editor tab (or shows the tab it already has). */
  const openFile = (path: string) => { setFile(path); setTab("editor"); };
  const mention = (path: string) => {
    const why = pathProblem(path);
    if (why) { onToast(SAY().noMention(why)); return; }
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
    if (made) { ctl.showApp(); return; }
    setToast({ tone: "warning", text: SAY().noPort(command), action: { label: SAY().showTerminal, onClick: () => showShell(id) } });
  };
  /** A suggestion's button. */
  const act = (a: SuggestAct, key: string) => {
    if (a.kind === "start") void startAndPreview(a.command);
    else if (a.kind === "restart") { void shells.create(a.command); setTab("terminal"); }
    else if (a.kind === "static" || a.kind === "port") void pv.add(a.kind === "static" ? { kind: "static" } : { kind: "port", port: a.port }).then((i) => { if (i) ctl.showApp(); });
    else if (a.kind === "open") showLine(a.file, a.line);
    else ask(a.text);
    if (a.kind === "open" || a.kind === "ask" || a.kind === "restart") suggestions.dismiss(key);
  };
  const showLine = (path: string, line: number) => { openFile(path); setReveal((r) => ({ path, line, n: (r?.n ?? 0) + 1 })); };
  const onPreviewError = (m: { text: string }, f: string | null, line?: number) => {
    if (!(open && tab === "preview")) setPreviewError(true);
    setToast({ tone: "danger", text: SAY().previewError(m.text.slice(0, 160)), action: f && line ? { label: SAY().openLine(f, line), onClick: () => showLine(f, line) } : undefined });
  };
  const mentionItems = (items: Mention[]) => { onMentionItems(items); if (!wide) setOpen(false); };
  /** The tabs and the shown file as they are now: two saves can end before the next render. */
  const tabsNow = useRef({ files, active: file });
  tabsNow.current = { files, active: file };
  /** Drops the tabs at or under `path` without asking (closed with ×, or the file was deleted). */
  const dropTabs = (path: string) => {
    const shown = tabsNow.current.active;
    const next = withoutTabs(tabsNow.current.files, shown, path);
    tabsNow.current = next;
    setFiles((f) => withoutTabs(f, shown, path).files);
    setLeaving((l) => l.filter((p) => !isUnder(p, path)));
    setAsking((a) => a.filter((p) => !isUnder(p, path)));
    setDirtyMap((m) => Object.fromEntries(Object.entries(m).filter(([p]) => !isUnder(p, path))));
    if (next.active !== shown) setFile(next.active);
  };
  /** ×: a tab with unsaved text saves first (its editor does it) and closes when that worked. */
  const askClose = (path: string) => {
    if (!dirtyMap[path]) dropTabs(path);
    else setLeaving((l) => (l.includes(path) ? l : [...l, path]));
  };
  const onClosing = (path: string, saved: boolean) => {
    setLeaving((l) => l.filter((p) => p !== path));
    if (saved) dropTabs(path);
    else setAsking((a) => (a.includes(path) ? a : [...a, path]));
  };
  const onRenamed = (from: string, to: string) => {
    setLeaving((l) => l.filter((p) => !isUnder(p, from)));
    setAsking((a) => a.map((p) => renamedPath(p, from, to)));
    setFiles((f) => f.map((p) => renamedPath(p, from, to)));
    setDirtyMap((m) => Object.fromEntries(Object.entries(m).map(([p, d]) => [renamedPath(p, from, to), d])));
    if (file && isUnder(file, from)) setFile(renamedPath(file, from, to));
  };

  const count = changes.entries.length;
  // From 1024 px the panel fills the box PanelSplit sizes (width, border, drag handle); below, it is its own full-screen sheet.
  const slim = wide && ctl.min && tab === "terminal";
  const shell = wide ? "relative min-w-0 flex-1" : `fixed inset-0 ${Z.overlay} bg-background`;
  const t = SAY();
  const closing = asking[0];
  // They act on the whole panel, so they stand in its bar, beside the X.
  const sizeButtons = wide && tab === "terminal" && (
    <>
      <IconButton label={t.minimize} onClick={() => ctl.setMin(true)}><Minus aria-hidden /></IconButton>
      <IconButton label={ctl.max ? t.restoreSize : t.maximize} pressed={!!ctl.max} onClick={() => ctl.setMax(!ctl.max)}>{ctl.max ? <Minimize2 aria-hidden /> : <Maximize2 aria-hidden />}</IconButton>
    </>
  );
  return (
    <aside id={PANEL_ID} aria-label={t.aside}hidden={!open} className={`flex min-h-0 flex-col bg-background pt-[env(safe-area-inset-top)] ${shell}`}>
      {slim && <IconButton label={t.restoreTerminal}side="right" onClick={() => ctl.setMin(false)} className="mx-auto mt-2"><ChevronsLeft aria-hidden className="size-4" /></IconButton>}
      <div className={slim ? "hidden" : "contents"}> {/* minimized: hidden, not unmounted, so the shells keep running */}
      <div className="flex h-11 flex-none items-center gap-2 border-b px-2 max-sm:h-14">
        <PanelTabBar panelId={PANEL_ID} tab={tab} onSelect={setTab} onClose={close} back={!wide} listRef={tabs} count={count} openFiles={files.length} unsaved={dirty} previewError={previewError} previewUp={previewUp} unseenShell={unseenShell} browserAlert={browser.alert} beforeClose={sizeButtons} />
      </div>
      <p data-panel-summary className="flex-none truncate border-b px-3 py-1 text-meta text-muted-foreground">{panelSummary({ changes: count, openFiles: files.length, previewUp, shells: shells.state.items.length })}</p>
      {built && PANEL_TABS.map((p) => (
        <div key={p.id} id={`${PANEL_ID}-pane-${p.id}`} role="tabpanel" aria-labelledby={`${PANEL_ID}-tab-${p.id}`} hidden={tab !== p.id} className="flex min-h-0 flex-1 flex-col [&[hidden]]:hidden">
          {p.id === "files" &&<FileTree root={rootId} current={file} onOpenFile={openFile} onMention={mention} onMentionItems={mentionItems} onRenamed={onRenamed} onDeleted={dropTabs} onToast={onToast} />}
          {p.id === "editor" && (
            <>
              <EditorTabs idBase={PANEL_ID} files={files} active={file} dirty={dirtyMap} onSelect={setFile} onClose={askClose} />
              {files.length === 0 && <NoFileOpen onFiles={() => setTab("files")} />}
              {files.map((p, i) => (
                <div key={p} id={`${fileTabId(PANEL_ID, i)}-pane`} role="tabpanel" aria-labelledby={fileTabId(PANEL_ID, i)} hidden={p !== file} className="flex min-h-0 flex-1 flex-col [&[hidden]]:hidden">
                  <EditorPane root={rootId} path={p} active={open && tab === "editor" && p === file} reveal={reveal?.path === p ? reveal : undefined} onDirty={(d) => setDirtyFor(p, d)} closing={leaving.includes(p)} onClosing={(saved) => onClosing(p, saved)} onMention={mention} onToast={onToast} />
                </div>
              ))}
            </>
          )}
          {p.id === "terminal" &&<ShellTab socket={socket} shells={shells} chatId={chatId} />}
          {p.id === "preview" &&<WorkspaceBrowser source={ctl.source ?? "app"} onSource={ctl.setSource} visible={open && tab === "preview"} wb={browser} chatId={chatId} max={!!ctl.max} onMax={() => ctl.setMax(!ctl.max)} canMax={wide} onToast={onToast}
            preview={{ pv, entry: pv.detect?.staticEntry ?? null, onError: (m, f) => onPreviewError(m, f, m.source?.line), onOpenFile: showLine, onAsk: ask }} />}
          {p.id === "changes" &&<ChangesTab root={rootId} state={changes} focusEntry={ctl.entry} onToast={onToast} />}
        </div>
      ))}
      <SuggestStrip items={suggestions.items} onAct={(a, s) => act(a, s.key)} onDismiss={suggestions.dismiss} />
      </div>
      <PanelToast {...toast} onClose={hideToast} />
      <ConfirmDialog
        open={open && closing !== undefined} // not while the panel is hidden: an unseen modal would hold the focus
        destructive
        title={t.closeTitle(closing ? baseName(closing) : "")}
        body={t.closeBody}
        confirmLabel={t.closeConfirm}
        cancelLabel={t.keepEditing}
        onConfirm={() => { if (closing) dropTabs(closing); }}
        onCancel={() => setAsking((a) => a.slice(1))}
      />
      <ConfirmDialog open={guard.pending !== null} destructive title={t.leaveTitle} body={t.leaveBody} confirmLabel={t.discard} cancelLabel={t.keepEditing} onConfirm={guard.confirmDiscard} onCancel={guard.keepEditing} />
    </aside>
  );
}
