import { signalGroup } from "../host/chat.lines.ts";
import { PtyProcess, type Exit } from "../host/pty.process.ts";
import { checkName, pickName } from "../web/lib/terminal.names.ts";
import { createHintScanner, type ShellHint } from "./workspace.shells.hints.ts";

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
}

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

interface Shell {
  info: ShellInfo;
  pty: ShellPty;
  sinks: Set<(ev: ShellEvent) => void>;
  /** Epoch ms of the last output, for agents that ask whether a shell is quiet. */
  lastOutputAt: number | null;
}

export interface StartOptions { command?: string; title?: string; cols?: number; rows?: number; owner?: ShellInfo["owner"] }

/** Shell registry; `spawn` is injectable for tests. A shell stays listed after it exits until `close`. */
export function createShellRegistry(spawn: ShellSpawn = (cmd, o) => PtyProcess.spawn(cmd, o)) {
  const shells = new Map<string, Shell>();
  const listeners = new Set<(root: string, items: ShellInfo[]) => void>();

  const list = (root: string): ShellInfo[] => [...shells.values()].map((s) => s.info).filter((i) => i.root === root);
  const changed = (root: string) => listeners.forEach((cb) => cb(root, list(root)));
  const emit = (s: Shell, ev: ShellEvent) => s.sinks.forEach((sink) => sink(ev));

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
    const info: ShellInfo = { id, root, title: (opts.title?.trim() || command || pickName(list(root).map((i) => i.title))).slice(0, MAX_TITLE), command, startedAt: new Date().toISOString(), state: "running", ports: [], ...(opts.owner ? { owner: opts.owner } : {}) };
    const s: Shell = { info, pty, sinks: new Set(), lastOutputAt: null };
    const scanner = createHintScanner(root);
    shells.set(id, s);
    pty.onData((d) => {
      s.lastOutputAt = Date.now();
      emit(s, { type: "sh.data", id, data: Buffer.from(d).toString("base64") });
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

  /** Sends the snapshot (and the exit when it already ended) to `sink`, then the live events; returns the unsubscribe, or null for an unknown id. */
  function subscribe(id: string, sink: (ev: ShellEvent) => void): (() => void) | null {
    const s = shells.get(id);
    if (!s) return null;
    const snap = s.pty.snapshot();
    sink({ type: "sh.snapshot", id, data: Buffer.from(snap.data).toString("base64"), cols: snap.cols, rows: snap.rows });
    if (s.info.exit) sink({ type: "sh.exit", id, code: s.info.exit.code, signal: s.info.exit.signal });
    s.sinks.add(sink);
    return () => void s.sinks.delete(sink);
  }

  /** Ends the shell (SIGHUP to its group, then the staged stop) and forgets it. False for an unknown id. */
  async function close(id: string): Promise<boolean> {
    const s = shells.get(id);
    if (!s) return false;
    shells.delete(id);
    s.sinks.clear();
    if (s.info.state === "running") {
      signalGroup(s.pty.pid, "SIGHUP");
      await s.pty.stop();
    }
    changed(s.info.root);
    return true;
  }

  return {
    start,
    list,
    subscribe,
    close,
    rename,
    find,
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
      shells.get(id)?.pty.resize(cols, rows);
    },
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
