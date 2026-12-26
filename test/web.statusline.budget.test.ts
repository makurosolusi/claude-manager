import { describe, expect, test } from "bun:test";
import { savedNotice } from "../src/web/components/claude.statusline.tsx";

describe("status line Undo", () => {
  test("Undo carries the etag the save returned", () => {
    expect(savedNotice("minimal", "etag-after", "standard")).toMatchObject({ undo: "standard", etag: "etag-after" });
    expect(savedNotice("standard", "x")).toEqual({ tone: "success", text: "Undone." });
  });
});
