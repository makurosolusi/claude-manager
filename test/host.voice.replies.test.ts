import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { startRepliesFor } from "../src/host/host.voice.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { REPLIES_IDLE_MS } from "../src/voice/voice.replies.ts";
import type { VoiceModeEvent } from "../src/voice/voice.types.ts";
import { useTempHome } from "./test.home.ts";

// The host's voice replies wiring: owner words flip the mode, events go out, and the idle switch-off line reaches Telegram.

const ctx = useTempHome();

describe("startRepliesFor", () => {
  test("Telegram voice replies on by his words; after 6 h idle they switch off and the line is told", async () => {
    let t = 1_000_000;
    const events: VoiceModeEvent[] = [];
    const told: string[] = [];
    const replies = startRepliesFor({ voice: () => undefined, list: () => [{ id: "m1" } as ManagerRecord], sleeping: () => false, emit: (e) => void events.push(e), tell: (l) => void told.push(l), log: () => undefined,
      token: async () => null, file: join(ctx.app, "voice", "replies.json"), now: () => t })!;
    try {
      expect(replies.ownerText("m1", "bacakan", "telegram").flip).toBe("on");
      expect(events.map((e) => [e.scope, e.on])).toEqual([["telegram", true]]);
      t += REPLIES_IDLE_MS;
      expect((await replies.state()).telegram).toBeNull();
      expect(events.at(-1)).toMatchObject({ scope: "telegram", on: false, reason: "idle" });
      expect(told).toHaveLength(1);
    } finally {
      replies.dispose();
    }
  });
});
