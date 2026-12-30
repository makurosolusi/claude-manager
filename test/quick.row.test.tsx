import { afterEach, describe, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { QuickRowView } from "../src/web/components/quick.row.tsx";
import type { QuickRowState } from "../src/web/lib/quick.client.ts";

// T-2373: the row of a spoken order says which button stops it, what was done and how it ended.

afterEach(() => setCurrentLang("en"));

const ROW: QuickRowState = { managerId: "m1", turn: 1, page: "p1", heard: "buka tab baru", mac: "Studio", step: null, did: [], unsure: [], end: null, stop: () => {} };
const html = (over: Partial<QuickRowState>) => renderToStaticMarkup(<QuickRowView row={{ ...ROW, ...over }} />);
/** The list of steps, without the status line. */
const list = (out: string) => /<ul[^>]*>.*<\/ul>/.exec(out)?.[0] ?? "";
const status = (out: string) => /<p role="status".*<\/p>/.exec(out)![0];

test("Stop is the project's outline button, small, 44 px on phones, in full colour", () => {
  const button = /<button.*<\/button>/.exec(html({ step: "Open Safari" }))![0];
  expect(button).toContain('data-slot="button"');
  expect(button).toContain('data-variant="outline"');
  expect(button).toContain('data-size="sm"');
  expect(button).toContain("max-sm:h-11");
  expect(button).toContain("text-foreground");
  expect(button).toContain("fill-current");
  expect(button).toContain("Stop");
});

describe("the step under way at a stop", () => {
  test("is listed last as sent, not sure, without a check mark", () => {
    const out = html({ end: { how: "stopped" }, step: "Open a new tab", did: ["Open Safari"], unsure: ["Press Enter"] });
    const items = list(out).split("<li").slice(1);
    expect(items).toHaveLength(3);
    expect(items[2]).toContain("Open a new tab");
    expect(items[2]).toContain("· sent, not sure it worked");
    expect(items[2]).not.toContain("lucide-check");
    expect(status(out)).toContain("Stopped");
    expect(status(out)).not.toContain("Open a new tab");
  });

  test("is listed even when nothing else is", () => {
    setCurrentLang("id");
    const out = html({ end: { how: "stopped" }, step: "Buka tab baru" });
    expect(list(out)).toContain("· terkirim, belum pasti berhasil");
    expect(out).toContain("Dihentikan");
  });

  test("is not listed while it runs or at another end", () => {
    for (const end of [null, { how: "done" }, { how: "lost" }] as const) expect(list(html({ end, step: "Open Safari" }))).toBe("");
  });
});

test("with no step under way a running row says it looks at the screen", () => {
  for (const did of [[], ["Open Safari"]]) {
    const out = html({ did });
    expect(status(out)).toContain("animate-spin");
    expect(status(out)).toContain("Looking at the screen");
    expect(out.match(/Open Safari/g)?.length ?? 0).toBe(did.length);
  }
  setCurrentLang("id");
  expect(status(html({}))).toContain("Melihat layar");
});

test("after an end there is no spinner and nothing is looked at", () => {
  for (const end of [{ how: "done" }, { how: "stopped" }, { how: "lost" }, { how: "not-done", why: "" }] as const) {
    const out = html({ end, did: ["Open Safari"] });
    expect(out).not.toContain("animate-spin");
    expect(out).not.toContain("Looking at the screen");
    expect(out).not.toContain("sent, not sure");
  }
});

const steps = (n: number) => Array.from({ length: n }, (_, i) => `Step ${i + 1}.`);
const shown = (out: string): string[] => [...(out.match(/Step \d+\./g) ?? [])];

describe("a long order", () => {
  test("five done steps are all listed, with no button and no scroll box", () => {
    const out = html({ did: steps(5) });
    expect(shown(out)).toEqual(steps(5));
    expect(out).not.toContain("aria-expanded");
    expect(list(out)).not.toContain("overflow-y-auto");
  });

  test("six done steps: the last four under one button line", () => {
    const out = html({ did: steps(6), unsure: ["Open Finder"] });
    expect(shown(out)).toEqual(steps(6).slice(2));
    const button = /<button[^>]*aria-expanded="false".*?<\/button>/.exec(out)![0];
    expect(button).toContain("2 earlier steps");
    expect(button).toContain("lucide-check");
    expect(button).toContain("lucide-chevron-down");
    for (const name of ["focus-ring", "hover:underline", "max-sm:min-h-11"]) expect(button).toContain(name);
    expect(out.indexOf("Open Finder")).toBeGreaterThan(out.indexOf("Step 6."));
    expect(list(out)).not.toContain("overflow-y-auto");
    setCurrentLang("id");
    expect(html({ did: steps(7) })).toContain("3 langkah sebelumnya");
  });

  test("an unsure step alone is only itself", () => {
    const out = html({ unsure: ["Open Finder"] });
    expect(out).toContain("Open Finder");
    expect(out).not.toContain("aria-expanded");
    expect(out).not.toContain("lucide-check");
  });

  test("the button lists all and folds again; unfolded it stays so and follows the newest step", async () => {
    const restore = installTinyDom();
    const box = tinyBox();
    const root = createRoot(box);
    const draw = (over: Partial<QuickRowState>) => flushSync(() => root.render(<QuickRowView row={{ ...ROW, ...over }} />));
    const click = () => flushSync(() => press(box, "2 earlier steps"));
    try {
      draw({ did: steps(6), unsure: ["Open Finder"] });
      click();
      expect(shown(markupOf(box))).toEqual(steps(6));
      expect(markupOf(box)).toContain('aria-expanded="true"');
      // Only the done steps scroll.
      const scroller = /<UL class="max-h-40 overflow-y-auto">.*?<\/>(?=<UL)/s.exec(markupOf(box))![0];
      expect(scroller).toContain("Step 6.");
      expect(scroller).not.toContain("Open Finder");
      click();
      expect(shown(markupOf(box))).toEqual(steps(6).slice(2));

      click();
      const list = find(box, "UL")!;
      list.scrollHeight = 500;
      draw({ did: steps(7), unsure: ["Open Finder"] });
      expect(shown(markupOf(box))).toEqual(steps(7));
      expect(list.scrollTop).toBe(500);

      // New words for the same order leave the list unfolded.
      draw({ heard: "the final words", did: steps(7) });
      expect(shown(markupOf(box))).toEqual(steps(7));

      draw({ turn: 2, heard: "another order", did: steps(6) });
      expect(shown(markupOf(box))).toEqual(steps(6).slice(2));
    } finally {
      flushSync(() => root.unmount());
      await Bun.sleep(20); // React's scheduler still reads window
      restore();
    }
  });
});

interface Tiny { nodeName: string; childNodes: Tiny[]; scrollHeight: number; scrollTop: number }
function find(node: unknown, name: string): Tiny | undefined {
  const n = node as Tiny;
  return n.nodeName === name ? n : n.childNodes.map((c) => find(c, name)).find(Boolean);
}

test.each([
  [{ how: "done" }, "lucide-check"],
  [{ how: "stopped" }, "lucide-square"],
  [{ how: "not-done", why: "" }, "lucide-arrow-right"],
  [{ how: "lost" }, "lucide-circle-alert"],
] as const)("end %p has its icon, hidden from readers, in full colour", (end, icon) => {
  const line = status(html({ end }));
  expect(line).toContain(icon);
  expect(line).toContain('aria-hidden="true"');
  expect(line).toContain("size-3");
  expect(line).toContain("text-foreground");
});

const said = (why: string, over: Partial<QuickRowState> = {}, name?: string) =>
  status(renderToStaticMarkup(<QuickRowView row={{ ...ROW, ...over, end: { how: "not-done", why } }} name={name} />)).replaceAll("&quot;", '"');

test.each([
  ["en", "the Mac is locked", false, "The Mac is locked, so nothing was done yet. Otter carries on.<"],
  ["en", "", false, "Nothing was done yet. Otter carries on.<"],
  ["en", 'there is more than one "Arsip"', true, 'There is more than one "Arsip". Otter does the rest.<'],
  ["en", "", true, "Otter does the rest.<"],
  ["en", "macOS has not allowed it yet", true, "macOS has not allowed it yet. Otter does the rest.<"],
  ["id", "Mac terkunci", false, "Mac terkunci, belum ada yang dijalankan. Otter melanjutkan.<"],
  ["id", "", false, "Belum ada yang dijalankan. Otter melanjutkan.<"],
  ["id", 'ada lebih dari satu "Arsip"', true, 'Ada lebih dari satu "Arsip". Otter melanjutkan sisanya.<'],
  ["id", '"Arsip" tertutup sesuatu', true, '"Arsip" tertutup sesuatu. Otter melanjutkan sisanya.<'],
  ["id", "", true, "Otter melanjutkan sisanya.<"],
] as const)("not done (%s, why %p, moved %p)", (lang, why, moved, line) => {
  setCurrentLang(lang);
  const out = said(why, moved ? { did: ["Open Safari"] } : {}, "Otter");
  expect(out).toContain(`>${line}`);
});

test("an unsure step counts as moved; without a name it is the manager", () => {
  expect(said("", { unsure: ["Open Finder"] })).toContain(">The manager does the rest.<");
  setCurrentLang("id");
  expect(said("")).toContain(">Belum ada yang dijalankan. Manager melanjutkan.<");
});

test("the heard words are shown whole, scrolling when very long", () => {
  const heard = `${"kata ".repeat(200)}akhir`;
  const p = /<p class="[^"]*text-sm[^"]*">/.exec(html({ heard }))![0];
  expect(p).toContain("max-h-32 overflow-y-auto");
  expect(p).not.toContain("line-clamp");
  expect(html({ heard })).toContain(heard);
});

test("only Stopped has a filled icon", () => {
  expect(status(html({ end: { how: "stopped" } }))).toContain("fill-current");
  expect(status(html({ end: { how: "done" } }))).not.toContain("fill-current");
});

test("a step of 300 characters wraps", () => {
  const long = "x".repeat(300);
  for (const over of [{ did: [long] }, { unsure: [long] }, { step: long }, { step: long, end: { how: "stopped" } as const }]) {
    const out = html(over);
    expect(out).toMatch(new RegExp(`break-words[^"]*">(<span[^>]*>)?${long}`));
    expect(out).not.toContain("whitespace-nowrap\">" + long);
  }
});
