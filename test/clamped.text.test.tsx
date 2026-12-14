import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ClampedText } from "../src/web/components/clamped.text.tsx";
import { renderMarkdown } from "../src/web/components/claude.md.preview.tsx";

const LONG = "word ".repeat(80); // test-only: past the 3-line guess
const LINK = "see [docs](https://example.com/a) now"; // test-only

describe("ClampedText", () => {
  test("clamps to the requested lines and offers Show more with aria-expanded", () => {
    const three = renderToStaticMarkup(<ClampedText text={LONG} />);
    expect(three).toContain("line-clamp-3");
    expect(three).toContain('aria-expanded="false"');
    expect(three).toContain("Show more");
    expect(renderToStaticMarkup(<ClampedText text={LONG} lines={2} />)).toContain("line-clamp-2");
  });

  test("a short text has no toggle", () => {
    expect(renderToStaticMarkup(<ClampedText text="hi" />)).not.toContain("Show more");
  });

  test("markdown is rendered, and links stay links by default", () => {
    const html = renderToStaticMarkup(<ClampedText text={`**bold** ${LINK}`} markdown />);
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain('<a href="https://example.com/a"');
  });

  test("links:false shows the URL as text, never an anchor", () => {
    const html = renderToStaticMarkup(<ClampedText text={LINK} markdown links={false} />);
    expect(html).not.toContain("<a ");
    expect(html).toContain("docs");
    expect(html).toContain("(https://example.com/a)");
  });

  test("renderMarkdown links:false also holds inside lists, tables and quotes", () => {
    const md = "- [a](https://x.test/1)\n\n> [b](https://x.test/2)\n\n| h |\n|---|\n| [c](https://x.test/3) |";
    const html = renderToStaticMarkup(<div>{renderMarkdown(md, { links: false })}</div>);
    expect(html).not.toContain("<a ");
    for (const u of ["x.test/1", "x.test/2", "x.test/3"]) expect(html).toContain(u);
  });
});
