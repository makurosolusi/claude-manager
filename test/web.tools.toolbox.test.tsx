import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { ToolboxDetail, ToolboxFacts, ToolRow, ToolUse } from "../src/tools/tools.types.ts";
import { ToolsList } from "../src/web/components/tools.list.tsx";
import { ToolboxView, type ToolboxViewProps } from "../src/web/components/tools.toolbox.tsx";
import { resetStore } from "../src/web/lib/api.store.ts";
import { ToolsPage } from "../src/web/pages/tools.page.tsx";
import { installTinyDom, markupOf, tinyBox } from "./tiny.dom.helpers.ts";

const NOW = Date.parse("2026-12-25T12:00:00Z");
const AT = "2026-12-25T11:00:00Z";
const facts = (over: Partial<ToolboxFacts> = {}): ToolboxFacts => ({
  state: "tested", version: 2, live: null, madeBy: "toolsmith", bornIn: "shop", may: { project: "change", hosts: ["example.com"], secrets: [] }, ...over,
});
const row = (over: Partial<ToolboxFacts> = {}, rest: Partial<ToolRow> = {}): ToolboxViewProps["row"] => ({
  name: "say-it", origin: "toolbox", group: "files", does: { en: "Says words", id: "Mengucapkan kata" }, reach: ["changes", "sends"],
  roles: [{ name: "coder", access: "yes" }], isNew: false, ...rest, toolbox: facts(over),
});
const USE = new Map<string, ToolUse>([["toolbox/say-it", { name: "toolbox/say-it", total: 3, last30: 3, lastAt: AT, byAgent: [{ name: "coder", n: 3 }], byProject: [{ name: "shop", n: 3 }] }]]);
const DETAIL: ToolboxDetail = {
  id: "say-it",
  versions: [{ version: 2, at: AT, madeBy: "toolsmith", why: "seen twice", state: "tested", more: false, files: [{ path: "main.ts", text: "console.log(1)", cut: true }], cases: [{ args: ["hi"], exit: 0, stdout: ["hi"] }] }],
  history: [{ at: AT, version: 2, event: "tested", ok: false, who: "coder", project: "shop", why: "ran its test cases" }],
  runs: [
    { at: AT, agent: "coder", project: "shop", version: 2, test: false, ok: true, exitCode: 0, ms: 40 },
    { at: AT, agent: "main", project: "shop", version: 2, test: false, ok: false, refused: "not allowed here" },
  ],
  runsFailed: false,
};

const view = (over: Partial<ToolboxViewProps> = {}) => renderToStaticMarkup(createElement(ToolboxView, {
  row: row(), use: USE, useFailed: false, detail: DETAIL, detailFailed: false, onRetry: () => {}, hideProjects: false, now: NOW, ...over,
}));

afterEach(() => setCurrentLang("en"));

describe("a tool the agents made", () => {
  test("its row shows the state and its use under its own key", () => {
    const html = renderToStaticMarkup(createElement(ToolsList, { rows: [row(), row({ problem: "changed", state: null }, { name: "bad-one" })], use: USE, useFailed: false, now: NOW, hrefOf: (n: string) => `#/tools?tool=${n}` }));
    for (const part of ["Say it", "Tested", "Will not run", "used 3 times", 'href="#/tools?tool=toolbox/say-it"']) expect(html).toContain(part);
  });

  test("the detail says maker, project, reach, tests, history, runs and folds the code closed", () => {
    const html = view();
    for (const part of ["Says words", "toolsmith", "shop", "It reads and changes the project", "these sites only: example.com.", "Given hi: ends with code 0", "seen twice",
      "Test failed", "Worked", "Refused: not allowed here", "Code of version 2", "console.log(1)", "Cut off here", "only in the project where it was made"]) expect(html).toContain(part);
    expect(html).not.toContain("<details open");
    expect(html).toMatch(/<pre tabindex="0"[^>]*overflow-auto/i);
    for (const word of [/manifest/i, /\bsha/i, /\bevent\b/i]) expect(html.replace(/<[^>]+>/g, " ")).not.toMatch(word);
  });

  test("a changed tool says it will not run; privacy hides projects; a failed load can be retried", () => {
    const html = view({ row: row({ problem: "changed", state: null, may: null }), hideProjects: true });
    expect(html).toContain("changed outside the app, so it will not run");
    expect(html).not.toContain("shop");
    const failed = view({ detail: undefined, detailFailed: true });
    expect(failed).toContain("did not load");
    expect(failed).toContain("Try again");
  });

  test("runs that were interrupted, stopped, unfinished or left processes say so, in both languages", () => {
    const base = { at: AT, agent: "coder", project: "shop", version: 2, test: false };
    const detail = { ...DETAIL, runs: [
      { ...base, ok: false, interrupted: true as const },
      { ...base, ok: false, refused: "too much output", ran: true as const },
      { ...base, ok: true, survivors: 2 },
      base,
    ] };
    const en = view({ detail });
    for (const part of ["The app stopped before it ended", "Started, then stopped: too much output", "2 processes could not be ended", "Running or no result recorded"]) expect(en).toContain(part);
    expect(en).not.toContain("Refused");
    setCurrentLang("id");
    const id = view({ detail });
    for (const part of ["Aplikasi berhenti sebelum alat ini selesai", "lalu dihentikan", "2 prosesnya tidak bisa dihentikan", "Sedang berjalan atau hasilnya tidak tercatat"]) expect(id).toContain(part);
  });

  test("a tool that touches nothing says so", () => {
    expect(view({ row: row({ may: { project: "none", hosts: [], secrets: [] } }, { reach: [] }) })).toContain("Touches nothing");
  });

  test("Indonesian", () => {
    setCurrentLang("id");
    const html = view();
    for (const part of ["Buatan agen Anda", "Mengucapkan kata", "Sudah diuji", "Uji gagal", "Berhasil", "Kode versi 2", "Dibuat oleh"]) expect(html).toContain(part);
  });

  test("the filter with no such tool shows one quiet line, in both languages", async () => {
    const realFetch = globalThis.fetch;
    const restore = installTinyDom();
    globalThis.fetch = (async (url: unknown) => {
      const path = String(url).split("?")[0]!;
      if (path === "/api/tools") return Response.json([{ name: "Read", origin: "claude-code", group: "files", does: { en: "Reads", id: "Membaca" }, reach: ["reads"], roles: [{ name: "coder", access: "yes" }], isNew: false }]);
      if (path === "/api/tools/use") return Response.json({ since: null, tools: [] });
      if (path === "/api/session") return Response.json({ token: "t" });
      return Response.json({ servers: [] });
    }) as typeof fetch;
    try {
      for (const [lang, line] of [["en", "Your agents have not made a tool yet."], ["id", "Agen Anda belum membuat alat."]] as const) {
        setCurrentLang(lang);
        resetStore();
        const box = tinyBox();
        const root = createRoot(box);
        flushSync(() => root.render(createElement(ToolsPage, { dataVersion: 0, params: new URLSearchParams("origin=toolbox") })));
        await Bun.sleep(60);
        expect(markupOf(box)).toContain(line);
        expect(markupOf(box)).not.toMatch(/Nothing matches|Tidak ada yang cocok/);
        flushSync(() => root.unmount());
      }
    } finally {
      await Bun.sleep(20); // React's scheduler still reads `window` after the last unmount
      globalThis.fetch = realFetch;
      resetStore();
      restore();
    }
  });
});
