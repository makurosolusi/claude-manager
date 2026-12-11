import type { Database } from "bun:sqlite";
import { sshArgv, KILL_GRACE_MS } from "./nodes.ssh.ts";
import { ingest, type IngestResult } from "./nodes.inbox.ts";
import { principalId } from "./nodes.db.ts";
import { cleanLine } from "./nodes.text.ts";
import { LINE_MAX_BYTES, SUPPORTED_PROTOCOLS, type Envelope } from "./nodes.types.ts";

/** Stream state of one node as the supervisor sees it. */
export type StreamState = "connecting" | "streaming" | "backoff" | "incompatible";
/** Public view of one supervised node. */
export interface NodeStreamState { name: string; state: StreamState; error: string | null; attempt: number }
/** The child process surface the supervisor needs; tests fake it. */
export interface StreamChild {
  stdin: { write(s: string): unknown };
  stdout: ReadableStream<Uint8Array>;
  stderr: ReadableStream<Uint8Array>;
  exited: Promise<number>;
  kill(sig?: NodeJS.Signals): void;
}
/** Timer seam: schedules `fn` once and returns its canceller. */
export type SetTimer = (fn: () => void, ms: number) => () => void;
export interface SupervisorDeps {
  db: Database;
  nodes(): { name: string; alias: string }[];
  spawn?: (argv: string[]) => StreamChild;
  now?: () => number;
  setTimer?: SetTimer;
  /** Jitter source in [0,1). */
  random?: () => number;
  log?: (line: string) => void;
  onIngest?: (node: string, res: IngestResult) => void;
  onState?: (node: string, state: StreamState, error: string | null) => void;
}

export const CONNECT_DEADLINE_MS = 20_000;
export const SILENCE_MS = 45_000;
export const BACKOFF_BASE_MS = 5_000;
export const BACKOFF_MAX_MS = 300_000;
export const JITTER = 0.2;
export const STABLE_MS = 60_000;
export const AUTH_RETRY_MS = 300_000;
export const TICK_MS = 10_000;
export const WAKE_GAP_MS = 30_000;
export const SEEN_WRITE_MS = 60_000;
const ERR_MAX = 300;
const STDERR_MAX = 4096;
const NO_NODES_CMD = /unknown command|command not found|not found/i;

const defaultSpawn = (argv: string[]): StreamChild => Bun.spawn(argv, { stdin: "pipe", stdout: "pipe", stderr: "pipe" }) as unknown as StreamChild;
const defaultSetTimer: SetTimer = (fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); };

interface Entry {
  name: string; alias: string; state: StreamState; error: string | null; attempt: number; gen: number;
  child?: StreamChild; cancel: (() => void)[]; streamingAt: number | null; seenWrittenAt: number; envelopes: number;
}

/** Keeps one `nodes outbox --follow` ssh stream per node, reconnecting with backoff and after a laptop sleep. */
export function startSupervisor(d: SupervisorDeps): { dispose(): void; states(): NodeStreamState[] } {
  const spawn = d.spawn ?? defaultSpawn;
  const now = d.now ?? Date.now;
  const setTimer = d.setTimer ?? defaultSetTimer;
  const random = d.random ?? Math.random;
  const log = d.log ?? (() => {});
  const entries = new Map<string, Entry>();
  /** Pending KILLs (TERM already sent); each cancels its own timer. */
  const killTimers = new Set<() => void>();
  let disposed = false;
  let lastTick = now();
  let stopTick: () => void = () => {};

  const principal = principalId(d.db);

  function setState(e: Entry, state: StreamState, error: string | null = null): void {
    e.state = state;
    e.error = error;
    d.db.run("UPDATE nodes SET state=?, lastError=? WHERE name=?", [state, error, e.name]);
    d.onState?.(e.name, state, error);
  }

  function clearTimers(e: Entry): void { e.cancel.splice(0).forEach((c) => c()); }

  /** TERM now, KILL after the grace; the KILL timer is dropped once the child exits. */
  function killChild(e: Entry): void {
    const c = e.child;
    e.child = undefined;
    if (!c) return;
    try { c.kill("SIGTERM"); } catch (err) { log(`${e.name}: TERM failed: ${(err as Error).message}`); }
    let cancel = () => {};
    const hardKill = () => { cancel(); killTimers.delete(hardKill); try { c.kill("SIGKILL"); } catch (err) { log(`${e.name}: KILL failed: ${(err as Error).message}`); } };
    cancel = setTimer(hardKill, KILL_GRACE_MS);
    killTimers.add(hardKill);
    const done = () => { cancel(); killTimers.delete(hardKill); };
    void c.exited.then(done, done);
  }

  function backoffDelay(attempt: number): number {
    const base = Math.min(BACKOFF_BASE_MS * 2 ** attempt, BACKOFF_MAX_MS);
    return Math.round(base * (1 - JITTER + 2 * JITTER * random()));
  }

  /** Ends the current attempt (if `gen` is still current) and schedules the next connect. */
  function fail(e: Entry, gen: number, reason: string, opts: { fixedMs?: number; incompatible?: boolean } = {}): void {
    if (disposed || e.gen !== gen) return;
    e.gen++;
    const wasStable = e.streamingAt !== null && now() - e.streamingAt >= STABLE_MS;
    e.streamingAt = null;
    clearTimers(e);
    killChild(e);
    const msg = cleanLine(reason, ERR_MAX);
    if (opts.incompatible) { setState(e, "incompatible", msg); log(`${e.name}: incompatible: ${msg}`); return; }
    if (wasStable) e.attempt = 0;
    const delay = opts.fixedMs ?? backoffDelay(e.attempt);
    if (opts.fixedMs === undefined) e.attempt++;
    setState(e, "backoff", msg);
    log(`${e.name}: retry in ${Math.round(delay / 1000)}s: ${msg}`);
    e.cancel.push(setTimer(() => connect(e), delay));
  }

  function onEnvelope(e: Entry, gen: number, env: Envelope): void {
    const t = now();
    const first = e.envelopes++ === 0;
    // A bare heartbeat (no items, no reset/gap) on an already-ingested stream only proves liveness.
    const heartbeat = !first && Array.isArray(env.items) && env.items.length === 0 && !env.reset && !env.gap && SUPPORTED_PROTOCOLS.includes(env.protocol);
    if (heartbeat) {
      if (t - e.seenWrittenAt >= SEEN_WRITE_MS) { d.db.run("UPDATE nodes SET lastSeenAt=? WHERE name=?", [t, e.name]); e.seenWrittenAt = t; }
    } else {
      let res: IngestResult;
      try {
        res = ingest(d.db, e.name, env, t);
      } catch (err) {
        const unsupported = !SUPPORTED_PROTOCOLS.includes(env.protocol);
        fail(e, gen, `ingest failed: ${(err as Error).message}`, { incompatible: unsupported });
        return;
      }
      e.seenWrittenAt = t;
      d.onIngest?.(e.name, res);
      try { e.child?.stdin.write(`${JSON.stringify({ ack: res.cursor })}\n`); } catch (err) { log(`${e.name}: ack write failed: ${(err as Error).message}`); }
    }
    if (e.state === "connecting") { e.streamingAt = t; setState(e, "streaming"); }
    clearTimers(e);
    e.cancel.push(setTimer(() => fail(e, gen, `no data for ${SILENCE_MS / 1000}s`), SILENCE_MS));
  }

  async function pump(e: Entry, gen: number, stream: ReadableStream<Uint8Array>): Promise<void> {
    const dec = new TextDecoder();
    let buf = "";
    const reader = stream.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (e.gen !== gen) return;
        if (done) return;
        buf += dec.decode(value, { stream: true });
        for (let nl = buf.indexOf("\n"); nl >= 0; nl = buf.indexOf("\n")) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (Buffer.byteLength(line) > LINE_MAX_BYTES) return fail(e, gen, `line over ${LINE_MAX_BYTES} bytes`);
          if (!line) continue;
          let env: Envelope;
          try {
            env = JSON.parse(line) as Envelope;
            if (env === null || typeof env !== "object" || Array.isArray(env)) throw new Error("not an object");
          } catch (err) {
            return fail(e, gen, `bad line from node: ${(err as Error).message}`);
          }
          onEnvelope(e, gen, env);
          if (e.gen !== gen) return;
        }
        if (buf.length > LINE_MAX_BYTES) return fail(e, gen, `line over ${LINE_MAX_BYTES} bytes`);
      }
    } catch (err) {
      fail(e, gen, `read error: ${(err as Error).message}`);
    } finally {
      reader.releaseLock?.();
    }
  }

  async function slurp(stream: ReadableStream<Uint8Array>): Promise<string> {
    let out = "";
    const dec = new TextDecoder();
    try {
      const reader = stream.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (out.length < STDERR_MAX) out += dec.decode(value, { stream: true });
      }
    } catch (err) {
      log(`stderr read failed: ${(err as Error).message}`);
    }
    return out.slice(0, STDERR_MAX);
  }

  function connect(e: Entry): void {
    if (disposed) return;
    const gen = ++e.gen;
    clearTimers(e);
    e.envelopes = 0;
    const row = d.db.query<{ cursor: number; instanceId: string | null }, [string]>("SELECT cursor, instanceId FROM nodes WHERE name=?").get(e.name);
    if (!row) return; // removed between rescans
    setState(e, "connecting");
    const remote = ["nodes", "outbox", "--follow", "--json", "--since", String(row.cursor), ...(row.instanceId ? ["--instance", row.instanceId] : []), "--principal", principal];
    let child: StreamChild;
    try {
      child = spawn(sshArgv(e.alias, remote));
    } catch (err) {
      return fail(e, gen, `could not start ssh for ${e.alias}: ${(err as Error).message}`);
    }
    e.child = child;
    e.cancel.push(setTimer(() => fail(e, gen, `no valid envelope within ${CONNECT_DEADLINE_MS / 1000}s`), CONNECT_DEADLINE_MS));
    const errText = slurp(child.stderr);
    void pump(e, gen, child.stdout);
    child.exited.then(async (code) => {
      if (e.gen !== gen) return;
      const err = (await errText).trim();
      const last = err.split("\n").filter(Boolean).pop() ?? "";
      if (code === 255 && /Permission denied/i.test(err)) return fail(e, gen, "ssh authentication failed (is the key loaded?)", { fixedMs: AUTH_RETRY_MS });
      if (e.envelopes === 0 && code !== 0 && code !== 255 && NO_NODES_CMD.test(err)) return fail(e, gen, `node has no nodes command: ${last}`, { incompatible: true });
      fail(e, gen, `stream ended (exit ${code})${last ? `: ${last}` : ""}`);
    }, (err: Error) => fail(e, gen, `ssh process error: ${err.message}`));
  }

  function drop(e: Entry): void {
    e.gen++;
    clearTimers(e);
    killChild(e);
    entries.delete(e.name);
  }

  function scan(): void {
    const live = new Map(d.nodes().map((n) => [n.name, n]));
    for (const e of [...entries.values()]) if (!live.has(e.name)) drop(e);
    for (const n of live.values()) {
      const e = entries.get(n.name);
      if (!e) { const fresh: Entry = { name: n.name, alias: n.alias, state: "connecting", error: null, attempt: 0, gen: 0, cancel: [], streamingAt: null, seenWrittenAt: 0, envelopes: 0 }; entries.set(n.name, fresh); connect(fresh); continue; }
      const dbState = d.db.query<{ state: string }, [string]>("SELECT state FROM nodes WHERE name=?").get(n.name)?.state;
      // incompatible is final until restart or re-add; a re-add resets the row's state, so retry then
      if (e.state === "incompatible" && dbState !== "incompatible") { e.attempt = 0; connect(e); }
      else if (e.alias !== n.alias) { e.alias = n.alias; e.attempt = 0; clearTimers(e); killChild(e); connect(e); }
    }
  }

  function tick(): void {
    if (disposed) return;
    const t = now();
    const slept = t - lastTick > WAKE_GAP_MS;
    lastTick = t;
    if (slept) {
      log("wake detected: reconnecting all streams");
      for (const e of entries.values()) {
        if (e.state === "incompatible") continue;
        e.attempt = 0;
        e.streamingAt = null;
        clearTimers(e);
        killChild(e);
        connect(e);
      }
    }
    scan();
    stopTick = setTimer(tick, TICK_MS);
  }

  scan();
  stopTick = setTimer(tick, TICK_MS);

  return {
    states: () => [...entries.values()].map((e) => ({ name: e.name, state: e.state, error: e.error, attempt: e.attempt })),
    dispose() {
      disposed = true;
      stopTick();
      for (const e of entries.values()) { e.gen++; clearTimers(e); killChild(e); }
      entries.clear();
      // No grace on dispose: a pending KILL timer would die with the host and leave the ssh child behind.
      for (const hardKill of [...killTimers]) hardKill();
    },
  };
}
