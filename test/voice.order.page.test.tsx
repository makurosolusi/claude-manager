import { beforeEach, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { QuickRowView } from "../src/web/components/quick.row.tsx";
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
let stopFails = false;
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
const g = globalThis as Record<string, unknown>;

beforeEach(() => {
  calls.length = 0;
  answers = [];
  stopFails = false;
  const inner = g.fetch as typeof fetch;
  g.fetch = (async (input: unknown, init?: RequestInit) => {
    if (String(input) !== "/api/quick") return inner(input as string, init);
    const c = JSON.parse(String(init!.body)) as QuickCall;
    calls.push(c.do);
    if (c.do === "stop" && stopFails) return new Response("{}", { status: 500 });
    if (c.do !== "go" && c.do !== "more") return json({ kind: "pass", mac: "" });
    return json(await (answers.shift() ?? new Promise<QuickOut>(() => {})));
  }) as typeof fetch;
});

/** A running conversation whose first order is "buka Safari". */
async function talk() {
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
  return { c, say, sent };
}

/** The markup of the row as it stands. */
const rowHtml = () => renderToStaticMarkup(<QuickRowView row={getQuickRow()!} />);
const RUNNING: QuickOut = { kind: "steps", mac: "Studio", line: "key cmd+t", did: ['app "Safari"'], more: true };

test("Stop pressed: the running step is listed as sent until an answer without it", async () => {
  const { c, say } = await talk();
  let answer!: (o: QuickOut) => void;
  answers = [Promise.resolve(RUNNING), new Promise<QuickOut>((r) => { answer = r; })];
  await say("buka tab baru");
  await advance(1_000);
  getQuickRow()!.stop();
  await advance(100);
  expect(rowHtml()).toContain("Stopped");
  expect(rowHtml()).toMatch(/Open a new tab <span[^>]*>· sent, not sure it worked/);
  answer({ kind: "steps", mac: "Studio", did: ['app "Safari"'], more: false });
  await advance(1_000);
  expect(rowHtml()).toContain("Stopped");
  expect(rowHtml()).not.toContain("Open a new tab");
  c.stop(null);
});

test("a stop the dashboard did not get: the row runs again", async () => {
  stopFails = true;
  const { c, say } = await talk();
  answers = [Promise.resolve(RUNNING)];
  await say("buka tab baru");
  await advance(1_000);
  getQuickRow()!.stop();
  await advance(1_000);
  expect(getQuickRow()!.end).toBeNull();
  expect(rowHtml()).toContain("animate-spin");
  expect(rowHtml()).not.toContain("sent, not sure");
  c.stop(null);
});

test("a shortcut reads by the app opened before it, in done, unsure and running steps", async () => {
  const { c, say } = await talk();
  answers = [Promise.resolve({ kind: "steps", mac: "Studio", did: ['app "Safari"', "key cmd+t"], unsure: ["key cmd+w"], line: "key cmd+l", more: true } satisfies QuickOut)];
  await say("buka tab baru");
  await advance(1_000);
  expect(getQuickRow()).toMatchObject({ did: ["Open Safari", "Open a new tab"], unsure: ["Close the tab"], step: "Go to the address box" });
  c.stop(null);
});

test("saying berhenti during an order ends the row as Stopped, not Done", async () => {
  const { c, say, sent } = await talk();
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
