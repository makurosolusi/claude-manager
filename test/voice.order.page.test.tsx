import { beforeEach, expect, test } from "bun:test";
import { createConversation } from "../src/web/lib/conversation.loop.ts";
import { CONV } from "../src/web/lib/conversation.vad.ts";
import { LIVE_FALLBACK } from "../src/web/lib/live.fallback.ts";
import { resetLiveOptions } from "../src/web/lib/live.options.ts";
import { getQuickRow } from "../src/web/lib/quick.client.ts";
import type { QuickCall, QuickOut } from "../src/voice/quick.types.ts";
import { advance, fx, LOUD, M, QUIET, useConversationFakes } from "./conversation.harness.ts";

// T-2373: a "berhenti" that he says stops the order; the row must say so, as after the Stop button.

useConversationFakes();

const calls: QuickCall["do"][] = [];
let answers: Promise<QuickOut>[] = [];
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
const g = globalThis as Record<string, unknown>;

beforeEach(() => {
  calls.length = 0;
  answers = [];
  const inner = g.fetch as typeof fetch;
  g.fetch = (async (input: unknown, init?: RequestInit) => {
    if (String(input) !== "/api/quick") return inner(input as string, init);
    const c = JSON.parse(String(init!.body)) as QuickCall;
    calls.push(c.do);
    if (c.do !== "go" && c.do !== "more") return json({ kind: "pass", mac: "" });
    return json(await (answers.shift() ?? new Promise<QuickOut>(() => {})));
  }) as typeof fetch;
});

test("saying berhenti during an order ends the row as Stopped, not Done", async () => {
  resetLiveOptions();
  fx.liveHere = "ready";
  const sent: string[] = [];
  const c = createConversation({ managerId: M, working: () => false, onNote: () => {}, onLive: () => {}, onState: () => {}, send: async (t) => { sent.push(t); return true; } });
  c.start();
  await advance(0);
  const say = async (text: string) => {
    fx.transcript = text;
    fx.level = LOUD;
    for (let t = 0; t < CONV.SPEECH_START_MS + LIVE_FALLBACK.firstMs + 1_000; t += 500) { fx.recs.at(-1)!.ondataavailable?.({ data: new Blob(["v"]) }); await advance(500); }
    fx.level = QUIET;
  };
  let answer!: (o: QuickOut) => void;
  answers = [Promise.resolve({ kind: "steps", mac: "Studio", line: 'app "Safari"', did: [], more: true }), new Promise<QuickOut>((r) => { answer = r; })];
  await say("buka Safari");
  await advance(1_000);
  await say("berhenti");
  await advance(1_000);
  expect(calls.filter((d) => d === "stop")).toEqual(["stop"]);
  // What the dashboard answers to the waiting "more" after a stop by him (quick.order.ts view): no note, no why.
  answer({ kind: "steps", mac: "Studio", did: ['app "Safari"'], more: false });
  await advance(1_000);
  expect(sent).toEqual([]);
  expect(getQuickRow()!.end).toEqual({ how: "stopped" });
  c.stop(null);
});
