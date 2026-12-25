import { afterEach, describe, expect, test } from "bun:test";
import { mapLine } from "../src/host/chat.events.ts";
import { memPort, tokenEntry, type MemPort } from "./connection.port.fixture.ts";
import { scene, TOKENS } from "./connection.scene.fixture.ts";
import { chat as chatIn, dbs, type Chat, type Opts } from "./host.condense.fixture.ts";
import { regs } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";
import { posixOnly } from "./test.platform.ts";

// Where a refusal that is not about size meets a paused connection or a quota 429.

const { test: unix } = posixOnly("a chat child that outlives its host");
afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
  for (const db of dbs.splice(0)) db.close();
});
const home = useTempHome();
const chat = (o: Omit<Opts, "home">) => chatIn({ home: home.home, ...o });

const two = () => memPort([tokenEntry("a", TOKENS.a), tokenEntry("b", TOKENS.b)]);
const pause = (port: MemPort, on: boolean) => void (port.entries = port.entries.map((e) => ({ ...e, paused: on || undefined })));
const errorLine = (error: string, text: string) => mapLine({
  type: "assistant", isApiErrorMessage: true, error, session_id: "s", parent_tool_use_id: null,
  message: { id: "x", model: "<synthetic>", content: [{ type: "text", text }] },
})!;
const turnEnd = { type: "turn_end", subtype: "success", isError: true, costUsd: 0, durationMs: 1, terminalReason: null, userMessageUuid: "turn-m0" };

describe("a refused request and a pause", () => {
  test("a target paused while the job waits in the queue: parked again, sent once later", async () => {
    const port = two();
    const s = scene(port, 1);
    const sent: string[] = [];
    s.f.useKept({
      keeps: () => true,
      send: async (id) => {
        if (!port.pick(new Date(s.clock.t)).entry) throw new Error("no Claude connection is usable");
        sent.push(id);
        return 1;
      },
    });
    expect(s.f.refusedTooLong("m0")).toBe(true);
    await s.flush();
    pause(port, true);
    await s.advance(5_000);
    expect(sent).toEqual([]);
    expect(s.f.holds("m0")).toBe(true);
    pause(port, false);
    s.f.release(true);
    await s.advance(5_000);
    await s.advance(120_000);
    expect(sent).toEqual(["m0"]);
  });

  const MSG = "SLOW QUOTA please";
  const count = (s: Chat, text: string) => s.lines().filter((l) => l === text).length;
  const send = (s: Chat, text: string) => s.reg.send(s.id, text, crypto.randomUUID(), "owner", [], "owner", { ownerTry: true });
  const parked = (s: Chat) => s.until(() => (s.rec().pid === null && s.rec().resumeAt ? true : undefined), "the parked chat");

  for (const when of ["while the refused turn runs", "after the chat was parked"]) {
    unix(`the only connection paused ${when}: each of his messages goes out once it is back`, async () => {
      const s = await chat({ conns: [tokenEntry("a", "tok-aa")] });
      await s.say("hi");
      s.quota("tok-aa");
      await send(s, MSG);
      if (when.startsWith("after")) await parked(s);
      pause(s.port, true);
      s.failover.paused();
      await parked(s);
      await send(s, "more");
      s.fire();
      expect([count(s, MSG), count(s, "more")]).toEqual([1, 0]);
      s.quota("tok-aa", false);
      pause(s.port, false);
      await s.reg.applyConnections(); // as `connections.apply` does
      s.failover.release(true);
      await s.until(() => (s.fire(), count(s, "more") && count(s, MSG) > 1 && s.rec().lastTurnOk && s.reg.quietChild(s.id) ? true : undefined), "both delivered");
      expect([count(s, MSG), count(s, "more"), s.reg.keepsRefused(s.id)]).toEqual([2, 1, false]);
    }, 15_000);
  }
});

describe("a quota 429 and a \"too long\" refusal stay apart", () => {
  test("a 429 with numbers is a quota matter, never \"too long\"", async () => {
    const port = two();
    const s = scene(port, 1);
    s.ev("m0", errorLine("rate_limit", "API Error: 429 Token quota exceeded (used: 3900000, in-flight: 0, limit: 4000000). Resets in 600s."));
    s.ev("m0", turnEnd);
    await s.flush();
    expect(s.turns.get("m0")?.error?.class).toBe("rate_limit");
    expect(s.turns.get("m0")?.error?.message).not.toMatch(/too long|refused the request/);
  });

  test("a \"too long\" refusal marks no quota and reads no numbers", async () => {
    const port = two();
    const s = scene(port, 1);
    s.ev("m0", errorLine("invalid_request", "Prompt is too long"));
    expect(s.f.refusedTooLong("m0")).toBe(true);
    await s.flush();
    for (const e of port.entries) expect(port.health(e, new Date(s.clock.t)).status).not.toMatch(/exhausted|dead/);
    expect(s.turns.get("m0")?.error?.message).not.toMatch(/quota|resumes at/);
  });
});
