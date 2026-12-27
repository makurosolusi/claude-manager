import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { ToolboxDetail, ToolboxFacts, ToolRow, ToolUse } from "../src/tools/tools.types.ts";
import { ToolboxArchive } from "../src/web/components/tools.archive.tsx";
import { ToolsList } from "../src/web/components/tools.list.tsx";
import { ToolboxView, type ToolboxViewProps } from "../src/web/components/tools.toolbox.tsx";
import { resetStore } from "../src/web/lib/api.store.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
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
  row: row(), use: USE, useFailed: false, detail: DETAIL, detailFailed: false, onRetry: () => {}, onActed: () => {}, hideProjects: false, now: NOW, ...over,
}));

afterEach(() => setCurrentLang("en"));

describe("a tool the agents made", () => {
  test("its row shows the state and its use under its own key", () => {
    const html = renderToStaticMarkup(createElement(ToolsList, { rows: [row(), row({ problem: "changed", state: null }, { name: "bad-one" })], use: USE, useFailed: false, now: NOW, hrefOf: (n: string) => `#/tools?tool=${n}` }));
    for (const part of ["Say it", "Tested", "Will not run", "used 3 times", 'href="#/tools?tool=toolbox/say-it"']) expect(html).toContain(part);
  });

  test("the detail says maker, project, reach, tests, history, runs and folds the code closed", () => {
    const html = view();
    for (const part of ["Says words", "Tilly", "shop", "It reads and changes the project", "these sites only: example.com.", "Given hi: ends with code 0", "seen twice",
      "Test failed", "Worked", "Refused. The app&#x27;s own note: &quot;not allowed here&quot;", "Code of version 2", "console.log(1)", "Cut off here", "only in the project where it was made"]) expect(html).toContain(part);
    expect(html).not.toContain("<details open");
    expect(html).toMatch(/<pre tabindex="0"[^>]*overflow-auto/i);
    for (const word of [/manifest/i, /\bsha(256)?\b/i, /\bevent\b/i]) expect(html.replace(/<[^>]+>/g, " ")).not.toMatch(word);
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
    for (const part of ["The app stopped before it ended", "Started, then stopped. The app&#x27;s own note: &quot;too much output&quot;", "2 processes could not be ended", "Running or no result recorded"]) expect(en).toContain(part);
    expect(en).not.toContain("Refused");
    setCurrentLang("id");
    const id = view({ detail });
    for (const part of ["Aplikasi berhenti sebelum tool ini selesai", "lalu dihentikan", "2 prosesnya tidak bisa dihentikan", "Sedang berjalan atau hasilnya tidak tercatat"]) expect(id).toContain(part);
  });

  test("some processes left without a number, in both languages", () => {
    const detail = { ...DETAIL, runs: [{ at: AT, agent: "coder", project: "shop", version: 2, test: true, ok: true, survivors: true as const }] };
    expect(view({ detail })).toContain("Some of its processes could not be ended");
    setCurrentLang("id");
    expect(view({ detail })).toContain("Sebagian prosesnya tidak bisa dihentikan");
  });

  test("each version shows its verdict, or that there is none", () => {
    const [v] = DETAIL.versions;
    const review = (ok: boolean) => ({ ok, who: "reviewer", at: AT, why: "read the code" });
    const detail = { ...DETAIL, history: [], versions: [
      { ...v!, version: 3, state: "reviewed" as const, review: review(true) },
      { ...v!, version: 2, review: review(false) },
      { ...v!, version: 1 },
    ] };
    for (const [lang, parts] of [
      ["en", ["Passed the review", "It works in the project where it was made.", "Sent back", "It needs changed content", "Not reviewed yet"]],
      ["id", ["Lolos tinjauan", "Bisa dipakai di proyek tempat tool ini dibuat.", "Diminta diperbaiki", "Isinya perlu diubah dulu", "Belum ditinjau"]],
    ] as const) {
      setCurrentLang(lang);
      const html = view({ detail });
      for (const part of parts) expect(html).toContain(part);
    }
  });

  test("sharing sits right below what the tool may reach", () => {
    const html = view({ row: row({ share: { version: 2, sha256: "a".repeat(64), may: { project: "change", network: true, hosts: ["example.com"], secrets: [] }, purpose: { en: "Says words", id: "Mengucapkan kata" }, answered: false } }) });
    const at = ["What it may reach", "Sharing", "Meant for"].map((heading) => html.indexOf(`>${heading}<`));
    expect(at.every((n) => n > 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(html.split("Says words")).toHaveLength(2);
    expect(html.split("these sites only: example.com.")).toHaveLength(2);
  });

  const entry = (event: "archived" | "restored" | "tested" | "created" | "unanswered", who: string, why: string) => ({ at: AT, version: 2, event, who, project: "shop", why });

  test("the history names the owner and the app in the page's language, and no agent with a similar role", () => {
    const detail = { ...DETAIL, versions: [], runs: [], history: [entry("archived", "owner", "a"), entry("archived", "host", "b"), entry("created", "hostess", "c")] };
    for (const [lang, you, app] of [["en", "You", "The app"], ["id", "Anda", "Aplikasi"]] as const) {
      setCurrentLang(lang);
      const html = view({ detail });
      for (const name of [you, app]) expect(html).toContain(`· ${name} · shop<`);
      expect(html).not.toMatch(/· (owner|host) ·/);
      expect(html).not.toContain(`· ${app} · shop</span><span>c<`);
    }
  });

  test("the owner's and the app's acts give no reason; an agent's reason stays, and the app's test note is translated", () => {
    const history = [
      entry("archived", "owner", "decided on the Tools page"), entry("restored", "host", "not used for 30 days"),
      entry("unanswered", "owner", "the owner undid his answer"), entry("tested", "coder", "ran its test cases"), entry("created", "coder", "seen twice"),
    ];
    for (const [lang, tested, undone] of [
      ["en", "Ran its test cases", "You took back your answer"],
      ["id", "Contoh ujinya dijalankan", "Anda menarik kembali jawaban"],
    ] as const) {
      setCurrentLang(lang);
      const html = view({ detail: { ...DETAIL, versions: [], runs: [], history } });
      for (const part of [`>${tested}<`, ">seen twice<", undone]) expect(html).toContain(part);
      for (const part of ["decided on the Tools page", "not used for 30 days", "undid his answer"]) expect(html).not.toContain(part);
    }
  });

  test("a tool that touches nothing says so", () => {
    expect(view({ row: row({ may: { project: "none", hosts: [], secrets: [] } }, { reach: [] }) })).toContain("Touches nothing");
  });

  test("Indonesian", () => {
    setCurrentLang("id");
    const html = view();
    for (const part of ["Buatan agen Anda", "Mengucapkan kata", "Sudah diuji", "Uji gagal", "Berhasil", "Kode versi 2", "Dibuat oleh"]) expect(html).toContain(part);
  });

  /** Draws the archive block alone; `click` presses its button the way a browser numbers clicks (2 is a double click's second). */
  async function archiveBlock(answer: (body: unknown) => Response, check: (ui: { html: () => string; click: (label: string, detail?: number) => Promise<void>; sent: unknown[]; acted: () => number }) => Promise<void>) {
    const realFetch = globalThis.fetch;
    const restore = installTinyDom();
    const sent: unknown[] = [];
    let acted = 0;
    globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
      if (String(url) === "/api/session") return Response.json({ token: "t", write: true });
      sent.push(JSON.parse(String(init?.body)));
      return answer(sent.at(-1));
    }) as typeof fetch;
    resetStore();
    resetSession();
    const box = tinyBox();
    const root = createRoot(box);
    try {
      flushSync(() => root.render(createElement(ToolboxArchive, { id: "say-it", facts: facts(), onActed: () => void acted++ })));
      await Bun.sleep(20);
      await check({
        html: () => markupOf(box),
        sent,
        acted: () => acted,
        click: async (label, detail = 1) => {
          type Node = { textContent: string; childNodes: Node[] };
          const find = (n: Node): ((e: object) => void) | undefined => {
            const props = Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))?.[1] as { onClick?: (e: object) => void } | undefined;
            if (props?.onClick && n.textContent === label) return props.onClick;
            for (const c of n.childNodes) { const hit = find(c); if (hit) return hit; }
            return undefined;
          };
          const onClick = find(box as unknown as Node);
          if (!onClick) throw new Error(`no button says "${label}"`);
          onClick({ detail });
          await Bun.sleep(20);
        },
      });
    } finally {
      flushSync(() => root.unmount());
      await Bun.sleep(20);
      globalThis.fetch = realFetch;
      resetStore();
      resetSession();
      restore();
    }
  }

  test("archive, undo, then restore: one click each, and a double click does one act", async () => {
    for (const [lang, archive, undo, restoreLabel, gone, back] of [
      ["en", "Archive", "Undo", "Restore", "This tool is archived.", "This tool is back."],
      ["id", "Arsipkan", "Batalkan", "Kembalikan", "Tool ini diarsipkan.", "Tool ini sudah kembali."],
    ] as const) {
      setCurrentLang(lang);
      await archiveBlock(() => Response.json({ ok: true }), async (ui) => {
        await ui.click(archive);
        await ui.click(undo, 2);
        expect(ui.sent).toEqual([{ action: "archive", id: "say-it" }]);
        expect(ui.html()).toContain(gone);
        await ui.click(undo);
        expect(ui.sent.at(-1)).toEqual({ action: "restore", id: "say-it" });
        expect(ui.html()).toContain(back);
        expect(ui.html()).toContain(archive);
        expect(ui.html()).not.toContain(restoreLabel);
        expect(ui.acted()).toBe(2);
      });
    }
    setCurrentLang("en");
    expect(view({ row: row({ state: "archived" }) })).toContain(">Restore</button>");
  });

  test("a refusal, a failure and a stopped app each say so, in both languages", async () => {
    for (const [lang, archive, refused, failed, down, start] of [
      ["en", "Archive", "It was not archived. The app&#x27;s own note", "Archiving did not work. Try again.", "background service is stopped", "Start it"],
      ["id", "Arsipkan", "Tool ini belum diarsipkan. Catatan aplikasi sendiri", "Belum berhasil diarsipkan. Coba lagi.", "layanan latar aplikasi sedang berhenti", "Jalankan"],
    ] as const) {
      setCurrentLang(lang);
      for (const [reply, parts] of [
        [() => Response.json({ refused: "tool say-it has no version." }), [refused.replace("&#x27;", "'"), "tool say-it has no version."]],
        [() => Response.json({ error: "boom" }, { status: 500 }), [failed]],
        [() => Response.json({ error: "no host", action: "start-host" }, { status: 503 }), [down, start]],
      ] as const) {
        await archiveBlock(reply, async (ui) => {
          await ui.click(archive);
          for (const part of parts) expect(ui.html()).toContain(part);
          expect(ui.html()).toContain(archive); // still not archived: the same button tries again
          expect(ui.acted()).toBe(1);
        });
      }
    }
  });

  test("with the app stopped it says the act did not happen, not that something could not load", async () => {
    for (const [lang, archive, undo, said] of [
      ["en", "Archive", "Undo", "It was not brought back, because the app&#x27;s background service is stopped."],
      ["id", "Arsipkan", "Batalkan", "Tool ini belum dikembalikan karena layanan latar aplikasi sedang berhenti."],
    ] as const) {
      setCurrentLang(lang);
      let calls = 0;
      await archiveBlock(() => (calls++ ? Response.json({ error: "no host", action: "start-host" }, { status: 503 }) : Response.json({ ok: true })), async (ui) => {
        await ui.click(archive);
        await ui.click(undo);
        expect(ui.html()).toContain(said.replace("&#x27;", "'"));
        expect(ui.html()).not.toMatch(/cannot load|belum bisa dimuat/);
      });
    }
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
      for (const [lang, line] of [["en", "Your agents have not made a tool yet."], ["id", "Agen Anda belum membuat tool."]] as const) {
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
