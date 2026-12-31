// The open Terminal card: the last lines and the state of one shell, read over its own connection. Loaded on demand.
import { useEffect, useRef, useState } from "react";
import type { Terminal } from "@xterm/xterm";
import { Check, ChevronDown, CircleCheck, CircleHelp, CirclePlay, SquareTerminal, TriangleAlert } from "lucide-react";
import { EmptyState } from "@/components/empty.state.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { StaleNote } from "@/components/workspace.dock.cards.tsx";
import { Mark } from "@/components/workspace.dock.marks.tsx";
import { closeMenu, MENU_ITEM } from "@/components/workspace.header.tsx";
import { IconButton } from "@/components/workspace.panel.ui.tsx";
import { cn } from "@/lib/cn.ts";
import { ManagersSocket } from "@/lib/managers.socket.ts";
import { b64ToBytes } from "@/lib/managers.term.ts";
import { goToTerminal } from "@/lib/terminal.goto.ts";
import { readLayout } from "@/lib/terminal.layout.ts";
import { activeShell, DRAW_MS, lastLines, pickShell, readChoice, TAIL_SCROLLBACK, writeChoice, type Shown } from "@/lib/terminal.tail.ts";
import { PAGE_ID } from "@/lib/voice.client.ts";
import type { DockRead } from "@/lib/workspace.dock.read.ts";
import { apiJson, FilesError, whyFailed } from "@/lib/workspace.files.ts";
import type { ShellInfo } from "@/lib/workspace.shells.ts";
import { personName } from "../../host/manager.people.ts";
import { words } from "../../lang/lang.ts";
import { XTERM_URL } from "../../server/xterm.asset.ts";

export interface ShellList { items: ShellInfo[]; /** The closed card's one line. */ said: string; /** This device may not use terminals. */ denied?: boolean }

/**
 * The project's shells with the closed card's line. Here and not with the other cards, to stay out of the first load;
 * it needs no xterm. A device that may not use terminals has none, which is no error.
 */
export async function readShells(root: string): Promise<ShellList> {
  const t = SAY();
  try {
    const { items } = await apiJson<{ items: ShellInfo[] }>("GET", `/api/workspace/shells?root=${encodeURIComponent(root)}`);
    const running = items.filter((i) => i.state === "running").length;
    return { items, said: !items.length ? t.none : running ? t.count(running) : t.over(items.length) };
  } catch (e) {
    if (e instanceof FilesError && [403, 501].includes(e.status)) return { items: [], said: t.none, denied: true };
    throw e;
  }
}

const SAY = words(
  {
    count: (n: number) => `${n} running`, over: (n: number) => `${n} ended`,
    none: "No terminal yet", fresh: "New terminal", loading: "Loading…", waiting: "Waiting for output", running: "running", ended: "ended", failed: (code: number) => `failed (code ${code})`,
    go: "Go to terminal", choose: "Choose terminal", auto: "Automatic", opener: (name: string) => `Opened by ${name}`, lost: "The connection was lost", loadFailed: "Couldn't load terminals", retry: "Try again",
    start: (why: string) => `Couldn't start a terminal. ${why}`,
  },
  {
    count: (n) => `${n} berjalan`, over: (n) => `${n} sudah berhenti`,
    none: "Belum ada terminal", fresh: "Terminal baru", loading: "Memuat…", waiting: "Menunggu keluaran", running: "berjalan", ended: "sudah berhenti", failed: (code) => `gagal (kode ${code})`,
    go: "Buka terminal", choose: "Pilih terminal", auto: "Otomatis", opener: (name) => `Dibuka oleh ${name}`, lost: "Sambungan terputus", loadFailed: "Terminal tidak bisa dimuat", retry: "Coba lagi",
    start: (why) => `Terminal tidak bisa dimulai. ${why}`,
  },
);

/** True while the element is on screen (a closed card has no box) and the browser tab is visible. */
function useWatching() {
  const [el, ref] = useState<HTMLElement | null>(null);
  const [onScreen, setOnScreen] = useState(false);
  const [visible, setVisible] = useState(() => document.visibilityState === "visible");
  useEffect(() => {
    if (!el) return;
    const io = new IntersectionObserver((entries) => setOnScreen(entries.at(-1)!.isIntersecting));
    const turned = () => setVisible(document.visibilityState === "visible");
    io.observe(el);
    document.addEventListener("visibilitychange", turned);
    return () => { io.disconnect(); document.removeEventListener("visibilitychange", turned); };
  }, [el]);
  return { ref, watching: onScreen && visible };
}

interface View { items: ShellInfo[]; shown: string | null; lines: string[]; lost: boolean }

/** Reads the project's shells while `on`: an xterm per shell that is never opened, and it never sends input or a size. */
function useTail(root: string | undefined, on: boolean, list: ShellList | null, reload: () => Promise<void>, choice: string | null) {
  const [view, setView] = useState<View | null>(null);
  const now = useRef({ list, choice, reload });
  now.current = { list, choice, reload };
  /** Kept while the card is out of sight, so it comes back on the same shell. */
  const shown = useRef<Shown | null>(null);
  const output = useRef(new Map<string, number>());
  const socketRef = useRef<ManagersSocket | null>(null);

  useEffect(() => {
    if (!on || !root) return;
    let alive = true;
    const terms = new Map<string, Terminal>();
    const subscribed = new Set<string>();
    let items: ShellInfo[] | null = null;
    let from = now.current.list;
    let lost = false;
    let drawn = "";
    let timer: ReturnType<typeof setInterval> | undefined;
    let socket: ManagersSocket | null = null;
    void (import(XTERM_URL) as Promise<typeof import("@xterm/xterm")>).then(({ Terminal }) => {
      if (!alive) return;
      const s = (socket = socketRef.current = new ManagersSocket({ page: `term-${PAGE_ID}`.slice(0, 64) }));
      const drop = (id: string) => { s.shUnsubscribe(id); terms.get(id)?.dispose(); terms.delete(id); subscribed.delete(id); output.current.delete(id); };
      const draw = () => {
        if (now.current.list !== from) { from = now.current.list; items = null; } // a newer read wins over an older push
        const all = items ?? from?.items;
        if (!all) return;
        for (const i of all) {
          if (subscribed.has(i.id)) continue;
          subscribed.add(i.id);
          terms.set(i.id, new Terminal({ scrollback: TAIL_SCROLLBACK }));
          s.shSubscribe(i.id, true);
        }
        for (const id of [...subscribed]) if (!all.some((i) => i.id === id)) drop(id);
        shown.current = pickShell({ ids: all.map((i) => i.id), choice: now.current.choice, shown: shown.current, output: output.current, fallback: activeShell(readLayout(root)), now: Date.now() });
        const id = shown.current?.id ?? null;
        const term = id ? terms.get(id) : undefined;
        const next: View = { items: all, shown: id, lines: term ? lastLines(term.buffer.active) : [], lost };
        const key = JSON.stringify(next);
        if (key !== drawn) { drawn = key; setView(next); }
      };
      s.on("sh.snapshot", (f: { id: string; data: string; cols: number; rows: number }) => {
        const t = terms.get(f.id);
        if (!t) return;
        t.reset();
        if (f.cols > 0 && f.rows > 0) t.resize(f.cols, f.rows);
        t.write(b64ToBytes(f.data));
      });
      s.on("sh.size", (f: { id: string; cols: number; rows: number }) => { if (f.cols > 0 && f.rows > 0) terms.get(f.id)?.resize(f.cols, f.rows); });
      s.on("sh.data", (f: { id: string; data: string }) => { output.current.set(f.id, Date.now()); terms.get(f.id)?.write(b64ToBytes(f.data)); });
      s.on("sh.exit", (f: { id: string; code: number | null; signal: string | null }) => { items = (items ?? from?.items ?? []).map((i) => (i.id === f.id ? { ...i, state: "exited", exit: { code: f.code, signal: f.signal } } : i)); });
      s.on("sh.list", (f: { root: string; items: ShellInfo[] }) => { if (f.root === root) items = f.items; });
      s.on("connection", (f: { up: boolean }) => { lost = !f.up; if (f.up) void now.current.reload(); });
      s.fsSubscribe(root); // the host refuses a shell of a project this connection does not watch
      draw();
      timer = setInterval(draw, DRAW_MS);
    }, (err: Error) => console.warn(`terminal card: loading xterm failed: ${err.message}`));
    return () => {
      alive = false;
      clearInterval(timer);
      socket?.close();
      socketRef.current = null;
      terms.forEach((t) => t.dispose());
    };
  }, [root, on]);

  return { view, retry: () => { socketRef.current?.retryNow(); void reload(); } };
}

/** The state in words with its mark. */
function State({ shell }: { shell: ShellInfo }) {
  const t = SAY();
  const code = shell.exit?.code;
  const failed = shell.state === "exited" && !!code;
  const [icon, text] = shell.state === "running" ? [CirclePlay, t.running] : failed ? [TriangleAlert, t.failed(code)] : [CircleCheck, t.ended];
  return <span className={cn("shrink-0 whitespace-nowrap", failed ? "text-tone-danger-fg" : "text-muted-foreground")}><Mark icon={icon} />{text}</span>;
}

/** The shell's name, which opens the list of all terminals with "Automatic" on top. */
function Chooser({ items, shown, choice, onChoose }: { items: ShellInfo[]; shown: ShellInfo; choice: string | null; onChoose: (id: string | null) => void }) {
  const t = SAY();
  const row = (id: string | null, label: string) => (
    <button key={id ?? ""} type="button" role="menuitemradio" aria-checked={choice === id} title={label} className={cn(MENU_ITEM, "shrink-0")} onClick={(e) => closeMenu(e, () => onChoose(id))}>
      <Check aria-hidden className={cn("size-4 flex-none", choice !== id && "invisible")} /><span className="min-w-0 truncate">{label}</span>
    </button>
  );
  return (
    <Popover label={t.choose} trigger={(p) => (
      <button {...p} type="button" aria-haspopup="menu" title={shown.title} className="focus-ring inline-flex h-7 min-w-0 items-center gap-1 rounded px-1 font-medium hover:bg-accent max-sm:min-h-11">
        <span className="min-w-0 truncate">{shown.title}</span><ChevronDown aria-hidden className="size-3 shrink-0 text-muted-foreground" />
      </button>
    )}>
      <div role="menu" aria-label={t.choose} className="flex max-h-72 w-56 max-w-[80vw] flex-col overflow-y-auto py-1">
        {row(null, t.auto)}
        {items.map((i) => row(i.id, i.title))}
      </div>
    </Popover>
  );
}

/** The card's body. `list` is the card's own read of the project's shells; `onLeave` closes what covers the panel. */
export function TerminalWidget({ root, list, onLeave }: { root?: string; list: DockRead<ShellList>; onLeave?: () => void }) {
  const t = SAY();
  const { ref, watching } = useWatching();
  const [picked, setPicked] = useState(() => ({ root, id: root ? readChoice(root) : null }));
  const choice = picked.root === root ? picked.id : root ? readChoice(root) : null;
  const [startFailed, setStartFailed] = useState<string | null>(null);
  const denied = !!list.data?.denied;
  const { view, retry } = useTail(root, watching && !denied, list.data, list.reload, choice);
  const items = view?.items ?? list.data?.items;
  const shell = items?.find((i) => i.id === view?.shown);
  const choose = (id: string | null) => { if (!root) return; writeChoice(root, id); setPicked({ root, id }); };
  // A chosen terminal that is gone: automatic again. Only a list that was really read says so.
  useEffect(() => { if (choice && items && !denied && !items.some((i) => i.id === choice)) choose(null); }, [choice, items, denied]);
  const start = async () => {
    try {
      await apiJson("POST", `/api/workspace/shells?root=${encodeURIComponent(root!)}`, { json: {} });
      setStartFailed(null);
      await list.reload();
    } catch (e) {
      console.warn(`terminal card: starting a terminal in ${root} failed: ${whyFailed(e)}`);
      setStartFailed(t.start(whyFailed(e)));
    }
  };
  const go = (id: string) => { if (goToTerminal(id)) onLeave?.(); };
  const facts = view?.lost ? { fail: { offline: false, message: t.lost }, okAt: list.okAt } : list;
  const none = !root || denied || (items && !items.length);
  return (
    <div ref={ref} className="flex min-h-6 min-w-0 flex-col gap-1.5 text-xs">
      <StaleNote what="Terminal" facts={facts} onRetry={retry} />
      {startFailed && <p role="alert" className="text-tone-danger-fg"><Mark icon={TriangleAlert} />{startFailed}</p>}
      {none ? <EmptyState size="compact" icon={SquareTerminal} title={t.none} action={root && !denied ? { label: t.fresh, onClick: () => void start() } : undefined} />
        : !items && list.fail && !list.fail.offline ? <EmptyState size="compact" icon={TriangleAlert} title={t.loadFailed} line={list.fail.message} action={{ label: t.retry, onClick: retry }} />
        : !shell ? <p role="status" aria-busy className="text-muted-foreground"><Mark icon={CircleHelp} />{t.loading}</p>
        : (
          <>
            <div className="flex min-w-0 items-center gap-1.5">
              <Chooser items={items!} shown={shell} choice={choice} onChoose={choose} />
              <State shell={shell} />
              {shell.owner && <span title={t.opener(personName(shell.owner.name))} className="min-w-0 truncate rounded bg-primary/15 px-1">{personName(shell.owner.name)}</span>}
              {shell.ports[0] !== undefined && <span className="shrink-0 rounded bg-primary/15 px-1 tabular-nums">:{shell.ports[0]}</span>}
              <IconButton label={t.go} onClick={() => go(shell.id)} className="ml-auto size-7 flex-none max-sm:size-11"><SquareTerminal aria-hidden className="size-3.5" /></IconButton>
            </div>
            {view!.lines.length ? (
              // Pointer only: the button above is the keyboard's way to the same place.
              <div onClick={() => go(shell.id)} className="min-w-0 cursor-pointer overflow-hidden rounded-md border bg-background px-2 py-1.5 font-mono text-[11px] leading-4 text-foreground">
                {view!.lines.map((line, i) => <div key={i} title={line} className="overflow-hidden text-ellipsis whitespace-pre">{line}</div>)}
              </div>
            ) : shell.state === "running" && <p role="status" className="text-muted-foreground">{t.waiting}</p>}
          </>
        )}
    </div>
  );
}
