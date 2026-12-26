// What a chat he comes back to may claim: nothing that ended unheard still runs, nothing that may still run is finished.
import { describe, expect, test } from "bun:test";
import { emptyView, mergeSnapshot, takeSnapshot } from "../src/web/components/manager.session.model.tsx";
import { onWake, WAKE_AFTER_MS } from "../src/web/lib/managers.socket.ts";

const started = (u: string) => ({ type: "lifecycle", commandUuid: u, state: "started" });
const user = (u: string) => ({ type: "user", uuid: u, text: u });
const end = (u: string) => ({ type: "turn_end", userMessageUuid: u, costUsd: 0.1, durationMs: 5, isError: false });
const delta = (msgId: string, text: string) => ({ type: "delta", msgId, kind: "text", text });

describe("a snapshot after a gap", () => {
  const mid = () => mergeSnapshot(emptyView(), [started("u1"), user("u1"), delta("m1", "half an ans")]);

  test("a turn that ended unheard no longer runs, and its partial answer is gone", () => {
    const next = takeSnapshot(mid(), [started("u2"), user("u2"), end("u2")]);
    expect(next.chat.pending).toEqual([]);
    expect(next.chat.turn).toBe("idle");
    expect(next.chat.streaming).toEqual({});
    expect(next.chat.messages.map((m) => m.id)).toEqual(["u1", "u2"]);
  });

  test("a host that restarted in the middle of an answer leaves no partial one behind", () => {
    expect(takeSnapshot(mid(), []).chat.streaming).toEqual({});
  });

  test("a message the snapshot still names as queued stays open", () => {
    const held = mergeSnapshot(mid(), [{ type: "lifecycle", commandUuid: "u3", state: "queued" }]);
    const next = takeSnapshot(held, [started("u2"), user("u2"), { type: "lifecycle", commandUuid: "u3", state: "queued" }, end("u2")]);
    expect(next.chat.pending).toEqual(["u3"]);
    expect(next.chat.turn).toBe("running");
  });
});

describe("waking up", () => {
  test("calls after a long time hidden or the network back, not after a tab switch, and not once stopped", () => {
    const real = { document: globalThis.document, window: globalThis.window };
    const page = Object.assign(new EventTarget(), { visibilityState: "visible" });
    const net = new EventTarget();
    Object.assign(globalThis, { document: page, window: net });
    try {
      let at = 0;
      let calls = 0;
      const stop = onWake(() => calls++, () => at);
      const turn = (state: string) => { page.visibilityState = state; page.dispatchEvent(new Event("visibilitychange")); };
      turn("hidden");
      at += WAKE_AFTER_MS - 1;
      turn("visible");
      expect(calls).toBe(0);
      turn("hidden");
      at += WAKE_AFTER_MS;
      turn("visible");
      expect(calls).toBe(1);
      net.dispatchEvent(new Event("online"));
      expect(calls).toBe(2);
      stop();
      net.dispatchEvent(new Event("online"));
      expect(calls).toBe(2);
    } finally {
      Object.assign(globalThis, real);
    }
  });
});
