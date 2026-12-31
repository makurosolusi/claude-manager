// What the list and the open conversation say about a chat, a media message and one of Telegram's own lines.
import { afterEach, expect, test } from "bun:test";
import { setCurrentLang } from "../src/lang/lang.ts";
import { chatTitle, eventText, lengthText, mediaText } from "../src/web/lib/chats.words.ts";

afterEach(() => setCurrentLang("en"));

test("a chat's title: its name on one line, Telegram's own ones in his language", () => {
  expect(chatTitle({ kind: "group", name: " Kerja\n Senin " })).toBe("Kerja Senin");
  expect(chatTitle({ kind: "deleted", name: "" })).toBe("Deleted account");
  expect(chatTitle({ kind: "person", name: "" })).toBe("Someone");
  setCurrentLang("id");
  expect(chatTitle({ kind: "self", name: "Malik" })).toBe("Pesan Tersimpan");
});

test("media: the word, and its name when it has one", () => {
  expect(mediaText({ kind: "voice" })).toBe("Voice message");
  expect(mediaText({ kind: "file", name: "budget.pdf" })).toBe("File · budget.pdf");
  expect(mediaText({ kind: "sticker", name: "👍" })).toBe("Sticker 👍");
});

test("Telegram's own lines", () => {
  const event = (o: object) => eventText({ what: "other", who: "Ana", text: null, seconds: null, ...o } as Parameters<typeof eventText>[0]);
  expect(event({ what: "call", seconds: 187 })).toBe("Ana called · 3:07");
  expect(event({ what: "call" })).toBe("Ana called");
  expect(event({ what: "title", text: "Tim\nBaru" })).toBe("Ana changed the name to Tim Baru");
  expect(event({ what: "joined", who: null })).toBe("Someone joined");
  expect(lengthText(3_661)).toBe("61:01");
});
