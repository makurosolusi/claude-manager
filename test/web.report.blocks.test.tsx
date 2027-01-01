// T-1850: a report reads as one block per request, with how it stands now, and its technical line at the foot.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { Topic } from "../src/board/board.types.ts";
import type { RequestCard } from "../src/board/request.card.types.ts";
import type { RequestRow } from "../src/tasks/requests.types.ts";
import { VoicedText } from "../src/web/components/answer.parts.tsx";
import { reportBlocks, type TopicPart } from "../src/web/lib/answer.topic.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { resetPathCache } from "../src/web/lib/chat.paths.lookup.ts";
import { useKeptRows } from "../src/web/lib/draw.kept.ts";
import { RequestStateContext, type RequestStates } from "../src/web/lib/request.state.ts";
import { installTinyDom, markupOf, tinyBox } from "./tiny.dom.helpers.ts";

const topic = (id: number, name: string): Topic => ({ id, name, hue: 0, steps: [], runs: [] });
const login = topic(1, "Login page");
const sleep = topic(2, "Sleep report");
const card = (id: number, state: string): RequestCard => {
  const row: RequestRow = {
    key: `T:${id}`, id, managerId: "m1", chatOpen: true, title: "t", label: null, state: state as RequestRow["state"], status: state as RequestRow["status"],
    askedAt: 0, updatedAt: 0, closedAt: state === "done" ? 1 : null, done: 0, total: 0, waiting: 0, unverified: false, checked: false, last: null,
  };
  return { row, runs: [], running: 0 } as unknown as RequestCard;
};
const part = (text: string, t?: Topic): TopicPart => (t ? { kind: "request", topic: t, text } : { kind: "none", text });
const render = (parts: TopicPart[], states: RequestStates | null = null) => renderToStaticMarkup(
  <RequestStateContext.Provider value={states}>
    <VoicedText voice="report" text="x" parts={parts} headReply={(t, text) => <button data-reply-button data-quoted={text}>{t.id}</button>} />
  </RequestStateContext.Provider>,
);
const sections = (html: string) => html.match(/<section.*?<\/section>/gs) ?? [];

describe("the blocks", () => {
  test("one request is one block, without a count", () => {
    const html = render([part("Form done.", login)]);
    expect(sections(html)).toHaveLength(1);
    expect(sections(html)[0]).toContain('aria-label="Login page"');
    expect(sections(html)[0]).toMatch(/<h3 [^>]*text-\[15px\] font-semibold/);
    expect(html).not.toContain("requests");
  });

  test("two requests: a count, the summary outside the blocks, one block each", () => {
    const html = render([part("New version is in."), part("Form done.", login), part("Report done.", sleep)]);
    expect(html).toContain("Report · 2 requests");
    expect(sections(html)).toHaveLength(2);
    expect(html.indexOf("New version is in.")).toBeLessThan(html.indexOf("<section"));
    expect(sections(html)[0]).toContain("bg-report-head");
    expect(sections(html)[0]).toContain("bg-report-block");
  });

  test("three: neighbours join, a later return is its own block, the order stays", () => {
    const html = render([part("a1", login), part("a2", login), part("b", sleep), part("a3", login)]);
    expect(sections(html).map((s) => /aria-label="([^"]+)"/.exec(s)![1])).toEqual(["Login page", "Sleep report", "Login page"]);
    expect(sections(html)[0]).toContain('data-quoted="a1\n\na2"');
    expect(html).toContain("Report · 2 requests");
  });

  test("no marker: no block, headings at most text-base", () => {
    const html = render([part("## Heading\nPlain.")]);
    expect(sections(html)).toHaveLength(0);
    expect(html).toContain("[&amp;_:is(h1,h2,h3)]:text-base");
  });
});

describe("the title under the name", () => {
  const release = { ...topic(3, "Next release"), title: "Release the next version once all work is done" };
  const line = (html: string) => /<p title="([^"]*)" class="([^"]*)">([^<]*)<\/p>/.exec(html);

  test("a small muted line of two lines at most, outside the h3, on every block of the request", () => {
    const html = render([part("a", release), part("b", sleep), part("c", release)]);
    const [first, other, again] = sections(html);
    const [, full, classes, text] = line(first!)!;
    expect([full, text]).toEqual([release.title, release.title]);
    for (const c of ["mt-1", "text-xs", "text-muted-foreground", "line-clamp-2", "[overflow-wrap:anywhere]"]) expect(classes!.split(" ")).toContain(c);
    expect(first).toContain('aria-label="Next release"');
    expect(/<h3.*?<\/h3>/s.exec(first!)![0]).not.toContain(release.title);
    expect(line(again!)![3]).toBe(release.title);
    expect(line(other!)).toBeNull();
  });

  test("a narrow block stacks name, title and state over the full width; a wide one keeps the state beside the name", () => {
    const [html] = sections(render([part("a", release)], { cards: [card(3, "done")], unreadSince: undefined }));
    expect(html).toMatch(/^<section [^>]*class="@container /);
    // Narrow, the wrapper of name and state is no box, so both are cells of the head's grid.
    expect(html).toContain('<div class="contents min-w-0 flex-wrap items-center gap-x-3 gap-y-1 @[26rem]:flex"><h3');
    expect(html).toContain('class="order-last col-span-full mt-1 flex min-w-0 items-center gap-1.5 text-xs font-medium select-none @[26rem]:mt-0 @[26rem]:ml-auto"');
    expect(html).toContain('<span class="col-start-2 row-start-1 ml-2 flex flex-none *:my-0!">');
    expect(line(html!)![2]).toStartWith("col-span-full @[26rem]:col-end-2 ");
  });

  test("no title, as from an older host: no line, not even an empty one", () => {
    expect(sections(render([part("", login)]))[0]).not.toContain("<p");
  });

  test("a path in it is hidden like in the name", () => {
    const html = render([part("a", { ...release, title: "Fix /Users/someone/app/login.ts today" })]);
    expect(line(html)!.slice(1, 4)).toEqual(["Fix …/login.ts today", expect.any(String), "Fix …/login.ts today"]);
    expect(html).not.toContain("/Users/someone");
  });
});

describe("the technical line", () => {
  test.each(["Technical detail: tsc clean.", "**Technical details:** tsc clean.", "Detail teknis: tsc bersih.", "**Detail teknis**: tsc bersih."])("%p moves to the foot, the reply keeps it", (tail) => {
    const html = render([part(`Form done.\n\n${tail}`, login)]);
    expect(sections(html)[0]!.replace(/data-quoted="[^"]*"/, "")).not.toContain("tsc");
    expect(sections(html)[0]).toContain(`data-quoted="Form done.\n\n${tail}"`);
    expect(html.slice(html.indexOf("</section>"))).toContain("tsc");
  });

  test("only the last paragraph of the whole report", () => {
    const parts = [part("Technical detail: first.\n\nMore.", login), part("Done.", sleep)];
    expect(reportBlocks(parts).foot).toBeUndefined();
    expect(reportBlocks(parts).blocks[0]!.text).toBe("Technical detail: first.\n\nMore.");
    expect(reportBlocks([part("Done.\n\nSee the technical detail: below.", login)]).foot).toBeUndefined();
  });
});

describe("files named in a report", () => {
  const realFetch = globalThis.fetch;
  let restore = () => {};
  beforeAll(() => {
    restore = installTinyDom();
    resetSession();
    resetPathCache();
    const info = (real: string) => ({ real, dir: false, size: 2048, preview: "image", open: true, project: null, rel: null });
    globalThis.fetch = (async (url: string) => Response.json(String(url).includes("/api/session")
      ? { write: true, token: "t", local: false }
      : { files: { "/s/b.png": info("/s/b.png"), "/s/c.png": info("/s/c.png") } })) as never;
  });
  afterAll(async () => { await Bun.sleep(20); restore(); globalThis.fetch = realFetch; resetSession(); resetPathCache(); });

  test("a block's text shows the preview, the technical foot only links the file", async () => {
    const box = tinyBox();
    const root = createRoot(box);
    flushSync(() => root.render(<VoicedText voice="report" text="x" parts={[part("See /s/b.png here.\n\nTechnical detail: /s/c.png written.", login)]} />));
    await Bun.sleep(60);
    const page = markupOf(box);
    // The head names a picture by what it is, never by its file name (picture.words.ts).
    expect(page).toContain('aria-label="Preview of Picture"');
    expect(page).toContain('data-preview="/s/b.png"');
    expect(page).toContain('aria-label="Enlarge c.png"');
    expect(page).not.toContain('data-preview="/s/c.png"');
    flushSync(() => root.unmount());
  });
});

describe("how a request stands", () => {
  test("the card's words beside the name; an unknown request or an old host says nothing", () => {
    const parts = [part("a", login), part("b", sleep)];
    const html = render(parts, { cards: [card(1, "done")], unreadSince: undefined });
    expect(sections(html)[0]).toContain(">Done</span>");
    expect(sections(html)[1]).not.toContain(">Done</span>");
    expect(render(parts, { cards: [], unreadSince: undefined })).not.toContain(">Done</span>");
    expect(render(parts)).not.toContain(">Done</span>");
  });

  test("an old read of an open request says when it was read, as the card does", () => {
    expect(render([part("a", login)], { cards: [card(1, "working")], unreadSince: Date.now() })).toContain("Not checked yet");
  });

  describe("a change", () => {
    let restore = () => {};
    beforeAll(() => { restore = installTinyDom(); });
    // React still has a task queued after unmount; the window must outlive it.
    afterAll(async () => { await Bun.sleep(20); restore(); });

    test("redraws the label, not the kept report", () => {
      let drawn = 0;
      const report = <VoicedText voice="report" text="x" parts={[part("a", login)]} />;
      function Kept() {
        const keep = useKeptRows();
        return <>{keep("r", [], () => { drawn++; return report; })}</>;
      }
      const box = tinyBox();
      const root = createRoot(box);
      const show = (state: string) => flushSync(() => root.render(<RequestStateContext.Provider value={{ cards: [card(1, state)], unreadSince: undefined }}><Kept /></RequestStateContext.Provider>));
      show("done");
      expect(box.textContent).toContain("Done");
      show("cancelled");
      expect(box.textContent).not.toContain("Done");
      expect(drawn).toBe(1);
      flushSync(() => root.unmount());
    });
  });
});
