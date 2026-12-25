import { describe, expect, test } from "bun:test";
import type { ConnTestResult } from "../src/claude/connections.types.ts";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { Approvals } from "../src/host/approvals.ts";
import { capKey, type CapsState, type CapsStore } from "../src/host/connection.caps.ts";
import { ModelBlocks } from "../src/host/connection.blocks.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { ManagerRegistry } from "../src/host/manager.registry.ts";
import { memPort, tokenEntry } from "./connection.port.fixture.ts";
import { r401, scene, T0, TOKENS } from "./connection.scene.fixture.ts";

// A chat refused on an entry whose check goes through has no access to its model there: a block of that chat on that
// entry and model, never a mark a recheck ping would clear (the loop it caused: resume, two 403s, marked, cleared, again).

const MIN = 60_000;
const answer = (ok: boolean): ConnTestResult => ({ ok, message: "", fp: null, latencyMs: 1, errorClass: ok ? null : "auth" });
const r403 = { type: "retry", attempt: 1, max: 1, delayMs: 0, error: "permission_error", status: 403 }; // test-only
const good = { type: "turn_end", subtype: "success", isError: false, costUsd: 0, durationMs: 1, terminalReason: null, userMessageUuid: null }; // test-only

type Scene = ReturnType<typeof scene>;
/** `m0` is refused, sent again on the same entry (its check goes through), and refused again: blocked there. */
async function refusedTwice(s: Scene) {
  s.ev("m0", r403);
  await s.flush();
  await s.advance(3000);
  await s.finishAll();
  s.ev("m0", r403);
  await s.flush();
}
/** An hour of what used to resume the chat: a recheck that went through and another chat's good turn, every minute. */
async function anHour(s: Scene) {
  for (let i = 0; i < 60; i++) {
    s.f.release(false); // the recheck's onOk (connection.wiring.ts)
    s.ev("m1", good);
    await s.advance(MIN);
    await s.finishAll();
  }
}

describe("a model-access refusal blocks the chat, never marks the entry", () => {
  test("with no other entry: parked with one alert, and no resume cycle over an hour", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a)]);
    let probes = 0;
    const s = scene(port, 2, { probe: async () => (probes++, answer(true)) });
    await refusedTwice(s);
    expect(port.marks).toEqual([]);
    expect(s.announced.map((e) => e.kind)).toEqual(["all-exhausted"]);
    expect(s.turns.get("m0")?.error?.message).toContain("likely no access to this chat's model");
    await anHour(s);
    expect(s.calls.filter((c) => c.includes(" m0"))).toEqual(["stop m0 connection", "resend m0", "stop m0 connection"]);
    expect(s.announced).toHaveLength(1);
    expect(s.recs[0]!.pid).toBeNull();
    expect(probes).toBe(1); // the confirm only: the park never pings the entry the chat is blocked on
  });

  test("with another entry: the chat moves there once; the entry stays usable for the others", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a), tokenEntry("b", TOKENS.b)]);
    const s = scene(port, 2, { probe: async () => answer(true) });
    await refusedTwice(s);
    await s.advance(3000);
    await s.finishAll();
    expect(port.marks).toEqual([]);
    expect(s.announced.map((e) => [e.kind, e.from?.id, e.to?.id])).toEqual([["switch", "a", "b"]]);
    expect(s.recs[0]!.conn?.id).toBe("b");
    await anHour(s);
    expect(s.calls.filter((c) => c.includes(" m0"))).toEqual(["stop m0 connection", "resend m0", "stop m0 connection", "note m0"]);
    expect(s.calls.filter((c) => c.includes(" m1"))).toEqual([]);
    expect(s.announced).toHaveLength(1);
  });

  test("parked while the other entry is exhausted: the park checks that entry, never the blocked one, and resumes there", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a), tokenEntry("b", TOKENS.b)]);
    port.health_.set("b", { fp: "fp-BB", status: "exhausted", until: new Date(T0 + 5 * MIN).toISOString() });
    const probed: string[] = [];
    const s = scene(port, 1, { probe: async (e) => (probed.push(e.id), answer(true)) });
    await refusedTwice(s);
    expect(s.recs[0]!.pid).toBeNull();
    for (let i = 0; i < 10; i++) (await s.advance(MIN), await s.finishAll());
    expect(probed).toEqual(["a", "b"]); // the confirm on A, then the park's check on B once its reset passed
    expect(s.recs[0]!.conn?.id).toBe("b");
  });

  test("the owner's Test that goes through clears it: the parked chat resumes on the entry", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a)]);
    const s = scene(port, 1, { probe: async () => answer(true) });
    await refusedTwice(s);
    expect(s.f.release(true)).toBe(0); // the owner's other fixes leave it blocked
    expect(s.f.tested("a")).toBe(1);
    await s.advance(3000);
    await s.finishAll();
    expect(s.recs[0]!.pid).not.toBeNull();
  });

  test("a replaced token clears it: the next release resumes the chat", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a)]);
    const s = scene(port, 1, { probe: async () => answer(true) });
    await refusedTwice(s);
    port.replaceToken("a", "sk-unit-token-CC"); // test-only
    expect(s.f.release(true)).toBe(1);
  });
});

describe("ModelBlocks", () => {
  const A = tokenEntry("a", TOKENS.a);
  test("blocks a chat on its second refusal, for its model only; a good turn there clears it", () => {
    const b = new ModelBlocks(memPort([A]));
    expect(b.refused("m0", A, "opus")).toBe(false);
    expect(b.refused("m0", A, "opus")).toBe(true);
    expect([b.avoid("m0", "opus"), b.avoid("m0", "sonnet"), b.avoid("m1", "opus")]).toEqual([["a"], [], []]);
    b.ok("m0", A, "opus");
    expect(b.avoid("m0", "opus")).toEqual([]);
    expect(b.refused("m0", A, "opus")).toBe(false); // the count starts again
  });
});

describe("the heal notice", () => {
  test("a good turn releasing a capped chat tells nothing: no all-out was announced", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a)]);
    const s = scene(port, 2);
    const old = s.recs[0]!.conn!.fp;
    port.replaceToken("a", "sk-unit-token-CC");
    for (let i = 0; i < 2; i++) { // the second switch in one turn passes the cap (1 entry)
      s.recs[0]!.conn!.fp = old; // test-only: m0 still runs on the old token, so each 401 is a switch
      s.ev("m0", { ...r401, msgId: `x${i}` });
      await s.flush();
      await s.advance(3000);
      await s.finishAll();
    }
    expect(s.turns.get("m0")?.error?.message).toContain("Claude connections failed 1 times this turn");
    expect(s.recs[0]!.pid).toBeNull();
    const told = s.announced.length;
    expect(s.announced.map((e) => e.kind)).not.toContain("all-exhausted");
    s.ev("m1", good);
    await s.flush();
    expect(s.calls.at(-1)).toBe("stop m0 connection"); // resumed through the queue, after its jitter
    await s.advance(3000);
    expect(s.calls.at(-1)).toMatch(/ m0$/);
    expect(s.announced).toHaveLength(told);
  });

  test("after an announced all-out, the first heal is told once", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a)]);
    const s = scene(port, 2, { probe: async () => answer(true) });
    s.ev("m0", { type: "retry", attempt: 2, max: 10, delayMs: 90_000, error: "rate_limit", status: 429 });
    await s.flush();
    expect(s.announced.map((e) => e.kind)).toContain("all-exhausted");
    port.health_.clear(); // the reset passed
    s.ev("m1", good);
    await s.flush();
    s.ev("m1", good);
    await s.flush();
    expect(s.announced.map((e) => e.kind)).toEqual(["switch", "all-exhausted", "back-to-primary"]);
  });
});

describe("a chat with an image avoids a connection that can't read it (plan §12.3)", () => {
  const memoryCaps = (caps: CapsState["caps"] = {}): CapsStore & { state: CapsState } => {
    const s = { state: { version: 1 as const, caps }, load: () => structuredClone(s.state), save: (n: CapsState) => void (s.state = structuredClone(n)) };
    return s;
  };
  const rec = (id: string, conn: string | null, fp: string | null, model?: string): ManagerRecord => ({ // test-only
    id, cwd: "/p", projectKey: "k", brainKey: "k", agent: "manager", mode: "chat", pinned: true, status: "waiting", transcriptPath: null,
    createdAt: "x", lastEventAt: null, pid: conn ? 1 : null, exit: null, restarts: [], ...(model ? { model } : {}),
    ...(conn ? { conn: { id: conn, name: conn.toUpperCase(), fp, source: "list" as const, routed: true, at: "x" } } : {}),
  });
  class Probe extends ManagerRegistry {
    env(r: ManagerRecord, e: Record<string, string | undefined>) { return this.connEnv(r, e); }
    stale(r: ManagerRecord) { return this.connStale(r); }
    needVision(id: string) { this.needsVision.add(id); }
  }
  const reg = (port: ReturnType<typeof memPort>, recs: ManagerRecord[], caps: CapsStore) => {
    const r = new Probe({
      claudeBin: ["bun", "fake"], approvals: new Approvals({ timeoutMin: 0, audit: () => null }), settings: { ...MANAGERS_DEFAULTS },
      onEvent: () => undefined, loadSnapshot: () => null, state: { version: 1, managers: recs, pins: {} }, save: () => undefined, log: () => undefined,
    });
    r.useConnections(port);
    r.useCapsStore(caps);
    return r;
  };
  const mapped = (id: string, token: string) => tokenEntry(id, token, { api: "anthropic", baseUrl: "http://proxy.invalid", models: { opus: `m-${id}` } });

  test("the spawn skips the no-vision entry and the running no-vision child is stale", () => {
    const a = mapped("a", TOKENS.a);
    const b = mapped("b", TOKENS.b);
    const port = memPort([a, b]);
    const caps = memoryCaps({ [capKey(a, port.fp(a), "opus", "m-a")]: { vision: false, at: 1 } });
    const r = rec("m0", "a", port.fp(a), "opus");
    const g = reg(port, [r], caps);
    g.needVision("m0");
    expect(g.stale(r)).toBe(true); // the child runs on A; the next spawn avoids it
    expect(g.env(r, {}).ANTHROPIC_AUTH_TOKEN).toBe(TOKENS.b);
  });

  test("when no entry can read images, nothing is avoided: the chat stays on the top entry", () => {
    const a = mapped("a", TOKENS.a);
    const b = mapped("b", TOKENS.b);
    const port = memPort([a, b]);
    const caps = memoryCaps({ [capKey(a, port.fp(a), "opus", "m-a")]: { vision: false, at: 1 }, [capKey(b, port.fp(b), "opus", "m-b")]: { vision: false, at: 1 } });
    const r = rec("m0", "a", port.fp(a), "opus");
    const g = reg(port, [r], caps);
    g.needVision("m0");
    expect(g.stale(r)).toBe(false); // A is still the pick: nothing better
    expect(g.env(r, {}).ANTHROPIC_AUTH_TOKEN).toBe(TOKENS.a);
  });

  test("a caps store that throws is unknown vision: spawn, stale and avoid never throw", () => {
    const a = mapped("a", TOKENS.a);
    const b = mapped("b", TOKENS.b);
    const port = memPort([a, b]);
    const broken: CapsStore = { load: () => { throw new Error("bad caps"); }, save: () => undefined };
    const r = rec("m0", "a", port.fp(a), "opus");
    const g = reg(port, [r], broken);
    g.needVision("m0");
    expect(g.stale(r)).toBe(false); // nothing avoided, A is the pick
    expect(g.env(r, {}).ANTHROPIC_AUTH_TOKEN).toBe(TOKENS.a);
    expect(g.visionAvoid("m0")).toEqual([]);
  });
});
