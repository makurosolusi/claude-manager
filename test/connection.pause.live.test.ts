import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { Approvals } from "../src/host/approvals.ts";
import { wireConnections, type ConnectionWiring } from "../src/host/connection.wiring.ts";
import type { HostEvent } from "../src/host/host.types.ts";
import { ManagerRegistry } from "../src/host/manager.registry.ts";
import { memPort, tokenEntry, type MemPort } from "./connection.port.fixture.ts";
import { projectIn } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Integration: pausing a connection with the real registry, a stand-in `claude` that calls a stub proxy, and the real wiring.

const ctx = useTempHome();
const FAKE = join(import.meta.dir, "fixtures", "fake-claude-proxy.ts");
const TOKENS = { env: "sk-env-token-XX", a: "sk-list-token-AA", b: "sk-list-token-BB" }; // test-only
const stops: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const s of stops.splice(0).reverse()) await s();
});

interface Seen { token: string; messages: string[] }

function world(o: { paused?: "b"; holdMs?: number; probeMs?: number; state?: ConstructorParameters<typeof ManagerRegistry>[0]["state"] } = {}) {
  const seen: Seen[] = [];
  const server = Bun.serve({
    port: 0,
    fetch: async (req) => {
      seen.push({ token: (req.headers.get("authorization") ?? "").replace(/^Bearer /, ""), messages: ((await req.json()) as { messages: string[] }).messages });
      if (o.holdMs) await Bun.sleep(o.holdMs); // keeps the turn open (a busy chat)
      return Response.json({ ok: true });
    },
  });
  const url = `http://127.0.0.1:${server.port}`;
  const port: MemPort = memPort([tokenEntry("a", TOKENS.a, { baseUrl: url }), tokenEntry("b", TOKENS.b, { baseUrl: url, ...(o.paused ? { paused: true } : {}) })]);
  const store = join(ctx.home, "conv");
  mkdirSync(store, { recursive: true });
  const logs: string[] = [];
  let wiring: ConnectionWiring | null = null;
  const reg = new ManagerRegistry({
    claudeBin: ["bun", FAKE], approvals: new Approvals({ timeoutMin: 0, audit: () => null }), settings: { ...MANAGERS_DEFAULTS },
    env: { PATH: process.env.PATH ?? "", FAKE_CONN_DIR: store, ANTHROPIC_AUTH_TOKEN: TOKENS.env, ANTHROPIC_BASE_URL: url },
    onEvent: (e: HostEvent) => wiring?.onEvent(e), loadSnapshot: () => null, save: () => undefined, state: o.state ?? { version: 1, managers: [], pins: {} },
    log: (l) => void logs.push(l), findTranscript: (sid) => (existsSync(join(store, `${sid}.json`)) ? join(store, `${sid}.json`) : null),
  });
  wiring = wireConnections(reg, {
    port, env: {}, notify: () => undefined, log: (l) => void logs.push(l), probe: async () => (await Bun.sleep(o.probeMs ?? 0), { ok: true, errorClass: null, message: "ok", fp: null, latencyMs: 1 }),
    watch: { refresh: async () => ({ added: [], latestChanged: [], ran: false }) }, reapply: async () => undefined,
  });
  stops.push(() => server.stop(true), () => reg.stopAll(), () => wiring!.dispose());
  const rec = (id: string) => reg.list().find((m) => m.id === id)!;
  const until = async (get: () => unknown, what: string, ms = 8000): Promise<void> => {
    for (const end = Date.now() + ms; !get(); await Bun.sleep(20)) {
      if (Date.now() > end) throw new Error(`no ${what} within ${ms} ms; log: ${logs.join(" | ")}`);
    }
  };
  const pause = async (...ids: string[]) => {
    port.entries = port.entries.map((e) => ({ ...e, paused: ids.includes(e.id) || undefined }));
    await wiring!.handlers["connections.apply"]({});
  };
  /** Every request that carried `text`: the token it used and how many copies it held. */
  const copies = (text: string) => seen.map((s) => [s.token, s.messages.filter((m) => m.includes(text)).length] as const).filter(([, n]) => n > 0);
  const start = async (prompt: string) => {
    const m = await reg.start({ cwd: projectIn(ctx.home), prompt });
    await until(() => seen.length > 0, "the first request");
    return m.id;
  };
  const done = (id: string) => until(() => rec(id).lastTurnOk === true && rec(id).status === "waiting", "the end of the turn");
  const asleep = (id: string) => until(() => rec(id).pid === null, "the chat to sleep");
  return { reg, port, wiring, seen, logs, rec, until, pause, copies, start, done, asleep, tick: () => wiring!.expiryTick() };
}

const say = (w: ReturnType<typeof world>, id: string, text: string) => w.reg.send(id, text, crypto.randomUUID(), "owner", [], "owner", { ownerTry: true });

describe("messages held by a pause", () => {
  /** A chat asleep on paused connections, `a` marked rejected on top: what happens to a message sent now. */
  async function held() {
    const w = world({ probeMs: 300 }); // a recheck answers only after the line already looked
    const id = await w.start("build the bridge");
    await w.done(id);
    await w.pause("b");
    await w.reg.stop(id, "reaped");
    w.port.mark(w.port.entries[0]!, { kind: "rejected" }, new Date()); // after the apply, whose recheck would clear it
    await say(w, id, "paint it");
    await Bun.sleep(200); // the line's own look at the message is over, so only the revival can send it
    expect(w.rec(id).line).toHaveLength(1);
    return { w, id };
  }

  test("an app send says why it waits, not that the manager cap is reached", async () => {
    const { w, id } = await held();
    const err = await w.reg.send(id, "report", crypto.randomUUID()).then(() => "sent", (e: Error) => e.message);
    expect(err).toContain("paused or rejected");
  });

  test("a Test that revives an entry sends the held message at once, once", async () => {
    const { w, id } = await held();
    await w.wiring.handlers["connections.checked"]({ id: "a", ok: true, errorClass: null });
    await w.until(() => w.copies("paint it").length === 1, "the held message");
    await Bun.sleep(300);
    expect(w.copies("paint it")).toEqual([[TOKENS.a, 1]]);
    expect(w.rec(id).line).toBeUndefined();
  });

  test("a recheck that revives an entry sends the held message at once, once", async () => {
    const { w, id } = await held();
    await w.pause("b"); // its recheck goes through after the apply already looked at the line
    await w.until(() => w.copies("paint it").length === 1, "the held message", 2000);
    await Bun.sleep(300);
    expect(w.copies("paint it")).toEqual([[TOKENS.a, 1]]);
    expect(w.rec(id).line).toBeUndefined();
  });

  test("with the others only exhausted, his message is still tried as before", async () => {
    const w = world({ paused: "b" });
    const id = await w.start("build the bridge");
    await w.done(id);
    w.port.mark(w.port.entries[0]!, { kind: "rate_limit" }, new Date());
    await w.reg.stop(id, "reaped");
    await say(w, id, "paint it");
    expect(w.rec(id).line).toBeUndefined();
    await w.until(() => w.copies("paint it").length === 1, "his message");
  });

  test("a held message survives a host restart and is sent once", async () => {
    const { w, id } = await held();
    const state = structuredClone({ version: 1 as const, managers: w.reg.list(), pins: {} });
    await w.reg.stopAll();
    const w2 = world({ state });
    await w2.pause("a", "b");
    expect(w2.rec(id).line).toHaveLength(1);
    await w2.pause();
    await w2.until(() => w2.copies("paint it").length === 1, "the held message after the restart");
    await Bun.sleep(300);
    expect(w2.copies("paint it")).toHaveLength(1);
  });
});

describe("pause with another usable connection", () => {
  test("an idle chat moves now, without a turn", async () => {
    const w = world();
    const id = await w.start("build the bridge");
    await w.done(id);
    await w.pause("a");
    await w.until(() => w.rec(id).conn?.id === "b" && w.rec(id).pid !== null, "the move to b");
    expect(w.seen).toHaveLength(1);
  });

  test("a busy chat moves after its turn and its message is not doubled", async () => {
    const w = world({ holdMs: 800 });
    const id = await w.start("build the bridge");
    await w.pause("a");
    expect(w.rec(id).conn?.id).toBe("a"); // still mid-turn
    await w.done(id);
    await w.until(() => w.rec(id).conn?.id === "b", "the move to b");
    await say(w, id, "paint it");
    await w.until(() => w.seen.length === 2, "the next turn");
    expect(w.copies("build the bridge")).toEqual([[TOKENS.a, 1], [TOKENS.b, 1]]);
    expect(w.copies("paint it")).toEqual([[TOKENS.b, 1]]);
    expect(w.copies("Check your last step")).toEqual([]);
  });
});

describe("pause with nothing else usable", () => {
  test("an idle chat sleeps, comes back without a turn, and nothing is spent", async () => {
    const w = world({ paused: "b" });
    const id = await w.start("build the bridge");
    await w.done(id);
    await w.pause("a", "b");
    await w.asleep(id);
    expect(w.rec(id).exit?.reason).toBe("reaped");
    await w.pause("b");
    await Bun.sleep(300);
    expect(w.rec(id).pid).toBeNull();
    expect(w.seen).toHaveLength(1);
  });

  test("an owner message sent while it waits is kept and goes out once after resume; an app turn is refused", async () => {
    const w = world({ paused: "b" });
    const id = await w.start("build the bridge");
    await w.done(id);
    await w.pause("a", "b");
    await w.asleep(id);
    await expect(w.reg.send(id, "app turn", crypto.randomUUID())).rejects.toThrow("paused or rejected");
    await say(w, id, "paint it");
    await say(w, id, "then dry it");
    await w.reg.reapTick();
    await Bun.sleep(200);
    expect(w.rec(id).line?.map((t) => t.text)).toEqual(["paint it", "then dry it"]);
    expect(w.seen).toHaveLength(1);

    await w.pause("b");
    await w.until(() => w.copies("then dry it").length === 1 && !w.rec(id).line, "the waiting messages");
    await w.done(id);
    expect(w.copies("paint it").map(([t]) => t)).toEqual([TOKENS.a, TOKENS.a]); // its own turn, then in the history of the next
    expect(w.copies("paint it").every(([, n]) => n === 1)).toBe(true);
    expect(w.copies("Check your last step")).toEqual([]);
  });

  test("a busy chat finishes its turn first, then sleeps", async () => {
    const w = world({ paused: "b", holdMs: 800 });
    const id = await w.start("build the bridge");
    await w.pause("a", "b");
    expect(w.rec(id).pid).not.toBeNull();
    await w.asleep(id);
    expect(w.rec(id)).toMatchObject({ lastTurnOk: true, exit: { reason: "reaped" } });
    expect(w.seen).toHaveLength(1);
  });

  test.each(["shell", "helper"])("a chat with a running background %s is not stopped until it is done", async (kind) => {
    const w = world({ paused: "b" });
    const id = await w.start(`BACKGROUND ${kind} 1500`);
    await w.done(id);
    await w.pause("a", "b");
    await Bun.sleep(400);
    w.tick();
    await Bun.sleep(100);
    expect(w.rec(id).pid).not.toBeNull();
    await w.until(() => (w.tick(), w.rec(id).pid === null), "the chat to sleep once it is done");
  });

  test("a hand-edited list with every entry paused starts nothing: no environment token, no login", async () => {
    const w = world();
    await w.pause("a", "b");
    await expect(w.reg.start({ cwd: projectIn(ctx.home), prompt: "build the bridge" })).rejects.toThrow("paused or rejected");
    await Bun.sleep(200);
    expect(w.seen).toEqual([]);
  });
});
