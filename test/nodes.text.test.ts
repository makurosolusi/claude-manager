import { expect, test } from "bun:test";
import { stripInvisible } from "../src/nodes/nodes.text.ts";

test("hieroglyph format controls, which draw as nothing, are stripped", () => {
  for (let c = 0x13430; c <= 0x1343f; c++) expect(stripInvisible(`a${String.fromCodePoint(c)}b`)).toBe("ab");
});

test("emoji and normal scripts stay as written", () => {
  const kept = "\u{13000}\u{1342f} \u{13440} \u{1f468}‍\u{1f469}‍\u{1f467} ❤️ café مرحبا नमस्ते 日本語";
  expect(stripInvisible(kept)).toBe(kept);
});
