import { useCallback, useEffect, useReducer, useRef } from "react";
import type { ManagersSocket } from "@/lib/managers.socket.ts";
import { apiJson, FilesError, whyFailed } from "@/lib/workspace.files.ts";
import { words } from "../../lang/lang.ts";

// The Terminal tab's shell list: REST for the list, create and close; the socket for output, exit and hints.
// Wire shapes follow PLAN/plan.workspace-phase4.md (Data shapes).

export type ShellInfo = { id: string; root: string; title: string; command: string | null; startedAt: string; state: "running" | "exited"; exit?: { code: number | null; signal: string | null }; ports: number[]; /** Set when an agent opened it (its manager's call name shows as a badge on the tab). */ owner?: { managerId: string; name: string };
  /** "log" = an agent's terminal: read-only output of the commands that agent runs, nothing can be typed. */ kind?: "log";
  /** Commands agents suggested for the owner; offered as chips until `expiresAt`. */ suggestions?: Suggestion[] };
export type Suggestion = { id: string; by: string; command: string; at: number; expiresAt: number };
export type ShellHint = { kind: "port"; port: number; url: string } | { kind: "error"; text: string; file: string; line: number; col?: number } | { kind: "test-fail"; text: string } | { kind: "agent-input"; by: string; text: string; verb?: "ran" | "suggests" | "interrupted" };

export interface ShellsState {
  items: ShellInfo[];
  /** The tab shown, or null before any exists. */
  active: string | null;
  /** True while the Terminal tab is on screen: the active shell is then in view and gets no activity dot. */
  visible: boolean;
  /** Shells with output or an exit the owner has not seen. */
  activity: Record<string, true>;
}
export type ShellsAction =
  | { type: "list"; items: ShellInfo[] }
  | { type: "select"; id: string }
  | { type: "visible"; on: boolean }
  | { type: "data"; id: string }
  | { type: "exit"; id: string; code: number | null; signal: string | null }
  | { type: "hint"; id: string; hint: ShellHint };

export const emptyShells = (): ShellsState => ({ items: [], active: null, visible: false, activity: {} });

const seen = (a: ShellsState["activity"], id: string | null) => (id && a[id] ? Object.fromEntries(Object.entries(a).filter(([k]) => k !== id)) : a);
const mark = (s: ShellsState, id: string): ShellsState => ((s.visible && s.active === id) || s.activity[id] || !s.items.some((i) => i.id === id) ? s : { ...s, activity: { ...s.activity, [id]: true } });
const patch = (s: ShellsState, id: string, f: (i: ShellInfo) => ShellInfo): ShellsState => ({ ...s, items: s.items.map((i) => (i.id === id ? f(i) : i)) });

export function reduceShells(s: ShellsState, a: ShellsAction): ShellsState {
  switch (a.type) {
    case "list": {
      const active = a.items.some((i) => i.id === s.active) ? s.active : (a.items[0]?.id ?? null);
      return { ...s, items: a.items, active, activity: Object.fromEntries(Object.entries(s.activity).filter(([id]) => a.items.some((i) => i.id === id))) };
    }
    case "select": return { ...s, active: a.id, activity: seen(s.activity, a.id) };
    case "visible": return { ...s, visible: a.on, activity: a.on ? seen(s.activity, s.active) : s.activity };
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
    load: (why) => `Daftar terminal tidak bisa dimuat. ${why}`, start: (why) => `Terminal tidak bisa dimulai. ${why}`, close: (why) => `Terminal tidak bisa ditutup. ${why}`, dismiss: (why) => `Saran tidak bisa disingkirkan. ${why}`,
  },
);

/** A short line for a tab's tooltip and screen readers: what the markers mean. */
export const shellStatus = (i: ShellInfo, unseen: boolean): string =>
  i.state === "exited" ? SAY().exited(i.exit?.code, i.exit?.signal) : unseen ? SAY().unseen : SAY().running;

const BASE = "/api/workspace/shells";
const q = (root: string) => `root=${encodeURIComponent(root)}`;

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
  const [state, dispatch] = useReducer(reduceShells, undefined, emptyShells);
  const [error, setError] = useReducer((_: string | null, e: string | null) => e, null);
  const subscribed = useRef(new Set<string>());

  const reload = useCallback(async () => {
    try {
      dispatch({ type: "list", items: (await apiJson<{ items: ShellInfo[] }>("GET", `${BASE}?${q(root)}`)).items });
      setError(null);
    } catch (e) { setError(SAY().load(whyFailed(e))); }
  }, [root]);

  useEffect(() => {
    if (!enabled) return;
    socket.fsSubscribe(root); // the host refuses `shsub` for a project this socket does not watch; the effect below runs after this one
    void reload();
    const offs = [
      socket.on("sh.data", (f: { id: string }) => dispatch({ type: "data", id: f.id })),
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
  useEffect(() => () => { for (const id of subscribed.current) socket.shUnsubscribe(id); subscribed.current.clear(); }, [socket, root]);

  useEffect(() => dispatch({ type: "visible", on: visible }), [visible]);

  /** Starts a shell (a plain login shell when `command` is empty) and shows it. */
  const create = async (command?: string): Promise<string | null> => {
    try {
      const made = await apiJson<ShellInfo>("POST", `${BASE}?${q(root)}`, { json: command ? { command } : {} });
      await reload();
      dispatch({ type: "select", id: made.id });
      return made.id;
    } catch (e) { setError(SAY().start(whyFailed(e))); return null; }
  };
  /** Ends a shell (or removes an exited one) from the list; resolves as `closeShell` does. */
  const close = async (id: string, end = false): Promise<string | null> => {
    try { const running = await closeShell(root, id, end); if (running === null) await reload(); return running; }
    catch (e) { setError(SAY().close(whyFailed(e))); return null; }
  };
  /** Gives a shell a new name (1-40 characters, unique in the project); resolves to the reason when refused, else null. */
  const rename = async (id: string, title: string): Promise<string | null> => {
    try { await apiJson("PATCH", `${BASE}?${q(root)}&id=${encodeURIComponent(id)}`, { json: { title } }); await reload(); return null; }
    catch (e) { return whyFailed(e); }
  };
  /** Takes a suggestion's chip away (the owner ran or dismissed it). */
  const dismissSuggestion = async (id: string, suggestionId: string) => {
    try { await apiJson("PATCH", `${BASE}?${q(root)}&id=${encodeURIComponent(id)}`, { json: { dismiss: suggestionId } }); await reload(); }
    catch (e) { setError(SAY().dismiss(whyFailed(e))); }
  };
  return { state, error, create, close, rename, dismissSuggestion, select: (id: string) => dispatch({ type: "select", id }) };
}
