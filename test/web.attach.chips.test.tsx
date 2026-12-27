import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AttachmentChips } from "../src/web/components/workspace.attach.chips.tsx";
import { isGenericName } from "../src/attachments/picture.marks.ts";
import { revokePreviews, type Attachment } from "../src/web/lib/workspace.attach.ts";

const chip = (p: Partial<Attachment>): Attachment => ({ key: "a1", name: "image.png", image: true, status: "done", progress: 100, ...p });
const html = (items: Attachment[]) => renderToStaticMarkup(<AttachmentChips items={items} onRemove={() => {}} onInsert={() => {}} onDraw={() => {}} onUndoDraw={() => {}} />);

describe("the picture of a file chip", () => {
  test("a file still going up moves; once up it is the file icon again", () => {
    const file = (status: Attachment["status"]) => html([chip({ name: "a.pdf", image: false, status })]);
    expect(file("uploading")).toContain('data-act="send"');
    expect(file("done")).not.toContain("data-act");
    expect(file("done")).toContain("lucide-file");
  });
});

describe("a chip that lost the connection", () => {
  test("says it is trying again, keeps its bar, and is neither red nor gets another button; a long name changes nothing", () => {
    const up = chip({ name: `${"laporan".repeat(20)}.pdf`, image: false, status: "uploading", progress: 40 });
    const out = html([{ ...up, waiting: true }]);
    expect(out).toContain("Connection lost. Trying again…");
    expect(out).toContain('aria-valuenow="40"');
    expect(out).not.toContain("destructive");
    expect(out.match(/<button/g)?.length).toBe(html([up]).match(/<button/g)?.length);
    expect(html([up])).not.toContain("Connection lost");
  });
});

describe("drawing on a picture (E9)", () => {
  const file = new File(["x"], "image.png", { type: "image/png" });
  test("a picture this page has can be drawn on, with a 44 px button on a phone; other files, one still going up and one that came back with a draft cannot", () => {
    expect(html([chip({ preview: "blob:x", file })])).toMatch(/aria-label="Draw on image 1"[^>]*class="[^"]*max-sm:size-11/);
    for (const a of [chip({ name: "a.pdf", image: false }), chip({ preview: "blob:x", file, status: "uploading" }), chip({ preview: "data:x" })]) expect(html([a])).not.toContain("Draw on");
  });
  test("a drawn one can be put back", () => {
    expect(html([chip({ preview: "blob:x", file })])).not.toContain("Undo drawing");
    expect(html([chip({ preview: "blob:y", file, original: { preview: "blob:x", file, id: "s1" } })])).toContain('aria-label="Undo drawing on image 1"');
  });
});

describe("attachment chip preview", () => {
  test("an image with a preview shows a low 32px thumbnail (44 on a phone) with empty alt, and hides a generic name", () => {
    const out = html([chip({ preview: "blob:test-preview" }), chip({ key: "a2", name: "image-1.png", preview: "blob:p2" })]);
    expect(out).toContain('src="blob:test-preview"');
    expect(out).toContain('alt=""'); // a described thumbnail would be read twice
    expect(out).toMatch(/aria-label="Open image 1" class="size-8 [^"]*max-sm:size-11"/);
    expect(out).not.toContain("image.png");
    expect(out).not.toContain("image-1.png");
    expect(out).toContain('aria-label="Remove image 1"');
    expect(out).toContain('aria-label="Remove image 2"');
  });

  test("each picture has a number that puts its mark in the text; other files have none and don't count", () => {
    const out = html([chip({ preview: "blob:x" }), chip({ key: "a2", name: "a.pdf", image: false }), chip({ key: "a3", status: "error", error: "Too big" })]);
    expect(out.match(/aria-label="Insert image \d in the text"/g)).toEqual(['aria-label="Insert image 1 in the text"', 'aria-label="Insert image 2 in the text"']);
    expect(out).toMatch(/aria-label="Insert image 2 in the text"[^>]*disabled=""/); // a failed picture keeps its number, but leaves no mark
  });

  test("a real file name stays", () => {
    const out = html([chip({ name: "laporan-q4.png", preview: "blob:x" })]);
    expect(out).toContain(">laporan-q4.png<");
    expect(out).toContain('aria-label="Remove laporan-q4.png"');
  });

  test("generic names are told from real ones", () => {
    for (const n of ["image.png", "image-1.png", "Pasted image.png", "Pasted image 2026-12-19.png", "Screenshot 2026-12-19 at 10.00.png", "Screen Shot 2026-12-19.png"]) expect(isGenericName(n)).toBe(true);
    for (const n of ["laporan-q4.png", "image-of-cat.png", "screenshots-q4.png"]) expect(isGenericName(n)).toBe(false);
  });

  test("a file, an image without a preview, and a failed image keep the icon, no <img>", () => {
    expect(html([chip({ name: "a.pdf", image: false })])).not.toContain("<img");
    expect(html([chip({})])).not.toContain("<img");
    expect(html([chip({ status: "error", error: "Too big", preview: "blob:x" })])).not.toContain("<img");
  });
});

describe("revokePreviews", () => {
  const real = URL.revokeObjectURL;
  afterEach(() => { URL.revokeObjectURL = real; });

  test("revokes each preview URL and skips attachments without one", () => {
    const revoked: string[] = [];
    URL.revokeObjectURL = (u: string) => { revoked.push(u); };
    revokePreviews([chip({ preview: "blob:one" }), chip({ key: "a2", image: false }), chip({ key: "a3", preview: "blob:two" })]);
    expect(revoked).toEqual(["blob:one", "blob:two"]);
  });
});
