// T-1737: a preview stands where its file is named, the name is clickable on every device, a failed check is retried.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { PathedText, PathMenu, placedBlocks } from "../src/web/components/chat.path.tsx";
import { renderMarkdown } from "../src/web/components/claude.md.preview.tsx";
import { loadSession, resetSession } from "../src/web/lib/api.write.ts";
import { PathInfosContext, useFileInfos } from "../src/web/lib/chat.paths.context.ts";
import { resetPathCache, type FileInfo } from "../src/web/lib/chat.paths.lookup.ts";
import { planPreviews, standsAlone, textBlocks } from "../src/web/lib/chat.paths.place.ts";
import { splitPaths } from "../src/web/lib/chat.paths.ts";
import { installTinyDom } from "./tiny.dom.helpers.ts";

const SHOT = "/Users/x/.claude-manager/browser/shots/face-dark.png";
const file = (real: string, preview: FileInfo["preview"] = "image"): FileInfo => ({ real, dir: false, size: 2048, preview, open: true, project: null, rel: null });
const infos = new Map([SHOT, "/s/b.png", "/s/c.png", "/s/d.png"].map((p) => [p, file(p)] as const));

const markdown = (text: string) => renderToStaticMarkup(
  <PathInfosContext.Provider value={infos}>
    {renderMarkdown(text, { place: { alone: (l) => standsAlone(l, infos), wrap: (nodes, sources) => placedBlocks(nodes, sources, infos) } })}
  </PathInfosContext.Provider>,
);
const realFetch = globalThis.fetch;

describe("a remote page (not this computer)", () => {
  beforeAll(async () => {
    resetSession();
    globalThis.fetch = (async () => Response.json({ write: true, token: "t", local: false })) as never;
    await loadSession();
  });
  afterAll(() => { globalThis.fetch = realFetch; resetSession(); });

  test("a screenshot outside the project, alone on its line, becomes its preview there, with a clickable name", () => {
    const html = markdown(`Before the picture.\n${SHOT}\nAfter the picture.`);
    const card = html.indexOf('aria-label="Preview of Picture"');
    expect(card).toBeGreaterThan(html.indexOf("Before the picture."));
    expect(card).toBeLessThan(html.indexOf("After the picture."));
    expect(html.match(/<figure/g)).toHaveLength(1);
    expect(html).toContain('aria-label="More about face-dark.png"');
    expect(html).not.toContain(">face-dark.png</button>");
  });

  test("paths on their own in a row, lines or paragraphs or a list, share one row", () => {
    for (const text of [`/s/b.png\n/s/c.png`, `/s/b.png\n\n/s/c.png`, "- `/s/b.png`\n- /s/c.png"]) {
      const html = markdown(text);
      expect(html.match(/grid-cols-1/g)).toHaveLength(1);
      expect(html.match(/<figure/g)).toHaveLength(2);
      expect(html).not.toContain("<p>");
      expect(html).not.toContain("<li");
    }
  });

  test("a path in a sentence shows its name and its preview follows that paragraph", () => {
    const html = markdown(`Look at /s/b.png now.\n\nThe last paragraph.`);
    expect(html).toContain('aria-label="Enlarge b.png"');
    const card = html.indexOf("Preview of Picture");
    expect(card).toBeGreaterThan(html.indexOf("now."));
    expect(card).toBeLessThan(html.indexOf("The last paragraph."));
  });

  test("a table keeps the path as written, its preview after the table", () => {
    const html = markdown(`| file |\n|---|\n| /s/b.png |\n\nend`);
    expect(html).toContain(">/s/b.png</button>");
    expect(html.indexOf("Preview of Picture")).toBeGreaterThan(html.indexOf("</table>"));
  });

  test("a fourth file keeps its clickable name", () => {
    const html = markdown(`/s/b.png\n\n/s/c.png\n\n${SHOT}\n\n/s/d.png`);
    expect(html.match(/<figure/g)).toHaveLength(3);
    expect(html).toContain('aria-label="Enlarge d.png"');
  });

  test("a path the server did not find stays plain text", () => {
    const html = markdown("/s/missing.png");
    expect(html).toBe("<p>/s/missing.png</p>");
  });

  test("a file with no preview and nothing to do on the host offers Download", () => {
    const zip = file("/s/a.zip", null);
    const name = renderToStaticMarkup(<PathedText parts={splitPaths("/s/a.zip")} infos={new Map([["/s/a.zip", zip]])} />);
    expect(name).toContain(">a.zip</button>");
    expect(renderToStaticMarkup(<PathMenu info={zip} label="a.zip" line={null} />)).toContain("Download");
  });
});

describe("words on a picture's card", () => {
  const A = "/s/b-5fcd1234-2026-12-26T08-10-00.png";
  const B = "/s/b-9ab03c77-2026-12-26T08-11-00.png";
  const shots = new Map([A, B, "/s/c.png"].map((p) => [p, file(p)] as const));
  const draw = (text: string) => renderToStaticMarkup(
    <PathInfosContext.Provider value={shots}>
      {renderMarkdown(text, { place: { alone: (l) => standsAlone(l, shots), wrap: (nodes, sources) => placedBlocks(nodes, sources, shots) } })}
    </PathInfosContext.Provider>,
  );
  // The words of each card's head, without its "..." menu.
  const heads = (html: string) => [...html.matchAll(/<figcaption[^>]*><div[^>]*>(.*?)<\/div>/g)].map((m) => m[1]!.replace(/<[^>]+>/g, "|").split("|").filter(Boolean));

  test("the words on the picture's line become title and explanation, said once", () => {
    const html = draw(`Report, after: each request has its own block: ${A}\n${B} - Report before`);
    expect(heads(html)).toEqual([["Report, after", "Each request has its own block"], ["Report before"]]);
    expect(html).not.toContain("<p>");
    expect(html).toContain('aria-label="Preview of Report, after — Each request has its own block"');
  });

  test("a link or alt text is the title", () => {
    expect(heads(draw(`![Board view](${A})`))).toEqual([["Board view"]]);
    expect(heads(draw(`[Board view - the new column](${A})`))).toEqual([["Board view", "The new column"]]);
  });

  test("a long title is cut on a word and nothing is lost", () => {
    const long = "The settings page now keeps every choice after a reload of the whole browser window";
    const [head] = heads(draw(`${long}: ${A}`));
    expect(head![0]).toBe("The settings page now keeps every choice after a reload of…");
    expect(head![1]).toBe(long);
  });

  test("a lead line that lists as many things as there are pictures names each, and is not repeated", () => {
    const html = draw(`Before and after:\n\n${A}\n${B}`);
    expect(heads(html)).toEqual([["Before"], ["After"]]);
    expect(html).not.toContain("Before and after:");
    expect(heads(draw(`Laporan sebelum, laporan sesudah, dan kartu kerja hidup:\n- ${A}\n- ${B}\n- /s/c.png`))).toEqual([["Laporan sebelum"], ["Laporan sesudah"], ["Kartu kerja hidup"]]);
  });

  test("two machine-named pictures side by side are numbered with their time, under the lead line, with equal heads", () => {
    const html = draw(`Here is what changed:\n\n${A}\n${B}`);
    expect(html).toContain("Here is what changed:");
    const [first, second] = heads(html);
    expect(first![0]).toBe("Picture 1 of 2");
    expect(second![0]).toBe("Picture 2 of 2");
    expect(first).toHaveLength(2);
    expect(html).toContain('dateTime="');
    expect(html).toContain("[--head-h:2.5625rem]"); // a title and a time, no explanation
    expect(html.match(/aria-label="Preview of Picture 1 of 2 · [^"]+"/g)).toHaveLength(1);
  });

  test("a document keeps a readable name, never a machine-made one", () => {
    const docs = new Map([["/s/release-plan.md", file("/s/release-plan.md", "markdown")], ["/s/20261226-0815.md", file("/s/20261226-0815.md", "markdown")]]);
    const html = renderToStaticMarkup(<>{placedBlocks([null], ["/s/release-plan.md\n/s/20261226-0815.md"], docs)}</>);
    expect(heads(html)).toEqual([["Release plan"], ["Document"]]);
  });

  test("a machine-made name in a sentence reads as its title, else as picture", () => {
    const name = (text: string) => renderToStaticMarkup(<PathedText parts={splitPaths(text)} infos={shots} />);
    expect(name(`see ${A} now`)).toContain(">picture</button>");
    expect(name(`The new board: ${A}`)).toContain(">The new board</button>");
    expect(name("see /s/c.png now")).toContain(">c.png</button>");
  });

  test("plain messages get the same, their caption lines set apart", () => {
    const text = `Done.\nReport, after - one block each: ${A}\n`;
    const blocks = textBlocks(text, (l) => standsAlone(l, shots));
    expect(blocks).toHaveLength(2);
    const [, at] = planPreviews(blocks, shots);
    expect(at!.hidden).toBe(true);
    expect(at!.words!.get(A)).toEqual({ title: "Report, after", explain: "One block each" });
  });
});

describe("plain message blocks", () => {
  test("cut at blank lines and around path lines, a fence stays whole, nothing is lost", () => {
    const text = `intro\n/s/b.png\nmore\n\n\`\`\`\n/s/c.png\n\nx\n\`\`\`\ntail`;
    const blocks = textBlocks(text, (l) => standsAlone(l, infos));
    expect(blocks).toEqual(["intro\n", "/s/b.png\n", "more\n\n", "```\n/s/c.png\n\nx\n```\ntail"]);
    expect(blocks.join("")).toBe(text);
    expect(planPreviews(blocks, infos).map((p) => [p.hidden, p.previews.length])).toEqual([[false, 0], [true, 1], [false, 0], [false, 1]]);
  });
});

describe("a picture's name in a sentence", () => {
  test("opens the viewer on a click", async () => {
    const restore = installTinyDom();
    const { createObjectURL, revokeObjectURL } = URL;
    URL.createObjectURL = () => "blob:1";
    URL.revokeObjectURL = () => {};
    resetSession();
    globalThis.fetch = (async (url: string) => (String(url).startsWith("/api/session") ? Response.json({ write: true, token: "t", local: false }) : new Response("png"))) as never;
    const box = document.createElement("div");
    const root = createRoot(box);
    try {
      flushSync(() => root.render(<PathedText parts={splitPaths("/s/b.png")} infos={infos} />));
      const button = box.childNodes[0] as unknown as Record<string, { onClick: () => void }>;
      const props = button[Object.keys(button).find((k) => k.startsWith("__reactProps$"))!]!;
      const page = () => (document.body as unknown as { textContent: string }).textContent;
      expect(page()).not.toContain("b.png");
      flushSync(() => props.onClick());
      await new Promise((r) => setTimeout(r, 30));
      expect(page()).toContain("b.png");
    } finally {
      flushSync(() => root.unmount());
      await new Promise((r) => setTimeout(r, 30));
      Object.assign(URL, { createObjectURL, revokeObjectURL });
      globalThis.fetch = realFetch;
      resetSession();
      restore();
    }
  });
});

describe("a failed check", () => {
  test("is asked again after a few seconds and the path comes alive", async () => {
    const restore = installTinyDom();
    const warn = console.warn;
    console.warn = () => undefined;
    let checks = 0;
    globalThis.fetch = (async (url: string) => {
      if (String(url).startsWith("/api/session")) return Response.json({ write: true, token: "t", local: false });
      if (++checks === 1) throw new Error("offline");
      return Response.json({ files: { "/s/b.png": file("/s/b.png") } });
    }) as never;
    resetPathCache();
    const seen: number[] = [];
    const Probe = () => { seen.push(useFileInfos(splitPaths("/s/b.png"), undefined, true).size); return null; };
    const root = createRoot(document.createElement("div"));
    try {
      flushSync(() => root.render(createElement(Probe)));
      await new Promise((r) => setTimeout(r, 3_300));
      expect(checks).toBe(2);
      expect(seen.at(-1)).toBe(1);
    } finally {
      flushSync(() => root.unmount());
      await new Promise((r) => setTimeout(r, 30));
      console.warn = warn;
      globalThis.fetch = realFetch;
      resetPathCache();
      restore();
    }
  }, 8_000);
});
