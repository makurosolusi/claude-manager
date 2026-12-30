import { expect, test } from "bun:test";
import { outcomeOf, type Outcome } from "../src/web/lib/conversation.outcome.ts";
import { CONV } from "../src/web/lib/conversation.vad.ts";

const REPLY = ["berhenti sebentar dulu","the build passed", "ready to go out"];
const CLEAR = CONV.CLEAR_MS;

test.each<[string, number | null, Outcome, Outcome]>([
  // the text, its clear voice, what it does when brief, and when it paused the reply
  ["", CLEAR, "on", "on"],
  ["…", CLEAR, "on", "on"],
  ["Terima kasih.", CLEAR, "on", "on"], // a thanks nobody said
  ["the build", CLEAR, "on", "on"],
  ["Stop.", CLEAR, "stop", "stop"],
  ["Stop, stop.", 0, "stop", "stop"],
  ["Hentikan dulu.", null, "stop", "stop"],
  ["Berhenti.", CLEAR, "stop", "stop"], // the reply said it, but two clips ago
  ["Jangan.", CLEAR, "stop+row", "turn"],
  ["Batalkan.", 0, "stop+row", "turn"],
  ["Tidak.", CLEAR, "on+row", "turn"],
  ["Tidak.", CLEAR - 1, "on", "turn"],
  ["Tidak.", null, "on", "turn"],
  ["Hentikan build itu sekarang", CLEAR, "on+row", "turn"],
])("%p with %p ms of clear voice", (text, clear, brief, long) => {
  expect(outcomeOf({ text, clear, said: REPLY, brief: true })).toBe(brief);
  expect(outcomeOf({ text, clear, said: REPLY, brief: false })).toBe(long);
});

test("a brief stop word the reply says now is the reply; one that kept its level through the duck is his", () => {
  const said = ["one", "now stop the server"];
  expect(outcomeOf({ text: "Stop.", clear: CLEAR, said, brief: true })).toBe("on");
  expect(outcomeOf({ text: "Stop.", clear: CLEAR, said, brief: false })).toBe("stop");
});
