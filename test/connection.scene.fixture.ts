import type { ConnSwitchEvent } from "../src/claude/connections.types.ts";
import { ConnectionFailover, type ChatRefusals } from "../src/host/connection.failover.ts";
import type { FailoverDeps, FailoverRegistry } from "../src/host/connection.types.ts";
import type { ManagerRecord, TurnError } from "../src/host/host.types.ts";
import type { MemPort } from "./connection.port.fixture.ts";

// test-only: the failover controller against a scripted registry and hand-driven timers (no processes).

export const T0 = Date.parse("2026-12-12T10:00:00Z"); // test-only
export const TOKENS = { a: "sk-unit-token-AA", b: "sk-unit-token-BB" }; // test-only
export const r401 = { type: "message", msgId: "x", text: "Invalid API key", toolUses: [], error: "authentication_failed" }; // test-only
/** A 429 whose announced delay is over the longest stay (RATE_STAY_MAX_MS): one the failover moves on. */
export const r429 = { type: "retry", attempt: 2, max: 10, delayMs: 90_000, error: "rate_limit", status: 429 }; // test-only

export function scene(port: MemPort, n: number, o: { mode?: "chat" | "terminal"; source?: "list" | "env" | "settings:project"; probe?: FailoverDeps["probe"]; extraAvoid?: FailoverDeps["extraAvoid"]; chats?: ChatRefusals } = {}) {
  const clock = { t: T0 };
  const timers: { fn: () => void; at: number; live: boolean }[] = [];
  const recs: ManagerRecord[] = Array.from({ length: n }, (_, i) => ({
    id: `m${i}`, cwd: "/p", projectKey: "k", brainKey: "k", agent: "manager", mode: o.mode ?? "chat", pinned: true, status: "working", transcriptPath: "/t",
    createdAt: "x", lastEventAt: null, pid: 100 + i, exit: null, restarts: [],
    conn: { id: port.entries[0]!.id, name: port.entries[0]!.name, fp: port.fp(port.entries[0]!), source: o.source ?? "list", at: "x" },
  }));
  const calls: string[] = [];
  const turns = new Map<string, { ok: boolean; error?: TurnError }>();
  let inFlight = 0;
  let maxInFlight = 0;
  const pending: (() => void)[] = [];
  /** The uuid the turn results' automatic resend wrote, per manager (its own result carries it). */
  const resent = new Map<string, string>();
  const work = (what: string, id: string) => {
    calls.push(`${what} ${id}`);
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    return new Promise<void>((res) => pending.push(() => {
      inFlight--;
      const r = recs.find((m) => m.id === id)!;
      const e = port.pick(new Date(clock.t)).entry;
      Object.assign(r, { pid: 1, exit: null, conn: { ...r.conn!, id: e?.id ?? null, ...(e ? { name: e.name, fp: port.fp(e) } : {}) } });
      res();
    }));
  };
  /** As the real registry: a chat with no child can't be started when no connection is usable. */
  const spawnable = (id: string) => {
    if (recs.find((m) => m.id === id)!.pid === null && !port.pick(new Date(clock.t), { tryExhausted: true }).entry) throw new Error("no Claude connection is usable");
  };
  const registry: FailoverRegistry = {
    list: () => recs.map((r) => ({ ...r })),
    stop: async (id, reason) => {
      calls.push(`stop ${id} ${reason}`);
      Object.assign(recs.find((m) => m.id === id)!, { pid: null, exit: { code: 0, signal: null, at: "x", reason } });
      return recs.find((m) => m.id === id)!;
    },
    stopWhenQuiet: async (id, reason) => {
      calls.push(`stop-quiet ${id} ${reason}`);
      Object.assign(recs.find((m) => m.id === id)!, { pid: null, exit: { code: 0, signal: null, at: "x", reason } });
      return true;
    },
    recordExit: (id, p) => {
      const r = recs.find((m) => m.id === id)!;
      return Object.assign(r, { exit: p.exit, note: p.note });
    },
    sendNote: async (id) => (spawnable(id), work("note", id)),
    resendTurn: async (id, uuid) => (spawnable(id), uuid && resent.set(id, uuid), work("resend", id).then(() => true)),
    lastTurnUuid: (id) => `turn-${id}`,
    childStderr: () => "",
    noteTurn: (id, r) => void turns.set(id, r.ok ? { ok: true } : { ok: false, error: r.error }),
    workerControl: () => ({ workers: { list: () => [] } }) as never,
  };
  const announced: ConnSwitchEvent[] = [];
  const notes: string[] = [];
  const f = new ConnectionFailover({
    registry, port, log: (l) => void notes.push(l), notify: (t) => void notes.push(t), announce: (e) => void announced.push(e), now: () => clock.t, random: () => 0.5, probe: o.probe, extraAvoid: o.extraAvoid, chats: o.chats,
    timers: { set: (fn, ms) => (timers.push({ fn, at: clock.t + ms, live: true }), timers.length - 1), clear: (h) => void (timers[h as number]!.live = false) },
  });
  const ev = (id: string, e: object) => f.onEvent({ type: "ev", managerId: id, ev: e });
  const flush = () => new Promise((r) => setTimeout(r, 0));
  /** Moves the clock on by `ms` and runs every timer due by then. */
  const advance = async (ms: number) => {
    clock.t += ms;
    for (const t of timers) if (t.live && t.at <= clock.t) (t.live = false, t.fn());
    await flush();
  };
  const finishAll = async () => {
    while (pending.length) (pending.shift()!(), await flush());
  };
  return { f, recs, calls, turns, announced, notes, ev, advance, flush, finishAll, maxInFlight: () => maxInFlight, timers, clock, resent };
}
