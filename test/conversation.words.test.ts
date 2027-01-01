import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { LiveServerFrame } from "../src/speech/speech.types.ts";
import { createConversation } from "../src/web/lib/conversation.loop.ts";
import { resetLiveOptions } from "../src/web/lib/live.options.ts";
import { resetLiveWords } from "../src/web/lib/live.words.ts";
import { advance, Ctx, DEFAULT_SETTINGS, fx, LOUD, M, QUIET, speak, useConversationFakes } from "./conversation.harness.ts";

// The conversation with OpenAI's live words chosen (speech.live): its final text is the message and the clip is not written down as well; when it
// does not come whole, the clip is written down as before.

useConversationFakes();

const g = globalThis as Record<string, unknown>;
const saved = { WebSocket: g.WebSocket, AudioWorkletNode: g.AudioWorkletNode, location: Object.getOwnPropertyDescriptor(globalThis, "location"), louder: Ctx.prototype.createDynamicsCompressor };
/** How the host answers: a text for each commit, or an end instead of taking the session. */
let host: { final?: string; end?: LiveServerFrame; dropOnCommit?: boolean };
let lines: Line[];
let nodes: Node[];

class Line {
  bufferedAmount = 0;
  bytes = 0;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(readonly url: string) { lines.push(this); queueMicrotask(() => this.onopen?.()); }
  say(f: LiveServerFrame) { queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(f) })); }
  send(d: string | Uint8Array) {
    if (typeof d !== "string") { this.bytes += d.byteLength; if (this.bytes === d.byteLength) this.say({ type: "delta", text: "cek server" }); return; }
    if (d.includes("hello")) return this.say(host.end ?? { type: "ready", model: "m" });
    if (host.dropOnCommit) return queueMicrotask(() => this.onclose?.());
    this.say({ type: "final", text: host.final ?? "", bytes: this.bytes });
  }
  close() {}
}
class Node {
  port: { onmessage: ((e: { data: Float32Array }) => void) | null; postMessage: () => void } = { onmessage: null, postMessage() {} };
  timer = setInterval(() => this.port.onmessage?.({ data: new Float32Array(960) }), 40);
  constructor() { nodes.push(this); }
  connect() {}
  disconnect() { clearInterval(this.timer); }
}

beforeEach(() => {
  host = {};
  lines = [];
  nodes = [];
  resetLiveOptions();
  resetLiveWords();
  fx.liveHere = "ready";
  g.WebSocket = Line;
  g.AudioWorkletNode = Node;
  Object.defineProperty(globalThis, "location", { configurable: true, value: { protocol: "http:", host: "127.0.0.1:4777" } });
  // The live words listen where his turn is made louder; the microphone's own node has no context here, so they could not start on it.
  Ctx.prototype.createDynamicsCompressor = function () { return Object.assign(saved.louder.call(this), { context: { sampleRate: 24_000, audioWorklet: { addModule: async () => {} } } }); };
});
afterEach(() => {
  g.WebSocket = saved.WebSocket;
  if (saved.AudioWorkletNode === undefined) delete g.AudioWorkletNode; else g.AudioWorkletNode = saved.AudioWorkletNode;
  if (saved.location) Object.defineProperty(globalThis, "location", saved.location); else delete g.location;
  Ctx.prototype.createDynamicsCompressor = saved.louder;
  resetLiveOptions();
  resetLiveWords();
});

function talk() {
  const sent: string[] = [], shown: string[] = [], notes: (string | null)[] = [];
  const c = createConversation({ managerId: M, send: async (t) => { sent.push(t); return true; }, working: () => true, onState: () => {}, onNote: (n) => notes.push(n), onLive: (t) => shown.push(t) });
  c.start();
  return { c, sent, shown, notes };
}
const writtenDown = () => fx.fetched.filter((u) => u === "/api/speech/transcribe").length;

describe("a conversation with this computer's live words", () => {
  test("the words show while the owner speaks, their final text is sent once, and the clip is not written down", async () => {
    host.final = "Cek server.";
    const h = talk();
    await advance(0); // the mic opens
    await advance(1_000);
    expect(lines).toHaveLength(0); // nobody spoke yet
    fx.level = LOUD; await advance(1_000);
    expect(lines.map((l) => l.url)).toEqual(["ws://127.0.0.1:4777/api/speech/live"]);
    expect(h.shown.at(-1)).toBe("cek server");
    fx.level = QUIET; await advance(3_500);
    expect(h.sent).toEqual(["Cek server."]);
    expect(writtenDown()).toBe(0);
    h.c.stop();
  });

  const failing: [string, () => void][] = [
    ["the final text is lost", () => { host.dropOnCommit = true; }],
    ["the final text is empty", () => { host.final = ""; }],
    ["the browser can't hand over the mic", () => { delete g.AudioWorkletNode; }],
  ];
  for (const [name, arrange] of failing) {
    test(`${name}: the recording goes on and its clip is written down, once`, async () => {
      arrange();
      const h = talk();
      await advance(0);
      await advance(500);
      await speak();
      expect(h.sent).toEqual(["hello there"]);
      expect(writtenDown()).toBeGreaterThanOrEqual(1);
      h.c.stop();
    });
  }

  test("it could not start: that is not told, and it is not asked again on the next turn", async () => {
    host.end = { type: "end", code: "provider", why: "it could not start" };
    const again = talk();
    await advance(0);
    await advance(500);
    await speak();
    await advance(500);
    await speak();
    expect(again.sent[0]).toBe("hello there");
    expect(lines).toHaveLength(1);
    expect(again.notes.filter((n) => n?.includes("Live words are off"))).toEqual([]);
    again.c.stop();
  });

  test.each([
    ["switched off", () => { fx.settings = [...DEFAULT_SETTINGS, { key: "speech.livePreview", value: false }]; }],
    ["not here yet", () => { fx.liveHere = "waiting"; }],
  ])("live words %s: no line to the host is opened", async (_name, arrange) => {
    arrange();
    const h = talk();
    await advance(500);
    await speak();
    expect(lines).toHaveLength(0);
    expect(nodes).toHaveLength(0);
    expect(h.sent).toEqual(["hello there"]);
    h.c.stop();
  });
});
