import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { startRepliesFor, startVoiceFor } from "../src/host/host.voice.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import type { VoiceDeps, VoiceHost } from "../src/voice/voice.host.ts";
import { REPLIES_IDLE_MS } from "../src/voice/voice.replies.ts";
import type { VoiceModeEvent } from "../src/voice/voice.types.ts";
import { useTempHome } from "./test.home.ts";

// The host's voice replies wiring: owner words flip the mode on the dashboard, events go out, and Telegram stays text.

const ctx = useTempHome();

test("nothing is spoken while a conversation is being recorded, not even the reply to the owner's own words", () => {
  let recording = true;
  let deps: VoiceDeps | undefined;
  const said: string[] = [];
  const voice = { explicit: { prepare: () => {}, stopReply: () => false, openReply: () => (said.push("open"), { say: () => {}, next: () => {}, end: () => {}, cancel: () => {}, done: Promise.resolve({ spoken: true }) }) } } as unknown as VoiceHost;
  startVoiceFor({ list: () => [], telegram: () => undefined, sleeping: () => false, recording: () => recording, claudeBin: "claude", notice: () => {}, withdraw: () => {}, toBrowser: () => {}, log: () => {}, start: (d) => ((deps = d), voice) });
  expect(deps!.quiet()).toBe(true);
  const replies = startRepliesFor({ voice: () => voice, list: () => [{ id: "m1" } as ManagerRecord], sleeping: () => false, recording: () => recording, emit: () => {}, log: () => {}, token: async () => "k", file: join(ctx.app, "voice", "replies.json") })!;
  try {
    const turn = (msgId: string) => {
      replies.ownerText("m1", "bacakan", "web");
      replies.onEvent({ type: "ev", managerId: "m1", ev: { type: "user", text: "bacakan" } } as never);
      replies.onEvent({ type: "ev", managerId: "m1", ev: { type: "delta", kind: "text", msgId, text: "Hello there. " } } as never);
    };
    turn("x");
    expect(said).toEqual([]);
    recording = false;
    expect(deps!.quiet()).toBe(false);
    turn("y"); // the message that began during the recording stays unread
    expect(said).toEqual(["open"]);
  } finally {
    replies.dispose();
  }
});

describe("startRepliesFor", () => {
  test("dashboard voice replies on by his words, off after 6 h idle; his words on Telegram switch nothing", async () => {
    let t = 1_000_000;
    const events: VoiceModeEvent[] = [];
    const replies = startRepliesFor({ voice: () => undefined, list: () => [{ id: "m1" } as ManagerRecord], sleeping: () => false, emit: (e) => void events.push(e), log: () => undefined,
      token: async () => null, file: join(ctx.app, "voice", "replies.json"), now: () => t })!;
    try {
      expect(replies.ownerText("m1", "bacakan", "telegram").flip).toBeNull();
      expect(events).toEqual([]);
      expect(replies.ownerText("m1", "bacakan", "web").flip).toBe("on");
      expect(events.map((e) => [e.scope, e.on])).toEqual([["web", true]]);
      t += REPLIES_IDLE_MS;
      expect((await replies.state()).web).toEqual({});
      expect(events.at(-1)).toMatchObject({ scope: "web", on: false, reason: "idle" });
    } finally {
      replies.dispose();
    }
  });
});
