import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { ToolCall, ToolRow, ToolUse } from "../src/tools/tools.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { ToolDetail, type ToolDetailProps } from "../src/web/components/tools.detail.tsx";
import { ToolsList } from "../src/web/components/tools.list.tsx";
import { ToolsSummary } from "../src/web/components/tools.summary.tsx";
import { resetStore } from "../src/web/lib/api.store.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { filterOf, filterTools, groupFacts, lastUsed, toolSections, toolStats, toolTitle, unseenServers } from "../src/web/lib/tools.view.ts";
import { ToolsPage } from "../src/web/pages/tools.page.tsx";
import { installTinyDom, markupOf, tinyBox } from "./tiny.dom.helpers.ts";

const NOW = Date.parse("2026-12-25T12:00:00");
const row = (name: string, over: Partial<ToolRow> = {}): ToolRow => ({
  name, origin: "claude-code", group: "files", does: { en: `Does ${name}`, id: `Kerja ${name}` }, reach: ["reads"], roles: [{ name: "coder", access: "yes" }], isNew: false, ...over,
});
const ROWS = [
  row("Read"),
  row("mcp__cm__telegram_photo", { origin: "cm", group: "communication", reach: ["reads", "sends"], isNew: true, roles: [{ name: "coder", access: "no" }, { name: "manager", access: "ask" }] }),
  row("mcp__other__wipe", { origin: "mcp", server: "other", group: "other", does: null, reach: null, roles: [] }),
];
const USED: ToolUse = { name: "Read", total: 434, last30: 20, lastAt: new Date(NOW - 3_600_000).toISOString(), byAgent: [{ name: "coder", n: 434 }], byProject: [{ name: "/Users/x/acme/web", n: 434 }] };
const USE = new Map([[USED.name, USED]]);
const filter = (q: string) => filterOf(new URLSearchParams(q));
const names = (q: string) => filterTools(ROWS, filter(q), USE).map((r) => r.name);

afterEach(() => setCurrentLang("en"));

describe("tools view", () => {
  test("names read as words", () => {
    expect([toolTitle("mcp__cm__telegram_photo"), toolTitle("WebFetch"), toolTitle("Read")]).toEqual(["Telegram photo", "Web fetch", "Read"]);
  });
  test("filters: new, unused, risky, origin, reach, role and search", () => {
    expect(names("show=new")).toEqual(["mcp__cm__telegram_photo"]);
    expect(names("show=unused")).toEqual(["mcp__cm__telegram_photo", "mcp__other__wipe"]);
    expect(filterTools(ROWS, filter("show=unused"), undefined)).toEqual([]); // nothing is called unused before use is known
    expect(names("show=risky")).toEqual(["mcp__cm__telegram_photo"]);
    expect(names("origin=mcp")).toEqual(["mcp__other__wipe"]);
    expect(names("reach=sends")).toEqual(["mcp__cm__telegram_photo"]);
    expect(names("role=coder")).toEqual(["Read"]); // "no" is not allowed
    expect(names("q=telegram+photo")).toEqual(["mcp__cm__telegram_photo"]);
  });
  test("sections keep the group order, the undescribed last, and newness moves nothing", () => {
    const ids = (rows: ToolRow[]) => toolSections(rows).map((s) => s.id);
    expect(ids(ROWS)).toEqual(["files", "communication", "undescribed"]);
    expect(ids(ROWS.map((r) => ({ ...r, isNew: !r.isNew })))).toEqual(ids(ROWS));
  });
  test("the summary numbers; unused is unknown until use arrives", () => {
    expect(toolStats(ROWS, USE)).toEqual({ all: 3, fresh: 1, unused: 2, risky: 1 });
    expect(toolStats(ROWS, undefined).unused).toBeUndefined();
  });
  test("last use reads today, yesterday or the age", () => {
    const ago = (h: number) => lastUsed(new Date(NOW - h * 3_600_000).toISOString(), NOW);
    expect([ago(1), ago(24), ago(72)]).toEqual(["today", "yesterday", "3d ago"]);
  });
});

const list = (use: typeof USE | undefined, useFailed = false) =>
  renderToStaticMarkup(createElement(ToolsList, { rows: ROWS, use, useFailed, now: NOW, hrefOf: (n: string) => `#/tools?tool=${n}` }));

describe("ToolsList", () => {
  test("rows say name, purpose, reach in words, use and the new mark", () => {
    const html = list(USE);
    for (const part of ["Telegram photo", "Does mcp__cm__telegram_photo", "Sends out", "Only looks", "used 434 times, last today", "never used", ">New<", "from other", "Not described yet", "Not checked yet", 'href="#/tools?tool=Read"', "Used by: Cody"]) expect(html).toContain(part);
    // A tool that sends is not also called "only looks".
    expect(html.match(/Only looks/g)).toHaveLength(1);
  });
  test("every group heading has the group's icon", () => {
    const headings = list(USE).match(/<h2 .*?<\/h2>/g)!;
    expect(headings.length).toBeGreaterThan(1);
    for (const h of headings) expect(h.match(/<svg /g)).toHaveLength(2); // the fold chevron and the group
  });
  test("before use arrives the same room is held and nothing is called unused", () => {
    const html = list(undefined);
    expect(html).not.toContain("never used");
    expect(html.match(/min-h-14/g)).toHaveLength(3);
    expect(list(undefined, true)).toContain("use unknown");
  });
  test("Indonesian", () => {
    setCurrentLang("id");
    const html = list(USE);
    for (const part of ["Kerja Read", "Mengirim keluar", "dipakai 434 kali, terakhir hari ini", "Belum dijelaskan"]) expect(html).toContain(part);
  });
});

describe("tool groups", () => {
  test("closed with a count until a search or filter narrows the list", () => {
    const draw = (filtering: boolean) => renderToStaticMarkup(createElement(ToolsList, { rows: ROWS, use: USE, useFailed: false, now: NOW, filtering, hrefOf: () => "#/tools" }));
    expect(draw(false)).not.toContain('aria-expanded="true"');
    expect(draw(false)).toMatch(/rounded-full bg-muted[^>]*>\d+</);
    expect(draw(true)).not.toContain('aria-expanded="false"');
  });
  test("a group says what was used and what sends out, leaving out zeros", () => {
    const sends = row("Send", { reach: ["sends"] }), gone = row("Gone", { reach: ["permanent"] });
    const skill = row("tidy-up", { origin: "skill", group: "skills", does: null, reach: null });
    const read = ROWS[0]!;
    expect(groupFacts([read, sends, gone], USE)).toBe("1 used · 2 send out");
    expect(groupFacts([sends], USE)).toBe("none used yet · 1 sends out");
    expect(groupFacts([read], USE)).toBe("1 used");
    expect(groupFacts([read, sends], undefined)).toBe("1 sends out"); // use not known yet
    expect(groupFacts([skill], USE)).toBe("");
    const html = renderToStaticMarkup(createElement(ToolsList, { rows: ROWS, use: USE, useFailed: false, now: NOW, hrefOf: () => "#/tools" }));
    expect(html).toMatch(/data-facts="true"[^>]*>1 used</);
    expect(html).toMatch(/data-facts="true"[^>]*>none used yet · 1 sends out</);
    setCurrentLang("id");
    expect(groupFacts([read, sends], USE)).toBe("1 dipakai · 1 mengirim keluar");
  });
  test("a narrowed group says how many of its tools match", () => {
    const read = ROWS.find((r) => r.name === "Read")!;
    const all = [read, { ...read, name: "Write" }];
    const html = renderToStaticMarkup(createElement(ToolsList, { rows: [read], all, use: USE, useFailed: false, now: NOW, filtering: true, hrefOf: () => "#/tools" }));
    expect(html).toContain("1 of 2");
  });
});

describe("ToolsSummary", () => {
  const summary = (use: typeof USE | undefined) => renderToStaticMarkup(createElement(ToolsSummary, {
    rows: ROWS, use, since: use ? "2026-10-14T00:00:00" : undefined, useFailed: false, onRetryUse: () => {}, filter: filter("show=new"), onFilter: () => {},
  }));
  test("each number is a filter button, the active one pressed", () => {
    const html = summary(USE);
    expect(html).toMatch(/aria-pressed="true"[^>]*>(?:(?!<\/button>).)*>New</);
    expect(html).toContain("Use is recorded since Oct 14.");
    expect(html.match(/aria-pressed=/g)).toHaveLength(3);
  });
  test("a zero New tile is left out", () => {
    const html = renderToStaticMarkup(createElement(ToolsSummary, {
      rows: ROWS.map((r) => ({ ...r, isNew: false })), use: USE, since: null, useFailed: false, onRetryUse: () => {}, filter: filter(""), onFilter: () => {},
    }));
    expect(html).not.toMatch(/>New</);
    expect(html.match(/aria-pressed=/g)).toHaveLength(2);
  });
  test("unused waits for use", () => {
    expect(summary(undefined)).toMatch(/disabled=""[^>]*>(?:(?!<\/button>).)*>…</);
  });
});

describe("ToolDetail", () => {
  const calls: ToolCall[] = [{ at: USED.lastAt, agent: "coder", project: "/Users/x/acme/web", session: "s/1" }];
  const detail = (over: Partial<ToolDetailProps> = {}) => renderToStaticMarkup(createElement(ToolDetail, {
    row: row("Read", { told: "Reads a file.", inputs: ["file_path"] }), use: USE, useFailed: false, calls, callsFailed: false, onRetryCalls: () => {}, hideProjects: false, now: NOW, ...over,
  }));
  test("purpose, reach, who may, who did, the last uses and the raw text", () => {
    const html = detail();
    for (const part of ["Does Read", "It only looks; it changes nothing.", "Who may use it", "Asks you first", "By agent", "By project", "acme/web", 'href="#/sessions/s%2F1"', "What the agent is told", "Reads a file.", "file_path", "Copy name"]) expect(html).toContain(part);
  });
  test("each block heading has its icon", () => {
    for (const icon of ["compass", "wrench", "shield-check", "users", "history"]) expect(detail()).toMatch(new RegExp(`<h3[^>]*><svg[^>]*lucide-${icon}`));
  });
  test("privacy hides the projects", () => {
    expect(detail({ hideProjects: true })).not.toContain("acme/web");
  });
  test("an unused and undescribed tool says so plainly; failed uses can be retried", () => {
    const html = detail({ row: ROWS[2]!, calls: undefined, callsFailed: true });
    for (const part of ["Nobody has described this tool yet.", "treat it as able to do anything", "Nobody has used it", "The last uses did not load.", "Try again"]) expect(html).toContain(part);
  });
});

describe("long words on a narrow screen", () => {
  const long = row("Read", { told: `See https://example.com/${"a".repeat(200)}` });

  test("the purpose wraps in the row and in the panel; access labels sit at the top", () => {
    const rows = renderToStaticMarkup(createElement(ToolsList, { rows: [long], use: USE, useFailed: false, now: NOW, hrefOf: () => "#/tools" }));
    expect(rows).toMatch(/<p class="[^"]*break-words[^"]*">Does Read/);
    const panel = renderToStaticMarkup(createElement(ToolDetail, {
      row: long, use: USE, useFailed: false, calls: [], callsFailed: false, onRetryCalls: () => {}, hideProjects: false, now: NOW,
    }));
    expect(panel).toMatch(/<p class="[^"]*break-words[^"]*">Does Read/);
    for (const dt of panel.match(/<dt class="[^"]*"/g)!) expect(dt).toMatch(/items-start.*self-start/);
  });
});

describe("skills, private calls and other names", () => {
  const skill = row("tidy-up", { origin: "skill", group: "skills", does: null, reach: null, told: "Tidies the notes" });
  const bare = row("bare", { origin: "skill", group: "skills", does: null, reach: null });
  const detail = (over: Partial<ToolDetailProps>) => renderToStaticMarkup(createElement(ToolDetail, {
    row: skill, use: USE, useFailed: false, calls: undefined, callsFailed: false, onRetryCalls: () => {}, hideProjects: false, now: NOW, ...over,
  }));

  test("a skill sits under Skills with its own description and is never called unused", () => {
    expect(toolSections([skill, bare]).map((s) => s.id)).toEqual(["skills"]);
    expect(toolStats([skill, bare], USE).unused).toBe(0);
    expect(filterTools([skill, bare], filter("show=unused"), USE)).toEqual([]);
    const html = renderToStaticMarkup(createElement(ToolsList, { rows: [skill, bare], use: USE, useFailed: false, now: NOW, hrefOf: () => "#/tools" }));
    for (const part of ["Tidies the notes", "This skill has no description.", "use not recorded per skill", "Not checked yet"]) expect(html).toContain(part);
    expect(html).not.toContain("never used");
  });
  test("its panel says use is not recorded, not that nobody used it", () => {
    const html = detail({});
    expect(html).toContain("not which one");
    for (const part of ["Nobody has used it", "Last 20 uses", "Inputs"]) expect(html).not.toContain(part);
  });
  test("a private project's call says so and links nowhere, in both languages", () => {
    const calls: ToolCall[] = [{ at: USED.lastAt, agent: "main", project: "", session: "" }];
    const html = detail({ row: row("Read"), calls, hideProjects: true });
    expect(html).toContain("in a private project");
    expect(html).not.toContain("#/sessions/");
    setCurrentLang("id");
    expect(detail({ row: row("Read"), calls })).toContain("di proyek privat");
  });
  test("main, helper and an old role read as names", () => {
    const calls: ToolCall[] = ["main", "helper", "old-role"].map((agent) => ({ at: USED.lastAt, agent, project: "", session: "s" }));
    const html = detail({ row: row("Read", { roles: [{ name: "old-role", access: "yes" }] }), calls });
    for (const part of [">Claude<", ">Helper<", ">old-role<"]) expect(html).toContain(part);
    expect(html).not.toContain(">main<");
  });
  test("servers without a tool on the page yet are named", () => {
    const server = (name: string, status: "configured" | "disabled" = "configured") => ({ name, status });
    expect(unseenServers([server("other"), server("plugin:shop:git hub"), server("docs"), server("off", "disabled")], ROWS)).toEqual(["git hub", "docs"]);
  });
});

describe("the page", () => {
  const realFetch = globalThis.fetch;
  let restore = () => {};
  let root: Root;
  let box: HTMLElement;
  const puts: string[] = [];
  let seen = false;
  beforeAll(() => {
    restore = installTinyDom();
    globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
      const path = String(url).split("?")[0]!;
      if (init?.method === "PUT") { puts.push(path); seen = true; return Response.json({}); }
      if (path === "/api/session") return Response.json({ token: "t" });
      if (path === "/api/tools") return Response.json(ROWS.map((r) => ({ ...r, isNew: r.isNew && !seen })));
      if (path === "/api/tools/use") return Response.json({ since: null, tools: [USED] });
      if (path === "/api/claude/mcp") return Response.json({ servers: [{ name: "docs", status: "configured" }] });
      return Response.json({ on: false });
    }) as typeof fetch;
  });
  afterAll(async () => {
    flushSync(() => root.unmount());
    await Bun.sleep(20); // React's scheduler still reads `window` after the last unmount
    globalThis.fetch = realFetch;
    resetStore();
    resetSession();
    restore();
  });

  test("shows the rows, saves them as seen once, and keeps the marks for this visit", async () => {
    resetStore();
    box = tinyBox();
    root = createRoot(box);
    flushSync(() => root.render(createElement(ToolsPage, { dataVersion: 0, params: new URLSearchParams() })));
    await Bun.sleep(60);
    flushSync(() => root.render(createElement(ToolsPage, { dataVersion: 1, params: new URLSearchParams() })));
    await Bun.sleep(30);
    expect(puts).toEqual(["/api/tools/seen"]);
    const html = markupOf(box);
    expect(html).toContain("Telegram photo");
    expect(html).toContain("used 434 times");
    expect(html).toContain(">New<");
    expect(html).toContain("once used: docs.");
  });
});
