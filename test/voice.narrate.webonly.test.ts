import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import type { Explicit } from "../src/voice/voice.explicit.ts";
import { createVoiceReplies, type RepliesDeps, type VoiceReplies } from "../src/voice/voice.replies.ts";
import type { VoiceScope } from "../src/voice/voice.types.ts";
import { useTempHome } from "./test.home.ts";

// Browser narration asks for the dashboard only. The speaker is a fake: nothing is played or sent.

const home = useTempHome();
let replies: VoiceReplies | undefined;
afterEach(() => replies?.dispose());

test("a webOnly speak is dropped once the owner's last message came from Telegram", async () => {
  const spoken: [string, VoiceScope][] = [];
  let now = 1_000_000;
  replies = createVoiceReplies({
    explicit: () => ({ speak: async (text: string, scope: VoiceScope) => (spoken.push([text, scope]), { spoken: true, where: "browser" }) }) as unknown as Explicit,
    settings: () => ({}) as ReturnType<RepliesDeps["settings"]>,
    token: async () => "", quiet: () => false, known: () => true, setVoice: async () => {}, emit: () => {}, log: () => {},
    file: join(home.home, "replies.json"), now: () => now,
  });
  const narrate = () => replies!.handlers["voice.speak"]({ managerId: "m1", text: "Saya klik Next", webOnly: true });

  replies.ownerText("m1", "halo", "telegram");
  expect(await narrate()).toMatchObject({ spoken: false, where: null });
  expect(spoken).toEqual([]);

  // A dropped narration does not use up the 5 s gap: a speak he asked for still goes to Telegram.
  expect((await replies.handlers["voice.speak"]({ managerId: "m1", text: "asked" })).spoken).toBe(true);
  now += 10_000;
  replies.ownerText("m1", "halo", "web");
  expect((await narrate()).spoken).toBe(true);
  expect(spoken).toEqual([["asked", "telegram"], ["Saya klik Next", "web"]]);
});
