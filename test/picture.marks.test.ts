import { describe, expect, test } from "bun:test";
import { hookPromptOf, isEarlierPicture, markInsertion, onlyMarks, pictureMark, pictureNumbers, pictureWord, shiftMarks, splitMarks, wireContent, withoutLabels, withoutMarks, withoutPicture } from "../src/attachments/picture.marks.ts";

/** `text` with "|" as the cursor (or "<…>" as the selection), after the marks went in. */
function typed(text: string, marks: string[], words = ""): string {
  const start = text.search(/[|<]/);
  const end = text.includes("<") ? text.indexOf(">") - 1 : start;
  const plain = text.replace(/[|<>]/g, "");
  return plain.slice(0, start) + markInsertion(plain, start, end, marks, words) + plain.slice(end);
}

describe("a mark", () => {
  test("takes its word from the language setting", () => {
    for (const s of ["id", "Indonesian", "Bahasa Indonesia", "indonesia"]) expect(pictureMark(2, pictureWord(s))).toBe("[Gambar 2]");
    for (const s of [null, undefined, "", "en", "Japanese", "Idiom"]) expect(pictureMark(2, pictureWord(s))).toBe("[Image 2]");
  });

  test("is found in both languages and any case; unknown numbers and other brackets stay text", () => {
    const parts = splitMarks("a [Image 1] b [gambar 2][IMAGE 1] [Image 3] [Image 0] [Image #1] [1] arr[image 1x]", (n) => n <= 2);
    expect(parts.filter((p) => p.n)).toEqual([{ text: "[Image 1]", n: 1 }, { text: "[gambar 2]", n: 2 }, { text: "[IMAGE 1]", n: 1 }]);
    expect(parts.at(-1)!.text).toBe(" [Image 3] [Image 0] [Image #1] [1] arr[image 1x]");
    expect(splitMarks("", () => true)).toEqual([{ text: "" }]);
    expect([onlyMarks("[Image 1] [gambar 2]"), onlyMarks("see [Image 1]"), onlyMarks("")]).toEqual([true, false, false]);
  });

  test("goes in with one space around it, only where the text needs it", () => {
    expect(typed("the button in| is tight", ["[Image 1]"])).toBe("the button in [Image 1] is tight");
    expect(typed("the button in | is tight", ["[Image 1]"])).toBe("the button in [Image 1] is tight");
    expect(typed("the button in |is tight", ["[Image 1]"])).toBe("the button in [Image 1] is tight");
    expect(typed("like (|), ok", ["[Image 1]"])).toBe("like ([Image 1]), ok");
    expect(typed("like|.", ["[Image 1]"])).toBe("like [Image 1].");
    expect(typed("|", ["[Image 1]", "[Image 2]"])).toBe("[Image 1] [Image 2] "); // the next word is typed right after
    expect(typed("one\n|", ["[Image 1]"])).toBe("one\n[Image 1] ");
  });

  test("follows words pasted with it, and a paste replaces the selection", () => {
    expect(typed("see <old> here", ["[Image 1]"], "new")).toBe("see new [Image 1] here");
    expect(typed("see |", [], "words only")).toBe("see words only");
  });
});

describe("a removed picture", () => {
  test("takes its marks along, and the later numbers move up in every language", () => {
    expect(withoutPicture("in [Image 1] and [Gambar 2], like [image 3]", 1, 3, true)).toBe("in and [Gambar 1], like [image 2]");
    expect(withoutPicture("[Image 2] first, then [Image 1].", 2, 2, true)).toBe("first, then [Image 1].");
    expect(withoutPicture("a [Image 1] [Image 1] b", 1, 1, true)).toBe("a b");
    expect(withoutPicture("a [Image 1].\n[Image 1]\nb [Image 1]", 1, 1, true)).toBe("a.\n\nb");
  });

  test("leaves numbers no picture has, and text without marks, as they are", () => {
    expect(withoutPicture("[Image 1] [Image 7] arr[2]", 1, 2, true)).toBe("[Image 7] arr[2]");
    expect(withoutPicture("two  spaces , kept ", 1, 2, true)).toBe("two  spaces , kept ");
  });

  test("a failed upload leaves no mark, but the other numbers stay until it is removed", () => {
    expect(withoutPicture("[Image 1] [Image 2] [Image 3]", 2, 3, false)).toBe("[Image 1] [Image 3]");
  });

  test("marks shift behind pictures that were there first, and go when the text goes on alone", () => {
    expect(shiftMarks("[Image 1] and [Gambar 2] and [Image 9]", 2, 3)).toBe("[Image 4] and [Gambar 5] and [Image 9]");
    expect(withoutMarks("in [Image 1] make it [Gambar 2]")).toBe("in make it");
  });
});

describe("the turn as the model gets it", () => {
  const img = (data: string) => ({ type: "image" as const, source: { data } });

  test("each picture right after its label, the owner's text whole and last", () => {
    expect(wireContent("make [Image 1] like [Image 2]", [{ ...img("a"), tag: { name: "image.png" } }, { ...img("b"), tag: { name: "log\nin (2).png" } }])).toEqual([
      { type: "text", text: "Image 1:" }, img("a"), { type: "text", text: "Image 2 (log in 2 .png):" }, img("b"), { type: "text", text: "make [Image 1] like [Image 2]" },
    ]);
    expect(wireContent("no pictures", [])).toBe("no pictures");
  });

  test("pictures of an earlier message don't take this turn's numbers", () => {
    const content = wireContent("t", [{ ...img("old"), tag: { n: 2, earlier: 1 } }, img("new")]) as { type: string; text?: string }[];
    expect(content.map((b) => b.text ?? "img")).toEqual(["Image 2 from earlier message 1:", "img", "Image 1:", "img", "t"]);
    expect([isEarlierPicture(content, 1), isEarlierPicture(content, 3)]).toEqual([true, false]);
    expect(withoutLabels(content).map((b) => b.text ?? "img")).toEqual(["img", "img", "t"]);
    expect(hookPromptOf(content)).toBe("Image 2 from earlier message 1:\nImage 1:\nt");
  });

  test("numbers go by the image's own index: a gap or a carried image shifts nothing", () => {
    expect(pictureNumbers([{}, {}])).toEqual([1, 2]);
    expect(pictureNumbers([{ idx: 0 }, { idx: 2 }])).toEqual([1, 3]);
    expect(pictureNumbers([{ idx: 0, earlier: true }, { idx: 1 }, { idx: 2 }])).toEqual([null, 1, 2]);
  });
});
