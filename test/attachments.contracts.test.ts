import { expect, test } from "bun:test";
import { ATTACHMENTS_API, MISSING, attachmentUrl } from "../src/attachments/attachments.types.ts";
import { ORPHAN_KEEP_DAYS, STORAGE_TICK_MS, THUMB_EDGE_PX } from "../src/attachments/storage.types.ts";
import { MAX_IMAGE_BYTES, MAX_TOOL_IMAGE_BYTES, imageTooLargeText } from "../src/workspace.limits.ts";

const MIB = 1024 * 1024;

test("attachmentUrl keeps its plain form and adds ?size=thumb on request", () => {
  expect(attachmentUrl("a b")).toBe(`${ATTACHMENTS_API}/a%20b`);
  expect(attachmentUrl("abc", "thumb")).toBe(`${ATTACHMENTS_API}/abc?size=thumb`);
});

test("imageTooLargeText names the file, its size and the limit", () => {
  expect(imageTooLargeText("big.png", 6.2 * MIB)).toBe("big.png is 6.2 MB; chat images can be at most 3.75 MB (the model's limit).");
});

test("the tool image cap is 3/4 of 10 MiB, above the chat image cap", () => {
  expect(MAX_TOOL_IMAGE_BYTES).toBe(7.5 * MIB);
  expect(MAX_TOOL_IMAGE_BYTES).toBeGreaterThan(MAX_IMAGE_BYTES);
});

test("storage constants and the deleted placeholder", () => {
  expect([ORPHAN_KEEP_DAYS, THUMB_EDGE_PX, STORAGE_TICK_MS]).toEqual([7, 256, 21_600_000]);
  expect(MISSING.deleted).toBe("You deleted this image.");
});
