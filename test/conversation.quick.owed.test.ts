import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createConversation } from "../src/web/lib/conversation.loop.ts";
import { CONV } from "../src/web/lib/conversation.vad.ts";
import { LIVE_FALLBACK } from "../src/web/lib/live.fallback.ts";
import { resetLiveOptions } from "../src/web/lib/live.options.ts";
import { getQuickRow } from "../src/web/lib/quick.client.ts";
import type { QuickCall, QuickOut } from "../src/voice/quick.types.ts";
import { advance, fx, LOUD, M, QUIET, useConversationFakes } from "./conversation.harness.ts";

// T-2373: a note of an order that ended is owed to the manager until the page says it went out with his words (told / untold).

useConversationFakes();

const calls: QuickCall[] = [];
let answers: Promise<QuickOut>[] = [];
/** How many of the next calls of a verb fail. */
let failing: Partial<Record<QuickCall["do"], number>> = {};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const g = globalThis as Record<string, unknown>;

beforeEach(() => {
  calls.length = 0;
  answers = [];
  failing = {};
  const inner = g.fetch as typeof fetch;
  g.fetch = (async (input: unknown, init?: RequestInit) => {
    if (String(input) !== "/api/quick") return inner(input as string, init);
    const c = JSON.parse(String(init!.body)) as QuickCall;
    calls.push(c);
    if (failing[c.do]) { failing[c.do]!--; return json({ error: "no" }, 500); }
    if (c.do !== "go" && c.do !== "more") return json({ kind: "pass", mac: "" });
    return json(await (answers.shift() ?? new Promise<QuickOut>(() => {})));
  }) as typeof fetch;
});

const count = (what: QuickCall["do"]) => calls.filter((c) => c.do === what).length;
const later = () => {
  let answer!: (o: QuickOut) => void;
  const promise = new Promise<QuickOut>((r) => { answer = r; });
  return { promise, answer };
};
const running = (): Promise<QuickOut> => Promise.resolve({ kind: "steps", mac: "Studio", line: 'app "Safari"', did: [], more: true });
const failed: QuickOut = { kind: "steps", mac: "Studio", did: [], note: "No such button", more: false };

async function talk(send: (text: string) => Promise<boolean> = async () => true) {
  resetLiveOptions();
  fx.liveHere = "ready";
  const sent: string[] = [];
  const c = createConversation({ managerId: M, working: () => false, onNote: () => {}, onLive: () => {}, onState: () => {}, send: (t) => { sent.push(t); return send(t); } });
  c.start();
  await advance(0);
  const say = async (text: string) => {
    fx.transcript = text;
    fx.level = LOUD;
    for (let t = 0; t < CONV.SPEECH_START_MS + LIVE_FALLBACK.firstMs + 1_000; t += 500) { fx.recs.at(-1)!.ondataavailable?.({ data: new Blob(["v"]) }); await advance(500); }
    fx.level = QUIET;
  };
  return { c, sent, say };
}

/** He speaks on after go, the steps begin, and his whole turn goes out as "Already being done". */
async function spokenOn(h: Awaited<ReturnType<typeof talk>>) {
  const go = later();
  const more = later();
  answers = [go.promise, more.promise];
  await h.say("buka Safari");
  await advance(1_000);
  fx.level = LOUD;
  await advance(500);
  go.answer(await running());
  await advance(100);
  fx.level = QUIET;
  await advance(5_000);
  return more;
}

describe("what is owed", () => {
  test("an order fails after his words went out as being done: one untold, no second message", async () => {
    const h = await talk();
    const more = await spokenOn(h);
    expect(h.sent).toHaveLength(1);
    expect(count("untold")).toBe(0);
    more.answer(failed);
    await advance(5_000);
    expect(count("untold")).toBe(1);
    expect(count("told")).toBe(0);
    expect(h.sent).toHaveLength(1);
    h.c.stop(null);
    await advance(100);
    expect(count("untold")).toBe(1);
  });

  test("his words go out with the note: told only once they are accepted", async () => {
    let accept!: (ok: boolean) => void;
    const h = await talk(() => new Promise<boolean>((r) => { accept = r; }));
    answers = [running(), Promise.resolve(failed)];
    await h.say("buka Safari");
    await advance(3_000);
    expect(h.sent).toHaveLength(1);
    expect(count("told")).toBe(0);
    accept(true);
    await advance(100);
    h.c.stop(null);
    await advance(100);
    expect(count("told")).toBe(1);
    expect(count("untold")).toBe(0);
  });

  test.each(["refused", "thrown"])("sending %s: one untold, no told", async (how) => {
    const h = await talk(async () => { if (how === "thrown") throw new Error("offline"); return false; });
    answers = [running(), Promise.resolve(failed)];
    await h.say("buka Safari");
    await advance(3_000);
    h.c.stop(null);
    await advance(100);
    expect(count("untold")).toBe(1);
    expect(count("told")).toBe(0);
  });

  test("the conversation ends while the words are written down: one untold, nothing sent", async () => {
    const h = await talk();
    answers = [running(), Promise.resolve(failed)];
    await h.say("buka Safari");
    let written!: () => void;
    fx.transcribeGate = new Promise<void>((r) => { written = r; });
    await advance(3_000);
    h.c.stop(null);
    written();
    await advance(1_000);
    expect(count("untold")).toBe(1);
    expect(count("told")).toBe(0);
    expect(h.sent).toEqual([]);
  });

  test("told that fails twice is sent again, without a warning", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const h = await talk();
    failing = { told: 2 };
    answers = [running(), Promise.resolve(failed)];
    await h.say("buka Safari");
    await advance(6_000);
    expect(count("told")).toBe(3);
    expect(warn.mock.calls.filter((c) => String(c[0]).startsWith("quick:"))).toEqual([]);
    warn.mockRestore();
    h.c.stop(null);
  });
});

describe("no longer waited for", () => {
  test("go unanswered for 4 s: one leave, words sent once; a late answer changes nothing", async () => {
    const h = await talk();
    const go = later();
    answers = [go.promise];
    await h.say("buka Safari");
    await advance(8_000);
    expect(count("leave")).toBe(1);
    expect(count("drop")).toBe(0);
    expect(calls.find((c) => c.do === "leave")!.turn).toBe(calls.find((c) => c.do === "go")!.turn);
    expect(h.sent).toEqual(["buka Safari"]);
    go.answer(await running());
    await advance(1_000);
    expect(getQuickRow()).toBeNull();
    expect(h.sent).toHaveLength(1);
    h.c.stop(null);
  });

  test("the conversation ends 1 s after go: leave", async () => {
    const h = await talk();
    await h.say("buka Safari");
    await advance(1_800);
    expect(count("go")).toBe(1);
    h.c.stop(null);
    await advance(100);
    expect(count("leave")).toBe(1);
    expect(count("drop")).toBe(0);
  });
});

describe("a stop", () => {
  test("by voice: the row stays stopped through later answers, also after he speaks again", async () => {
    const h = await talk();
    const more = later();
    answers = [running(), more.promise];
    await h.say("buka Safari");
    await advance(1_000);
    await h.say("berhenti");
    await advance(1_000);
    await h.say("apa kabar");
    more.answer({ kind: "steps", mac: "Studio", did: ['app "Safari"'], more: false });
    await advance(100);
    expect(count("stop")).toBe(1);
    expect(getQuickRow()!.end).toEqual({ how: "stopped" });
    h.c.stop(null);
  });

  test.each(["button", "voice"])("that fails (%s): the row runs again, with its step", async (how) => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const h = await talk();
    // Every try fails: a spoken stop is sent again with his next words.
    failing = { stop: 99 };
    answers = [running(), later().promise];
    await h.say("buka Safari");
    await advance(1_000);
    if (how === "button") getQuickRow()!.stop();
    else await h.say("berhenti");
    await advance(1_000);
    expect(count("stop")).toBeGreaterThan(0);
    expect(getQuickRow()).toMatchObject({ end: null });
    expect(getQuickRow()!.step).not.toBeNull();
    warn.mockRestore();
    h.c.stop(null);
  });
});
