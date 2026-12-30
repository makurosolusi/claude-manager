import { afterAll, beforeAll, expect, test } from "bun:test";
import { holdPlainMic } from "../src/web/lib/conversation.lock.ts";
import { listenVoice } from "../src/web/lib/voice.told.ts";

// What the page tells the dashboard server of a dictation, so a voice key pressed in another app finds it.

const g = globalThis as unknown as Record<string, unknown>;
const real = (["window", "document"] as const).map((k) => [k, Object.getOwnPropertyDescriptor(g, k)] as const);
beforeAll(() => {
  Object.defineProperty(g, "window", { configurable: true, value: {} });
  Object.defineProperty(g, "document", { configurable: true, value: { visibilityState: "visible" } });
});
afterAll(() => {
  for (const [k, d] of real) if (d) Object.defineProperty(g, k, d); else delete g[k];
});

/** A page on a line of its own; `mics` is `mic` of each `vpage` it sent. */
function page() {
  const sent: Record<string, unknown>[] = [];
  const handlers = new Map<string, (f: never) => void>();
  const stop = listenVoice({
    up: true,
    sendVoice: (f) => (sent.push(f as Record<string, unknown>), true),
    on: ((name: string, fn: (f: never) => void) => (handlers.set(name, fn), () => {})) as never,
  }, () => {});
  const pages = () => sent.filter((f) => f.type === "vpage");
  const connect = (up: boolean) => handlers.get("connection")!({ up } as never);
  return { stop, connect, mics: () => pages().map((f) => ("mic" in f ? f.mic : "-")), inputs: () => pages().map((f) => f.input) };
}

test("a dictation is told as it starts and as it ends; a note recording is not", () => {
  const p = page();
  const first = holdPlainMic(), second = holdPlainMic();
  first();
  second();
  holdPlainMic("note")();
  expect(p.mics()).toEqual(["-", true, "-"]);
  expect(p.inputs()).toEqual([false, false, false]);
  p.stop();
});

test("a line that comes back while the page still dictates says so at once", () => {
  const release = holdPlainMic();
  const p = page();
  p.connect(false);
  p.connect(true);
  expect(p.mics()).toEqual([true, true]);
  release();
  expect(p.mics()).toEqual([true, true, "-"]);
  p.stop();
});
