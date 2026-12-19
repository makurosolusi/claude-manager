import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AttachmentChips } from "../src/web/components/workspace.attach.chips.tsx";
import { revokePreviews, type Attachment } from "../src/web/lib/workspace.attach.ts";

const chip = (p: Partial<Attachment>): Attachment => ({ key: "a1", name: "image.png", image: true, status: "done", progress: 100, ...p });
const html = (items: Attachment[]) => renderToStaticMarkup(<AttachmentChips items={items} onRemove={() => {}} />);

describe("attachment chip preview", () => {
  test("an image with a preview shows the thumbnail with its alt text", () => {
    const out = html([chip({ preview: "blob:test-preview" })]);
    expect(out).toContain('src="blob:test-preview"');
    expect(out).toContain('alt=""'); // the name sits next to it; a described thumbnail would be read twice
    expect(out).toContain("image.png");
    expect(out).toContain('aria-label="Remove image.png"');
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
