import { afterEach, describe, expect, test } from "bun:test";
import { pictureWord } from "../src/attachments/picture.marks.ts";
import { currentLang, INTERFACE_INDONESIAN, langOf, setCurrentLang, words } from "../src/lang/lang.ts";

afterEach(() => setCurrentLang("en"));

const SAY = words(
  { save: "Save", tasks: (n: number) => (n === 1 ? "1 task" : `${n} tasks`), menu: { open: "Open" } },
  { save: "Simpan", tasks: (n) => `${n} tugas`, menu: { open: "Buka" } },
);

describe("words", () => {
  test("the language in use picks the side; an argument overrides it", () => {
    expect([SAY().save, SAY().tasks(1), SAY().menu.open]).toEqual(["Save", "1 task", "Open"]);
    expect(SAY("id").tasks(3)).toBe("3 tugas");
    setCurrentLang("id");
    expect([SAY().save, SAY().tasks(1), SAY().menu.open]).toEqual(["Simpan", "1 tugas", "Buka"]);
    expect(SAY("en").save).toBe("Save");
  });

  test("tsc refuses a table whose two sides differ", () => {
    const f = (n: number) => `${n} tasks`;
    // Never run (the tables would join the real ones), only compiled: each `words` below is an error for tsc, and one that stops being an
    // error fails `tsc --noEmit` as an unused directive.
    const refused = () => {
      // @ts-expect-error a missing key
      words({ a: "A", b: "B" }, { a: "A" });
      // @ts-expect-error an extra key
      words({ a: "A" }, { a: "A", b: "B" });
      // @ts-expect-error a missing key inside
      words({ a: { b: "B" } }, { a: {} });
      // @ts-expect-error another argument type
      words({ f }, { f: (n: string) => n });
      // @ts-expect-error one argument more
      words({ f }, { f: (n: number, more: string) => `${n}${more}` });
      // @ts-expect-error a function that gives no text
      words({ f }, { f: (n: number) => n });
      // @ts-expect-error text where the English side has a function
      words({ f }, { f: "tugas" });
    };
    expect(refused).toBeFunction();
    expect(words({ f }, { f: () => "banyak tugas" })("id").f(2)).toBe("banyak tugas"); // trailing arguments may be left out
  });
});

describe("langOf", () => {
  test("Indonesian by any of its names once the switch is on; English for everything else", () => {
    expect(["id", " ID ", "id-ID", "Indonesia", "Indonesian", "bahasa Indonesia"].map((l) => langOf(l, true))).toEqual(Array(6).fill("id"));
    expect([null, undefined, "", "en", "English", "ja", "Idris"].map((l) => langOf(l, true))).toEqual(Array(7).fill("en"));
  });
  test("the switch is on (wave 1): an Indonesian owner gets Indonesian, everybody else English; off again is the way back", () => {
    expect(INTERFACE_INDONESIAN).toBe(true);
    expect([langOf("id"), langOf("ja"), langOf(null)]).toEqual(["id", "en", "en"]); // null: "Automatic"
    expect(langOf("id", false)).toBe("en");
    expect(currentLang()).toBe("en"); // nothing is Indonesian until the page says so
  });
  test("the word of a picture mark still follows the setting itself", () => {
    expect([pictureWord("id"), pictureWord("Bahasa"), pictureWord("en"), pictureWord(null)]).toEqual(["Gambar", "Gambar", "Image", "Image"]);
  });
});
