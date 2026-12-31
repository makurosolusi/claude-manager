import { signalGroup } from "../host/chat.lines.ts";
import { PtyProcess, type Exit } from "../host/pty.process.ts";
import { configNameStyle, type NameStyle } from "../config/config.namestyle.ts";
import { checkName, pickName } from "../web/lib/terminal.names.ts";
import { foregroundCommand } from "./workspace.shells.busy.ts";
import { createHintScanner, type ShellHint } from "./workspace.shells.hints.ts";
import { createShellLog, type ShellLog } from "./workspace.shells.log.ts";

// Web shells (phase 4 decision 4): login shells on a PTY in the dashboard process, keyed `sh-<id>`. They die with the dashboard.

export interface ShellInfo {
  id: string;
  root: string;
  title: string;
  command: string | null;
  startedAt: string;
  state: "running" | "exited";
  exit?: { code: number | null; signal: string | null };
  ports: number[];
  /** Set for a terminal an agent opened (MCP `terminal_open`): only that manager may run commands in it; the owner's own terminals have none. */
  owner?: { managerId: string; name: string };
  /** "log" = an agent's terminal: a read-only output log of the commands that agent runs, no PTY. Absent = a login shell on a PTY. */
  kind?: "log";
  /** Commands agents suggested for the owner to run in this shell (newest last, at most `SUGGESTIONS_MAX`); the page offers them as chips. */
  suggestions?: Suggestion[];
}

export interface Suggestion { id: string; by: string; command: string; at: number; expiresAt: number }
export const SUGGESTIONS_MAX = 3;
/** How long a suggestion stays offered. */
export const SUGGESTION_TTL_MS = 30 * 60_000;

/** What a viewer receives; the hub maps these to the `sh.*` frames. */
export type ShellEvent =
  | { type: "sh.snapshot"; id: string; data: string; cols: number; rows: number }
  | { type: "sh.data"; id: string; data: string }
  | { type: "sh.exit"; id: string; code: number | null; signal: string | null }
  | { type: "sh.hint"; id: string; hint: ShellHint };

/** The part of `PtyProcess` a shell uses; tests may pass a fake. */
export type ShellPty = Pick<PtyProcess, "pid" | "onData" | "onExit" | "write" | "resize" | "snapshot" | "stop">;
export type ShellSpawn = (cmd: string[], opts: { cwd: string; env: Record<string, string | undefined>; cols: number; rows: number }) => ShellPty;

export const DEFAULT_COLS = 100;
export const DEFAULT_ROWS = 30;
const DEFAULT_SHELL = "/bin/zsh";
const MAX_TITLE = 80;
/** Most output logs one manager may have open at once. */
export const AGENT_LOGS_MAX = 4;
// A shell that has run a command can outlive SIGHUP (bash in posix mode finishes its read first). The default stop waits (3 s + 3 s,
// made for a claude TUI) then keep a close, and so a dashboard exit or a test, waiting for 6 s; a shell gets a shorter escalation.
const SHELL_STOP = { ctrlCGapMs: 300, sigtermAfterMs: 700, sigkillAfterMs: 700 };

type Sink = (ev: ShellEvent) => void;

const ESC = 0x1b;
const MODE_RE = /\x1b\[\?([\d;]{1,64})([hl])|\x1bc/g;
const CUT_RE = /\x1b(?:\[(?:\?[\d;]{0,64})?)?$/;

/**
 * The terminal modes a program switched (full screen, mouse, bracketed paste, hidden cursor). The kept output may have lost the switch,
 * and a page that skipped output has only the picture to go by: without them vim would be drawn into the normal screen.
 */
function createModes() {
  const now = new Map<string, string>();
  let cut = ""; // a sequence the end of a piece cut in two
  const each = (text: string, on: (mode: string, to: string) => void, reset?: () => void) => {
    for (const [, modes, to] of text.matchAll(MODE_RE)) modes ? modes.split(";").forEach((m) => on(m, to!)) : reset?.();
  };
  return {
    feed(d: Uint8Array) {
      if (!cut && !d.includes(ESC)) return;
      const text = cut + Buffer.from(d.buffer, d.byteOffset, d.byteLength).toString("latin1");
      each(text, (m, to) => now.set(m, to), () => now.clear());
      cut = CUT_RE.exec(text)?.[0] ?? "";
    },
    /** `kept` with the modes in front whose switch is not in it any more. */
    complete(kept: Uint8Array): Buffer {
      const lost = new Map(now);
      each(Buffer.from(kept).toString("latin1"), (m) => lost.delete(m));
      return Buffer.concat([Buffer.from([...lost].map(([m, to]) => `\x1b[?${m}${to}`).join("")), kept]);
    },
  };
}

interface Shell {
  info: ShellInfo;
  pty: ShellPty;
  /** Who listens, with what says whether it wants a piece of output now (absent: always). */
  sinks: Map<Sink, (() => boolean) | undefined>;
  modes: ReturnType<typeof createModes>;
  /** Epoch ms of the last output, for agents that ask whether a shell is quiet. */
  lastOutputAt: number | null;
  /** The PTY's size, kept here so asking it does not copy the scrollback. */
  size: { cols: number; rows: number };
}

export interface StartOptions { command?: string; title?: string; cols?: number; rows?: number; owner?: ShellInfo["owner"] }

/** Shell registry; `spawn` is injectable for tests. A shell stays listed after it exits until `close`. */
export function createShellRegistry(spawn: ShellSpawn = (cmd, o) => PtyProcess.spawn(cmd, { ...o, stopTimeouts: SHELL_STOP }), nameStyle: () => NameStyle = configNameStyle) {
  const shells = new Map<string, Shell>();
  const closeHooks = new Set<(id: string) => void>();
  const listeners = new Set<(root: string, items: ShellInfo[]) => void>();

  const list = (root: string): ShellInfo[] => [...shells.values()].map((s) => s.info).filter((i) => i.root === root);
  const changed = (root: string) => listeners.forEach((cb) => cb(root, list(root)));
  const emit = (s: Shell, ev: ShellEvent) => s.sinks.forEach((_wants, sink) => sink(ev));

  function start(root: string, opts: StartOptions = {}): ShellInfo {
    const shell = process.env.SHELL || DEFAULT_SHELL;
    const command = opts.command?.trim() || null;
    const id = `sh-${crypto.randomUUID().slice(0, 8)}`;
    const pty = spawn(command ? [shell, "-lc", command] : [shell, "-l"], {
      cwd: root,
      env: { ...process.env, COLORTERM: "truecolor" },
      cols: opts.cols ?? DEFAULT_COLS,
      rows: opts.rows ?? DEFAULT_ROWS,
    });
    const info: ShellInfo = { id, root, title: (opts.title?.trim() || command || pickName(list(root).map((i) => i.title), nameStyle())).slice(0, MAX_TITLE), command, startedAt: new Date().toISOString(), state: "running", ports: [], ...(opts.owner ? { owner: opts.owner } : {}) };
    return register(root, pty, info);
  }

  /** Lists a shell (a PTY, or the output log of an agent terminal) and wires its output, exit and list changes to its viewers. */
  function register(root: string, pty: ShellPty, info: ShellInfo): ShellInfo {
    const id = info.id;
    const { cols, rows } = pty.snapshot();
    const s: Shell = { info, pty, sinks: new Map(), modes: createModes(), lastOutputAt: null, size: { cols, rows } };
    const scanner = createHintScanner(root);
    shells.set(id, s);
    pty.onData((d) => {
      s.lastOutputAt = Date.now();
      s.modes.feed(d);
      const to = [...s.sinks].filter(([, wants]) => !wants || wants());
      if (to.length) { // a flood nobody keeps up with is not encoded
        const ev: ShellEvent = { type: "sh.data", id, data: Buffer.from(d).toString("base64") };
        for (const [sink] of to) sink(ev);
      }
      for (const hint of scanner.feed(d)) {
        if (hint.kind === "port" && !info.ports.includes(hint.port)) {
          info.ports.push(hint.port);
          changed(root);
        }
        emit(s, { type: "sh.hint", id, hint });
      }
    });
    pty.onExit((exit: Exit) => {
      info.state = "exited";
      info.exit = { code: exit.code, signal: exit.signal };
      emit(s, { type: "sh.exit", id, code: exit.code, signal: exit.signal });
      changed(root);
    });
    changed(root);
    return info;
  }

  const logs = new Map<string, ShellLog>();

  /** An agent's terminal: a read-only log, named like any tab (a fruit by default; a given name is checked against the project's tabs). */
  function startLog(root: string, owner: NonNullable<ShellInfo["owner"]>, title?: string): { ok: true; info: ShellInfo } | { ok: false; error: string } {
    if ([...shells.values()].filter((s) => s.info.kind === "log" && s.info.owner?.managerId === owner.managerId).length >= AGENT_LOGS_MAX) {
      return { ok: false, error: `you already have ${AGENT_LOGS_MAX} terminals open: reuse one of them (terminal_run without a terminal does)` };
    }
    const used = list(root).map((i) => i.title);
    const named = title?.trim() ? checkName(title, used) : { ok: true as const, name: pickName(used, nameStyle()) };
    if (!named.ok) return named;
    const log = createShellLog();
    const info: ShellInfo = { id: `sh-${crypto.randomUUID().slice(0, 8)}`, root, title: named.name, command: null, startedAt: new Date().toISOString(), state: "running", ports: [], owner, kind: "log" };
    logs.set(info.id, log);
    return { ok: true, info: register(root, log.pty, info) };
  }

  /** Adds output to an agent terminal's log; false for an unknown id or a real shell. */
  function append(id: string, bytes: Uint8Array): boolean {
    const log = logs.get(id);
    log?.append(bytes);
    return !!log;
  }

  /** Offers `command` to the owner on a shell (the newest three, same command replaced); false for an unknown id. */
  function suggest(id: string, by: string, command: string, now = Date.now()): boolean {
    const s = shells.get(id);
    if (!s) return false;
    const kept = (s.info.suggestions ?? []).filter((x) => x.expiresAt > now && x.command !== command);
    s.info.suggestions = [...kept, { id: crypto.randomUUID().slice(0, 8), by, command, at: now, expiresAt: now + SUGGESTION_TTL_MS }].slice(-SUGGESTIONS_MAX);
    changed(s.info.root);
    return true;
  }

  /** Takes a suggestion off a shell (the owner ran or dismissed it); false when there is no such suggestion. */
  function dismissSuggestion(id: string, suggestionId: string): boolean {
    const s = shells.get(id);
    const before = s?.info.suggestions ?? [];
    if (!s || !before.some((x) => x.id === suggestionId)) return false;
    s.info.suggestions = before.filter((x) => x.id !== suggestionId);
    changed(s.info.root);
    return true;
  }

  /** Renames a shell: 1-40 characters, not used by another shell of its project. Null for an unknown id. */
  function rename(id: string, raw: string): { ok: true; info: ShellInfo } | { ok: false; error: string } | null {
    const s = shells.get(id);
    if (!s) return null;
    const checked = checkName(raw, list(s.info.root).filter((i) => i.id !== id).map((i) => i.title));
    if (!checked.ok) return checked;
    s.info.title = checked.name;
    changed(s.info.root);
    return { ok: true, info: s.info };
  }

  /** A shell of `root` by id, or else by name (any letter case); how a terminal is addressed by id or name. */
  const find = (root: string, idOrName: string): ShellInfo | undefined =>
    list(root).find((i) => i.id === idOrName) ?? list(root).find((i) => i.title.toLocaleLowerCase() === idOrName.trim().toLocaleLowerCase());

  /** What a page needs to draw a shell as it is now, whatever it had before; null for an unknown id. */
  function picture(id: string): Extract<ShellEvent, { type: "sh.snapshot" }> | null {
    const s = shells.get(id);
    if (!s) return null;
    const { data, cols, rows } = s.pty.snapshot();
    return { type: "sh.snapshot", id, data: s.modes.complete(data).toString("base64"), cols, rows };
  }

  /**
   * Sends the snapshot (and the exit when it already ended) to `sink`, then the live events; returns the unsubscribe, or null for an
   * unknown id. With `wants`, a piece of output goes to `sink` only when it says so; after it said no, the sink needs a new `picture`.
   */
  function subscribe(id: string, sink: Sink, wants?: () => boolean): (() => void) | null {
    const s = shells.get(id);
    if (!s) return null;
    const snap = s.pty.snapshot();
    sink(wants ? picture(id)! : { type: "sh.snapshot", id, data: Buffer.from(snap.data).toString("base64"), cols: snap.cols, rows: snap.rows });
    if (s.info.exit) sink({ type: "sh.exit", id, code: s.info.exit.code, signal: s.info.exit.signal });
    s.sinks.set(sink, wants);
    return () => void s.sinks.delete(sink);
  }

  /** Ends the shell (SIGHUP to its group, then the staged stop) and forgets it. False for an unknown id. */
  async function close(id: string): Promise<boolean> {
    const s = shells.get(id);
    if (!s) return false;
    shells.delete(id);
    s.sinks.clear();
    logs.delete(id);
    closeHooks.forEach((cb) => cb(id));
    if (s.info.state === "running") {
      if (s.pty.pid > 0) signalGroup(s.pty.pid, "SIGHUP"); // an agent's log has no process
      await s.pty.stop();
    }
    changed(s.info.root);
    return true;
  }

  return {
    start,
    startLog,
    append,
    suggest,
    dismissSuggestion,
    list,
    picture,
    subscribe,
    close,
    /** `cb` runs for every shell as it is closed (a tab closed, or `stopAll`): how a run in an agent's log ends with it. */
    onClose(cb: (id: string) => void) {
      closeHooks.add(cb);
      return () => void closeHooks.delete(cb);
    },
    rename,
    find,
    /** The command a shell is running now ("" when it could not be checked), or null: at its prompt, ended, an agent's log or an unknown id. */
    async running(id: string): Promise<string | null> {
      const s = shells.get(id);
      if (!s || s.info.state !== "running" || s.pty.pid <= 0) return null;
      return s.info.command ?? foregroundCommand(s.pty.pid);
    },
    has: (id: string) => shells.has(id),
    /** The raw scrollback of a shell, or null for an unknown id (what an agent reads). */
    snapshot: (id: string) => shells.get(id)?.pty.snapshot() ?? null,
    /** Epoch ms of the shell's last output; null when it has printed nothing or the id is unknown. */
    lastOutputAt: (id: string) => shells.get(id)?.lastOutputAt ?? null,
    /** Tells the viewers of a shell something about it (an agent typed); false for an unknown id. */
    announce(id: string, hint: ShellHint): boolean {
      const s = shells.get(id);
      if (s) emit(s, { type: "sh.hint", id, hint });
      return !!s;
    },
    rootOf: (id: string) => shells.get(id)?.info.root,
    write: (id: string, data: Uint8Array) => shells.get(id)?.pty.write(data) ?? false,
    resize(id: string, cols: number, rows: number) {
      const s = shells.get(id);
      if (!s) return;
      s.size = { cols, rows };
      s.pty.resize(cols, rows);
    },
    size: (id: string) => shells.get(id)?.size ?? null,
    /** A list change (start, exit, close, a new port) of any root. */
    onList(cb: (root: string, items: ShellInfo[]) => void) {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
    stopAll: () => Promise.all([...shells.keys()].map(close)).then(() => undefined),
    /** Shells still running, over every root: a dashboard restart would close them. */
    openCount: () => [...shells.values()].filter((s) => s.info.state === "running").length,
  };
}

export type ShellRegistry = ReturnType<typeof createShellRegistry>;

/** The dashboard's registry; the SIGINT handler awaits `stopAll()`. */
export const shells = createShellRegistry();
export const stopAll = () => shells.stopAll();
