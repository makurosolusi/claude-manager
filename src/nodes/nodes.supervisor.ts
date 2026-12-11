import type { Database } from "bun:sqlite";
import { sshArgv, KILL_GRACE_MS } from "./nodes.ssh.ts";
import { ingest, type IngestResult } from "./nodes.inbox.ts";
import { principalId } from "./nodes.db.ts";
import { cleanLine } from "./nodes.text.ts";
import { BATCH_MAX, LINE_MAX_BYTES, SUPPORTED_PROTOCOLS, type Envelope } from "./nodes.types.ts";
import {
  AUTH_RETRY_MS, backoffDelay, CONNECT_DEADLINE_MS, defaultSetTimer, defaultSpawn, ERR_MAX, lastLine, NO_NODES_CMD, parseEnvelope, SEEN_WRITE_MS,
  SILENCE_MS, slurp, STABLE_MS, TICK_MS, WAKE_GAP_MS,
} from "./nodes.supervisor.stream.ts";

export * from "./nodes.supervisor.stream.ts";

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
    // A busy or broken db must not stop the retry that follows a state change.
    try { d.db.run("UPDATE nodes SET state=?, lastError=? WHERE name=?", [state, error, e.name]); } catch (err) { log(`${e.name}: could not record state ${state}: ${(err as Error).message}`); }
    try { d.onState?.(e.name, state, error); } catch (err) { log(`${e.name}: state hook failed: ${(err as Error).message}`); }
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
    const delay = opts.fixedMs ?? backoffDelay(e.attempt, random);
    if (opts.fixedMs === undefined) e.attempt++;
    setState(e, "backoff", msg);
    log(`${e.name}: retry in ${Math.round(delay / 1000)}s: ${msg}`);
    e.cancel.push(setTimer(() => connect(e), delay));
  }

  function onEnvelope(e: Entry, gen: number, env: Envelope): void {
    if (Array.isArray(env.items) && env.items.length > BATCH_MAX) return fail(e, gen, `envelope with ${env.items.length} items (max ${BATCH_MAX})`);
    const t = now();
    const first = e.envelopes++ === 0;
    // A bare heartbeat (no items, no reset/gap) on an already-ingested stream only proves liveness.
    const heartbeat = !first && Array.isArray(env.items) && env.items.length === 0 && !env.reset && !env.gap && SUPPORTED_PROTOCOLS.includes(env.protocol);
    if (heartbeat) {
      if (t - e.seenWrittenAt >= SEEN_WRITE_MS) {
        try { d.db.run("UPDATE nodes SET lastSeenAt=? WHERE name=?", [t, e.name]); e.seenWrittenAt = t; } catch (err) { log(`${e.name}: could not record last seen: ${(err as Error).message}`); }
      }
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
      try { d.onIngest?.(e.name, res); } catch (err) { log(`${e.name}: ingest hook failed: ${(err as Error).message}`); }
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
            env = parseEnvelope(line);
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

  function connect(e: Entry): void {
    if (disposed) return;
    const gen = ++e.gen;
    clearTimers(e);
    e.envelopes = 0;
    let row: { cursor: number; instanceId: string | null } | null;
    try {
      row = d.db.query<{ cursor: number; instanceId: string | null }, [string]>("SELECT cursor, instanceId FROM nodes WHERE name=?").get(e.name);
    } catch (err) {
      log(`${e.name}: cannot read its cursor, retrying: ${(err as Error).message}`);
      e.cancel.push(setTimer(() => connect(e), TICK_MS));
      return;
    }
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
    const errText = slurp(child.stderr, log);
    void pump(e, gen, child.stdout);
    child.exited.then(async (code) => {
      if (e.gen !== gen) return;
      const err = (await errText).trim();
      const last = lastLine(err);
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
    try { tickBody(); } catch (err) { log(`supervisor tick failed: ${(err as Error).message}`); } finally { stopTick = setTimer(tick, TICK_MS); }
  }

  function tickBody(): void {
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
  }

  tick();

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
