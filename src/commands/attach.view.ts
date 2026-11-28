import { hostCall, HostCallError, HostDownError, hostStream } from "../host/host.client.ts";
import type { HostEvent } from "../host/host.types.ts";
import type { AttachIO } from "./attach.io.ts";

export const BY = "cli";
/** The host's per-call cap on `term.input` data (host.term.verbs.ts). */
export const INPUT_CHUNK_BYTES = 64 * 1024;
const DETACH_BYTE = 0x1d; // Ctrl-]: free in the TUI (spike S3)
const EXIT_SIGNAL = 130;
/** Exit reasons that mean the terminal child died on its own; owner stops and reaps are normal ends. */
const FAILED_EXITS = new Set(["crash", "crash-loop", "crash-unsafe", "startup-failed", "missing-transcript"]);

type Snapshot = Extract<HostEvent, { type: "pty.snapshot" }>;

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
export const call = (verb: "term.keyboard" | "term.input" | "term.resize" | "mode", args: Record<string, unknown>) =>
  hostCall({ verb, args: { ...args, by: BY } } as never);

/** `term.input` takes at most 64 KiB per call: a bigger paste goes out as several calls, in order. */
export function* inputChunks(bytes: Uint8Array): Generator<Uint8Array> {
  for (let at = 0; at < bytes.length; at += INPUT_CHUNK_BYTES) yield bytes.subarray(at, at + INPUT_CHUNK_BYTES);
}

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

/** Streams the terminal to this tty until detach, exit or host loss; always restores the tty and releases the keyboard. Resolves with the exit code. */
export async function view(id: string, io: AttachIO, take: boolean): Promise<number> {
  let ended = false;
  let raw = false;
  let took = false; // this attach took the keyboard and has not released it yet
  let finish: (code: number, line?: string, release?: boolean) => void = () => {};
  const restore = () => raw && ((raw = false), io.setRaw(false));
  const release = async () => {
    if (!took) return;
    took = false;
    await call("term.keyboard", { managerId: id, take: false }).catch((e) => io.err(`release keyboard failed: ${errText(e)}\n`));
  };
  const guard = <A extends unknown[]>(fn: (...a: A) => void) => (...a: A) => {
    try {
      fn(...a);
    } catch (err) {
      finish(1, `attach failed: ${errText(err)}`, false);
    }
  };
  const done = new Promise<number>((resolve) => {
    finish = (code, line, doRelease = true) => {
      if (ended) return;
      ended = true;
      if (!doRelease) took = false; // host gone or terminal ended: nothing left to release
      restore();
      closeStream();
      void (async () => {
        if (doRelease) await release();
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
    took = true;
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
      for (const chunk of inputChunks(head)) send(() => call("term.input", { managerId: id, data: b64(chunk) }));
      if (at >= 0) queue.then(() => finish(0, `detached; reattach with claude-manager attach ${id}`));
    }));
    io.onResize(guard(() => send(() => call("term.resize", { managerId: id, ...io.size() }))));
    io.onSignal(() => finish(EXIT_SIGNAL, "interrupted"));
    io.setRaw((raw = true));
    return await done;
  } finally {
    restore();
    // Before closing the stream: its close event would otherwise mark the host as gone and skip the release.
    await release(); // a failure after the take (a resize, a throw) must not leave the keyboard held
    closeStream();
  }
}
