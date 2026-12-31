import { describe, expect, test } from "bun:test";
import { clearLang, plainLang, type PlainLang } from "../src/voice/voice.which.ts";

// Which language a text read aloud is in (docs/plans/spoken-language-2026-12.md).

describe("clearLang", () => {
  const cases: [text: string, lang: PlainLang | null][] = [
    ["Dugaan Anda benar, Malik.", "id"],
    ["Siap sekitar pukul 10.00.", "id"],
    ["Terbukti.", "id"],
    ["Perbaikannya dipasangkan.", "id"], // by shape alone
    ["The build is ready.", "en"],
    ["Saya pasang sekarang.", "id"],
    ["Tombol \"Dangerously skip permissions\" hilang.", "id"],
    ["SAYA SUDAH CEK.", "id"],
    ["Done.", null], // one English word is not enough
    ["Selesai [unverified r-a0157a36] [unverified r-a7efd518].", "id"], // letters inside an id are no words
    ["[unverified r-a0157a36]", null],
    ["OK.", null],
    ["10.00", null],
    ["The yang", null], // a tie
    ["", null],
    ["👍🎉", null],
    ["https://example.test/the/build/is/ready", null],
    ["`the build is ready`", null],
    ["```\nif this is the one\n```", null],
    ["\"The build is ready\" “and it was done” 'we are here'", null],
    ["It's the user's build, don't stop.", "en"], // apostrophes open no quote
  ];
  for (const [text, lang] of cases) test(`${JSON.stringify(text)} is ${lang}`, () => expect(clearLang(text)).toBe(lang));

  test("a link's words are read, its address is not counted", () => {
    expect(clearLang("[hasil](https://example.test/this-is-the-one)")).toBe("id");
  });
});

test("plainLang keeps the language it had when the text does not say, English when none is given", () => {
  expect([plainLang("10.00", "id"), plainLang("10.00", "en"), plainLang("10.00")]).toEqual(["id", "en", "en"]);
  expect(plainLang("The build is ready.", "id")).toBe("en");
});
