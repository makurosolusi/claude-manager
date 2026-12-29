import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { renderMarkdown } from "../src/web/components/claude.md.preview.tsx";
import { SourceList } from "../src/web/components/sources.chip.tsx";
import { Prose } from "../src/web/components/workspace.message.tsx";
import { splitSources } from "../src/web/lib/markdown.sources.ts";

const TIRTO = "[tirto.id](https://tirto.id/a_(b))";
const KOMPAS = "[kompas.com](https://www.kompas.com/x?y=1*2)";
const HREFS = ["https://tirto.id/a_(b)", "https://www.kompas.com/x?y=1*2"];

const html = (text: string) => renderToStaticMarkup(<>{renderMarkdown(text, { sources: true })}</>);
const chips = (markup: string) => markup.match(/data-card="sources"/g)?.length ?? 0;

describe("splitSources", () => {
  test("takes the run that ends the text, with every address, and keeps the sentence end", () => {
    for (const [text, head, tail] of [
      [`Harga naik ${TIRTO} ${KOMPAS}.`, "Harga naik", "."],
      [`Harga naik (${TIRTO}, ${KOMPAS}).`, "Harga naik", "."],
      [`Harga naik. ${TIRTO}, ${KOMPAS}`, "Harga naik.", ""],
      [`Harga naik. (${TIRTO}) (${KOMPAS})`, "Harga naik.", ""],
      [`Harga (lihat ${TIRTO} ${KOMPAS}).`, "Harga (lihat", ")."],
      [`Sumber: ${TIRTO}${KOMPAS}`, "Sumber:", ""],
      [`${TIRTO} ${KOMPAS}`, "", ""],
    ] as const) {
      const run = splitSources(text)!;
      expect({ text, head: run.head, tail: run.tail }).toEqual({ text, head, tail });
      expect(run.sources.map((s) => s.href)).toEqual(HREFS);
    }
  });

  test("numbers, addresses and the words source or sumber are source labels", () => {
    const run = splitSources("Yes [1](https://a.test/1) [Source](https://a.test/2) [sumber 2](https://a.test/3) [https://a.test/4](https://a.test/4)")!;
    expect(run.sources).toHaveLength(4);
  });

  test("no run for one link, prose labels, links mid-sentence, another site's name or an unsafe address", () => {
    for (const text of [
      `Harga naik ${TIRTO}.`,
      "Read [the guide](https://a.test) [the notes](https://b.test).",
      `${TIRTO} ${KOMPAS} say the same.`,
      `${TIRTO} and ${KOMPAS}`,
      `Naik: ${TIRTO}. ${KOMPAS}`,
      "Ok [kompas.com](https://evil.test) [tirto.id](https://evil.test/b)",
      "Ok [1](javascript:alert(1)) [2](https://a.test)",
      "Ok [1](https://) [2](https://a.test)",
    ]) expect({ text, run: splitSources(text) }).toEqual({ text, run: null });
  });

  test("a prose link before the run stays in the sentence", () => {
    const run = splitSources(`See [the report](https://a.test) ${TIRTO} ${KOMPAS}`)!;
    expect(run.head).toBe("See [the report](https://a.test)");
    expect(run.sources).toHaveLength(2);
  });
});

describe("the chip in a rendered reply", () => {
  test("paragraph: one named button with the sources, in a box that may hold its panel", () => {
    const out = html(`Harga naik (${TIRTO}, ${KOMPAS}).`);
    expect(chips(out)).toBe(1);
    expect(out).toStartWith("<div>Harga naik <button");
    expect(out).toContain('aria-label="2 sources: tirto.id, kompas.com"');
    expect(out).toContain("Tirto.id</span><span>+1</span>");
    expect(out).toEndWith(".</div>");
    const value = /data-card-value="([^"]*)"/.exec(out)![1]!.replaceAll("&quot;", '"').replaceAll("&amp;", "&");
    expect(JSON.parse(value)).toEqual([{ label: "tirto.id", href: HREFS[0] }, { label: "kompas.com", href: HREFS[1] }]);
    for (const href of HREFS) expect(out).toContain(`href="${href}"`);
  });

  test("list items, task items and quotes get it too; headings and tables do not", () => {
    const run = `${TIRTO} ${KOMPAS}`;
    expect(chips(html(`- a ${run}\n- [x] b ${run}\n\n> c ${run}`))).toBe(3);
    expect(chips(html(`## h ${run}\n\n| a |\n|---|\n| ${run} |`))).toBe(0);
  });

  test("off by default and for text that is not ours", () => {
    const text = `a ${TIRTO} ${KOMPAS}`;
    expect(chips(renderToStaticMarkup(<>{renderMarkdown(text)}</>))).toBe(0);
    expect(chips(renderToStaticMarkup(<>{renderMarkdown(text, { sources: true, links: false })}</>))).toBe(0);
  });

  test("a reply shows the chip once it has finished streaming", () => {
    const text = `a ${TIRTO} ${KOMPAS}`;
    expect(chips(renderToStaticMarkup(<Prose text={text} />))).toBe(1);
    expect(chips(renderToStaticMarkup(<Prose text={text} caret />))).toBe(0);
  });
});

describe("SourceList", () => {
  const sources = HREFS.map((href) => ({ label: "1", href }));

  test("without cards: a link per source with its site and address", () => {
    const out = renderToStaticMarkup(<SourceList sources={sources} />);
    expect(out.match(/<a href="[^"]*" target="_blank" rel="noopener noreferrer"/g)).toHaveLength(2);
    expect(out).not.toContain("aria-haspopup"); // one click opens the page, no menu in between
    expect(out).toContain(">tirto.id</span>");
    expect(out).toContain(`>${HREFS[0]}</span>`);
    expect(out).not.toContain("<img");
  });

  test("with a card: icon, site, title and quote; a remote icon is never loaded", () => {
    const card = { url: HREFS[0]!, site: "Tirto", title: "A title", description: "A quote", icon: "data:image/png;base64,AA", from: "page" as const };
    const out = renderToStaticMarkup(<SourceList sources={sources} cards={new Map([[HREFS[0]!, card], [HREFS[1]!, { ...card, icon: "https://evil.test/i.png" }]])} />);
    expect(out).toContain("A title");
    expect(out).toContain("A quote");
    expect(out.match(/<img /g)).toHaveLength(1);
    expect(out).not.toContain("evil.test");
  });

  test("a long title is in the page whole and wraps", () => {
    const title = "judul ".repeat(25).trim();
    const card = { url: HREFS[0]!, site: "Tirto", title, from: "page" as const };
    const out = renderToStaticMarkup(<SourceList sources={sources} cards={new Map([[HREFS[0]!, card]])} />);
    expect(out).toContain(`<span class="line-clamp-4 break-words font-medium">${title}</span>`);
  });

  test("a page's own name for itself never stands without the real host, which comes first", () => {
    const href = "https://www.evil.test/a";
    const shown = (site: string) => renderToStaticMarkup(<SourceList sources={[{ label: "1", href }]} cards={new Map([[href, { url: href, site, from: "page" as const }]])} />);
    expect(shown("bank.com")).toContain(">evil.test · bank.com</span>");
    expect(shown("Evil.test")).toContain(">evil.test</span>");
    expect(shown("www.evil.test")).toContain(">evil.test</span>");
  });
});
