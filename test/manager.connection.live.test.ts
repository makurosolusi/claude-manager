import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { ConnSwitchEvent } from "../src/claude/connections.types.ts";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { Approvals } from "../src/host/approvals.ts";
import { versionRestartNote } from "../src/host/claude.version.host.ts";
import { ConnectionFailover } from "../src/host/connection.failover.ts";
import type { HostEvent, ManagerRecord } from "../src/host/host.types.ts";
import { ManagerRegistry } from "../src/host/manager.registry.ts";
import { memPort, tokenEntry, type MemPort } from "./connection.port.fixture.ts";
import { projectIn } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Integration: real registry, a stand-in `claude` that calls a stub proxy with the picked token, and the failover.

const ctx = useTempHome();
const FAKE = join(import.meta.dir, "fixtures", "fake-claude-proxy.ts");
const TOKENS = { x: "sk-env-expired-XX", a: "sk-list-token-AA", b: "sk-list-token-BB", dead: "sk-list-rejected-DD" }; // test-only
const stops: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const s of stops.splice(0).reverse()) await s();
});

interface Seen { token: string; messages: string[] }

function world(o: { port: (url: string) => MemPort; replay?: boolean; rejected: string[]; env?: Record<string, string>; holdMs?: number }) {
  const seen: Seen[] = [];
  const server = Bun.serve({
    port: 0,
    fetch: async (req) => {
      const token = (req.headers.get("authorization") ?? "").replace(/^Bearer /, "");
      seen.push({ token, messages: ((await req.json()) as { messages: string[] }).messages });
      if (o.holdMs) await Bun.sleep(o.holdMs); // keeps the turn open (a busy chat)
      return o.rejected.includes(token) ? new Response("unauthorized", { status: 401 }) : Response.json({ ok: true });
    },
  });
  const url = `http://127.0.0.1:${server.port}`;
  const port = o.port(url);
  const store = join(ctx.home, "conv");
  mkdirSync(store, { recursive: true });
  const events: HostEvent[] = [];
  const announced: ConnSwitchEvent[] = [];
  const logs: string[] = [];
  let failover: ConnectionFailover | null = null;
  const reg = new ManagerRegistry({
    claudeBin: ["bun", FAKE], approvals: new Approvals({ timeoutMin: 0, audit: () => null }), settings: { ...MANAGERS_DEFAULTS },
    // The host's own env still holds an expired token and a base URL (the noc-1 case): a spawn must never use them.
    env: { PATH: process.env.PATH ?? "", FAKE_CONN_DIR: store, FAKE_CONN_REPLAY: o.replay === false ? "0" : "1", ANTHROPIC_AUTH_TOKEN: TOKENS.x, ANTHROPIC_BASE_URL: url, ...o.env },
    onEvent: (e) => (events.push(e), failover?.onEvent(e)), loadSnapshot: () => null, save: () => undefined, state: { version: 1, managers: [], pins: {} },
    log: (l) => void logs.push(l), findTranscript: (sid) => (existsSync(join(store, `${sid}.json`)) ? join(store, `${sid}.json`) : null),
  });
  reg.useConnections(port);
  failover = new ConnectionFailover({ registry: reg, port, notify: (t) => void logs.push(t), log: (l) => void logs.push(l), announce: (e) => void announced.push(e), random: () => 0 });
  stops.push(() => server.stop(true), () => reg.stopAll(), () => failover!.dispose());
  const rec = (id: string) => reg.list().find((m) => m.id === id)!;
  const until = async <T>(get: () => T | undefined | false, what: string, ms = 8000): Promise<T> => {
    for (const end = Date.now() + ms; ; await Bun.sleep(20)) {
      const v = get();
      if (v !== undefined && v !== false) return v;
      if (Date.now() > end) throw new Error(`no ${what} within ${ms} ms; log: ${logs.join(" | ")}`);
    }
  };
  /** How many requests to a token carried `text` (each request carries the whole conversation once). */
  const copies = (token: string, text: string) => seen.filter((s) => s.token === token).map((s) => s.messages.filter((m) => m.includes(text)).length);
  return { reg, port, seen, events, announced, logs, rec, until, copies, rejected: o.rejected };
}

const okTurn = (w: ReturnType<typeof world>, id: string, n = 1) => w.until(() => {
  const r = w.rec(id);
  return r.lastTurnOk === true && w.seen.filter((s) => s.token === TOKENS.b || s.token === TOKENS.a).length >= n && r;
}, "a good turn");

describe("failover on a rejected token (stub proxy answers 401)", () => {
  test("replay seen: the chat moves to the next entry with a note; the API sees exactly one copy of the user turn", async () => {
    const w = world({ port: (url) => memPort([tokenEntry("a", TOKENS.dead, { baseUrl: url }), tokenEntry("b", TOKENS.b, { baseUrl: url })]), rejected: [TOKENS.dead] });
    const m = await w.reg.start({ cwd: projectIn(ctx.home), prompt: "build the bridge" });
    const r = await okTurn(w, m.id);
    expect(r.conn).toMatchObject({ id: "b", source: "list" });
    const onB = w.seen.filter((s) => s.token === TOKENS.b);
    expect(onB.length).toBe(1);
    expect(w.copies(TOKENS.b, "build the bridge")).toEqual([1]);
    expect(onB[0]!.messages.at(-1)).toContain("Connection A was rejected; switched to B");
    expect(w.port.marks).toEqual([{ id: "a", failure: { kind: "rejected" } }]);
    expect(w.port.current).toBe("b");
    expect(w.announced.map((e) => [e.kind, e.from?.id, e.to?.id, e.cause])).toEqual([["dead", "a", "b", "401"]]);
    expect(r.exit?.reason).not.toBe("crash");
  });

  test("no replay: the same turn is sent once more on the next entry, once", async () => {
    const w = world({ replay: false, port: (url) => memPort([tokenEntry("a", TOKENS.dead, { baseUrl: url }), tokenEntry("b", TOKENS.b, { baseUrl: url })]), rejected: [TOKENS.dead] });
    const m = await w.reg.start({ cwd: projectIn(ctx.home), prompt: "paint the fence" });
    await okTurn(w, m.id);
    expect(w.copies(TOKENS.b, "paint the fence")).toEqual([1]);
    expect(w.seen.filter((s) => s.token === TOKENS.b).flatMap((s) => s.messages).some((t) => t.includes("[claude-manager]"))).toBe(false);
  });

  test("tokens never reach a log line, a notification or a history event", async () => {
    const w = world({ port: (url) => memPort([tokenEntry("a", TOKENS.dead, { baseUrl: url }), tokenEntry("b", TOKENS.b, { baseUrl: url })]), rejected: [TOKENS.dead] });
    const m = await w.reg.start({ cwd: projectIn(ctx.home), prompt: "hello" });
    await okTurn(w, m.id);
    const text = JSON.stringify([w.logs, w.announced, w.reg.list()]);
    for (const t of Object.values(TOKENS)) expect(text).not.toContain(t);
  });
});

describe("a single connection marked exhausted (the owner's 2026-12-14 deadlock)", () => {
  test("the owner's message tries one real call, gets through, and the good turn clears the mark", async () => {
    const w = world({ port: (url) => memPort([tokenEntry("a", TOKENS.a, { baseUrl: url })]), rejected: [] });
    w.port.health_.set("a", { fp: "fp-AA", status: "exhausted", until: new Date(Date.now() + 10 * 3_600_000).toISOString() });
    expect(w.port.pick(new Date()).entry).toBeNull(); // the mark alone would block every spawn
    const m = await w.reg.start({ cwd: projectIn(ctx.home), prompt: "are you there?", ownerTry: true });
    await w.until(() => w.rec(m.id).lastTurnOk === true, "the owner's turn");
    expect(w.copies(TOKENS.a, "are you there?")).toEqual([1]);
    expect(w.rec(m.id).conn).toMatchObject({ id: "a", source: "list" });
    expect(w.port.results).toEqual([{ id: "a", ok: true }]);
    expect(w.port.health(w.port.entries[0]!, new Date()).status).toBe("ok");
    expect(w.logs.some((l) => l.includes("trying A for the owner's message"))).toBe(true);
  });

  test("a stopped chat: an app or worker turn is still refused (409); the owner's send gets through and clears the mark", async () => {
    const w = world({ port: (url) => memPort([tokenEntry("a", TOKENS.a, { baseUrl: url })]), rejected: [] });
    const m = await w.reg.start({ cwd: projectIn(ctx.home), prompt: "one" });
    await w.until(() => w.rec(m.id).lastTurnOk === true, "the first turn");
    await w.reg.stop(m.id);
    w.port.health_.set("a", { fp: "fp-AA", status: "exhausted", until: new Date(Date.now() + 10 * 3_600_000).toISOString() });
    await expect(w.reg.send(m.id, "a worker report", crypto.randomUUID(), "app")).rejects.toThrow("exhausted");
    await expect(w.reg.send(m.id, "an agent's words", crypto.randomUUID(), "owner")).rejects.toThrow("exhausted"); // no owner channel flag
    expect(w.rec(m.id).pid).toBeNull();
    await w.reg.send(m.id, "back again?", crypto.randomUUID(), "owner", [], "owner", { ownerTry: true });
    await w.until(() => w.copies(TOKENS.a, "back again?").length > 0 && w.port.results.filter((r) => r.ok).length >= 2, "the owner's turn recorded");
    expect(w.port.health(w.port.entries[0]!, new Date()).status).toBe("ok");
  });

  test("a start without the owner flag (an agent's start or `run` inside Claude Code) is refused while exhausted", async () => {
    const w = world({ port: (url) => memPort([tokenEntry("a", TOKENS.a, { baseUrl: url })]), rejected: [] });
    w.port.health_.set("a", { fp: "fp-AA", status: "exhausted", until: new Date(Date.now() + 10 * 3_600_000).toISOString() });
    await expect(w.reg.start({ cwd: projectIn(ctx.home), prompt: "hi" })).rejects.toThrow("exhausted");
    expect(w.seen).toEqual([]);
  });
});

describe("the noc-1 case: the host env holds expired X, the saved list holds A", () => {
  test("a new spawn uses A, never the inherited X", async () => {
    const w = world({ port: (url) => memPort([tokenEntry("a", TOKENS.a, { baseUrl: url })]), rejected: [TOKENS.x] });
    const m = await w.reg.start({ cwd: projectIn(ctx.home), prompt: "status?" });
    await okTurn(w, m.id);
    expect(w.seen.map((s) => s.token)).toEqual([TOKENS.a]);
    expect(w.rec(m.id).conn).toMatchObject({ id: "a", source: "list" });
  });

  test("Bedrock routing kept from the host env is stamped honestly as env", async () => {
    const w = world({ env: { CLAUDE_CODE_USE_BEDROCK: "1" }, port: (url) => memPort([tokenEntry("a", TOKENS.a, { baseUrl: url })]), rejected: [] });
    const m = await w.reg.start({ cwd: projectIn(ctx.home), prompt: "hi" });
    expect(w.rec(m.id).conn).toMatchObject({ id: "a", source: "env" });
  });

  test("a live session on the old token gets 401 after the owner saved A: it swaps to A and reruns the turn, nothing marked", async () => {
    const w = world({ port: (url) => memPort([tokenEntry("a", TOKENS.x, { baseUrl: url })]), rejected: [TOKENS.x] });
    // The session started before the owner saved: its child runs on X (the list still held X then).
    w.rejected.splice(0); // first turn on X still worked
    const m = await w.reg.start({ cwd: projectIn(ctx.home), prompt: "first" });
    await w.until(() => w.rec(m.id).lastTurnOk === true, "the first turn");
    w.rejected.push(TOKENS.x); // X expires
    w.port.replaceToken("a", TOKENS.a); // the owner saves A; the idle child still holds X
    let sawAuth: ManagerRecord["lastError"] | undefined;
    const stopWatch = setInterval(() => { sawAuth ??= w.rec(m.id).lastError; }, 5);
    await w.reg.send(m.id, "deploy now", crypto.randomUUID(), "owner");
    const r = await w.until(() => w.rec(m.id).conn?.fp === "fp-AA" && w.rec(m.id).lastTurnOk === true && w.rec(m.id), "the turn on A");
    clearInterval(stopWatch);
    expect(sawAuth).toMatchObject({ class: "auth", retrying: true });
    expect(r.lastError).toBeUndefined();
    expect(w.port.marks).toEqual([]); // A itself was never rejected
    expect(w.copies(TOKENS.a, "deploy now")).toEqual([1]);
    expect(w.announced.map((e) => [e.kind, e.cause, e.to?.id])).toEqual([["switch", "401", "a"]]);
  });

  test("hot swap: after an owner pick an idle session restarts on the new entry at once (no host restart)", async () => {
    const w = world({ port: (url) => memPort([tokenEntry("a", TOKENS.a, { baseUrl: url }), tokenEntry("b", TOKENS.b, { baseUrl: url })]), rejected: [] });
    const m = await w.reg.start({ cwd: projectIn(ctx.home), prompt: "one" });
    await w.until(() => w.rec(m.id).lastTurnOk === true, "the first turn");
    w.port.setCurrent("b");
    expect(w.reg.connStale(w.rec(m.id))).toBe(true);
    expect(await w.reg.applyConnections()).toEqual({ restarted: 1, pending: 0 });
    expect(w.rec(m.id).conn).toMatchObject({ id: "b" });
    await w.reg.send(m.id, "two", crypto.randomUUID(), "owner");
    await w.until(() => w.seen.some((s) => s.token === TOKENS.b), "a turn on B");
    expect(w.copies(TOKENS.b, "one")).toEqual([1]); // the conversation continued on the same session
  });

  test("a restart onto a new Claude Code version tells the chat so; a connection restart keeps its own note", async () => {
    const w = world({ port: (url) => memPort([tokenEntry("a", TOKENS.a, { baseUrl: url })]), rejected: [] });
    const m = await w.reg.start({ cwd: projectIn(ctx.home), prompt: "one" });
    await w.until(() => w.rec(m.id).lastTurnOk === true, "the first turn");
    const notes = () => w.events.flatMap((e) => (e.type === "ev" && (e.ev as { kind?: string }).kind === "restarted" ? [(e.ev as { text: string }).text] : []));
    w.rec(m.id).claudeVersion = "2.1.311"; // the old child's init
    expect(await w.reg.restartWhenIdle(m.id, versionRestartNote("2.1.340", "2.1.311"))).toBe("restarted");
    expect(notes()).toEqual(["Restarted to use Claude Code 2.1.340 (was 2.1.311)"]);
    expect(w.rec(m.id).claudeVersion).toBeUndefined(); // the new child is not "still on 2.1.311" before its first init
    expect(await w.reg.restartWhenIdle(m.id)).toBe("restarted");
    expect(notes()).toEqual(["Restarted to use Claude Code 2.1.340 (was 2.1.311)", "Restarted to use the current Claude connection"]);
  });

  test("a busy chat restarts onto the new version after its turn, keeping the version note", async () => {
    const w = world({ port: (url) => memPort([tokenEntry("a", TOKENS.a, { baseUrl: url })]), rejected: [], holdMs: 1500 });
    const m = await w.reg.start({ cwd: projectIn(ctx.home), prompt: "one" });
    await w.until(() => w.seen.length > 0, "the turn to reach the proxy");
    expect(await w.reg.restartWhenIdle(m.id, versionRestartNote("2.1.340", "2.1.311"))).toBe("pending");
    const note = await w.until(() => w.events.find((e) => e.type === "ev" && (e.ev as { kind?: string }).kind === "restarted"), "the restart after the turn");
    expect((note as { ev: { text: string } }).ev.text).toBe("Restarted to use Claude Code 2.1.340 (was 2.1.311)");
    expect(w.rec(m.id).lastTurnOk).toBe(true); // the turn finished first
  });
});
