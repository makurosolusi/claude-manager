import { APPROVAL_TIMEOUT_MIN } from "../config/config.managers.limits.ts";
import { CLAUDE_UPDATE_TIMEOUT_MS, VERSION_TIMEOUT_MS } from "./claude.update.ts";
import { SET_MODEL_ACK_MS, STOP_TASK_ACK_MS } from "./chat.process.ts";
import { driveHostWaitMs, type DriveArgs } from "./drive.types.ts";
import { hostSockPath } from "./host.paths.ts";
import { connectFailed, connectHost, HostCallError, hostCallOnce, HostDownError, parseWire, wasRefused } from "./host.once.ts";
import type { HostSock } from "./host.pipe.ts";
import { lineReader, OUTBOX_MAX_BYTES, socketWriter } from "./host.socket.io.ts";
import { restartingNow } from "./host.restart.files.ts";
import type { HostCall, HostEvent, HostVerb, HostWireMessage, PingResult } from "./host.types.ts";

export { HostCallError, HostDownError };

export const HOST_CALL_TIMEOUT_MS = 5000;

/** Re-check: the version read and its retry, then the other installs read (in parallel) with theirs. */
const CLAUDE_RECHECK_TIMEOUT_MS = VERSION_TIMEOUT_MS * 4;
/**
 * `claude.update`: the updater, then the host's own version read and the other installs' reads (each with a retry); the
 * full re-check after it runs in the background. Below the remote ssh budget (claude.remotes.ts) and Bun's 255 s idle cut.
 */
export const CLAUDE_UPDATE_CALL_MS = CLAUDE_UPDATE_TIMEOUT_MS + VERSION_TIMEOUT_MS * 4;

const STOP_TIMEOUT_MS = 20_000; // stop and forget wait for the child to exit (SIGINT, then SIGTERM)
const SPAWN_TIMEOUT_MS = 10_000; // start, recover and continue spawn a child and probe it
const SEND_TIMEOUT_MS = 15_000; // a send to a suspended manager restores the vault copy and spawns first
const WORKERS_CONTROL_MARGIN_MS = 5_000;
/** `changes.undo` snapshots a project before and after it restores files, which takes a while on a big tree. */
export const UNDO_TIMEOUT_MS = 60_000;
/** `workers.control`: the stop_task ack wait (parallel in all mode), then the fallback TaskStop turn (a send), plus a margin. */
const WORKERS_CONTROL_TIMEOUT_MS = STOP_TASK_ACK_MS + SEND_TIMEOUT_MS + WORKERS_CONTROL_MARGIN_MS;
/**
 * `approval.request` waits for the owner: `APPROVAL_TIMEOUT_MIN` plus a margin. The PTY hook passes its own
 * shorter timeout; this default only keeps other callers from giving up before the host's timeout deny.
 */
const APPROVAL_REQUEST_TIMEOUT_MS = (APPROVAL_TIMEOUT_MIN + 1) * 60_000;
/** `model`: the host waits up to `SET_MODEL_ACK_MS` for the child's set_model ack, so its own 503 must beat our timeout. */
const MODEL_TIMEOUT_MS = SET_MODEL_ACK_MS + 5_000;

/** `telegram.photo` and `telegram.video` upload up to 50 MB (sendPhoto, then a sendDocument retry) before it answers. */
const TELEGRAM_PHOTO_TIMEOUT_MS = 100_000;
/** `telegram.nodes.link|unlink`: one ssh call per remote, in parallel, each up to 30 s, plus a margin. */
const TELEGRAM_NODES_TIMEOUT_MS = 60_000;

/** `takeBack` waits for a turn being written, then up to `CANCEL_MESSAGE_ACK_MS` for Claude Code's answer. */
const TAKE_BACK_TIMEOUT_MS = 15_000;

/** `tools.run` and `tools.test` last up to 600 s (a tool's `timeoutS`, a whole test), plus a margin. */
const TOOL_RUN_TIMEOUT_MS = 610_000;

/** `questions.ask` may re-encode four large pictures first; giving up early would report a filed question as failed. */
const QUESTION_ASK_TIMEOUT_MS = 30_000;

/** Per-verb default for `hostCall`, for the verbs that outlast `HOST_CALL_TIMEOUT_MS`; `opts.timeoutMs` still wins. */
export const HOST_VERB_TIMEOUT_MS: Partial<Record<HostVerb, number>> = {
  stop: STOP_TIMEOUT_MS,
  forget: STOP_TIMEOUT_MS,
  continue: SPAWN_TIMEOUT_MS,
  start: SPAWN_TIMEOUT_MS,
  recover: SPAWN_TIMEOUT_MS,
  send: SEND_TIMEOUT_MS,
  takeBack: TAKE_BACK_TIMEOUT_MS,
  mode: STOP_TIMEOUT_MS + SPAWN_TIMEOUT_MS, // a switch stops the old child, then spawns the new one
  "term.keyboard": SPAWN_TIMEOUT_MS, // taking the keyboard of a suspended manager resumes (spawns) it
  "workers.control": WORKERS_CONTROL_TIMEOUT_MS,
  "approval.request": APPROVAL_REQUEST_TIMEOUT_MS,
  model: MODEL_TIMEOUT_MS,
  "changes.undo": UNDO_TIMEOUT_MS,
  "claude.update": CLAUDE_UPDATE_CALL_MS,
  "claude.recheck": CLAUDE_RECHECK_TIMEOUT_MS,
  "claude.newest.undo": CLAUDE_RECHECK_TIMEOUT_MS,
  "questions.ask": QUESTION_ASK_TIMEOUT_MS,
  "telegram.photo": TELEGRAM_PHOTO_TIMEOUT_MS,
  "telegram.video": TELEGRAM_PHOTO_TIMEOUT_MS,
  // Two files to copy, and ffmpeg alone may take 60 s on a video.
  "tasks.proof.add": 150_000,
  "telegram.nodes.link": TELEGRAM_NODES_TIMEOUT_MS,
  "telegram.nodes.unlink": TELEGRAM_NODES_TIMEOUT_MS,
  "tools.run": TOOL_RUN_TIMEOUT_MS,
  "tools.test": TOOL_RUN_TIMEOUT_MS,
  // grants.* stay on the plain default: config read + DB write, no child round trip.
};

export interface CallOptions {
  timeoutMs?: number;
  /** Defaults to `hostSockPath()`. */
  path?: string;
  /** Retry a refused connection for as long as a host restart is in flight (default true; probes like `ping` pass false). */
  gapRetry?: boolean;
}

/** Pause between connection attempts during a restart gap. */
const GAP_RETRY_POLL_MS = 250;

/**
 * One request/reply over a fresh connection. Typed results: `hostCall<HostResult<"ping">>({ verb: "ping", args: {} })`.
 * While a host restart is in flight (a fresh `restarting` marker, RESTARTING_STALE_MS), a refused connection is retried
 * until the new host answers, so MCP tools and hooks ride out the whole gap, a terminal's quiet-wait included.
 */
export async function hostCall<T = unknown>(req: HostCall, opts: CallOptions = {}): Promise<T> {
  for (;;) {
    try {
      return await hostCallOnce<T>(req, { timeoutMs: opts.timeoutMs ?? callTimeoutMs(req), path: opts.path });
    } catch (err) {
      if (opts.gapRetry === false || !wasRefused(err) || !restartingNow()) throw err;
    }
    await Bun.sleep(GAP_RETRY_POLL_MS);
  }
}

/** The default wait for `req`: `ui.drive` waits as long as the host does for its args (a plan waits for the owner's Run), else the verb's. */
export function callTimeoutMs(req: HostCall): number {
  if (req.verb === "ui.drive") return driveHostWaitMs(req.args as DriveArgs);
  return HOST_VERB_TIMEOUT_MS[req.verb] ?? HOST_CALL_TIMEOUT_MS;
}

/** `ping`, or null when the host is down. Any other failure throws. */
export async function pingHost(opts: CallOptions = {}): Promise<PingResult | null> {
  try {
    return await hostCall<PingResult>({ verb: "ping", args: {} }, { gapRetry: false, ...opts });
  } catch (err) {
    if (err instanceof HostDownError) return null;
    throw err;
  }
}

export interface SubscribeOptions {
  path?: string;
  /** Connect failure, error reply or bad line. Default: printed to stderr. */
  onError?(err: Error): void;
  /** The connection ended (host stopped, or we unsubscribed). */
  onClose?(): void;
  /** `hostSubscribe` only: the owner does not see the chat through this, so his notifications still go out. */
  quiet?: boolean;
}

export interface StreamOptions extends Omit<SubscribeOptions, "quiet"> {
  onEvent(event: HostEvent): void;
}

/** Subscribes to one manager's events on a dedicated connection; returns the unsubscribe function (closes it). */
export function hostSubscribe(managerId: string, onEvent: (event: HostEvent) => void, { quiet, ...opts }: SubscribeOptions = {}): () => void {
  return hostStream({ verb: "subscribe", args: { managerId, ...(quiet ? { quiet } : {}) } }, { onEvent, ...opts });
}

/**
 * Sends one streaming verb (`subscribe`, `term.subscribe`) on a dedicated connection and feeds its pushed events to
 * `onEvent`; an error reply goes to `onError`. Returns the close function.
 */
export function hostStream(req: HostCall, opts: StreamOptions): () => void {
  const path = opts.path ?? hostSockPath();
  const { onEvent } = opts;
  const onError = opts.onError ?? ((err: Error) => console.error(`host ${req.verb}: ${err.message}`));
  let sock: HostSock<undefined> | undefined;
  let closed = false;
  const read = lineReader((line) => {
    let msg: HostWireMessage;
    try {
      msg = parseWire(line);
    } catch (err) {
      return onError(err as Error);
    }
    if (msg.type === "event") onEvent(msg.event);
    else if (!msg.ok) onError(new HostCallError(msg.error, msg.status, msg.code));
  }, OUTBOX_MAX_BYTES);
  let writer: ReturnType<typeof socketWriter> | undefined;
  connectHost(path, {
    open(s) {
      sock = s;
      if (closed) return void s.end();
      writer = socketWriter(s);
      writer.send({ id: crypto.randomUUID(), verb: req.verb, args: req.args });
    },
    data(s, chunk) {
      if (read(chunk)) return;
      onError(new Error(`host event for "${req.verb}" is over the line limit`));
      s.end();
    },
    drain() {
      writer?.flush();
    },
    close() {
      opts.onClose?.();
    },
  }).catch((err: unknown) => onError(connectFailed(path, err)));
  return () => {
    closed = true;
    sock?.end();
  };
}
