// Review fixes (T-1662): what only shows on a second render, on the tiny DOM.
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { emptySections, type BrainSections } from "../src/brain/brain.types.ts";
import { BrainSectionsList } from "../src/web/components/brain.sections.tsx";
import { waiting } from "../src/web/components/command.palette.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { lazyPage } from "../src/web/lib/lazy.page.tsx";
import { WHATSNEW_IO } from "../src/web/lib/whatsnew.client.ts";
import { NotesPage } from "../src/web/pages/notes.page.tsx";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";

const realFetch = globalThis.fetch;
const realMedia = Object.getOwnPropertyDescriptor(globalThis, "matchMedia");
let restore = () => {};
beforeAll(() => {
  restore = installTinyDom();
  Object.defineProperty(globalThis, "matchMedia", { value: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }), configurable: true, writable: true });
});
afterAll(async () => {
  await Bun.sleep(20);
  globalThis.fetch = realFetch;
  resetSession();
  restore();
  if (realMedia) Object.defineProperty(globalThis, "matchMedia", realMedia);
});

const settle = async () => { await Bun.sleep(20); flushSync(() => {}); };
const mount = () => {
  const box = tinyBox();
  const root = createRoot(box);
  return { box, draw: (node: React.ReactNode) => flushSync(() => root.render(node)), drop: () => flushSync(() => root.unmount()) };
};
const note = (id: string) => ({ id, project: "", path: `${id}.md`, title: id, tags: [], pinned: false, template: "none", created: "2026-12-01T00:00:00Z", updated: "2026-12-01T00:00:00Z", excerpt: "", etag: "e", body: "" });

/** A made-up host: the list and the trash, and every note read failing with `status`. */
function host(status: number) {
  const read: string[] = [];
  resetSession();
  globalThis.fetch = (async (url: string) => {
    const u = new URL(String(url), "http://localhost");
    if (u.pathname === "/api/session") return Response.json({ write: true, token: "t" }); // test-only token
    if (u.pathname === "/api/workspace/roots") return Response.json({ roots: [] });
    if (u.pathname === "/api/notes") {
      const items = u.searchParams.has("trashed") ? [note("trashed1")] : [note("kept1"), note("kept2")];
      return Response.json({ items, total: items.length, authors: [] });
    }
    const id = /^\/api\/notes\/(kept\d|trashed\d)$/.exec(u.pathname)?.[1];
    if (id) { read.push(id); return Response.json({ error: "boom" }, { status }); }
    return Response.json({ items: [] });
  }) as unknown as typeof fetch;
  return read;
}

describe("notes opened by themselves", () => {
  test("a read that fails keeps the note, says why and offers Try again", async () => {
    const read = host(500);
    const page = mount();
    page.draw(<NotesPage params={new URLSearchParams()} />);
    for (let i = 0; i < 5; i++) await settle();
    expect(read).toEqual(["kept1"]);
    expect(markupOf(page.box)).toContain("Try again");
    press(page.box, "Try again");
    await settle();
    expect(read).toEqual(["kept1", "kept1"]);
    page.drop();
  });
  test("a note that is not there gives way to the next", async () => {
    const read = host(404);
    const page = mount();
    page.draw(<NotesPage params={new URLSearchParams()} />);
    for (let i = 0; i < 5; i++) await settle();
    expect(read).toEqual(["kept1", "kept2"]);
    page.drop();
  });
  test("leaving Trash never opens a trashed note", async () => {
    const read = host(500);
    const page = mount();
    page.draw(<NotesPage params={new URLSearchParams("trash=1")} />);
    await settle();
    page.draw(<NotesPage params={new URLSearchParams()} />);
    for (let i = 0; i < 3; i++) await settle();
    expect(read).not.toContain("trashed1");
    expect(read).toContain("kept1");
    page.drop();
  });
});

test("a reload that adds an item to the section being written in keeps the editor", () => {
  const page = mount();
  const draw = (sections: BrainSections) => page.draw(<BrainSectionsList sections={sections} readOnly={false} onEdit={async () => null} onPin={() => {}} />);
  draw(emptySections());
  flushSync(() => press(page.box, "Add to Goal"));
  expect(markupOf(page.box)).toContain('aria-label="New item in Goal"');
  draw({ ...emptySections(), goal: [{ id: "g1", text: "Ship it", src: "owner", at: "2026-12-01T00:00:00Z" }] });
  expect(markupOf(page.box)).toContain("Ship it");
  expect(markupOf(page.box)).toContain('aria-label="New item in Goal"');
  page.drop();
});

describe("search while its body loads", () => {
  const props = { state: { open: true, query: "inv", active: 0 }, dispatch: () => {} };
  test("an input holding the typed text", () => {
    const page = mount();
    page.draw(waiting(props, null));
    expect(markupOf(page.box)).toContain('<INPUT aria-label="Search projects');
    page.drop();
  });
  test("a lazy part draws its fallback until loaded, and the failed load's line inside it", async () => {
    const warn = console.warn;
    console.warn = () => {};
    // The server answers with one build, so the failure is said after the third try (lib/build.watch.ts).
    const server = spyOn(WHATSNEW_IO, "get").mockResolvedValue({ version: "1.0.0", builtAt: "a" } as Awaited<ReturnType<typeof WHATSNEW_IO.get>>);
    let fail = () => {};
    let asked = 0;
    const load = () => new Promise<never>((_, reject) => { asked++; fail = () => reject(new Error("offline")); });
    const Body = lazyPage<{ q: string }>("T1662Fails", load, { waits: [1], fallback: ({ q }, problem) => <div>{q}{problem}</div> });
    const page = mount();
    page.draw(<Body q="inv" />);
    expect(page.box.textContent).toBe("inv");
    fail();
    await settle();
    expect(page.box.textContent).toBe("inv");
    fail();
    await settle();
    expect(page.box.textContent).toBe("inv");
    fail();
    await settle();
    expect(asked).toBe(3);
    expect(page.box.textContent).toContain("Try again");
    expect(page.box.textContent).toStartWith("inv");
    page.drop();
    server.mockRestore();
    console.warn = warn;
  });
});
