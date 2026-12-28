import { expect, test } from "bun:test";
import { closeWhenWide } from "../src/web/components/shell.drawer.tsx";
import { fuzzyScore } from "../src/web/lib/palette.match.ts";
import { baseName, failReducer, groupItems, mergeItems } from "../src/web/lib/palette.sources.ts";
import { PALETTE_INIT, paletteReducer } from "../src/web/lib/palette.state.ts";
import { managerPersona } from "../src/web/lib/bot.persona.ts";
import { parseLocate } from "../src/web/lib/chat.locate.ts";
import type { ChatHit } from "../src/web/lib/chat.search.client.ts";
import { parseHash } from "../src/web/lib/hash.route.ts";
import { hitRows, projectRows, titleRows } from "../src/web/lib/palette.found.ts";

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

test("mergeItems orders Pages, Chats, Managers and filters pages and managers by the query", () => {
  const all = mergeItems("", [mgr("m1", "/w/api", "Billing")], titleRows("", [], [ses("s1", "Fix login"), ses("s2", null)]));
  expect(all.map((i) => i.group)).toEqual([...Array(6).fill("Pages"), "Chats", "Chats", "Managers"]);
  expect(all.find((i) => i.id === "m:m1")).toMatchObject({ label: "Billing", href: "#/managers/m1" });
  expect(all.find((i) => i.id === "s:s2")?.label).toBe("Untitled chat");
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
  const g = groupItems(mergeItems("sess", [], titleRows("sess", [], [ses("s1", "a")])));
  expect(g.map((x) => x.group)).toEqual(["Pages", "Chats"]);
  expect(g[1]!.rows[0]!.index).toBe(g[0]!.rows.length);
});

const hit = (over: Partial<ChatHit> = {}): ChatHit => ({ session: "s1", chat: "m1", message: "a-1", near: "u-1", role: "assistant", title: "Halaman masuk", root: "/w/toko", project: "toko", at: "2026-12-20T08:00:00Z", line: "Tombol simpan sudah rapi", marks: [[7, 13]], archived: false, ...over });

test("a chat found by what was said shows project, title, time and line, and opens at that message", () => {
  const [row] = hitRows([hit({ archived: true })], "simpan");
  expect(row).toMatchObject({ group: "Chats", label: "Halaman masuk", hint: "toko · Archived", at: "2026-12-20T08:00:00Z", said: { line: "Tombol simpan sudah rapi", marks: [[7, 13]] } });
  const p = parseHash(row!.href).params;
  expect([p.get("chat"), p.get("root"), p.get("reopen")]).toEqual(["m1", "/w/toko", "1"]);
  expect(parseLocate(p.get("locate"))).toEqual({ kind: "said", message: "a-1", near: "u-1", words: "simpan" });
  expect(hitRows([hit()], "simpan", { s1: "Nama saya" })[0]!.label).toBe("Nama saya"); // his own name for the chat
});

test("titles: his own names and open chats are found too, and a manager's chat opens by its own id", () => {
  const open = { id: "m9", sessionId: "s9", cwd: "/w/toko", title: "Rapikan tombol", agent: "manager" } as never;
  const rows = titleRows("tombol", [open], [ses("s9", "old"), ses("s1", "tombol lama")], { s5: "Tombol merah" });
  expect(rows.map((r) => [r.label, parseHash(r.href).params.get("chat")])).toEqual([["Tombol merah", "s5"], ["Rapikan tombol", "m9"], ["tombol lama", "s1"]]);
});

test("a real hit elsewhere keeps typo guesses away, and the cursor order is the order on screen", () => {
  const found = [...projectRows([{ id: "/w/toko", name: "toko-online", path_display: "~/toko" }, { id: "/w/x", name: "tepi-okok", path_display: "~/x" }], "toko"), ...hitRows([hit()], "toko")];
  expect(mergeItems("speach", [], []).length).toBeGreaterThan(0); // alone, the guess is worth showing
  const items = mergeItems("speach", [], found);
  expect(items.map((i) => i.label)).toEqual(["toko-online", "Halaman masuk"]);
  expect(groupItems(items).flatMap((g) => g.rows.map((r) => r.index))).toEqual([0, 1]);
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
