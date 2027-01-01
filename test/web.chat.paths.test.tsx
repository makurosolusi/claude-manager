import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatPath, PathedText, PathMenu, pathActions, PathText } from "../src/web/components/chat.path.tsx";
import { Markdown } from "../src/web/components/claude.md.preview.tsx";
import { firstLines, PathPreview, PathPreviews, tooBig, PREVIEW_MAX_BYTES } from "../src/web/components/chat.preview.tsx";
import { MessageText } from "../src/web/components/manager.chat.text.tsx";
import { loadSession, resetSession } from "../src/web/lib/api.write.ts";
import { PathContext, PathInfosContext } from "../src/web/lib/chat.paths.context.ts";
import { authedFetch, lookupPath, resetPathCache, type FileInfo } from "../src/web/lib/chat.paths.lookup.ts";
import { candidatePaths, MAX_PATH_PREVIEWS, previewFiles, splitPaths } from "../src/web/lib/chat.paths.ts";

const pathsOf = (text: string) => splitPaths(text).flatMap((p) => (p.kind === "path" ? [p] : []));
const info = (over: Partial<FileInfo> = {}): FileInfo => ({ real: "/p/proj/src/a.ts", dir: false, size: 120, preview: "text", open: true, project: "/p/proj", rel: "src/a.ts", ...over });

describe("path detection", () => {
  test("absolute, ~/ and project-relative paths, with :line and :line:col", () => {
    expect(pathsOf("see /Users/x/proj/a.md and ~/notes/b.txt and ./c/d.ts and src/web/e.tsx:42 and f/g.ts:7:3")).toEqual([
      { kind: "path", label: "/Users/x/proj/a.md", path: "/Users/x/proj/a.md", line: null },
      { kind: "path", label: "~/notes/b.txt", path: "~/notes/b.txt", line: null },
      { kind: "path", label: "./c/d.ts", path: "./c/d.ts", line: null },
      { kind: "path", label: "src/web/e.tsx:42", path: "src/web/e.tsx", line: 42 },
      { kind: "path", label: "f/g.ts:7:3", path: "f/g.ts", line: 7 },
    ]);
  });

  test("sentence punctuation stays outside the path; the text around it is kept whole", () => {
    expect(splitPaths("Edit src/a.ts. Then (see src/b.ts), ok")).toEqual([
      { kind: "text", text: "Edit " }, { kind: "path", label: "src/a.ts", path: "src/a.ts", line: null },
      { kind: "text", text: ". Then (see " }, { kind: "path", label: "src/b.ts", path: "src/b.ts", line: null }, { kind: "text", text: "), ok" },
    ]);
    expect(splitPaths("no paths here")).toEqual([{ kind: "text", text: "no paths here" }]);
  });

  test("words that only look like paths are text: and/or, dates, slash commands, versions, URLs", () => {
    for (const text of ["yes and/or no", "on 12/25 or 2026/12/17", "run /compact now", "use /help", "go to file:///etc/passwd", "about:blank", "a-b/c-d", "1.5/2.5 ratio"]) {
      expect(pathsOf(text)).toEqual([]);
    }
  });

  test("candidates are distinct and capped", () => {
    expect(candidatePaths(splitPaths("a/b.ts a/b.ts c/d.ts"))).toEqual(["a/b.ts", "c/d.ts"]);
    const many = Array.from({ length: 40 }, (_, i) => `d/f${i}.ts`).join(" ");
    expect(candidatePaths(splitPaths(many))).toHaveLength(20);
  });
});

describe("one request for many paths", () => {
  const realFetch = globalThis.fetch;
  let urls: string[] = [];
  beforeEach(() => {
    resetPathCache();
    resetSession();
    urls = [];
  });
  afterEach(() => { globalThis.fetch = realFetch; });
  const answer = (files: Record<string, FileInfo | null>, status = 200) => {
    globalThis.fetch = (async (url: string) => {
      urls.push(String(url));
      if (String(url).startsWith("/api/session")) return Response.json({ write: true, token: "t".repeat(8), local: true });
      return status === 200 ? Response.json({ files }) : new Response("{}", { status });
    }) as never;
  };

  test("paths asked within a moment share one request, with the project; answers are cached", async () => {
    answer({ "src/a.ts": info(), "nope.md": null });
    const [a, b, c] = await Promise.all([lookupPath("/p/proj", "src/a.ts"), lookupPath("/p/proj", "nope.md"), lookupPath("/p/proj", "src/a.ts")]);
    expect(a?.rel).toBe("src/a.ts");
    expect(b).toBeNull();
    expect(c).toBe(a);
    expect(urls.filter((u) => u.includes("/api/files/exists"))).toHaveLength(1);
    const q = new URL(urls.find((u) => u.includes("/api/files/exists"))!, "http://x").searchParams;
    expect(q.getAll("path")).toEqual(["src/a.ts", "nope.md"]);
    expect(q.get("root")).toBe("/p/proj");
    await lookupPath("/p/proj", "src/a.ts");
    expect(urls.filter((u) => u.includes("/api/files/exists"))).toHaveLength(1);
  });

  test("a failed check rejects and is asked again next time", async () => {
    answer({}, 403);
    const warn = console.warn;
    console.warn = () => undefined;
    try {
      await expect(lookupPath(undefined, "/a/b.ts")).rejects.toThrow("403");
    } finally {
      console.warn = warn;
    }
    answer({ "/a/b.ts": info({ real: "/a/b.ts" }) });
    expect((await lookupPath(undefined, "/a/b.ts"))?.real).toBe("/a/b.ts");
  });

  test("authedFetch sends the page token", async () => {
    let seen: Headers | undefined;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (String(url).startsWith("/api/session")) return Response.json({ write: true, token: "tok-123", local: true });
      seen = new Headers(init?.headers);
      return new Response("ok");
    }) as never;
    await authedFetch("/api/files/serve?path=/a");
    expect(seen?.get("x-cm-token")).toBe("tok-123");
  });
});

describe("the menu", () => {
  test("the panel needs a file of this chat's project and a panel; the host actions need this computer", () => {
    const ctx = { root: "/p/proj", onOpenFile: () => undefined };
    expect(pathActions(info(), ctx, true)).toEqual({ panel: true, reveal: true, open: true });
    expect(pathActions(info(), ctx, false)).toEqual({ panel: true, reveal: false, open: false });
    expect(pathActions(info(), { root: "/p/other", onOpenFile: ctx.onOpenFile }, true).panel).toBe(false);
    expect(pathActions(info(), { root: "/p/proj" }, true).panel).toBe(false);
    expect(pathActions(info({ dir: true, preview: null }), ctx, true)).toMatchObject({ panel: false, open: false }); // a folder (or .app) is only revealed
    expect(pathActions(info({ open: false }), ctx, true).open).toBe(false); // a script is only revealed, though its text previews
  });

  test("a found path is always a button; with actions its popover holds the menu", async () => {
    resetSession();
    expect(renderToStaticMarkup(<ChatPath info={info()} label="src/a.ts" line={null} />)).toContain(">src/a.ts</button>");
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => Response.json({ write: true, token: "t", local: true })) as never;
    try {
      await loadSession();
      const html = renderToStaticMarkup(<PathContext.Provider value={{ root: "/p/proj", onOpenFile: () => undefined }}><ChatPath info={info()} label="src/a.ts:12" line={12} /></PathContext.Provider>);
      expect(html).toContain("<button");
      expect(html).toContain('aria-haspopup="dialog"');
      const menu = renderToStaticMarkup(<PathContext.Provider value={{ root: "/p/proj", onOpenFile: () => undefined }}><PathMenu info={info()} label="src/a.ts:12" line={12} /></PathContext.Provider>);
      for (const item of ["Open in Files panel", "line 12", "Open</button>"]) expect(menu).toContain(item);
      expect(menu).toMatch(/Reveal in Finder|Show in file manager/);
    } finally {
      globalThis.fetch = realFetch;
      resetSession();
    }
  });

  test("PathedText links only the paths the server found", () => {
    const parts = splitPaths("a src/a.ts and src/none.ts");
    const html = renderToStaticMarkup(<PathContext.Provider value={{ root: "/p/proj", onOpenFile: () => undefined }}><PathedText parts={parts} infos={new Map([["src/a.ts", info()]])} /></PathContext.Provider>);
    expect(html).toContain(">src/a.ts</button>");
    expect(html).toContain("src/none.ts");
    expect(html).not.toContain(">src/none.ts</button>");
  });
});

describe("markdown replies (the Workspace chat)", () => {
  const ctx = { root: "/p/proj", onOpenFile: () => undefined };
  const infos = new Map([["src/a.ts", info()]]);
  const within = (node: React.ReactNode) => renderToStaticMarkup(<PathContext.Provider value={ctx}><PathInfosContext.Provider value={infos}>{node}</PathInfosContext.Provider></PathContext.Provider>);

  test("a path in text or inline code links under a provider that found it, and stays text without one", () => {
    expect(renderToStaticMarkup(<Markdown text="edit `src/a.ts` or src/a.ts now" />)).not.toContain("<button");
    const html = within(<Markdown text="edit `src/a.ts` or src/a.ts now" />);
    expect(html.match(/aria-haspopup="dialog"/g)).toHaveLength(2); // one popover trigger per path
    expect(html).toContain("<code");
    expect(within(<PathText text="no path" />)).toBe("no path");
  });

  test("markup in a reply is still text", () => {
    const html = within(<Markdown text={'src/a.ts <img src=x onerror=alert(1)>'} />);
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });
});

describe("messages", () => {
  test("text and inline code render as before while nothing is known (no lookup in static markup)", () => {
    const html = renderToStaticMarkup(<MessageText text={"edit `src/a.ts:3` and /tmp/x.pdf now"} />);
    expect(html).toContain("src/a.ts:3");
    expect(html).toContain("/tmp/x.pdf");
    expect(html).not.toContain("<button");
    expect(html).not.toContain("<iframe");
  });
});

describe("previews", () => {
  test("at most three, media and documents first, each file once", () => {
    const f = (real: string, preview: FileInfo["preview"]) => info({ real, preview });
    const infos = new Map([["a.ts", f("/a.ts", "text")], ["b.md", f("/b.md", "markdown")], ["c.pdf", f("/c.pdf", "pdf")], ["d.mp3", f("/d.mp3", "audio")], ["e.png", f("/e.png", "image")], ["bin", f("/bin", null)], ["dup", f("/c.pdf", "pdf")]]);
    const parts = splitPaths("a/a.ts").concat(...["a.ts", "b.md", "c.pdf", "d.mp3", "e.png", "bin", "dup"].map((p) => ({ kind: "path" as const, label: p, path: p, line: null })));
    expect(previewFiles(parts, infos).map((i) => i.real)).toEqual(["/c.pdf", "/d.mp3", "/e.png"]);
    expect(MAX_PATH_PREVIEWS).toBe(3);
  });

  test("text shows its first lines and says when there is more", () => {
    expect(firstLines("1\n2\n3", 2, false)).toEqual({ text: "1\n2", cut: true });
    expect(firstLines("1\n2\n", 5, false)).toEqual({ text: "1\n2", cut: false });
    expect(firstLines("1", 5, true).cut).toBe(true);
  });

  test("a file over its kind's cap is not loaded: the card says so", () => {
    for (const big of [info({ real: "/m/p.png", preview: "image", size: 21 * 1024 ** 2 }), info({ real: "/m/d.pdf", preview: "pdf", size: PREVIEW_MAX_BYTES.pdf + 1 })]) {
      expect(tooBig(big)).toBe(true);
      expect(renderToStaticMarkup(<PathPreview info={big} />)).toContain("Too large to preview");
    }
    expect(tooBig(info({ size: 10 ** 9 }))).toBe(false); // text reads a few KB whatever the size
  });

  test("video and sound have no cap: a long one shows its player", () => {
    for (const [real, preview, player] of [["/m/v.mp4", "video", "<video"], ["/m/s.mp3", "audio", "<audio"]] as const) {
      const long = info({ real, preview, size: 300 * 1024 ** 2 });
      expect(tooBig(long)).toBe(false);
      const html = renderToStaticMarkup(<PathPreview info={long} />);
      expect(html).toContain(player);
      expect(html).not.toContain("Too large");
    }
  });

  test("a card names the file and loads lazily (nothing is fetched while rendering)", () => {
    const html = renderToStaticMarkup(<PathPreviews infos={[info({ real: "/m/talk.pdf", preview: "pdf", size: 2048 })]} />);
    expect(html).toContain('aria-label="More about talk.pdf"');
    expect(html).toContain("Loading preview");
    expect(renderToStaticMarkup(<PathPreviews infos={[]} />)).toBe("");
  });

  test("sound and video are ready to play at once: nothing loads before a press", () => {
    const html = renderToStaticMarkup(<PathPreviews infos={[info({ real: "/m/talk.mp3", preview: "audio", size: 2048 }), info({ real: "/m/clip.mp4", preview: "video", size: 2048 })]} />);
    expect(html).toContain("Preview of Recording");
    expect(html).toContain('aria-label="More about talk.mp3"');
    expect(html).toMatch(/<audio(?![^>]*src=)/);
    expect(html).toMatch(/<video(?![^>]*src=)/);
    expect(html).toContain('aria-label="Play"');
    expect(html).not.toContain("Loading preview");
  });

  const picture = (n: string) => info({ real: `/m/${n}`, preview: "image" });
  // Each file's words are its name, so a card can be told apart in the markup.
  const draw = (...infos: FileInfo[]) => renderToStaticMarkup(<PathPreviews infos={infos} words={new Map(infos.filter((i) => i.preview === "image").map((i) => [i.real, { title: i.real.slice(3) }]))} />);

  test("two pictures: one above the other on a phone, two equal columns with a lower box from there up, in the message's order", () => {
    const html = draw(picture("before.png"), picture("after.png"));
    expect(html).toContain("grid-cols-1 gap-2 [--picture-h:13rem] sm:grid-cols-2 sm:[--picture-h:7.5rem]");
    expect(html).not.toContain("grid-cols-3");
    expect(html.indexOf("Preview of before.png")).toBeLessThan(html.indexOf("Preview of after.png"));
  });

  test("three pictures: two columns, three where the row (not the window) has room", () => {
    const html = draw(picture("a.png"), picture("b.png"), picture("c.png"));
    expect(html).toContain("@container w-xl max-w-full");
    expect(html).toContain("sm:@md:[--picture-h:11rem] sm:@md:grid-cols-3");
  });

  test("one picture stays a full card, and other files keep their own row outside the pictures'", () => {
    expect(draw(picture("a.png"))).not.toContain("grid-cols");
    const html = draw(info({ real: "/m/doc.pdf", preview: "pdf" }), picture("a.png"), picture("b.png"), info({ real: "/m/n.txt", preview: "text" }));
    const row = html.indexOf("grid-cols-2");
    expect(html.indexOf("Preview of Doc")).toBeLessThan(row);
    expect(html).toContain("Preview of b.png");
    expect(html).toMatch(/b\.png.*<\/figure><\/div><\/div><figure[^>]*Preview of N"/);
  });
});
