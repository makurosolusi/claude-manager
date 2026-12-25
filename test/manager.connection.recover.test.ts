import { describe, expect, test } from "bun:test";
import type { ConnTestResult } from "../src/claude/connections.types.ts";
import { ConnectionRecheck } from "../src/host/connection.recheck.ts";
import { memPort, tokenEntry } from "./connection.port.fixture.ts";
import { r401, r429, scene, T0, TOKENS } from "./connection.scene.fixture.ts";

const MIN = 60_000;

// A rejected mark is a hypothesis: checked before it is set, skipped for duplicates of the same token, and rechecked
// until it clears, so a parked chat resumes by itself.

const answer = (ok: boolean): ConnTestResult => ({ ok, message: "", fp: null, latencyMs: 1, errorClass: ok ? null : "auth" });

describe("a rejected mark recovers by itself", () => {
  test("the failover skips an entry with the same token; with only that one left the chat parks", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a), tokenEntry("dup", TOKENS.a), tokenEntry("b", TOKENS.b)]);
    const s = scene(port, 1);
    s.ev("m0", r401);
    await s.flush();
    expect(s.announced.map((e) => [e.kind, e.to?.id])).toEqual([["dead", "b"]]);
    expect(port.current).toBe("b");
    const solo = memPort([tokenEntry("a", TOKENS.a), tokenEntry("dup", TOKENS.a)]);
    const p = scene(solo, 1);
    p.ev("m0", r401);
    await p.advance(3000);
    expect(p.announced.map((e) => [e.kind, e.to?.id ?? null])).toEqual([["dead", null], ["all-exhausted", null]]);
    expect(p.calls).toEqual(["stop m0 connection"]); // parked: no resume onto the same token
    expect(p.turns.get("m0")?.error?.message).toBe("Every Claude connection was rejected; replace a token in Settings › Claude › Connections");
  });

  test("one transient 401 with an ok check: nothing marked, the turn is sent again on the same entry; one check for chats failing together", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a), tokenEntry("b", TOKENS.b)]);
    let probes = 0;
    const s = scene(port, 2, { probe: async () => (probes++, answer(true)) });
    s.ev("m0", r401);
    s.ev("m1", r401);
    s.ev("m0", r401); // the same child's next retry while the check runs
    await s.flush();
    expect(probes).toBe(1);
    expect(port.marks).toEqual([]);
    expect(s.announced).toEqual([]);
    expect(s.turns.get("m0")?.error).toMatchObject({ class: "auth", retrying: true, message: "Claude connection A rejected the request (401); it answers a check, so the turn runs again" });
    await s.advance(3000);
    expect(s.calls).toEqual(["stop m0 connection", "stop m1 connection", "resend m0", "resend m1"]);
    expect(port.current).toBe("a");
  });

  test("a 403 that repeats while its check goes through (model access) blocks the chat, never marks; the all-out is announced", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a)]);
    let probes = 0;
    const s = scene(port, 1, { probe: async () => (probes++, answer(true)) });
    const r403 = { type: "retry", attempt: 1, max: 1, delayMs: 0, error: "permission_error", status: 403 };
    s.ev("m0", r403);
    await s.flush();
    expect(port.marks).toEqual([]); // the first one: sent again on the same entry
    await s.advance(3000);
    await s.finishAll();
    s.ev("m0", r403); // the resent turn is refused again
    await s.flush();
    expect(port.marks).toEqual([]); // a recheck ping of the default model would clear a mark: the loop (connection.blocks.ts)
    expect(s.announced.map((e) => e.kind)).toEqual(["all-exhausted"]);
    expect(s.turns.get("m0")?.error?.message).toContain("likely no access to this chat's model");
    expect(probes).toBe(1); // the second answer reused within PROBE_REUSE_MS
  });

  test("a 401 whose check fails too: marked and moved to the next token", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a), tokenEntry("b", TOKENS.b)]);
    const s = scene(port, 1, { probe: async () => answer(false) });
    s.ev("m0", r401);
    await s.flush();
    expect(port.marks).toEqual([{ id: "a", failure: { kind: "rejected" } }]);
    expect(port.current).toBe("b");
  });

  test("a 429 gets a short retry on the same connection before any mark; a 5xx never marks", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a), tokenEntry("b", TOKENS.b)]);
    const s = scene(port, 1);
    s.ev("m0", { ...r429, attempt: 1, delayMs: 1000 }); // Claude Code retries it on A with its backoff
    s.ev("m0", { type: "retry", attempt: 1, max: 10, delayMs: 1000, error: "overloaded_error", status: 529 });
    await s.flush();
    expect([port.marks, s.calls, s.announced]).toEqual([[], [], []]);
    s.ev("m0", r429); // the next retry is over the longest stay
    await s.flush();
    expect(port.marks.map((m) => [m.id, m.failure.kind])).toEqual([["a", "rate_limit"]]);
    expect(port.current).toBe("b");
  });

  test("rejected with a healthy second connection: the turn runs again there, never parked", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a), tokenEntry("b", TOKENS.b)]);
    const s = scene(port, 1, { probe: async () => answer(false) });
    s.ev("m0", r401);
    await s.flush();
    await s.advance(3000);
    await s.finishAll();
    expect(s.calls).toEqual(["stop m0 connection", "resend m0"]);
    expect(s.recs[0]!.conn?.id).toBe("b");
    expect(s.timers.filter((t) => t.live)).toEqual([]); // nothing parked
  });

  test("four chats parking together look again at the first backoff step, not the fourth", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a)]);
    const s = scene(port, 4);
    for (const m of s.recs) s.ev(m.id, r401);
    await s.flush();
    expect(s.calls.filter((c) => c.startsWith("stop"))).toHaveLength(4);
    expect(s.timers.filter((t) => t.live).map((t) => t.at)).toEqual([T0 + MIN]);
  });

  test("a chat parked with every entry rejected resumes by itself once a recheck goes through", async () => {
    const port = memPort([tokenEntry("a", TOKENS.a)]);
    const s = scene(port, 1);
    let ok = false;
    const recheck = new ConnectionRecheck({ port, probe: async () => answer(ok), onOk: () => void s.f.release(true), log: () => undefined, now: () => s.clock.t });
    s.ev("m0", r401);
    await s.flush();
    await recheck.tick(); // seen rejected
    await s.advance(MIN);
    await recheck.tick(); // still 401: kept, the chat stays parked
    expect(port.health(port.entries[0]!, new Date(s.clock.t)).status).toBe("dead");
    expect(s.timers.filter((t) => t.live).map((t) => t.at)).toEqual([T0 + 3 * MIN]); // the park looks again, backing off
    ok = true;
    await s.advance(2 * MIN);
    await recheck.tick();
    await s.advance(3000);
    expect(port.health_.size).toBe(0);
    expect(s.calls).toEqual(["stop m0 connection", "resend m0"]);
  });
});
