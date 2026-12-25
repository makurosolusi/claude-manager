import { describe, expect, test } from "bun:test";
import { noUsableMessage } from "../src/claude/connections.spawn.ts";
import { mapLine } from "../src/host/chat.events.ts";
import { memPort, tokenEntry, type MemPort } from "./connection.port.fixture.ts";
import { r429, scene, T0, TOKENS } from "./connection.scene.fixture.ts";

// What the host promised to send again is not dropped by a pause, a Stop is not undone, and no old failure lingers.

const refusal = mapLine({
  type: "assistant", isApiErrorMessage: true, error: "rate_limit", session_id: "s", parent_tool_use_id: null,
  message: { id: "x", model: "<synthetic>", content: [{ type: "text", text: "API Error: 429 Token quota exceeded (used: 1000000, in-flight: 3000000, limit: 4000000). Resets in 600s." }] },
})!;
const worked = { type: "message", msgId: "w", text: "", toolUses: [{ id: "t1", name: "Bash", input: null }] };
const end = (uuid?: string) => ({ type: "turn_end", subtype: "success", isError: true, costUsd: 0, durationMs: 1, terminalReason: null, userMessageUuid: uuid });
const two = () => memPort([tokenEntry("a", TOKENS.a), tokenEntry("b", TOKENS.b)]);
const only = () => memPort([tokenEntry("a", TOKENS.a)]);
const pause = (port: MemPort, on: boolean) => void (port.entries = port.entries.map((e) => ({ ...e, paused: on || undefined })));

async function comeBack(port: MemPort, s: ReturnType<typeof scene>) {
  pause(port, false);
  s.f.release(true);
  await s.advance(5_000);
  await s.finishAll();
  await s.advance(120_000);
  await s.finishAll();
}

describe("a pause during a promised send", () => {
  test("the resend waits and goes out exactly once when the connection is back", async () => {
    const port = only();
    const s = scene(port, 1);
    s.ev("m0", refusal);
    s.ev("m0", end("turn-m0"));
    pause(port, true);
    s.f.paused();
    await s.advance(61_000);
    expect(s.calls.filter((c) => c.startsWith("resend"))).toEqual([]);
    expect(s.turns.get("m0")?.error?.message).not.toContain("send it again");
    expect(s.f.owes("m0")).toBe(true); // later messages wait behind it
    await comeBack(port, s);
    expect(s.f.owes("m0")).toBe(false);
    expect(s.calls.filter((c) => c.startsWith("resend") || c.startsWith("note"))).toEqual(["resend m0"]);
  });

  test("with another usable connection the resend goes out there", async () => {
    const port = two();
    const s = scene(port, 1);
    s.ev("m0", refusal);
    s.ev("m0", end("turn-m0"));
    port.entries = port.entries.map((e) => (e.id === "a" ? { ...e, paused: true } : e));
    await s.advance(61_000);
    await s.finishAll();
    expect(s.calls.filter((c) => c.startsWith("resend"))).toEqual(["resend m0"]);
    expect(s.recs[0]!.conn?.id).toBe("b");
  });

  for (const lifted of ["after the note was due", "before the note was due"]) {
    test(`the go-on note goes out once by itself, the pause lifted ${lifted}`, async () => {
      const port = only();
      const s = scene(port, 1);
      s.ev("m0", worked);
      s.ev("m0", refusal);
      s.ev("m0", end("turn-m0"));
      pause(port, true);
      s.f.paused();
      if (lifted.startsWith("after")) await s.advance(61_000);
      expect(s.calls.filter((c) => c.startsWith("note") || c.startsWith("resend"))).toEqual([]);
      await comeBack(port, s);
      expect(s.calls.filter((c) => c.startsWith("note") || c.startsWith("resend"))).toEqual(["note m0"]);
    });
  }

  test("a switch whose target is paused while it is queued is parked, then resumed", async () => {
    const port = two();
    const s = scene(port, 1);
    s.ev("m0", r429);
    await s.flush();
    pause(port, true);
    await s.advance(5_000);
    await s.finishAll();
    expect(s.calls).toEqual(["stop m0 connection"]);
    await comeBack(port, s);
    expect(s.calls.slice(1)).toEqual(["resend m0"]);
  });

  test("the owner's Stop during the wait: the turn is not sent afterwards", async () => {
    const port = only();
    const s = scene(port, 1);
    s.ev("m0", refusal);
    s.ev("m0", end("turn-m0"));
    Object.assign(s.recs[0]!, { pid: null, exit: { code: 0, signal: null, at: new Date(T0).toISOString(), reason: "owner" } });
    await s.advance(61_000);
    expect(s.calls).toEqual([]);
  });
});

describe("texts while entries are paused", () => {
  const b = () => memPort([tokenEntry("a", TOKENS.a), tokenEntry("b", TOKENS.b, { paused: true })]);

  test("a spent quota names its own reset, not a rejection", () => {
    const s = scene(b(), 1);
    s.ev("m0", mapLine({
      type: "assistant", isApiErrorMessage: true, error: "rate_limit", session_id: "s", parent_tool_use_id: null,
      message: { id: "x", model: "<synthetic>", content: [{ type: "text", text: "API Error: 429 Token quota exceeded (used: 3900000, in-flight: 0, limit: 4000000). Resets in 600s." }] },
    })!);
    const said = s.turns.get("m0")?.error?.message;
    expect(said).toContain(`resumes at ${new Date(T0 + 600_000).toISOString()}`);
    expect(said).not.toContain("rejected");
  });

  test("a spawn with nothing usable says paused, not all rejected", () => {
    expect(noUsableMessage({ waitUntil: null }, true)).toContain("paused or rejected");
    expect(noUsableMessage({ waitUntil: null })).toContain("all rejected");
  });
});

describe("after a resend is given up", () => {
  test("the next failed turn is judged on its own", async () => {
    const port = two();
    const s = scene(port, 1);
    s.ev("m0", refusal);
    s.ev("m0", end()); // no uuid to match a resend by: given up, the chat moves
    await s.flush();
    await s.advance(5_000);
    await s.finishAll();
    s.ev("m0", { type: "message", msgId: "y", text: "ok", toolUses: [] });
    s.ev("m0", end("turn-2"));
    expect(s.turns.get("m0")?.error?.message).not.toContain("on A");
    expect(s.turns.get("m0")?.error?.message).not.toContain("connection A");
  });
});
