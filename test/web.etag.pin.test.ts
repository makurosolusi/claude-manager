import { expect, test } from "bun:test";
import { canUndo, writeTag } from "../src/web/lib/etag.pin.ts";

const pin = { etag: "B", page: "A" }; // saved from a page at A, the save returned B

test("Undo stays while the page shows the save or has not refetched, and goes on a newer change", () => {
  expect([canUndo(pin, "A"), canUndo(pin, "B"), canUndo(pin, "C"), canUndo(null, "A")]).toEqual([true, true, false, false]);
});

test("a new change carries the save's etag until the page refetches, then the page's", () => {
  expect([writeTag(null, "A"), writeTag(pin, "A"), writeTag(pin, "B"), writeTag(pin, "C")]).toEqual(["A", "B", "B", "C"]);
});
