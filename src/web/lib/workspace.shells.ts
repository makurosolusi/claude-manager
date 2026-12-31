import { useCallback, useEffect, useReducer, useRef } from "react";
import type { ManagersSocket } from "@/lib/managers.socket.ts";
import { emptyLayout, panes, readLayout, select, split, sync, writeLayout, type Edge, type Layout } from "@/lib/terminal.layout.ts";
import { terminalWindows } from "@/lib/terminal.window.panel.ts";
import { terminalLock } from "@/lib/terminal.window.ts";
import { apiJson, FilesError, whyFailed } from "@/lib/workspace.files.ts";
import { words } from "../../lang/lang.ts";

// The Terminal tab's shell list: REST for the list, create and close; the socket for output, exit and hints.
// Wire shapes follow PLAN/plan.workspace-phase4.md (Data shapes).

export type ShellInfo = { id: string; root: string; title: string; command: string | null; startedAt: string; state: "running" | "exited"; exit?: { code: number | null; signal: string | null }; ports: number[]; /** Set when an agent opened it (its manager's call name shows as a badge on the tab). */ owner?: { managerId: string; name: string };
  /** "log" = an agent's terminal: read-only output of the commands that agent runs, nothing can be typed. */ kind?: "log";
  /** Commands agents suggested for the owner; offered as chips until `expiresAt`. */ suggestions?: Suggestion[];
  /** Host time (ms) of its last output, null before any; only the list that is read says it, a pushed one does not. */ lastOutputAt?: number | null };
export type Suggestion = { id: string; by: string; command: string; at: number; expiresAt: number };
export type ShellHint = { kind: "port"; port: number; url: string } | { kind: "error"; text: string; file: string; line: number; col?: number } | { kind: "test-fail"; text: string } | { kind: "agent-input"; by: string; text: string; verb?: "ran" | "suggests" | "interrupted" };

export interface ShellsState {
  items: ShellInfo[];
  /** The list was read at least once. Until then an empty `items` says nothing, and the remembered layout is left alone. */
  loaded: boolean;
  /** The one place that says which shells are shown and which one has the focus. */
  layout: Layout;
  /** The shown tab of the focused pane (from `layout`), or null before any exists. */
  active: string | null;
  /** Only the focused pane is on screen (a phone, or no room for all). */
  alone: boolean;
  /** Asked for before it was in the list; shown once it is. */
  wanted: Wanted | null;
  /** True while the Terminal tab is on screen: the shown shells are then in view and get no activity dot. */
  visible: boolean;
  /** Shells with output or an exit the owner has not seen. */
  activity: Record<string, true>;
}
/** Where a new shell goes: a new pane on that side of `pane`. */
export type SplitAt = { pane: string; side: Edge };
type Wanted = { id: string; at?: SplitAt };
export type ShellsAction =
  | { type: "list"; items: ShellInfo[] }
  | ({ type: "select" } & Wanted)
  | { type: "arrange"; change: (layout: Layout) => Layout }
  | { type: "alone"; on: boolean }
  | { type: "visible"; on: boolean }
  | { type: "data"; id: string }
  | { type: "exit"; id: string; code: number | null; signal: string | null }
  | { type: "hint"; id: string; hint: ShellHint };

const activeOf = (layout: Layout) => panes(layout).find((p) => p.id === layout.focus)?.active ?? null;
export const emptyShells = (layout: Layout = emptyLayout()): ShellsState => ({ items: [], loaded: false, layout, active: activeOf(layout), alone: false, wanted: null, visible: false, activity: {} });

const without = (a: ShellsState["activity"], ids: readonly (string | null)[]) => (ids.some((id) => id && a[id]) ? Object.fromEntries(Object.entries(a).filter(([k]) => !ids.includes(k))) : a);
const shown = (s: ShellsState) => (s.alone ? [s.active] : panes(s.layout).map((p) => p.active));
/** What the owner has in front of him counts as seen. */
const seen = (s: ShellsState): ShellsState => (s.visible ? { ...s, activity: without(s.activity, shown(s)) } : s);
const arranged = (s: ShellsState, layout: Layout): ShellsState => (layout === s.layout ? s : seen({ ...s, layout, active: activeOf(layout) }));
const show = (layout: Layout, w: Wanted) => select(w.at ? split(layout, w.at.pane, w.at.side, w.id) : layout, w.id);
const mark = (s: ShellsState, id: string): ShellsState => ((s.visible && shown(s).includes(id)) || s.activity[id] || !s.items.some((i) => i.id === id) ? s : { ...s, activity: { ...s.activity, [id]: true } });
const patch = (s: ShellsState, id: string, f: (i: ShellInfo) => ShellInfo): ShellsState => ({ ...s, items: s.items.map((i) => (i.id === id ? f(i) : i)) });

export function reduceShells(s: ShellsState, a: ShellsAction): ShellsState {
  switch (a.type) {
    case "list": {
      const has = (id: string) => a.items.some((i) => i.id === id);
      const activity = Object.fromEntries(Object.entries(s.activity).filter(([id]) => has(id)));
      // one an agent opened meanwhile: marked, as it takes neither the focus nor a shown tab
      if (s.loaded) for (const i of a.items) if (i.owner && !s.items.some((o) => o.id === i.id)) activity[i.id] = true;
      const synced = sync(s.layout, a.items);
      const layout = s.wanted && has(s.wanted.id) ? show(synced, s.wanted) : synced;
      return seen({ ...s, items: a.items, loaded: true, wanted: null, layout, active: activeOf(layout), activity });
    }
    case "select": {
      const { id, at } = a;
      if (!s.loaded || !s.items.some((i) => i.id === id)) return { ...s, wanted: { id, at } };
      const next = arranged({ ...s, wanted: null }, show(s.layout, a));
      return { ...next, activity: without(next.activity, [id]) };
    }
    case "arrange": return arranged(s, a.change(s.layout));
    case "alone": return s.alone === a.on ? s : seen({ ...s, alone: a.on });
    case "visible": return seen({ ...s, visible: a.on });
    case "data": return mark(s, a.id);
    case "exit": return mark(patch(s, a.id, (i) => ({ ...i, state: "exited", exit: { code: a.code, signal: a.signal } })), a.id);
    case "hint": {
      const h = a.hint;
      return h.kind !== "port" ? s : patch(s, a.id, (i) => (i.ports.includes(h.port) ? i : { ...i, ports: [...i.ports, h.port] }));
    }
    default: return s; // an unknown action must never blank the page
  }
}

const SAY = words(
  {
    exited: (code: number | null | undefined, signal: string | null | undefined) => `exited${code != null ? ` with code ${code}` : signal ? ` by ${signal}` : ""}`, unseen: "new output", running: "running",
    ask: (command: string) => `${command || "A command"} is still running. End it?`,
    load: (why: string) => `Couldn't load terminals. ${why}`, start: (why: string) => `Couldn't start a terminal. ${why}`, close: (why: string) => `Couldn't close the terminal. ${why}`, dismiss: (why: string) => `Couldn't dismiss the suggestion. ${why}`,
  },
  {
    exited: (code, signal) => `sudah berhenti${code != null ? ` dengan kode ${code}` : signal ? ` oleh ${signal}` : ""}`, unseen: "ada keluaran baru", running: "berjalan",
    ask: (command) => `${command || "Sebuah perintah"} masih berjalan. Akhiri?`,
    load: (why) => `List terminal tidak bisa dimuat. ${why}`, start: (why) => `Terminal tidak bisa dimulai. ${why}`, close: (why) => `Terminal tidak bisa ditutup. ${why}`, dismiss: (why) => `Saran tidak bisa disingkirkan. ${why}`,
  },
);

/** A short line for a tab's tooltip and screen readers: what the markers mean. */
export const shellStatus = (i: ShellInfo, unseen: boolean): string =>
  i.state === "exited" ? SAY().exited(i.exit?.code, i.exit?.signal) : unseen ? SAY().unseen : SAY().running;

const BASE = "/api/workspace/shells";
const q = (root: string) => `root=${encodeURIComponent(root)}`;

/** The shells of one project as the server lists them now. */
export const readShells = async (root: string): Promise<ShellInfo[]> => (await apiJson<{ items: ShellInfo[] }>("GET", `${BASE}?${q(root)}`)).items;
/** The sentence for a list that could not be read. */
export const loadFailed = (e: unknown): string => SAY().load(whyFailed(e));
/** Gives a shell a new name (1-40 characters, unique in the project); rejects with the reason when refused. */
export const renameShell = (root: string, id: string, title: string): Promise<unknown> => apiJson("PATCH", `${BASE}?${q(root)}&id=${encodeURIComponent(id)}`, { json: { title } });

/** Closes a shell. One that runs a command stays open unless `end`: resolves to that command ("" without a name to show), null once closed. */
export async function closeShell(root: string, id: string, end: boolean): Promise<string | null> {
  try {
    await apiJson("DELETE", `${BASE}?${q(root)}&id=${encodeURIComponent(id)}${end ? "&end=1" : ""}`);
    return null;
  } catch (e) {
    if (e instanceof FilesError && e.code === "running") return String(e.body.command ?? "");
    throw e;
  }
}
/** The question before a running command is ended. */
export const endTitle = (command: string): string => SAY().ask(command);

/** The shells of one project. Idle (no fetch, no subscriptions) until `enabled`; `visible` says the Terminal tab is on screen. */
export function useShells(socket: ManagersSocket, root: string, enabled: boolean, visible: boolean) {
  const [state, dispatch] = useReducer(reduceShells, undefined, () => emptyShells(readLayout(root)));
  const [error, setError] = useReducer((_: string | null, e: string | null) => e, null);
  const [asked, setAsked] = useReducer((_: { id: string } | null, next: { id: string }) => next, null);
  const subscribed = useRef(new Set<string>());
  useEffect(() => terminalWindows().look(root), [root]); // one that he brings back is shown here, also while the Terminal tab is hidden

  const reload = useCallback(async () => {
    try {
      const [items] = await Promise.all([readShells(root), terminalWindows().ready]); // else a terminal in a window of its own would show here for a moment
      dispatch({ type: "list", items });
      setError(null);
    } catch (e) { setError(loadFailed(e)); }
  }, [root]);

  useEffect(() => {
    if (!enabled) return;
    socket.fsSubscribe(root); // the host refuses `shsub` for a project this socket does not watch; the effect below runs after this one
    void reload();
    const offs = [
      socket.on("sh.data", (f: { id: string }) => { if (!terminalWindows().away().has(terminalLock({ root, shell: f.id }))) dispatch({ type: "data", id: f.id }); }), // its window shows it
      socket.on("sh.exit", (f: { id: string; code: number | null; signal: string | null }) => dispatch({ type: "exit", id: f.id, code: f.code, signal: f.signal })),
      socket.on("sh.hint", (f: { id: string; hint: ShellHint }) => dispatch({ type: "hint", id: f.id, hint: f.hint })),
      socket.on("sh.list", (f: { root: string; items: ShellInfo[] }) => f.root === root && dispatch({ type: "list", items: f.items })),
      socket.on("connection", (f: { up: boolean }) => f.up && void reload()),
    ];
    return () => { offs.forEach((off) => off()); socket.fsUnsubscribe(root); };
  }, [socket, root, enabled, reload]);

  // Every listed shell is watched, so a hidden tab still shows output and exit markers.
  useEffect(() => {
    if (!enabled) return;
    const ids = new Set(state.items.map((i) => i.id));
    for (const id of ids) if (!subscribed.current.has(id)) { subscribed.current.add(id); socket.shSubscribe(id); }
    for (const id of [...subscribed.current]) if (!ids.has(id)) { subscribed.current.delete(id); socket.shUnsubscribe(id); }
  }, [socket, enabled, state.items]);
  // The takes are counted: what was taken is given back once, or the shell's stream would never end.
  useEffect(() => () => { for (const id of subscribed.current) socket.shUnsubscribe(id); subscribed.current.clear(); }, [socket, root, enabled]);

  useEffect(() => dispatch({ type: "visible", on: visible }), [visible]);

  const saved = useRef(state.layout);
  useEffect(() => {
    if (!state.loaded || saved.current === state.layout) return;
    saved.current = state.layout;
    writeLayout(root, state.layout);
  }, [root, state.loaded, state.layout]);

  /** Starts a shell (a plain login shell when `command` is empty) and shows it, `at` in a new pane. A failed start changes no layout. */
  const create = async (command?: string, at?: SplitAt): Promise<string | null> => {
    try {
      const made = await apiJson<ShellInfo>("POST", `${BASE}?${q(root)}`, { json: command ? { command } : {} });
      await reload();
      dispatch({ type: "select", id: made.id, at });
      return made.id;
    } catch (e) { setError(SAY().start(whyFailed(e))); return null; }
  };
  /** Ends a shell (or removes an exited one) from the list; resolves as `closeShell` does. */
  const close = async (id: string, end = false): Promise<string | null> => {
    try { const running = await closeShell(root, id, end); if (running === null) await reload(); return running; }
    catch (e) { setError(SAY().close(whyFailed(e))); return null; }
  };
  /** `renameShell`; resolves to the reason when refused, else null. */
  const rename = async (id: string, title: string): Promise<string | null> => {
    try { await renameShell(root, id, title); await reload(); return null; }
    catch (e) { return whyFailed(e); }
  };
  /** Takes a suggestion's chip away (the owner ran or dismissed it). */
  const dismissSuggestion = async (id: string, suggestionId: string) => {
    try { await apiJson("PATCH", `${BASE}?${q(root)}&id=${encodeURIComponent(id)}`, { json: { dismiss: suggestionId } }); await reload(); }
    catch (e) { setError(SAY().dismiss(whyFailed(e))); }
  };
  return { root, state, error, create, close, rename, dismissSuggestion,
    /** Brings the shell's own window to the front; false when it has none and shows here. */
    toFront: (id: string): boolean => terminalWindows().show({ root, shell: id }),
    select: (id: string) => { dispatch({ type: "select", id }); setAsked({ id }); },
    /** The last `select`, a new object each time: its terminal takes the focus once, also when it was shown already. */
    asked,
    /** Changes what is shown and where; `change` is one of the functions of terminal.layout.ts. */
    arrange: useCallback((change: (layout: Layout) => Layout) => dispatch({ type: "arrange", change }), []),
    /** The screen says whether only the focused pane is drawn. */
    setAlone: useCallback((on: boolean) => dispatch({ type: "alone", on }), []) };
}
