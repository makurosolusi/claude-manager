// The open Terminal card: the last lines and the state of one shell, read over the page's shared connection. Loaded on demand.
import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, ChevronRight, CircleCheck, CircleHelp, CirclePlay, SquareTerminal, TriangleAlert } from "lucide-react";
import { EmptyState } from "@/components/empty.state.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { StaleNote } from "@/components/workspace.dock.cards.tsx";
import { Mark } from "@/components/workspace.dock.marks.tsx";
import { closeMenu, MENU_ITEM } from "@/components/workspace.header.tsx";
import { IconButton } from "@/components/workspace.panel.ui.tsx";
import { cn } from "@/lib/cn.ts";
import { goToTerminal } from "@/lib/terminal.goto.ts";
import { readLayout } from "@/lib/terminal.layout.ts";
import { takeTail, type Tail } from "@/lib/terminal.live.ts";
import { activeShell, DRAW_MS, KEEP_MS, lastLines, LIST_MS, pickShell, readChoice, TAIL_KEPT, TAIL_LINES, TAIL_SCROLLBACK, writeChoice, type Shown } from "@/lib/terminal.tail.ts";
import { terminalWindows, useAwayTerminals } from "@/lib/terminal.window.panel.ts";
import { useManagersSocket } from "@/lib/use.managers.ts";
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

/**
 * `watching` while the element is on screen and the browser tab is visible; `kept` also for `KEEP_MS` after that, but not once the
 * card is closed (it then has no box). A page that cannot tell counts as on screen.
 */
function useWatching() {
  const [el, ref] = useState<HTMLElement | null>(null);
  const [place, setPlace] = useState<"seen" | "away" | "closed">("closed");
  const [visible, setVisible] = useState(() => typeof document === "undefined" || document.visibilityState === "visible");
  const [recent, setRecent] = useState(false);
  const watching = place === "seen" && visible;
  useEffect(() => {
    if (!el) return;
    const turned = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", turned);
    const io = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver((entries) => {
      const e = entries.at(-1)!;
      setPlace(e.isIntersecting ? "seen" : e.boundingClientRect?.width ? "away" : "closed");
    });
    if (io) io.observe(el);
    else setPlace("seen");
    return () => { io?.disconnect(); document.removeEventListener("visibilitychange", turned); };
  }, [el]);
  useEffect(() => {
    if (watching) return setRecent(true);
    const timer = setTimeout(() => setRecent(false), KEEP_MS);
    return () => clearTimeout(timer);
  }, [watching]);
  return { ref, watching, kept: watching || (recent && place !== "closed") };
}

let failures = 0;
/** xterm's code. A browser may remember a failed download by its address, so the next try asks under another one. */
function loadXterm(): Promise<typeof import("@xterm/xterm")> {
  return (import(failures ? `${XTERM_URL}&again=${failures}` : XTERM_URL) as Promise<typeof import("@xterm/xterm")>).catch((err: Error) => {
    failures++;
    throw new Error(`terminal card: loading xterm failed: ${err.message}`, { cause: err });
  });
}

/** `ready`: `lines` are this shell's; false while its first picture is on the way. */
interface View { root: string; items: ShellInfo[]; shown: string | null; lines: string[]; ready: boolean; lost: boolean }

/** The one shell the card shows, taken from the shared connection while `kept` and drawn while `watching`. Never sends input or a size. */
function useTail(root: string | undefined, { watching, kept }: { watching: boolean; kept: boolean }, list: DockRead<ShellList>, choice: string | null) {
  const socket = useManagersSocket();
  const [view, setView] = useState<View | null>(null);
  const [broken, setBroken] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const now = useRef({ list, choice });
  now.current = { list, choice };
  /** Both kept while the card is out of sight, so it comes back as it was. */
  const shown = useRef<Shown | null>(null);
  const last = useRef<{ id: string; lines: string[] } | null>(null);
  const draw = useRef<(() => void) | null>(null);
  const asked = useRef(Date.now());

  useEffect(() => {
    if (!kept || !root) return;
    let alive = true;
    const offs: (() => void)[] = [];
    loadXterm().then(({ Terminal }) => {
      if (!alive) return;
      const output = new Map<string, number>(); // by the host's clock, which this device's need not agree with
      let from: ShellList | null = null;
      let pushed: ShellInfo[] | null = null;
      let tail: Tail | null = null;
      let drawn = "";
      const show = () => {
        const read = now.current.list.data;
        if (read && read !== from) { // a newer read wins over an older push
          from = read;
          pushed = null;
          for (const i of read.items) if (i.lastOutputAt) output.set(i.id, i.lastOutputAt);
        }
        const all = pushed ?? from?.items;
        if (!all) return;
        const { choice } = now.current;
        shown.current = pickShell({ ids: all.map((i) => i.id), choice, shown: shown.current, output, fallback: activeShell(readLayout(root)), now: Date.now() });
        const id = shown.current?.id ?? null;
        if (tail?.id !== id) {
          tail?.off();
          tail = id ? takeTail(socket, id, () => new Terminal({ scrollback: TAIL_SCROLLBACK })) : null;
        }
        const term = tail?.read();
        if (id && term) last.current = { id, lines: lastLines(term.buffer.active, TAIL_KEPT) };
        const before = last.current;
        // Going over to another shell by itself, the card keeps the one before until the new one can be drawn.
        const front = before && !choice && all.some((i) => i.id === before.id) ? before.id : id;
        const ready = front !== null && before?.id === front;
        const next: View = { root, items: all, shown: front, lines: ready ? before.lines : [], ready, lost: socket.dropped };
        const key = JSON.stringify(next);
        if (key !== drawn) { drawn = key; setView(next); }
      };
      socket.fsSubscribe(root); // the host refuses a shell of a project this connection does not watch
      offs.push(
        socket.on("sh.data", (f: { id: string }) => output.set(f.id, Math.max(0, ...output.values()) + 1)), // the latest, until the next read says when
        socket.on("sh.exit", (f: { id: string; code: number | null; signal: string | null }) => { pushed = (pushed ?? from?.items ?? null)?.map((i) => (i.id === f.id ? { ...i, state: "exited", exit: { code: f.code, signal: f.signal } } : i)) ?? null; }),
        socket.on("sh.list", (f: { root: string; items: ShellInfo[] }) => { if (f.root === root) pushed = f.items; }),
        socket.on("connection", (f: { up: boolean }) => { if (f.up) void now.current.list.reload(); }),
        () => tail?.off(),
        () => socket.fsUnsubscribe(root),
      );
      draw.current = show;
      show();
    }).catch((err: Error) => {
      console.warn(err.message);
      if (alive) setBroken(true);
    });
    return () => { alive = false; draw.current = null; offs.forEach((off) => off()); };
  }, [socket, root, kept, attempt]);

  useEffect(() => {
    if (!watching || !root) return;
    const tick = () => {
      draw.current?.();
      const at = Date.now();
      if (at - Math.max(asked.current, now.current.list.okAt ?? 0) < LIST_MS) return;
      asked.current = at;
      void now.current.list.reload();
    };
    tick();
    const timer = setInterval(tick, DRAW_MS);
    return () => clearInterval(timer);
  }, [watching, root]);

  const retry = () => {
    if (broken) { setBroken(false); setAttempt((n) => n + 1); }
    socket.retryNow();
    void list.reload();
  };
  return { view: view?.root === root ? view : null, broken, retry };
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
  const { ref, watching, kept } = useWatching();
  const [picked, setPicked] = useState(() => ({ root, id: root ? readChoice(root) : null }));
  const choice = picked.root === root ? picked.id : root ? readChoice(root) : null;
  const [startFailed, setStartFailed] = useState<string | null>(null);
  const denied = !!list.data?.denied;
  const { view, broken, retry } = useTail(root, { watching: watching && !denied, kept: kept && !denied }, list, choice);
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
  useAwayTerminals(root ?? ""); // known before the press, since only the press itself may raise a window
  const go = (id: string) => { if ((root && terminalWindows().show({ root, shell: id })) || goToTerminal(id)) onLeave?.(); };
  const facts = view?.lost ? { fail: { offline: false, message: t.lost }, okAt: list.okAt } : list;
  const none = !root || denied || (items && !items.length);
  return (
    // In a card of a set height the lines take what is left of it, never less than about one.
    <div ref={ref} className="flex min-h-6 min-w-0 flex-col gap-1.5 text-xs group-data-sized/body:min-h-16 group-data-sized/body:flex-1 group-data-sized/body:basis-0">
      <StaleNote what="Terminal" facts={facts} onRetry={retry} />
      {startFailed && <p role="alert" className="text-tone-danger-fg"><Mark icon={TriangleAlert} />{startFailed}</p>}
      {none ? <EmptyState size="compact" icon={SquareTerminal} title={t.none} action={root && !denied ? { label: t.fresh, onClick: () => void start() } : undefined} />
        : !items && list.fail && !list.fail.offline ? <EmptyState size="compact" icon={TriangleAlert} title={t.loadFailed} line={list.fail.message} action={{ label: t.retry, onClick: retry }} />
        : !shell && broken ? <EmptyState size="compact" icon={TriangleAlert} title={t.loadFailed} action={{ label: t.retry, onClick: retry }} />
        : !shell ? <p role="status" aria-busy className="text-muted-foreground"><Mark icon={CircleHelp} />{t.loading}</p>
        : (
          <>
            <div className="flex min-w-0 items-center gap-1.5">
              <Chooser items={items!} shown={shell} choice={choice} onChoose={choose} />
              <State shell={shell} />
              {shell.owner && <span title={t.opener(personName(shell.owner.name))} className="min-w-0 truncate rounded bg-primary/15 px-1">{personName(shell.owner.name)}</span>}
              {shell.ports[0] !== undefined && <span className="shrink-0 rounded bg-primary/15 px-1 tabular-nums">:{shell.ports[0]}</span>}
              {/* The span, since the button sits in its tooltip's own box and cannot push itself to the edge. */}
              <span className="ml-auto flex shrink-0"><IconButton label={t.go} onClick={() => go(shell.id)} className="relative size-7 max-sm:after:absolute max-sm:after:-inset-2 max-sm:after:content-['']"><ChevronRight aria-hidden className="size-3.5" /></IconButton></span>
            </div>
            {view!.lines.length ? (
              // Pointer only: the button above is the keyboard's way to the same place.
              <div onClick={() => go(shell.id)} className="min-w-0 cursor-pointer overflow-hidden rounded-md bg-muted/50 px-2 py-1.5 font-mono text-[11px] leading-4 text-foreground group-data-sized/body:flex group-data-sized/body:min-h-0 group-data-sized/body:flex-1 group-data-sized/body:basis-0 group-data-sized/body:flex-col group-data-sized/body:justify-end">
                {view!.lines.map((line, i) => <div key={i} title={line} className={cn("shrink-0 overflow-hidden text-ellipsis whitespace-pre", i < view!.lines.length - TAIL_LINES && "hidden group-data-sized/body:block")}>{line}</div>)}
              </div>
            ) : (!view!.ready || shell.state === "running") && <p role="status" className="text-muted-foreground">{view!.ready ? t.waiting : t.loading}</p>}
          </>
        )}
    </div>
  );
}
