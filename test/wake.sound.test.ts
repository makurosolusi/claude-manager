import { expect, test } from "bun:test";
import heard from "./fixtures/wake.heard.json";
import { fold, nameLen, wordsIn } from "../src/web/lib/wake.sound.ts";
import { callIn } from "../src/web/lib/wake.words.ts";

// Judged by what the recogniser wrote for real recordings (T-2781). The floors are what the counted patterns find on these lists.

const found = (list: readonly string[]) => list.filter((t) => callIn(t, []) !== null);

test("recorded calls are known by their sound, recorded near misses are none", () => {
  expect(found(heard.greeted).length).toBeGreaterThanOrEqual(96);
  expect(found(heard.alone).length).toBeGreaterThanOrEqual(8);
  expect(found(heard.other)).toEqual([]);
});

test("real words that sound like it are left out, also where anything goes", () => {
  for (const said of ["minggir", "mangga dua", "menjaga", "mengejar bola", "mana jeruknya"]) expect([said, nameLen(wordsIn(said), 0, true)]).toEqual([said, 0]);
  expect(nameLen(wordsIn("mana jer"), 0, true)).toBe(2);
  expect(nameLen(wordsIn("mana jer"), 0, false)).toBe(0);
  expect(nameLen([], 0, true)).toBe(0);
});

test("spellings said alike fold into one", () => {
  expect(["ammel", "sarry", "vicky", "zaqh"].map(fold)).toEqual(["amel", "sari", "fiki", "sak"]);
});

test("a sentence end is known, and noise tags are no words", () => {
  expect(wordsIn("He-i - ya… Manajer-nya").map((w) => [w.plain, w.opens, w.paused]))
    .toEqual([["hei", false, false], ["ya", false, true], ["manajernya", true, true]]);
  expect(wordsIn("Jadi [musik.] begitu, ya. Manager").map((w) => [w.plain, w.opens]))
    .toEqual([["jadi", false], ["begitu", false], ["ya", false], ["manager", true]]);
});
