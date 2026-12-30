import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { QuickRowView } from "../src/web/components/quick.row.tsx";
import type { QuickRowState } from "../src/web/lib/quick.client.ts";

// T-2373: the row of a spoken order says which button stops it, what was done and how it ended.

afterEach(() => setCurrentLang("en"));

const ROW: QuickRowState = { managerId: "m1", heard: "buka tab baru", mac: "Studio", step: null, did: [], unsure: [], end: null, stop: () => {} };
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

test.each([
  ["en", "the Mac is locked", "The manager takes over: the Mac is locked<"],
  ["en", "", "The manager takes over<"],
  ["id", "Mac terkunci", "Manager melanjutkan: Mac terkunci<"],
  ["id", "", "Manager melanjutkan perintah ini<"],
] as const)("not done (%s, why %p)", (lang, why, line) => {
  setCurrentLang(lang);
  expect(status(html({ end: { how: "not-done", why } }))).toContain(line);
});

test("a step of 300 characters wraps", () => {
  const long = "x".repeat(300);
  for (const over of [{ did: [long] }, { unsure: [long] }, { step: long }, { step: long, end: { how: "stopped" } as const }]) {
    const out = html(over);
    expect(out).toMatch(new RegExp(`break-words[^"]*">(<span[^>]*>)?${long}`));
    expect(out).not.toContain("whitespace-nowrap\">" + long);
  }
});
