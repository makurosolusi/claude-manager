import { useCallback, useEffect, useReducer, useRef, useState, type ReactNode } from "react";
import type { Terminal } from "@xterm/xterm";
import { CircleCheck, PanelRightClose, SquareTerminal } from "lucide-react";
import { EmptyState } from "@/components/empty.state.tsx";
import { AwayChip } from "@/components/shell.status.tsx";
import { copyItem, renameItem, screenItems, TEXT_SAY, type Say } from "@/components/terminal.menu.text.tsx";
import { Toast } from "@/components/toaster.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { ContextMenu } from "@/components/workspace.context.menu.tsx";
import { NameBox, OwnerMark } from "@/components/workspace.shell.panes.tsx";
import { ShellView } from "@/components/workspace.shell.view.tsx";
import { cn } from "@/lib/cn.ts";
import { useSocketLine } from "@/lib/line.ts";
import type { ManagersSocket } from "@/lib/managers.socket.ts";
import { copySelection, readCopyOnSelect } from "@/lib/selection.actions.ts";
import { carryTerminal } from "@/lib/terminal.drag.ts";
import { checkName } from "@/lib/terminal.names.ts";
import type { TerminalAddress } from "@/lib/terminal.window.address.ts";
import type { WorkspaceRoot } from "@/lib/workspace.client.ts";
import { apiJson, FilesError, whyFailed } from "@/lib/workspace.files.ts";
import { emptyShells, loadFailed, readShells, reduceShells, renameShell, shellStatus, type ShellInfo } from "@/lib/workspace.shells.ts";
import { words } from "../../lang/lang.ts";

const TOAST_MS = 1800;
/** What the server answers for a project it does not know. */
const UNKNOWN_ROOT = [400, 404];

const SAY = words(
  { back: "Bring back to the dashboard", backShort: "Bring back", again: "Try again", ended: (code: number | null | undefined, signal: string | null | undefined) => `Ended${code != null ? ` with code ${code}` : signal ? ` by ${signal}` : ""}` },
  { back: "Kembalikan ke dashboard", backShort: "Kembalikan", again: "Coba lagi", ended: (code, signal) => `Berhenti${code != null ? ` dengan kode ${code}` : signal ? ` oleh ${signal}` : ""}` },
);

/** One shell of a project, as the panel's list has it. Unlike `useShells` it knows no layout, so the panel's stored one stays as it is. */
function useOneShell(socket: ManagersSocket, { root, shell: id }: TerminalAddress) {
  const [state, dispatch] = useReducer(reduceShells, undefined, () => emptyShells());
  const [failed, setFailed] = useState<unknown>(null);
  const read = useCallback(async () => {
    try {
      dispatch({ type: "list", items: await readShells(root) });
      setFailed(null);
    } catch (e) { setFailed(e); }
  }, [root]);

  useEffect(() => {
    socket.fsSubscribe(root); // the host refuses `shsub` for a project this socket does not watch; the effect below runs after this one
    void read();
    const offs = [
      socket.on("sh.exit", (f: { id: string; code: number | null; signal: string | null }) => dispatch({ type: "exit", id: f.id, code: f.code, signal: f.signal })),
      socket.on("sh.list", (f: { root: string; items: ShellInfo[] }) => f.root === root && dispatch({ type: "list", items: f.items })),
      socket.on("connection", (f: { up: boolean }) => f.up && void read()),
      socket.on("revoked", () => void read()), // nothing else asks here, and the refused read leads to the "removed" page
    ];
    return () => { offs.forEach((off) => off()); socket.fsUnsubscribe(root); };
  }, [socket, root, read]);

  const here = state.items.find((i) => i.id === id);
  const listed = here !== undefined;
  useEffect(() => {
    if (!listed) return;
    socket.shSubscribe(id);
    return () => socket.shUnsubscribe(id);
  }, [socket, id, listed]);

  // Gone from the list (closed, or claude-manager restarted): its lines stay, as those of one that ended.
  const last = useRef<ShellInfo | null>(null);
  if (here) last.current = here;
  const shell: ShellInfo | null = here ?? (last.current && { ...last.current, state: "exited" });
  return { shell, loaded: state.loaded, failed, read, others: state.items.filter((i) => i.id !== id).map((i) => i.title) };
}

/** The browser window's title, so that it is found among the other windows. */
function useTitle(terminal: string | undefined, root: string): void {
  const [project, setProject] = useState("");
  useEffect(() => {
    apiJson<{ roots: WorkspaceRoot[] }>("GET", "/api/workspace/roots").then(
      ({ roots }) => setProject(roots.find((r) => r.id === root)?.name ?? ""),
      (e: unknown) => console.warn(`terminal window: read the project's name: ${whyFailed(e)}`), // the terminal's name alone is a title too
    );
  }, [root]);
  useEffect(() => { if (terminal) document.title = [terminal, project].filter(Boolean).join(" · "); }, [terminal, project]);
}

/** Selected text dragged out of a text box is the browser's own drag; it passes through the bar on its way up. */
const inTextBox = (from: EventTarget): boolean => !!(from as Partial<Element>).closest?.("input, textarea");

/** The bar and, under it, the terminal over the rest of the window. `gone` is drawn when there never was such a terminal. */
export function TerminalWindowShell({ socket, address, gone, onBack }: { socket: ManagersSocket; address: TerminalAddress; gone: ReactNode; onBack: () => void }) {
  const { lost } = useSocketLine(socket);
  const { shell, loaded, failed, read, others } = useOneShell(socket, address);
  useTitle(shell?.title, address.root);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [editing, setEditing] = useState(false);
  const [say, setSay] = useState<Say | null>(null);
  const closeSay = useCallback(() => setSay(null), []);
  const term = useRef<Terminal | null>(null);
  const onTerm = useCallback((_: string, t: Terminal | null) => { term.current = t; }, []);

  if (!shell) {
    if (loaded || (failed instanceof FilesError && UNKNOWN_ROOT.includes(failed.status))) return gone;
    return failed ? <EmptyState icon={SquareTerminal} title={loadFailed(failed)} action={{ label: SAY().again, onClick: () => void read() }} /> : null;
  }

  const t = SAY();
  const exited = shell.state === "exited";
  const named = async (raw: string) => {
    const checked = checkName(raw, others);
    if (!checked.ok) return setSay({ tone: "danger", text: checked.error });
    try { await renameShell(address.root, shell.id, checked.name); await read(); } catch (e) { setSay({ tone: "danger", text: whyFailed(e) }); }
  };
  const copied = (text: string) => {
    if (!readCopyOnSelect()) return;
    void copySelection(text, navigator.clipboard).then((r) => setSay(r.ok ? { tone: "success", text: TEXT_SAY().copied } : { tone: "info", text: r.note }));
  };
  const ctx = { term: term.current, say: setSay };
  return (
    <>
      <header draggable={!editing} onDragStart={(e) => { if (!inTextBox(e.target)) carryTerminal(e.dataTransfer, shell.id); }} className={cn("flex min-h-9 flex-none items-center gap-2 border-b bg-muted/40 pr-1 pl-3 text-[13px]", !editing && "cursor-grab active:cursor-grabbing")}>
        {editing
          ? <NameBox name={shell.title} onDone={(name) => { setEditing(false); term.current?.focus(); if (name !== null) void named(name); }} />
          : <Tooltip content={shell.title} side="bottom" className="min-w-0"><h1 className="min-w-0 truncate font-medium" onDoubleClick={() => !exited && setEditing(true)}>{shell.title}</h1></Tooltip>}
        <OwnerMark shell={shell} />
        <span role="status" className="inline-flex flex-none items-center gap-1 text-xs whitespace-nowrap text-muted-foreground">
          {exited ? <><CircleCheck aria-hidden className="size-3 flex-none" />{t.ended(shell.exit?.code, shell.exit?.signal)}</> : <span className="sr-only">{shellStatus(shell, false)}</span>}
        </span>
        <AwayChip away={lost} wide />
        <Button type="button" variant="ghost" size="sm" aria-label={t.back} title={t.back} onClick={onBack} className="ml-auto h-7"><PanelRightClose aria-hidden className="size-4" /><span className="max-[260px]:hidden">{t.backShort}</span></Button>
      </header>
      <ShellView socket={socket} shell={shell} shown takes onTerm={onTerm} onMenu={setMenu} onSelected={copied} />
      <ContextMenu at={menu} label={TEXT_SAY().menu} items={menu ? [copyItem(ctx), ...screenItems(ctx), ...(exited ? [] : [renameItem(() => setEditing(true))])] : []}
        onClose={() => { setMenu(null); if (!editing) term.current?.focus(); }} />
      {say && <Toast tone={say.tone} autoDismissMs={TOAST_MS} onClose={closeSay}>{say.text}</Toast>}
    </>
  );
}
