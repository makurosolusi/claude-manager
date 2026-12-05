import { expect, test } from "bun:test";
import { closeWhenWide } from "../src/web/components/shell.drawer.tsx";
import { fuzzyScore } from "../src/web/lib/palette.match.ts";
import { baseName, failReducer, groupItems, mergeItems, PALETTE_INIT, paletteReducer } from "../src/web/lib/palette.sources.ts";
import { managerPersona } from "../src/web/lib/bot.persona.ts";

const mgr = (id: string, cwd: string, name?: string) => ({ id, cwd, name }) as never;
const ses = (id: string, title: string | null) => ({ id, title, project_cwd: "/work/app" }) as never;

test("fuzzyScore: subsequence order matters, no match is -1", () => {
  expect(fuzzyScore("ovw", "Overview")).toBeGreaterThan(0);
  expect(fuzzyScore("wvo", "Overview")).toBe(-1);
  expect(fuzzyScore("xyz", "Overview")).toBe(-1);
  expect(fuzzyScore("", "Overview")).toBeLessThanOrEqual(0);
});

test("fuzzyScore: consecutive and word-start hits beat scattered hits", () => {
  expect(fuzzyScore("pol", "Policy")).toBeGreaterThan(fuzzyScore("pol", "Pxoxl"));
  expect(fuzzyScore("ab", "x ab")).toBeGreaterThan(fuzzyScore("ab", "xaxb"));
  expect(fuzzyScore("a b", "ab")).toBe(fuzzyScore("ab", "ab"));
});

test("mergeItems orders Pages, Managers, Sessions and filters pages and managers by the query", () => {
  const all = mergeItems("", [mgr("m1", "/w/api", "Billing")], [ses("s1", "Fix login"), ses("s2", null)]);
  expect(all.map((i) => i.group)).toEqual([...Array(6).fill("Pages"), "Managers", "Sessions", "Sessions"]);
  expect(all.find((i) => i.id === "m:m1")).toMatchObject({ label: "Billing", href: "#/managers/m1" });
  expect(all.find((i) => i.id === "s:s2")?.label).toBe("s2");
  const hit = mergeItems("bil", [mgr("m1", "/w/api", "Billing"), mgr("m2", "/w/web")], []);
  expect(hit.map((i) => i.id)).toEqual(["m:m1"]);
  expect(mergeItems("zzzz", [mgr("m1", "/w/api")], [])).toEqual([]);
});

test("⌘K finds agents, managers and divisions by persona nickname, never showing a path", () => {
  const team = {
    pool: [{ name: "coder", kind: "preset", disabled: false, description: "Builds", tier: "work", model: null }, { name: "Explore", kind: "builtin", disabled: false, description: "", tier: null, model: null }],
    items: [{ id: "frontend", name: "Frontend", manager: "architect", roster: ["coder"], color: "blue" }],
  } as never;
  const cody = mergeItems("cody", [], [], team);
  expect(cody[0]).toMatchObject({ group: "Agents", label: "Cody", hint: "coder", href: "#/agents/coder", face: { name: "coder" } });
  expect(mergeItems("coder", [], [], team).some((i) => i.id === "a:coder")).toBe(true); // the role id still finds it
  expect(mergeItems("explore", [], [], team).some((i) => i.group === "Agents")).toBe(false); // Claude Code built-ins stay out
  expect(mergeItems("archie", [], [], team).map((i) => i.id)).toContain("d:frontend"); // a division by its manager's nickname
  const max = mergeItems("max", [{ id: "m1", cwd: "/Users/me/w/shop-web", agent: "frontend-manager", division: "frontend" } as never], [], team);
  const fe = managerPersona("frontend-manager");
  expect(max).toEqual([]); // a division manager no longer goes by Max
  const own = mergeItems(fe.nickname.toLowerCase(), [{ id: "m1", cwd: "/Users/me/w/shop-web", agent: "frontend-manager", division: "frontend" } as never], [], team);
  expect(own.find((i) => i.id === "m:m1")).toMatchObject({ label: `${fe.nickname} · shop-web`, hint: "frontend manager · shop-web", face: { name: "frontend-manager", manager: true, icon: fe.icon } });
  expect(mergeItems("max", [{ id: "m2", cwd: "/w/api", agent: "manager" } as never], []).find((i) => i.id === "m:m2")?.label).toBe("Max · api");
  expect([baseName("C:\\work\\shop-web\\"), baseName("/Users/me/w/app/"), baseName("app")]).toEqual(["shop-web", "app", "app"]);
  expect(JSON.stringify(own)).not.toContain("/Users/me");
});

test("groupItems keeps flat indexes and drops empty groups", () => {
  const g = groupItems(mergeItems("sess", [], [ses("s1", "a")]));
  expect(g.map((x) => x.group)).toEqual(["Pages", "Sessions"]);
  expect(g[1]!.rows[0]!.index).toBe(g[0]!.rows.length);
});

test("keyboard reducer: toggle, wrap-around moves, typing resets the cursor, close resets all", () => {
  let s = paletteReducer(PALETTE_INIT, { type: "toggle" });
  expect(s.open).toBe(true);
  s = paletteReducer(s, { type: "move", dir: -1, count: 3 });
  expect(s.active).toBe(2);
  s = paletteReducer(s, { type: "move", dir: 1, count: 3 });
  expect(s.active).toBe(0);
  s = paletteReducer(paletteReducer(s, { type: "move", dir: 1, count: 3 }), { type: "query", query: "po" });
  expect(s).toMatchObject({ query: "po", active: 0 });
  expect(paletteReducer(s, { type: "move", dir: 1, count: 0 })).toBe(s);
  expect(paletteReducer(s, { type: "open" })).toBe(s);
  expect(paletteReducer(s, { type: "close" })).toEqual(PALETTE_INIT);
  expect(paletteReducer(s, { type: "toggle" })).toEqual(PALETTE_INIT);
  expect(paletteReducer(s, { type: "query", query: "x".repeat(500) }).query.length).toBe(200);
});

test("drawer closes only when the media query starts matching", () => {
  let closed = 0;
  const h = closeWhenWide(() => closed++);
  h({ matches: false });
  expect(closed).toBe(0);
  h({ matches: true });
  expect(closed).toBe(1);
});

test("a session search success does not hide a managers load failure", () => {
  let f = failReducer({ managers: false, sessions: false, team: false }, { src: "managers", failed: true });
  f = failReducer(f, { src: "sessions", failed: false });
  expect(f.managers).toBe(true);
  expect(failReducer(f, { src: "sessions", failed: true })).toEqual({ managers: true, sessions: true, team: false });
});
