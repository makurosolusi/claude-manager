import { connect, type Socket } from "node:net";
import { type Ran, runTool } from "../secrets/secrets.run.ts";
import { DESKTOP_BUNDLE_ID, desktopSocketPath } from "./desktop.install.ts";
import type { LookNumbers, NearBy, Reason } from "./desktop.types.ts";
import { DESKTOP_NAME } from "./desktop.name.ts";

// The dashboard's side of the helper socket (docs/plans/desktop-build-t2081.md, sections 3 and 11): each frame is a 4-byte
// big-endian length plus UTF-8 JSON. Connecting starts the helper (launchd socket activation). A call is never retried.
// `hello` answers only once the program at the other end is proven to be our helper; nothing else counts before that.

export const FRAME_MAX = 8 * 1024 * 1024;
// `probe` and `front` only look and are quick, but a busy Mac (builds and tests beside it) has held them for over 3 s.
export const CALL_TIMEOUT_MS = {
  hello: 3000, grants: 3000, "ask-grant": 3000, see: 5000, probe: 6000, act: 9000, frame: 3000, card: 2000, "card-close": 2000, stop: 1000, resume: 1000, quit: 1000,
  front: 6000, find: 5000, settle: 2000, cancel: 1000, release: 1000, place: 5000, screen: 9000, read: 9000, badges: 3000,
} as const;
export type HelperMethod = keyof typeof CALL_TIMEOUT_MS;

export type HelperEvent =
  | { ev: "owner" }
  | { ev: "stop" }
  | { ev: "screen"; locked: boolean }
  | { ev: "grants"; ax: boolean; screen: boolean }
  | { ev: "card"; ask: string; yes: boolean }
  | { ev: "gone" };

const NEAR_MAX = 8;

/** A refused or failed call; `typed` is how many characters were typed before it stopped. */
export class HelperError extends Error {
  readonly near?: NearBy[];
  /** A button or key went out, or may have. */
  readonly began?: true;
  /** The helper itself said so; without it no answer came. */
  readonly answered?: true;
  /** Of `away`: the program's own name. */
  readonly app?: string;
  /** Of `ambiguous`: the window was too large to be read whole. */
  readonly partly?: true;
  constructor(public code: Reason, message: string, public typed?: number, more: { near?: NearBy[]; began?: true; answered?: true; app?: string; partly?: true } = {}) {
    super(message);
    this.name = "HelperError";
    if (more.partly) this.partly = true;
    if (more.app) this.app = more.app;
    if (more.near) this.near = more.near;
    if (more.began) this.began = true;
    if (more.answered) this.answered = true;
  }
}

/** `near`, `began`, `partly` and `app` of a refusal; anything of another shape is left out. */
function moreOf(reply: Record<string, unknown>): { near?: NearBy[]; began?: true; partly?: true; app?: string } {
  const near = (Array.isArray(reply.near) ? reply.near : [])
    .filter((n) => typeof n?.kind === "string" && typeof n.name === "string")
    .slice(0, NEAR_MAX)
    .map((n): NearBy => {
      const texts = (["app", "bundleId", "at", "size"] as const).filter((k) => typeof n[k] === "string").map((k) => [k, n[k]]);
      return { kind: n.kind, name: n.name, ...Object.fromEntries(texts), ...(Number.isInteger(n.nth) ? { nth: n.nth } : {}) };
    });
  return { ...(near.length ? { near } : {}), ...(reply.began === true ? { began: true } : {}), ...(reply.partly === true ? { partly: true } : {}), ...(typeof reply.app === "string" ? { app: reply.app } : {}) };
}

/** `why` of an answer to `act`; anything not known here or of another shape is left out. Undefined: an older helper, or nothing of it can be read. */
export function lookNumbers(why: unknown): LookNumbers | undefined {
  const from = (why ?? {}) as Record<string, unknown>;
  const counts = (["looks", "blind", "longestMs", "gapMs", "changed", "hidden", "standing"] as const).filter((k) => Number.isSafeInteger(from[k]) && (from[k] as number) >= 0).map((k) => [k, from[k]]);
  const got: LookNumbers = {
    ...Object.fromEntries(counts), ...(typeof from.before === "boolean" ? { before: from.before } : {}),
    ...(ENDED.has(from.ended) ? { ended: from.ended as string } : {}),
  };
  return Object.keys(got).length ? got : undefined;
}
const ENDED = new Set<unknown>(["time", "proof-missing", "brake", "no-picture"]);

export interface Helper {
  /** The reply without `id` and `ok`. `timeoutMs` replaces the method's own limit. */
  call<T = Record<string, unknown>>(m: HelperMethod, fields?: Record<string, unknown>, timeoutMs?: number): Promise<T>;
  close(): void;
}

export interface ClientDeps {
  path?: string;
  timeouts?: Partial<Record<HelperMethod, number>>;
  /** The process at the other end; null when it cannot be told. */
  peerPid?: (socket: Socket) => number | null;
  run?: Run;
}

type Run = (cmd: string[], stdin?: string, timeoutMs?: number) => Promise<Ran>;

/** By its full path: folders the user can write to come first on the service's PATH. */
const CODESIGN = "/usr/bin/codesign";
/** codesign took up to 1.4 s when tried. */
const CODESIGN_TIMEOUT_MS = 5000;
const SOL_LOCAL = 0, LOCAL_PEERPID = 2, PID_BYTES = 4;

function loadGetsockopt() {
  const { dlopen, ptr } = require("bun:ffi") as typeof import("bun:ffi");
  const { getsockopt } = dlopen("libSystem.B.dylib", { getsockopt: { args: ["i32", "i32", "i32", "ptr", "ptr"], returns: "i32" } }).symbols;
  return (fd: number): number | null => {
    const pid = new Int32Array(1);
    const size = new Uint32Array([PID_BYTES]);
    return getsockopt(fd, SOL_LOCAL, LOCAL_PEERPID, ptr(pid), ptr(size)) === 0 && pid[0]! > 0 ? pid[0]! : null;
  };
}
let getsockoptPid: ReturnType<typeof loadGetsockopt> | undefined;

/** Right only after the first reply: until then macOS names launchd, which made the socket. */
export function realPeerPid(socket: Socket): number | null {
  const fd = (socket as { _handle?: { fd?: unknown } | null })._handle?.fd; // Bun has no public way to it
  if (typeof fd !== "number" || fd < 0) return null;
  return (getsockoptPid ??= loadGetsockopt())(fd);
}

const LEAF = /^designated => .*\bcertificate leaf = H"([0-9a-f]{40})"/m;
/** The certificate this program is signed with, read once per process (keyed by `run`, so each test has its own). */
const ownLeaves = new WeakMap<Run, Promise<string>>();

function ownLeaf(run: Run): Promise<string> {
  const known = ownLeaves.get(run);
  if (known) return known;
  const reading = (async () => {
    const r = await run([CODESIGN, "-d", "-r-", String(process.pid)], "", CODESIGN_TIMEOUT_MS);
    if (r.code !== 0 || r.killed) throw new Error(`cannot read the signature of this program: codesign ${r.killed ? "took too long" : `exit ${r.code}: ${r.err.trim()}`}`);
    const leaf = LEAF.exec(`${r.out}\n${r.err}`)?.[1];
    if (!leaf) throw new Error("this program is not signed with this Mac's certificate, so its helper cannot be told from another program");
    return leaf;
  })();
  ownLeaves.set(run, reading);
  reading.catch(() => ownLeaves.delete(run)); // a failure is told to the caller and read again next time
  return reading;
}

/** Throws unless process `pid` is the helper signed with our own certificate. */
async function assertOurHelper(pid: number, run: Run): Promise<void> {
  const rule = `identifier "${DESKTOP_BUNDLE_ID}" and certificate leaf = H"${await ownLeaf(run)}"`;
  const r = await run([CODESIGN, "-v", `-R=${rule}`, String(pid)], "", CODESIGN_TIMEOUT_MS);
  if (r.killed) throw new Error(`the check of process ${pid} took too long`);
  if (r.code !== 0) throw new Error(`process ${pid} is not our helper: codesign exit ${r.code}: ${r.err.trim()}`);
}

interface Pending {
  resolve: (reply: any) => void;
  reject: (err: HelperError) => void;
}

function isStop(body: string): boolean {
  try {
    return JSON.parse(body)?.ev === "stop";
  } catch {
    return false; // broken JSON is no Stop, and the connection ends anyway
  }
}

export function connectHelper(onEvent: (event: HelperEvent) => void, deps: ClientDeps = {}): Promise<Helper> {
  const path = deps.path ?? desktopSocketPath();
  const socket: Socket = connect(path);
  const pending = new Map<string, Pending>();
  let buffer = Buffer.alloc(0);
  let seq = 0;
  let closed = false;
  let closedWhy = "";
  const { peerPid = realPeerPid, run = runTool } = deps;
  /** The process that answered `hello`. */
  let peer: number | null = null;
  /** `peer` is proven to be our helper. */
  let proven = false;
  let greeting = false;
  /** Esc was pressed before `peer` was proven. */
  let stopHeard = false;

  const end = (why: string, dropped: boolean) => {
    if (closed) return;
    closed = true;
    closedWhy = why;
    socket.destroy();
    for (const p of pending.values()) p.reject(new HelperError("helper", why));
    pending.clear();
    if (dropped) onEvent({ ev: "gone" });
  };

  /** Takes the next whole frame; null when there is none yet, or the connection has ended. */
  const nextFrame = (): string | null => {
    if (closed || buffer.length < 4) return null;
    const length = buffer.readUInt32BE(0);
    if (length > FRAME_MAX) {
      end(`the ${DESKTOP_NAME} helper sent a frame of ${length} bytes, over the ${FRAME_MAX} limit`, true);
      return null;
    }
    if (buffer.length < 4 + length) return null;
    const body = buffer.toString("utf8", 4, 4 + length);
    buffer = buffer.subarray(4 + length);
    return body;
  };

  const receive = (body: string) => {
    if (peer !== null && peerPid(socket) !== peer) {
      // macOS names no process once the helper has exited. Of what a proven one sent last, only its Stop counts.
      for (let b: string | null = proven ? body : null; b !== null; b = nextFrame()) {
        if (!isStop(b)) continue;
        onEvent({ ev: "stop" });
        break;
      }
      return end(`another program answers at the ${DESKTOP_NAME} helper's socket`, true);
    }
    let msg: any;
    try {
      msg = JSON.parse(body);
    } catch (err) {
      return end(`the ${DESKTOP_NAME} helper sent broken JSON: ${(err as Error).message}`, true);
    }
    if (typeof msg?.ev === "string") {
      if (proven) onEvent(msg as HelperEvent);
      else if (msg.ev === "stop") stopHeard = true; // kept for the reply to hello; the helper counts an Esc as heard once that reply went out, or on `stop`
      return;
    }
    const id = String(msg?.id);
    const call = pending.get(id);
    if (!call) return; // a reply that came after its timeout
    pending.delete(id);
    const { id: _id, ok, ...reply } = msg;
    if (ok === true) call.resolve(reply);
    else call.reject(new HelperError(reply.code ?? "helper", reply.message ?? `the ${DESKTOP_NAME} helper refused`, reply.typed, { ...moreOf(reply), answered: true }));
  };

  socket.on("data", (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (let body = nextFrame(); body !== null; body = nextFrame()) receive(body);
  });

  const send = <T>(id: string, m: HelperMethod, fields: Record<string, unknown>, timeoutMs?: number): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      if (closed) return reject(new HelperError("helper", `${m}: the connection to the ${DESKTOP_NAME} helper is closed`));
      const body = Buffer.from(JSON.stringify({ ...fields, id, m }));
      if (body.length > FRAME_MAX) return reject(new HelperError("bad-input", `${m}: the request is over ${FRAME_MAX} bytes`));
      const timeout = timeoutMs ?? deps.timeouts?.[m] ?? CALL_TIMEOUT_MS[m];
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new HelperError("helper", `the ${DESKTOP_NAME} helper did not answer ${m} within ${timeout} ms`, undefined, m === "act" ? { began: true } : {}));
        // Ends what the helper still does. Its own failure changes nothing: this call has already failed. An unproven helper gets only `hello`.
        // Not for a picture or the badges: `cancel` would end the agent's action, which goes on beside them.
        if (m !== "cancel" && m !== "frame" && m !== "badges" && proven) send(String(++seq), "cancel", {}).catch(() => {});
      }, timeout);
      pending.set(id, {
        resolve: (reply) => (clearTimeout(timer), resolve(reply)),
        reject: (err) => (clearTimeout(timer), reject(err)),
      });
      const head = Buffer.alloc(4);
      head.writeUInt32BE(body.length);
      socket.write(Buffer.concat([head, body]));
    });

  /**
   * The first `hello`: its reply is passed on only after the proof, and a failed proof ends the connection. Only an Esc
   * counts without the proof: the helper tells it once, and a stranger's Esc makes nothing possible.
   */
  const greet = async <T>(fields: Record<string, unknown>): Promise<T> => {
    greeting = true;
    try {
      const reply = await send<Record<string, unknown>>(String(++seq), "hello", fields);
      if (reply.stopped === true) stopHeard = true;
      try {
        const pid = closed ? null : peerPid(socket);
        if (pid === null) throw new Error("the process at the other end is unknown");
        peer = pid;
        await assertOurHelper(pid, run);
        if (!closed && peerPid(socket) !== pid) throw new Error("it changed during the check");
      } catch (err) {
        end(`the ${DESKTOP_NAME} helper could not be proven to be ours: ${(err as Error).message}`, false);
      }
      if (closed) throw new HelperError("helper", closedWhy);
      proven = true;
      return (stopHeard ? { ...reply, stopped: true } : reply) as T;
    } catch (err) {
      if (stopHeard) onEvent({ ev: "stop" });
      throw err;
    } finally {
      greeting = false;
    }
  };

  const helper: Helper = {
    call<T>(m: HelperMethod, fields: Record<string, unknown> = {}, timeoutMs?: number): Promise<T> {
      if (proven || closed) return send<T>(String(++seq), m, fields, timeoutMs);
      if (m !== "hello" || greeting) return Promise.reject(new HelperError("helper", `${m}: the ${DESKTOP_NAME} helper is not proven to be ours yet`));
      return greet<T>(fields);
    },
    close: () => end(`the connection to the ${DESKTOP_NAME} helper was closed`, false),
  };

  return new Promise<Helper>((resolve, reject) => {
    let open = false;
    socket.on("connect", () => {
      open = true;
      resolve(helper);
    });
    socket.on("error", (err) => {
      if (open) return end(`the connection to the ${DESKTOP_NAME} helper failed: ${err.message}`, true);
      closed = true;
      reject(new HelperError("helper", `cannot connect to the ${DESKTOP_NAME} helper at ${path}: ${err.message}`));
    });
    socket.on("close", () => end(`the ${DESKTOP_NAME} helper closed the connection`, true));
  });
}
