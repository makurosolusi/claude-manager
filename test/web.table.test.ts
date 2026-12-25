import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { pageWindow } from "../src/web/components/pagination.tsx";
import { TablePagination } from "../src/web/components/table.pagination.tsx";
import { nextSort, visibleColumns, type Column } from "../src/web/components/data.table.tsx";
import { fillIndex, primaryIndex, splitError } from "../src/web/components/data.table.body.tsx";
import { COULDNT } from "../src/web/lib/error.copy.ts";
import { hashHref, parseHash, withParams }from "../src/web/lib/hash.route.ts";
import { DEFAULT_PAGE_SIZE, parseTableQuery, patchTable, tableParams, type TableSpec, type TableState } from "../src/web/lib/table.query.ts";

const spec: TableSpec = {
  sorts: ["last", "cost", "reqs"],
  defaultSort: "last",
  defaultDir: "desc",
  groups: ["none", "project", "family"],
  facets: { family: ["opus", "sonnet", "haiku"], project: "free" },
};
const parse = (qs: string) => parseTableQuery(new URLSearchParams(qs), spec);
const defaults: TableState = { q: "", sort: "last", dir: "desc", page: 1, size: DEFAULT_PAGE_SIZE, group: "none", filters: { family: [], project: [] } };

/** A window as text: "…6" opens page 6, "…" opens nothing. */
const shown = (...a: Parameters<typeof pageWindow>) => pageWindow(...a).map((p) => (p === "more" ? "…" : typeof p === "number" ? String(p) : `…${p.jump}`)).join(" ");

test("pageWindow: every page when they fit, else always the same number of places", () => {
  expect(shown(1, 1)).toBe("1");
  expect(shown(3, 5)).toBe("1 2 3 4 5");
  expect(shown(1, 6)).toBe("1 2 3 …5 6"); // five on from page 1 would pass the gap: it stops at 5
  expect(shown(4, 6)).toBe("1 …2 4 5 6");
  expect(shown(1, 30)).toBe("1 2 3 …6 30");
  expect(shown(15, 30)).toBe("1 …10 15 …20 30");
  expect(shown(30, 30)).toBe("1 …25 28 29 30");
  expect(shown(1, 7, 7)).toBe("1 2 3 4 5 6 7");
  expect(shown(6, 12, 7)).toBe("1 …2 5 6 7 …11 12");
  for (const places of [5, 7]) {
    for (let page = 1; page <= 30; page++) {
      const window = pageWindow(page, 30, places);
      expect(window).toHaveLength(places);
      expect(window).toContain(page);
    }
  }
});

test("pageWindow: a jump never passes the pages its gap stands for", () => {
  for (let last = 6; last <= 20; last++) {
    for (let page = 1; page <= last; page++) {
      const window = pageWindow(page, last);
      window.forEach((place, i) => {
        if (typeof place !== "object") return;
        expect(place.jump).toBeGreaterThan(window[i - 1] as number);
        expect(place.jump).toBeLessThan(window[i + 1] as number);
      });
    }
  }
});

test("pageWindow: a list that goes on ends in an inert …", () => {
  expect(shown(1, 1, 5, true)).toBe("1 …");
  expect(shown(4, 4, 5, true)).toBe("1 2 3 4 …");
  expect(shown(1, 9, 5, true)).toBe("1 2 3 4 …");
  expect(shown(4, 9, 5, true)).toBe("1 …2 4 5 …");
  expect(shown(9, 9, 5, true)).toBe("1 …4 8 9 …");
});

test("empty params parse to defaults", () => {
  expect(parse("")).toEqual(defaults);
});

test("unknown values are dropped", () => {
  expect(parse("sort=bogus&dir=up&page=0&size=7&group=nope&family=gpt")).toEqual(defaults);
  expect(parse("page=2.5").page).toBe(1);
  expect(parse("page=abc").page).toBe(1);
});

test("repeated facet keys are read, deduped and validated", () => {
  const s = parse("family=opus&family=haiku&family=opus&family=x&project=/w/a&project=/w/b");
  expect(s.filters).toEqual({ family: ["opus", "haiku"], project: ["/w/a", "/w/b"] });
});

test("round trip keeps non-defaults and drops defaults", () => {
  const s = parse("q=%20cors%20&sort=cost&dir=asc&page=3&size=100&group=project&family=opus&family=haiku");
  expect(s).toMatchObject({ q: "cors", sort: "cost", dir: "asc", page: 3, size: 100, group: "project" });
  expect(tableParams(s, spec)).toEqual({ q: "cors", sort: "cost", dir: "asc", page: "3", size: "100", group: "project", family: ["opus", "haiku"], project: undefined });
  const all = tableParams(parse(""), spec);
  expect(Object.values(all).every((v) => v === undefined)).toBe(true);
  expect(parseTableQuery(new URLSearchParams(hashHref("/x", tableParams(s, spec)).split("?")[1]), spec)).toEqual(s);
});

test("any change except page resets to page 1", () => {
  const s = parse("page=4");
  expect(patchTable(s, { q: "x" }).page).toBe(1);
  expect(patchTable(s, { size: 25 }).page).toBe(1);
  expect(patchTable(s, { filters: { family: ["opus"], project: [] } }).page).toBe(1);
  expect(patchTable(s, { page: 5 }).page).toBe(5);
});

test("hashHref and withParams write string[] as repeated keys", () => {
  expect(hashHref("/s", { family: ["opus", "haiku"], q: "a", empty: undefined, none: [] })).toBe("#/s?family=opus&family=haiku&q=a");
  const route = parseHash("#/s?family=opus&q=a");
  expect(withParams(route, { family: ["sonnet", "haiku"] })).toBe("#/s?q=a&family=sonnet&family=haiku");
  expect(withParams(route, { family: [], q: undefined })).toBe("#/s");
  expect(withParams(route, { q: "b" })).toBe("#/s?family=opus&q=b"); // string behaviour unchanged
});

test("visibleColumns keeps the first and non-hideable columns", () => {
  const col = (id: string, hideable?: boolean): Column<number> => ({ id, header: id, cell: () => null, hideable });
  const cols = [col("a"), col("b"), col("c", false), col("d")];
  expect(visibleColumns(cols, ["a", "b", "c", "d"]).map((c) => c.id)).toEqual(["a", "c"]);
  expect(visibleColumns(cols).map((c) => c.id)).toEqual(["a", "b", "c", "d"]);
});

test("nextSort starts descending and toggles", () => {
  expect(nextSort(undefined, "cost")).toEqual({ key: "cost", dir: "desc" });
  expect(nextSort({ key: "cost", dir: "desc" }, "cost")).toEqual({ key: "cost", dir: "asc" });
});

test("primaryIndex defaults to the first column and honours `primary`", () => {
  const col = (id: string, primary?: boolean): Column<number> => ({ id, header: id, cell: () => id, primary });
  expect(primaryIndex([col("a"), col("b")])).toBe(0);
  expect(primaryIndex([col("status"), col("session", true), col("m")])).toBe(1);
  expect(primaryIndex([])).toBe(0);
});

test("visibleColumns keeps the primary column even when hidden lists it", () => {
  const col = (id: string, primary?: boolean): Column<number> => ({ id, header: id, cell: () => id, primary });
  const cols = [col("status"), col("session", true), col("m")];
  expect(visibleColumns(cols, ["status", "session", "m"]).map((c) => c.id)).toEqual(["session"]);
});

const col = (id: string, extra: Partial<Column<unknown>> = {}): Column<unknown> => ({ id, header: id, cell: () => null, ...extra });

test("fillIndex: the `fill` column wins, else the primary column, else the first", () => {
  expect(fillIndex([col("a"), col("b")])).toBe(0);
  expect(fillIndex([col("a"), col("b", { primary: true })])).toBe(1);
  expect(fillIndex([col("a", { primary: true }), col("b", { fill: true })])).toBe(1);
});

test("splitError puts the human sentence first and the transport text in the detail", () => {
  expect(splitError("Couldn't load roles. GET /api/roles failed (500): boom")).toEqual({ title: "Couldn't load roles.", detail: "GET /api/roles failed (500): boom" });
  expect(splitError("GET /api/x failed")).toEqual({ title: "Couldn't load this data.", detail: "GET /api/x failed" });
});

test("splitError splits the Indonesian error sentence too", () => {
  const message = COULDNT("id")("memuat peran", "GET /api/roles failed (500): boom");
  expect(splitError(message)).toEqual({ title: "Tidak bisa memuat peran.", detail: "GET /api/roles failed (500): boom. Coba lagi." });
  expect(splitError("Tidak bisa memuat peran. GET /api/roles failed (500): boom")).toEqual({ title: "Tidak bisa memuat peran.", detail: "GET /api/roles failed (500): boom" });
});

const pager =(p: { total: number; sizes?: number[]; noun?: string; pageSize?: number }) =>
  // React splits text nodes with comment markers; drop them so text can be matched.
  renderToString(createElement(TablePagination, { page: 1, pageSize: p.pageSize ?? 50, label: "T", onPage: () => {}, onPageSize: () => {}, ...p })).replaceAll("<!-- -->", "");

test("TablePagination: a single page shows only the count and noun, no buttons or size select", () => {
  const html = pager({ total: 7, noun: "projects" });
  expect(html).toContain("7 projects");
  expect(html).not.toContain("<button");
  expect(html).not.toContain("<select");
});

test("TablePagination: one row is singular", () => {
  const html = renderToString(createElement(TablePagination, { page: 1, pageSize: 50, total: 1, noun: "notices", label: "T", onPage: () => {}, onPageSize: () => {} })).replaceAll("<!-- -->", "");
  expect(html).toContain("1 notice<");
});

test("TablePagination: numbers on every width, the current one marked, first and last only where there is room, ends stay focusable", () => {
  const html = pager({ total: 300, pageSize: 25 });
  expect(html).toMatch(/<button[^>]*aria-label="Page 1"[^>]*aria-current="page"/);
  expect(html).toMatch(/<button[^>]*aria-label="Jump to page 6"/);
  expect(html).toMatch(/<button[^>]*aria-label="Page 12"/);
  expect(html).not.toContain("Page 1 of");
  expect(html.match(/<button[^>]*max-sm:hidden[^>]*title="(First|Last) page"/g)).toHaveLength(2);
  expect(html.match(/aria-disabled="true"/g)).toHaveLength(2);
  expect(html).not.toContain(" disabled=");
});

test("TablePagination: size select only when it can change something", () => {
  expect(pager({ total: 131 })).toContain("<select");
  expect(pager({ total: 131 })).toContain("Showing 1");
  expect(pager({ total: 60, sizes: [25], pageSize: 25 })).not.toContain("<select"); // single size
});
