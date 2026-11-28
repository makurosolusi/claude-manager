import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { hostCall, HostCallError, HostDownError, hostStream } from "../host/host.client.ts";
import { ensureHost } from "../host/host.ensure.ts";
import type { HostEvent, HostResult } from "../host/host.types.ts";
import { type AttachIO, terminalIO } from "./attach.io.ts";
import type { Command } from "./command.types.ts";

const USAGE = `Usage: claude-manager attach <id> [--switch] [--take]

Attach this terminal to a manager running in terminal mode. Ctrl-] detaches (the manager keeps running).
  --switch  switch a chat-mode manager to terminal mode without asking
  --take    take the keyboard even when another device holds it`;

const BY = "cli";
const DETACH_BYTE = 0x1d; // Ctrl-]: free in the TUI (spike S3)
const EXIT_SIGNAL = 130;
/** Exit reasons that mean the terminal child died on its own; owner stops and reaps are normal ends. */
const FAILED_EXITS = new Set(["crash", "crash-loop", "crash-unsafe", "startup-failed", "missing-transcript"]);

type Snapshot = Extract<HostEvent, { type: "pty.snapshot" }>;
export interface AttachDeps {
  ensure?: typeof ensureHost;
  io?: AttachIO;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
const call = (verb: "term.keyboard" | "term.input" | "term.resize" | "mode", args: Record<string, unknown>) =>
  hostCall({ verb, args: { ...args, by: BY } } as never);

/** `term.subscribe`; resolves with the snapshot, later events go to `h`. Rejects when the subscribe itself fails. */
function subscribe(id: string, h: { event(e: HostEvent): void; error(e: Error): void; close(): void }) {
  return new Promise<{ snap: Snapshot; close: () => void }>((resolve, reject) => {
    let snap: Snapshot | null = null;
    const fail = (e: Error) => (close(), reject(e));
    const close = hostStream(
      { verb: "term.subscribe", args: { managerId: id } },
      {
        onEvent: (e) => (snap ? h.event(e) : e.type === "pty.snapshot" && resolve({ snap: (snap = e), close: () => close() })),
        onError: (e) => (snap ? h.error(e) : fail(e)),
        onClose: () => (snap ? h.close() : fail(new HostDownError("host closed the connection before the terminal snapshot"))),
      },
    );
  });
}

/** Streams the terminal to this tty until detach, exit or host loss; always restores the tty. Resolves with the exit code. */
async function view(id: string, io: AttachIO, take: boolean): Promise<number> {
  let ended = false;
  let raw = false;
  let finish: (code: number, line?: string, release?: boolean) => void = () => {};
  const restore = () => raw && ((raw = false), io.setRaw(false));
  const guard = <A extends unknown[]>(fn: (...a: A) => void) => (...a: A) => {
    try {
      fn(...a);
    } catch (err) {
      finish(1, `attach failed: ${errText(err)}`, false);
    }
  };
  const done = new Promise<number>((resolve) => {
    finish = (code, line, release = true) => {
      if (ended) return;
      ended = true;
      restore();
      closeStream();
      void (async () => {
        if (release) await call("term.keyboard", { managerId: id, take: false }).catch((e) => io.err(`release keyboard failed: ${errText(e)}\n`));
        if (line) (code === 0 ? io.out : io.err)(`${line}\n`);
        resolve(code);
      })();
    };
  });
  let closeStream = () => {};
  try {
    const handlers = {
      event: guard((e: HostEvent) => {
        if (e.type === "pty") io.out(Buffer.from(e.data, "base64"));
        else if (e.type === "pty.exit") finish(FAILED_EXITS.has(e.reason) ? 1 : 0, `terminal ended (${e.reason})`, false);
      }),
      error: (e: Error) => finish(1, `host: ${e.message}`, false),
      close: () => finish(1, "host closed the connection", false),
    };
    // 409 = no live terminal (suspended): taking the keyboard resumes it, then subscribe again.
    const sub = await subscribe(id, handlers).catch(async (err) => {
      if (!(err instanceof HostCallError && err.status === 409)) throw err;
      await call("term.keyboard", { managerId: id, take: true });
      return subscribe(id, handlers);
    });
    closeStream = sub.close;
    const held = sub.snap.keyboard;
    if (held && held !== BY && !take) return finish(1, `keyboard held by ${held}; use --take to take it`, false), await done;
    await call("term.keyboard", { managerId: id, take: true });
    io.out(Buffer.from(sub.snap.data, "base64"));
    // A same-size resize does not redraw (spike S2): nudge one column narrower, then the real size.
    const { cols, rows } = io.size();
    for (const c of [Math.max(1, cols - 1), cols]) await call("term.resize", { managerId: id, cols: c, rows });
    let queue: Promise<unknown> = Promise.resolve();
    const send = (fn: () => Promise<unknown>) =>
      (queue = queue.then(fn).catch((e) => finish(1, e?.message?.startsWith("keyboard held by") ? `${e.message}; use --take to take it` : `host: ${errText(e)}`, false)));
    io.onInput(guard((bytes) => {
      const at = bytes.indexOf(DETACH_BYTE);
      const head = at < 0 ? bytes : bytes.subarray(0, at);
      if (head.length) send(() => call("term.input", { managerId: id, data: b64(head) }));
      if (at >= 0) queue.then(() => finish(0, `detached; reattach with claude-manager attach ${id}`));
    }));
    io.onResize(guard(() => send(() => call("term.resize", { managerId: id, ...io.size() }))));
    io.onSignal(() => finish(EXIT_SIGNAL, "interrupted"));
    io.setRaw((raw = true));
    return await done;
  } finally {
    restore();
    closeStream();
  }
}

/** Runs `attach`: checks the host and the mode, then streams. Returns the exit code. */
export async function attachManager(args: string[], deps: AttachDeps = {}): Promise<number> {
  const { values, positionals } = parseArgs({ args, options: { switch: { type: "boolean", default: false }, take: { type: "boolean", default: false } }, allowPositionals: true });
  const id = positionals[0];
  if (!id || positionals.length > 1) throw new CliError(`attach takes exactly one manager id\n${USAGE}`);
  const io = deps.io ?? terminalIO();
  try {
    await (deps.ensure ?? ensureHost)({ allowStart: true, explicit: true });
    const { manager } = await hostCall<HostResult<"status">>({ verb: "status", args: { managerId: id } });
    if (manager.mode === "chat") {
      if (!values.switch) {
        if (!io.canAsk) return io.err(`manager ${id} runs in chat mode; switch it with: claude-manager attach ${id} --switch\n`), 1;
        const reply = (await io.ask("Switch to terminal mode? [y/N] ")).trim().toLowerCase();
        if (reply !== "y" && reply !== "yes") return io.err("not switched\n"), 1;
      }
      await call("mode", { managerId: id, mode: "terminal" });
    }
    return await view(id, io, values.take);
  } catch (err) {
    if (!(err instanceof HostDownError || err instanceof HostCallError)) throw err;
    io.err(`cannot attach to manager ${id}: ${err.message}\n`);
    return 1;
  } finally {
    io.close?.();
  }
}

export const attachCommand: Command = {
  name: "attach",
  summary: "Attach this terminal to a manager running in terminal mode (Ctrl-] detaches)",
  usage: USAGE,
  run: (args) => attachManager(args),
};
