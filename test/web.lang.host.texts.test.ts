import { afterEach, expect, test } from "bun:test";
import { setCurrentLang } from "../src/lang/lang.ts";
import { waitingText, type WaitingOn } from "../src/host/waiting.on.ts";
import { CONV_SAY, convNote } from "../src/web/lib/conversation.vad.ts";
import { managerStatus, waitingWords } from "../src/web/lib/managers.status.ts";
import { divisionLabel } from "../src/web/lib/workspace.manager.mark.ts";

// Texts that are kept as English data and drawn in the page's language.

afterEach(() => setCurrentLang("en"));

const NOW = Date.parse("2026-01-01T12:00:00Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const helpers = (n: number): WaitingOn => ({ kind: "workers", workers: Array.from({ length: n }, (_, i) => ({ name: `coder${i}`, role: "coder", task: "", startedAt: ago(12) })) });
const WAITS: WaitingOn[] = [
  helpers(1), helpers(5), { kind: "owner", what: "question", tool: "AskUserQuestion", since: ago(4) },
  { kind: "owner", what: "tool", tool: "Bash", since: ago(4) }, { kind: "timer", due: ago(-1), label: "automatic resume" }, { kind: "timer", due: ago(-1), label: "something new" },
];

test("in English the page's waiting line is the host's, word for word", () => {
  expect(WAITS.map((w) => waitingWords(w, NOW))).toEqual(WAITS.map((w) => waitingText(w, NOW)));
});

test("in Indonesian the waiting line of a chat row is drawn from the same fields, and the host's text stays English", () => {
  setCurrentLang("id");
  const row = managerStatus({ status: "waiting", exit: null,lastEventAt: ago(1), createdAt: ago(9), waitingOn: helpers(5) }, NOW);
  expect(row.reason).toStartWith("Menunggu 5 pembantu: coder0 (");
  expect(row.reason).toEndWith(" +2");
  expect(waitingWords(WAITS[2], NOW)).toStartWith("Menunggu jawaban Anda (AskUserQuestion, ");
  expect(waitingText(helpers(1), NOW)).toStartWith("Waiting on 1 helper: ");
});

test("a conversation note is compared in English and drawn in the page's language, with its reason", () => {
  expect(convNote(CONV_SAY.stopped)).toBe("Conversation ended.");
  setCurrentLang("id");
  expect(convNote(CONV_SAY.stopped)).toBe("Percakapan selesai.");
  expect(convNote(`${CONV_SAY.notSent} Host is down.`)).toBe("Percakapan selesai: pesan Anda tidak bisa dikirim. Host is down.");
  expect(convNote("Something else")).toBe("Something else");
});

test("the built-in division is drawn in the page's language; other names are what the owner wrote", () => {
  setCurrentLang("id");
  expect([divisionLabel("Default"), divisionLabel("Frontend")]).toEqual(["Bawaan", "Frontend"]);
});
