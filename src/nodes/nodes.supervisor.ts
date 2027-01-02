import type { Database } from "bun:sqlite";
import { sshArgv } from "./nodes.ssh.ts";
import { childKiller, startTicker, type SetTimer } from "./nodes.child.ts";
import { filedSince, ingest, markFiled, type IngestResult } from "./nodes.inbox.ts";
import { principalId } from "./nodes.db.ts";
import type { LinkPeer, OpenLink } from "../messages/messages.apps.ts";
import { cleanLine } from "./nodes.text.ts";
import { BATCH_MAX, LINE_MAX_BYTES, SUPPORTED_PROTOCOLS, TOOK_MAX, TOOK_REPEAT_MS, type Envelope } from "./nodes.types.ts";
import {
  AUTH_RETRY_MS, backoffDelay, CONNECT_DEADLINE_MS, defaultSetTimer, defaultSpawn, ERR_MAX, lastLine, NO_NODES_CMD, parseEnvelope, SEEN_WRITE_MS,
  SILENCE_MS, slurp, STABLE_MS, TICK_MS, WAKE_GAP_MS,
} from "./nodes.supervisor.stream.ts";

export * from "./nodes.supervisor.stream.ts";
export type { SetTimer } from "./nodes.child.ts";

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
export interface SupervisorDeps {
  db: Database;
  nodes(): { name: string; alias: string }[];
  spawn?: (argv: string[]) => StreamChild;
  now?: () => number;
  setTimer?: SetTimer;
  /** Jitter source in [0,1). */
  random?: () => number;
  log?: (line: string) => void;
  /** Whether this principal's Central speaks for its nodes (null = Telegram still starting); absent = nodes are not told. */
  centralSpeaks?: () => boolean | null;
  /** The host's hub: one link per connection that answered, for the LinkFrames of both directions. */
  link?: OpenLink;
  /** Returns the ids of the handed-over rows it filed here; the node is told it need not send those. */
  onIngest?: (node: string, res: IngestResult) => string[] | void;
  onState?: (node: string, state: StreamState, error: string | null) => void;
}

interface Entry {
  name: string; alias: string; state: StreamState; error: string | null; attempt: number; gen: number;
  child?: StreamChild; cancel: (() => void)[]; streamingAt: number | null; seenWrittenAt: number; envelopes: number;
  /** What this connection was last told about the Central; undefined = nothing yet. */
  central?: boolean | null;
  peer?: LinkPeer;
}

/** Keeps one `nodes outbox --follow` ssh stream per node, reconnecting with backoff and after a laptop sleep. */
export function startSupervisor(d: SupervisorDeps): { dispose(): void; states(): NodeStreamState[] } {
  const spawn = d.spawn ?? defaultSpawn;
  const now = d.now ?? Date.now;
  const setTimer = d.setTimer ?? defaultSetTimer;
  const random = d.random ?? Math.random;
  const log = d.log ?? (() => {});
  const entries = new Map<string, Entry>();
  const killer = childKiller(setTimer, log);
  let disposed = false;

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
    const peer = e.peer;
    e.peer = undefined;
    try { peer?.close(); } catch (err) { log(`${e.name}: link close failed: ${(err as Error).name}`); }
    const c = e.child;
    e.child = undefined;
    if (c) killer.kill(c, e.name);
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

  /** Writes `{"central":…}` first on a connection, then on change; an older node ignores the line. */
  function tellCentral(e: Entry): void {
    if (!d.centralSpeaks) return;
    try {
      const central = d.centralSpeaks();
      if (central === e.central) return;
      e.child?.stdin.write(`${JSON.stringify({ central })}\n`);
      e.central = central;
    } catch (err) {
      log(`${e.name}: could not tell it whether Central speaks: ${(err as Error).message}`);
    }
  }

  /** Writes `{"took":[…]}`; an older node ignores it. */
  function tellTook(e: Entry, ids: readonly string[]): void {
    try {
      for (let i = 0; i < ids.length; i += TOOK_MAX) e.child?.stdin.write(`${JSON.stringify({ took: ids.slice(i, i + TOOK_MAX) })}\n`);
    } catch (err) {
      log(`${e.name}: could not tell it which news was filed: ${(err as Error).message}`);
    }
  }

  /** On a new connection: the lately filed rows again, as the line may have been lost with the previous one. */
  function repeatTook(e: Entry, t: number): void {
    try {
      tellTook(e, filedSince(d.db, e.name, t - TOOK_REPEAT_MS));
    } catch (err) {
      log(`${e.name}: could not read which news was filed: ${(err as Error).message}`);
    }
  }

  /** Opens this connection's line to the hub; what it tells goes to this connection's child only. */
  function openLink(e: Entry): void {
    const child = e.child;
    try {
      e.peer = d.link?.(e.name, (frame) => {
        try {
          child?.stdin.write(`${JSON.stringify(frame)}\n`);
        } catch (err) {
          log(`${e.name}: link write failed: ${(err as Error).message}`);
        }
      });
    } catch (err) {
      // Only the error's class: a message could quote the numbers.
      log(`${e.name}: link open failed: ${(err as Error).name}`);
    }
  }

  function hearLink(e: Entry, { watch, badges, ears }: Envelope & { watch?: unknown; badges?: unknown; ears?: unknown }): void {
    if (watch === undefined && badges === undefined && ears === undefined) return;
    try { e.peer?.hear({ watch, badges, ...(ears !== undefined && { ears }) }); } catch (err) { log(`${e.name}: link hear failed: ${(err as Error).name}`); }
  }

  function onEnvelope(e: Entry, gen: number, env: Envelope): void {
    if (Array.isArray(env.items) && env.items.length > BATCH_MAX) return fail(e, gen, `envelope with ${env.items.length} items (max ${BATCH_MAX})`);
    const t = now();
    const first = e.envelopes++ === 0;
    // A bare heartbeat (no items, no reset/gap) on an already-ingested stream only proves liveness.
    const heartbeat = !first && Array.isArray(env.items) && env.items.length === 0 && !env.reset && !env.gap && SUPPORTED_PROTOCOLS.includes(env.protocol);
    if (heartbeat) {
      tellCentral(e);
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
      if (first) repeatTook(e, t);
      let filed: string[] = [];
      try { filed = d.onIngest?.(e.name, res) ?? []; } catch (err) { log(`${e.name}: ingest hook failed: ${(err as Error).message}`); }
      if (filed.length) {
        try { markFiled(d.db, e.name, filed, t); } catch (err) { log(`${e.name}: could not record the filed news: ${(err as Error).message}`); }
        tellTook(e, filed);
      }
      tellCentral(e);
      try { e.child?.stdin.write(`${JSON.stringify({ ack: res.cursor })}\n`); } catch (err) { log(`${e.name}: ack write failed: ${(err as Error).message}`); }
    }
    if (first) openLink(e);
    hearLink(e, env);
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
    e.central = undefined;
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

  function wake(): void {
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

  const stopTick = startTicker({ now, setTimer, log, label: "supervisor", intervalMs: TICK_MS, wakeGapMs: WAKE_GAP_MS, onWake: wake, onTick: scan });

  return {
    states: () => [...entries.values()].map((e) => ({ name: e.name, state: e.state, error: e.error, attempt: e.attempt })),
    dispose() {
      disposed = true;
      stopTick();
      for (const e of entries.values()) { e.gen++; clearTimers(e); killChild(e); }
      entries.clear();
      // No grace on dispose: a pending KILL timer would die with the host and leave the ssh child behind.
      killer.flush();
    },
  };
}
