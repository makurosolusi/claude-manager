import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { LinkMenu } from "../src/web/components/chat.link.tsx";
import { LinkImages } from "../src/web/components/chat.link.images.tsx";
import { MessageText } from "../src/web/components/manager.chat.text.tsx";
import { imageUrls, isImageUrl, linkify, MAX_PREVIEWS, safeUrl, type LinkPart } from "../src/web/lib/chat.links.ts";
import { goesDirect, LINK_PROFILE, openInManagerBrowser } from "../src/web/lib/chat.links.open.ts";

/** No chat-links session open: a link opens a new one. */
const NONE_OPEN = { find: async () => null, navigate: async () => undefined };
const links = (text: string) => linkify(text).flatMap((p) => (p.kind === "link" ? [p] : []));
const urlsOf = (text: string) => links(text).map((p) => p.url);

describe("URL detection", () => {
  test("a bare URL becomes a link; trailing punctuation stays outside", () => {
    expect(linkify("see https://example.com/a, then")).toEqual([
      { kind: "text", text: "see " }, { kind: "link", url: "https://example.com/a", label: "https://example.com/a" }, { kind: "text", text: ", then" },
    ] satisfies LinkPart[]);
    for (const end of [".", "!", "?", ";", ":", "'", '"']) expect(urlsOf(`go https://a.test/x${end}`)).toEqual(["https://a.test/x"]);
  });

  test("parentheses: a wrapping one is dropped, a balanced one inside the URL is kept", () => {
    expect(urlsOf("(see https://a.test/x)")).toEqual(["https://a.test/x"]);
    expect(urlsOf("https://en.wikipedia.org/wiki/A_(b).")).toEqual(["https://en.wikipedia.org/wiki/A_(b)"]);
  });

  test("markdown links show their label, point at their URL", () => {
    expect(linkify("[the docs](https://a.test/d?x=1) ok")).toEqual([
      { kind: "link", url: "https://a.test/d?x=1", label: "the docs" }, { kind: "text", text: " ok" },
    ]);
    expect(urlsOf("[wiki](https://en.wikipedia.org/wiki/A_(b))")).toEqual(["https://en.wikipedia.org/wiki/A_(b)"]);
  });

  test("text without a URL comes back as one text part", () => {
    expect(linkify("nothing here")).toEqual([{ kind: "text", text: "nothing here" }]);
  });
});

describe("unsafe schemes", () => {
  test("safeUrl accepts only http and https", () => {
    expect(safeUrl("https://a.test")).toBe("https://a.test/");
    for (const bad of ["javascript:alert(1)", "data:text/html,<b>x</b>", "data:image/png;base64,AAAA", "file:///etc/passwd", "vbscript:x", "ftp://a.test", "https://", "not a url", "JaVaScRiPt:alert(1)", "java\nscript:alert(1)"]) expect(safeUrl(bad)).toBeNull();
  });

  test("a markdown link to an unsafe scheme is plain text, never a link", () => {
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "file:///etc/passwd", "vbscript:x"]) {
      const text = `[click](${bad})`;
      expect(linkify(text)).toEqual([{ kind: "text", text }]);
      const html = renderToStaticMarkup(<MessageText text={text} />);
      expect(html).not.toContain("href=");
    }
  });

  test("markup in text and labels is escaped, not interpreted", () => {
    const html = renderToStaticMarkup(<MessageText text={'<img src=x onerror=alert(1)> [<b>hi</b>](https://a.test/"onmouseover="x)'} />);
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("<b>hi");
    expect(html).toContain("&lt;b&gt;hi&lt;/b&gt;");
    expect(html).not.toContain('onmouseover="x"');
  });
});

describe("links in a message", () => {
  test("render as anchors that open in a new tab safely, with a menu naming both actions", () => {
    const html = renderToStaticMarkup(<MessageText text="read https://a.test/page now" />);
    expect(html).toContain('href="https://a.test/page"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).toContain("Open in claude-manager browser");
    expect(html).toContain("Open in default browser");
  });

  test("code spans and fences keep their URLs as text", () => {
    const html = renderToStaticMarkup(<MessageText text={"`https://a.test/x`\n```\nhttps://b.test\n```"} />);
    expect(html).not.toContain("href=");
  });

  test("the menu's default-browser item is a plain anchor", () => {
    const html = renderToStaticMarkup(<LinkMenu url="https://a.test/p" />);
    expect(html).toMatch(/<a role="menuitem" href="https:\/\/a.test\/p" target="_blank" rel="noopener noreferrer"/);
  });
});

describe("menu actions", () => {
  test("claude-manager browser: posts the URL with the chat-links profile, then points at that session on the Browser page", async () => {
    const calls: [string, string][] = [];
    const r = await openInManagerBrowser("https://a.test/p", async (profile, url) => { calls.push([profile, url]); return { session: { id: "abc123" } }; }, NONE_OPEN);
    expect(calls).toEqual([[LINK_PROFILE, "https://a.test/p"]]);
    expect(r).toEqual({ ok: true, href: "#/browser?session=abc123" });
  });

  test("a refused open gives the reason instead of throwing", async () => {
    const r = await openInManagerBrowser("https://a.test/p", async () => { throw new Error("the profile is busy"); }, NONE_OPEN);
    expect(r).toEqual({ ok: false, why: "the profile is busy" });
  });

  test("when the chat-links session is already open the link navigates it, with no second browser", async () => {
    const navigated: [string, string][] = [];
    const post = async () => { throw new Error("must not open a new session"); };
    const r = await openInManagerBrowser("https://a.test/q", post, { find: async () => "b-owner-3", navigate: async (id, url) => void navigated.push([id, url]) });
    expect(navigated).toEqual([["b-owner-3", "https://a.test/q"]]);
    expect(r).toEqual({ ok: true, href: "#/browser?session=b-owner-3" });
    const failed = await openInManagerBrowser("https://a.test/q", post, { find: async () => "b-owner-3", navigate: async () => { throw new Error("the agent has control of b-owner-3"); } });
    expect(failed).toEqual({ ok: false, why: "the agent has control of b-owner-3" });
  });

  test("Ctrl or Cmd goes straight to the default browser", () => {
    expect(goesDirect({ ctrlKey: true, metaKey: false })).toBe(true);
    expect(goesDirect({ ctrlKey: false, metaKey: true })).toBe(true);
    expect(goesDirect({ ctrlKey: false, metaKey: false })).toBe(false);
  });
});

describe("image previews", () => {
  test("image extensions are detected on the path, not the query", () => {
    expect(isImageUrl("https://a.test/x.PNG")).toBe(true);
    expect(isImageUrl("https://a.test/x.svg?v=2")).toBe(true);
    expect(isImageUrl("https://a.test/x.png.html")).toBe(false);
    expect(isImageUrl("https://a.test/page?img=x.png")).toBe(false);
  });

  test("a message with image links renders lazy, referrer-less previews that open the lightbox", () => {
    const html = renderToStaticMarkup(<MessageText text="here https://a.test/cat.jpg" />);
    expect(html).toContain('src="https://a.test/cat.jpg"');
    expect(html).toContain('loading="lazy"');
    expect(html).toContain('referrerPolicy="no-referrer"');
    expect(html).toContain('aria-label="Open cat.jpg"');
  });

  test("at most four previews per message, each address once", () => {
    const text = Array.from({ length: 7 }, (_, i) => `https://a.test/${i}.png`).join(" ") + " https://a.test/0.png";
    expect(imageUrls(linkify(text))).toHaveLength(MAX_PREVIEWS);
    expect(renderToStaticMarkup(<MessageText text={text} />).match(/<img /g)).toHaveLength(MAX_PREVIEWS);
    expect(imageUrls(linkify(`[a](https://a.test/1.gif) [b](https://a.test/1.gif)`))).toEqual(["https://a.test/1.gif"]);
  });

  test("an unsafe image address is not previewed", () => {
    expect(renderToStaticMarkup(<MessageText text="data:image/png;base64,AAAA javascript:x.png" />)).not.toContain("<img");
  });

  test("the image link stays in the text, so a preview that fails to load (onError, not reachable in static markup) leaves the plain link", () => {
    const html = renderToStaticMarkup(<MessageText text="https://a.test/x.png" />);
    expect(html).toContain('href="https://a.test/x.png"');
    expect(renderToStaticMarkup(<LinkImages urls={["https://a.test/x.png"]} />)).toContain("1 linked image");
  });
});
