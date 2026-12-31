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
  ["Terima kasih.", 900, "on", "on"], // however clear the sound
  ["Thank you.", null, "on", "on"],
  ["Oke, terima kasih.", 900, "on+row", "turn"],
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

test.each<[string, number | null, Outcome, Outcome]>([
  // the text of a brief sound, its clear voice, what it does with no row there, and with one
  ["Oke.", CLEAR, "on+row", "on"], // a row that waits is never replaced
  ["Jangan.", CLEAR, "stop+row", "stop"],
  ["Stop.", CLEAR, "stop", "stop"],
  ["Kirim.", CLEAR, "on+row", "send"],
  ["Kirim.", CLEAR - 1, "on", "on"], // too little clear voice to send anything by it
  ["Manager jeda.", CLEAR, "pause", "pause"],
  ["Manager jeda.", null, "on", "on"],
])("brief %p with %p ms of clear voice and the row", (text, clear, without, beside) => {
  expect(outcomeOf({ text, clear, said: REPLY, brief: true, row: false })).toBe(without);
  expect(outcomeOf({ text, clear, said: REPLY, brief: true, row: true })).toBe(beside);
});

test("a brief stop word the reply says now is the reply; one that kept its level through the duck is his", () => {
  const said = ["one", "now stop the server"];
  expect(outcomeOf({ text: "Stop.", clear: CLEAR, said, brief: true })).toBe("on");
  expect(outcomeOf({ text: "Stop.", clear: CLEAR, said, brief: false })).toBe("stop");
});
