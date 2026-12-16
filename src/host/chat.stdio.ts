import type { Subprocess } from "bun";
import { appendFileSync, chmodSync, closeSync, constants, fstatSync, mkdirSync, openSync, readSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownGroup } from "../machine/process.group.ts";
import { createLineSplitter, signalGroup, spawnFailure, within } from "./chat.lines.ts";
import { DRAIN_AFTER_EXIT_MS, type ChatTimeouts } from "./chat.timeouts.ts";
import type { ChildMeta, ChildPaths } from "./host.handoff.types.ts";
import { hostDir } from "./host.paths.ts";

// The chat child's stdio. Unix: stdin is a FIFO the host opens O_RDWR (the child never sees EOF when a host exits),
// stdout/stderr are append-only files the host tails, so a child outlives a host restart and the next host reattaches.
// Windows keeps the old pipes (`pipePort`).

/** How often a file port reads new output. */
export const OUT_POLL_MS = 50;
/** How often an adopted child (not our subprocess, so no exit event) is checked for life. */
export const EXIT_POLL_MS = 500;
/** Past this many stdout bytes a quiet child is respawned with `--resume` (the file holds the whole conversation). */
export const OUT_FILE_CAP_BYTES = 256 * 1024 * 1024;

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** How a chat child is spawned, and so which port its stdio runs on. */
export interface ChatSpawnOptions {
  cwd: string;
  /** Manager id: on Unix the child then runs on files under `host/chat/<id>/` and can outlive a host restart. Unset (or Windows): pipes. */
  id?: string;
  env: Record<string, string | undefined>;
  timeouts?: Partial<ChatTimeouts>;
}

export interface PortExit {
  code: number | null;
  signal: string | null;
}

/** File-port extras: what a handoff needs. */
export interface FileSide {
  paths: ChildPaths;
  /** Byte offsets after the last handled stdout line and the last read stderr byte. */
  offsets(): { out: number; err: number };
  /** Awaits every queued stdin write; false when `ms` passed first. */
  drain(ms: number): Promise<boolean>;
  /** Stops reading and closes the host's fds without signalling the child (the next host takes over). */
  detach(): void;
}

/** One chat child's stdio, as ChatProcess uses it. */
export interface ChildPort {
  readonly pid: number;
  /** Starts delivering stdout lines and stderr text (on a later tick, so subscribers attach first). Call once. */
  start(onLine: (line: string) => void, onErr: (text: string) => void): void;
  /** Queues one stdin line (with its newline). Throws when the port is closed. */
  write(line: string): void;
  /** True when ending stdin makes the child exit (pipes); a FIFO stdin never ends. */
  readonly eofStops: boolean;
  end(): void;
  /** Signals the child alone (the group is `signalGroup`'s job). */
  kill(sig: NodeJS.Signals): void;
  /** Resolves once the child is gone and its output is drained. */
  readonly exited: Promise<PortExit>;
  readonly files?: FileSide;
}

/** Root of every chat child's files. */
export const chatRoot = () => join(hostDir(), "chat");

export function childPaths(id: string): ChildPaths {
  const dir = join(chatRoot(), id);
  return { dir, inFifo: join(dir, "in.fifo"), out: join(dir, "out"), err: join(dir, "err"), inLog: join(dir, "in.ndjson"), meta: join(dir, "meta.json"), handoff: join(dir, "handoff.json") };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** `ps` with a fixed locale and zone, so `lstart` reads the same on every host whatever the owner's settings. */
const PS_ENV = { ...process.env, LC_ALL: "C", LANG: "C", TZ: "UTC" };

/** `ps -o lstart` text in the C locale and UTC ("Mon Dec 14 10:00:00 2026") as ms; null for anything else (another locale). */
export function parseLstart(text: string): number | null {
  const m = /^[A-Z][a-z]{2}\s+([A-Z][a-z]{2})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+(\d{4})$/.exec(text.trim());
  const month = m ? MONTHS.indexOf(m[1]!) : -1;
  return m && month >= 0 ? Date.UTC(Number(m[6]), month, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])) : null;
}

/** Start time of `pid` (ms, 1 s resolution) from `ps -o lstart`, or null when it is gone or the text can't be read. */
export function processStartMs(pid: number): number | null {
  const r = Bun.spawnSync(["ps", "-o", "lstart=", "-p", String(pid)], { stdout: "pipe", stderr: "ignore", env: PS_ENV });
  return r.exitCode === 0 ? parseLstart(r.stdout.toString()) : null;
}

/**
 * Whose process `meta.pid` is: "same" = the spawned child (argv carries `marker`, our `--mcp-config`, and the start time
 * matches or can't be read on one side); "marked" = it carries the marker but started at another time (ours, yet not the
 * one in `meta`); "none" = gone, or someone else's process on a reused pid.
 */
export function childIdentity(meta: ChildMeta, marker: string, startOf: (pid: number) => number | null = processStartMs): "same" | "marked" | "none" {
  const r = Bun.spawnSync(["ps", "-o", "command=", "-p", String(meta.pid)], { stdout: "pipe", stderr: "ignore", env: PS_ENV });
  if (r.exitCode !== 0 || !r.stdout.toString().includes(marker)) return "none";
  const now = startOf(meta.pid);
  return !meta.startMs || now === null || now === meta.startMs ? "same" : "marked";
}

/** True when `meta.pid` runs with our `marker` in its argv (`childIdentity` is not "none"): ours, never left unsupervised. */
export function sameProcess(meta: ChildMeta, marker: string): boolean {
  return childIdentity(meta, marker) !== "none";
}

/** A fresh dir for a new child: 0700, the FIFO unlinked and recreated (a dead child's unread bytes never reach a new one), files emptied 0600. */
function prepare(p: ChildPaths): void {
  mkdirSync(p.dir, { recursive: true, mode: 0o700 });
  chmodSync(p.dir, 0o700);
  rmSync(p.inFifo, { force: true });
  rmSync(p.handoff, { force: true });
  const r = Bun.spawnSync(["mkfifo", "-m", "600", p.inFifo], { stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`chat: mkfifo ${p.inFifo} failed: ${r.stderr.toString().trim()}`);
  for (const f of [p.out, p.err, p.inLog]) writeFileSync(f, "", { mode: 0o600 });
}

/** Old path (Windows, tests without an id): piped stdio, the host owns the child's stdin. */
export function pipePort(cmd: string[], cwd: string, env: Record<string, string | undefined>): ChildPort {
  let proc: Subprocess<"pipe", "pipe", "pipe">;
  try {
    proc = Bun.spawn(cmd, { cwd, env, stdin: "pipe", stdout: "pipe", stderr: "pipe", ...ownGroup() });
  } catch (err) {
    throw spawnFailure("chat", cmd, cwd, err);
  }
  let drained: Promise<unknown> = Promise.resolve();
  return {
    pid: proc.pid, eofStops: true,
    start(onLine, onErr) {
      const split = createLineSplitter(onLine);
      const dec = new TextDecoder();
      drained = Promise.all([
        (async () => { for await (const c of proc.stdout) split.push(c); split.end(); })(),
        (async () => { for await (const c of proc.stderr) onErr(dec.decode(c, { stream: true })); })(),
      ]);
    },
    write(line) { proc.stdin.write(line); proc.stdin.flush(); },
    end() { proc.stdin.end(); },
    kill(sig) { proc.kill(sig); },
    exited: proc.exited.then(async () => {
      if ((await within(drained, DRAIN_AFTER_EXIT_MS)) === "timeout") console.error(`chat: pid ${proc.pid} exited but its output is still open; reporting the exit`);
      return { code: proc.exitCode, signal: proc.signalCode == null ? null : String(proc.signalCode) };
    }),
  };
}

/** Spawns the child on its FIFO and files; writes `meta.json`. */
export function spawnFilePort(id: string, cmd: string[], cwd: string, env: Record<string, string | undefined>): ChildPort {
  const p = childPaths(id);
  prepare(p);
  const fds = [openSync(p.inFifo, constants.O_RDWR), openSync(p.out, "a", 0o600), openSync(p.err, "a", 0o600)];
  let proc: Subprocess;
  try {
    proc = Bun.spawn(cmd, { cwd, env, stdio: [fds[0]!, fds[1]!, fds[2]!], ...ownGroup() });
  } catch (err) {
    fds.forEach((fd) => closeSync(fd));
    throw spawnFailure("chat", cmd, cwd, err);
  }
  closeSync(fds[1]!);
  closeSync(fds[2]!);
  writeFileSync(p.meta, JSON.stringify({ pid: proc.pid, startMs: processStartMs(proc.pid) ?? 0 } satisfies ChildMeta), { mode: 0o600 });
  const gone = proc.exited.then(() => ({ code: proc.exitCode, signal: proc.signalCode == null ? null : String(proc.signalCode) }));
  return filePort(p, proc.pid, fds[0]!, { out: 0, err: 0 }, gone, () => proc.unref());
}

/** Reattaches a child the previous host spawned (`alive`: identity checked by the caller); its exit is found by polling. */
export function adoptFilePort(id: string, pid: number, offsets: { out: number; err: number }, alive: boolean): ChildPort {
  const p = childPaths(id);
  const inFd = openSync(p.inFifo, constants.O_RDWR);
  let timer: ReturnType<typeof setInterval> | undefined;
  const gone = new Promise<PortExit>((resolve) => {
    const dead = () => { try { process.kill(pid, 0); return false; } catch (err) { return (err as NodeJS.ErrnoException).code !== "EPERM"; } };
    if (!alive) return resolve({ code: null, signal: null });
    timer = setInterval(() => dead() && (clearInterval(timer), resolve({ code: null, signal: null })), EXIT_POLL_MS);
  });
  return filePort(p, pid, inFd, offsets, gone, () => clearInterval(timer));
}

function filePort(p: ChildPaths, pid: number, inFd: number, start: { out: number; err: number }, gone: Promise<PortExit>, release: () => void): ChildPort {
  const sink = Bun.file(inFd).writer();
  let queue: Promise<void> = Promise.resolve();
  let open = true;
  let detached = false;
  let off = { ...start };
  let poll: ReturnType<typeof setInterval> | undefined;
  let pump: (final: boolean) => void = () => {};
  let vanish: (exit: PortExit) => void = () => {};
  const vanished = new Promise<PortExit>((resolve) => (vanish = resolve));
  let lost = false;
  /** One read; files that vanished (the host dir removed) mean the host lost the child: it is stopped and its exit reported, once. */
  const tick = (final: boolean) => {
    if (lost) return;
    try {
      pump(final);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") return void console.error(`chat: pid ${pid}: reading its output failed: ${msg(err)}`);
      lost = true;
      console.error(`chat: pid ${pid}: its files under ${p.dir} are gone; stopping it and reporting its exit`);
      signalGroup(pid, "SIGTERM");
      vanish({ code: null, signal: null });
    }
  };
  const readFrom = (file: string, from: number): Buffer => {
    const fd = openSync(file, "r");
    try {
      const buf = Buffer.alloc(Math.max(0, fstatSync(fd).size - from));
      return buf.subarray(0, buf.length ? readSync(fd, buf, 0, buf.length, from) : 0);
    } finally {
      closeSync(fd);
    }
  };
  const close = () => {
    if (!open) return;
    open = false;
    clearInterval(poll);
    release();
    try {
      closeSync(inFd);
    } catch (err) {
      console.error(`chat: pid ${pid}: closing the stdin fifo failed: ${msg(err)}`);
    }
  };
  const port: ChildPort = {
    pid, eofStops: false,
    start(onLine, onErr) {
      pump = (final) => {
        const err = readFrom(p.err, off.err);
        if (err.length) (off.err += err.length, onErr(err.toString()));
        const out = readFrom(p.out, off.out);
        const end = final ? out.length : out.lastIndexOf(0x0a) + 1; // a partial tail waits for its newline (or the exit)
        if (end <= 0) return;
        for (const line of out.subarray(0, end).toString().split("\n")) {
          if (line.trim()) onLine(line);
        }
        off.out += end;
      };
      setTimeout(() => open && tick(false), 0);
      poll = setInterval(() => tick(false), OUT_POLL_MS);
    },
    write(line) {
      if (!open) throw new Error(`chat: cannot write to pid ${pid}: its stdin fifo is closed`);
      appendFileSync(p.inLog, line, { mode: 0o600 });
      queue = queue.then(async () => {
        sink.write(line);
        await sink.flush();
      }).catch((err) => console.error(`chat: pid ${pid}: writing to the stdin fifo failed: ${msg(err)}`));
    },
    end() {},
    kill(sig) {
      try {
        process.kill(pid, sig);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ESRCH") console.error(`chat: ${sig} to pid ${pid} failed: ${msg(err)}`);
      }
    },
    // A detached port's child belongs to the next host: its exit is not ours to report, and its files are not ours to remove.
    exited: Promise.race([gone, vanished]).then((exit) => {
      if (detached) return new Promise<PortExit>(() => {});
      tick(true);
      close();
      rmSync(p.dir, { recursive: true, force: true }); // the files hold the whole conversation; nothing needs them now
      return exit;
    }),
    files: {
      paths: p,
      offsets: () => ({ ...off }),
      drain: async (ms) => (await within(queue, ms)) !== "timeout",
      detach: () => {
        detached = true;
        close();
      },
    },
  };
  return port;
}
