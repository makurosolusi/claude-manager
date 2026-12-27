// T-1899: the progress line of the My requests card.
import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Journey } from "../src/board/journey.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { Progress, progressOf, progressText } from "../src/web/components/workspace.dock.progress.tsx";

// test-only fixtures
const journey = (over: Partial<Journey> = {}) => ({ requestId: 1, title: "Login page", state: "working", done: 3, total: 6, ...over }) as Journey;

describe("the progress line", () => {
  test("says the steps done under the name it is given, with a bar, in both languages", () => {
    const out = renderToStaticMarkup(createElement(Progress, { j: journey(), name: "Login" }));
    expect(out).toContain('aria-label="Progress of Login"');
    expect(out).toContain('aria-valuenow="3"');
    expect(out).toContain("width:50%");
    expect(progressText("Login", journey())).toBe("Login · 3 of 6 tasks done");
    expect(out).toMatch(/<span class="shrink-0"><svg[^>]*lucide-list-todo.*?<\/svg>3 of 6 tasks done<\/span>/);
    setCurrentLang("id");
    try {
      expect(progressText("Login", journey())).toBe("Login · 3 dari 6 tugas selesai");
    } finally {
      setCurrentLang("en");
    }
  });
  test("a long name goes on its own line, so the count is never cut", () => {
    const out = renderToStaticMarkup(createElement(Progress, { j: journey(), name: "Perbaiki halaman pendaftaran dan masuk" }));
    expect(out).toMatch(/^<div class="[^"]*flex-wrap/);
    expect(out).toMatch(/<\/span><span class="[^"]*basis-52[^"]*"><span role="progressbar"/);
  });
  test("is of the request being worked on; finished, held and single-step ones have none", () => {
    expect(progressOf([journey({ requestId: 1, state: "waiting" }), journey({ requestId: 2 })])?.requestId).toBe(2);
    expect(progressOf([journey({ state: "done" }), journey({ held: { until: null } }), journey({ total: 1, done: 0 }), journey({ done: 6 })])).toBeUndefined();
  });
});
