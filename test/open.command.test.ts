import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { runOpen } from "../src/commands/open.command.ts";
import { commands } from "../src/commands/commands.registry.ts";
import { linkFor, linkMap, PAGE_INFO } from "../src/control/open.links.ts";
import { openDb } from "../src/db/db.schema.ts";
import { saveState, loadState } from "../src/host/host.state.ts";
import { projectKeyOf } from "../src/host/pins.ts";
import { parseHash } from "../src/web/lib/hash.route.ts";
import { SECTIONS } from "../src/web/lib/settings.registry.ts";
import { INBOX_PARTS } from "../src/web/lib/shell.routes.ts";
import { tabOf } from "../src/web/lib/manager.tabs.ts";
import { logSource } from "../src/web/pages/logs.page.tsx";
import { seedUsage } from "./control.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const MID = "4b0cf840-1111-4222-8333-444455556666";
let db: Database;
beforeEach(() => { db = openDb(); });
afterEach(() => db.close());

const ENTRY = { pid: process.pid, port: 5799, startedAt: "2026-11-30T00:00:00Z", version: "t", agentSession: null };
async function cli(args: string[], up: boolean, opened: string[] = [], start?: () => Promise<void>) {
  const lines: string[] = [];
  let on = up;
  try {
    const code = await runOpen(args, { out: (t) => void lines.push(t), browse: (u) => void opened.push(u), running: () => (on ? ENTRY : null), start: async () => { await start?.(); on = true; } });
    return { code, text: lines.join("\n") };
  } catch (err) {
    if (!(err instanceof CliError)) throw err;
    return { code: err.exitCode, text: err.message };
  }
}

test("the map has every page app.routes.tsx renders, each with a place (sidebar, or the palette for off-nav pages) and a real command", async () => {
  const src = await Bun.file(join(import.meta.dir, "..", "src", "web", "app.routes.tsx")).text();
  const rendered = [...src.matchAll(/path === "([^"]+)"/g)].map((m) => m[1]!);
  const params = [...src.matchAll(/path\.match\(\/\^([^(]+)\(/g)].map((m) => m[1]!.replaceAll("\\/", "/"));
  const rows = await linkMap();
  expect(rendered.filter((p) => !rows.some((r) => r.path === p))).toEqual([]);
  // Settings sections are fixed ids, so each has its own row (`/settings/<section>`) instead of one `:param` row.
  expect(params.filter((p) => !rows.some((r) => r.path.startsWith(p === "/settings/" ? p : `${p}:`)))).toEqual([]);
  expect(rows.filter((r) => r.path.startsWith("/settings/")).map((r) => r.path.slice("/settings/".length))).toEqual(SECTIONS.map((s) => s.id).filter((id) => id !== "general"));
  expect(params.length).toBeGreaterThan(3);
  for (const r of rows) {
    const [, cmd, sub] = r.command.split(" ");
    expect([r.path, !!r.what, r.sidebar.includes(" > "), new RegExp(`\\b${sub ?? cmd}\\b`).test(commands.find((c) => c.name === cmd)?.usage ?? "")]).toEqual([r.path, true, true, true]);
  }
  expect(rows.find((r) => r.path === "/faces")!.sidebar).toBe("Palette > Bot faces");
  expect(Object.keys(PAGE_INFO).filter((p) => !p.includes(":") && !p.startsWith("/settings") && !rendered.includes(p))).toEqual(Object.keys(INBOX_PARTS).toSorted((a, b) => Object.keys(PAGE_INFO).indexOf(a) - Object.keys(PAGE_INFO).indexOf(b)));
});

test("the pages the Inbox took in still open by name, on their part of it", async () => {
  const open = (page: string) => linkFor(db, { page });
  expect(await Promise.all(["contacts", "messages", "telegram", "feedback"].map(open))).toEqual(["#/inbox?people=1", "#/inbox?show=needs", "#/inbox?c=telegram", "#/inbox?show=feedback"]);
  const side = (page: string) => linkMap().then((rows) => rows.find((r) => r.page === page)!.sidebar);
  expect(await Promise.all(["contacts", "messages", "telegram", "feedback", "inbox"].map(side))).toEqual(["Inbox > People", "Inbox > Needs you", "Inbox > Telegram", "Inbox > Feedback", "Work > Inbox"]);
  expect((await cli(["contacts", "--print"], true)).text).toContain("#/inbox?people=1");
});

test("every ?tab= and --show the map offers is one the page reads", async () => {
  const rows = await linkMap();
  expect(rows.find((r) => r.page === "claude")!.tabs).toEqual(["settings", "memory", "skills", "commands", "plugins", "mcp", "hooks"]);
  let pages = "";
  for await (const f of new Bun.Glob("*.page.tsx").scan(join(import.meta.dir, "..", "src", "web", "pages"))) pages += await Bun.file(join(import.meta.dir, "..", "src", "web", "pages", f)).text();
  for (const p of rows.flatMap((r) => r.params ?? [])) {
    const [k, v] = p.split("=");
    expect([p, pages.includes(`params.get("${k}") === "${v}"`)]).toEqual([p, true]);
  }
});

test("every page without a record resolves to its own hash", async () => {
  for (const r of (await linkMap()).filter((x) => !x.needs && !INBOX_PARTS[x.path])) expect(parseHash(await linkFor(db, { page: r.page })).path).toBe(r.path);
});

test("home is the default, overview is the usage page, logs takes a source (activity is an alias) and memory a folder", async () => {
  expect(await linkFor(db, {})).toBe("#/workspace");
  for (const q of [{ page: "home" }, { page: "/" }]) expect(await linkFor(db, q)).toBe("#/");
  const aliases = { team: "#/managers", schedule: "#/reminders", knowledge: "#/notes", activity: "#/logs", usage: "#/analytics", devices: "#/machine", hire: "#/market", "hands-free": "#/desktop" };
  for (const [page, hash] of Object.entries(aliases)) expect(await linkFor(db, { page })).toBe(hash);
  expect(await linkFor(db, { page: "overview" })).toBe("#/analytics");
  expect(await linkFor(db, { page: "analytics" })).toBe("#/analytics");
  expect(await linkFor(db, { page: "logs" })).toBe("#/logs");
  expect(await linkFor(db, { page: "activity" })).toBe("#/logs");
  expect(await linkFor(db, { page: "logs", tab: "answers" })).toBe("#/logs?source=answers");
  expect(await linkFor(db, { page: "activity", tab: "decisions" })).toBe("#/logs?source=decisions");
  expect(await linkFor(db, { page: "inbox" })).toBe("#/inbox");
  expect(await linkFor(db, { page: "logs", tab: "notices" })).toBe("#/logs?source=notices");
  const logTabs = (await linkMap()).find((r) => r.page === "logs")!.tabs!;
  expect(logTabs.map((t) => logSource(new URLSearchParams({ source: t })))).toEqual(["all", "notices", "decisions", "answers", "reminders"]);
  expect(await linkFor(db, { page: "reminders" })).toBe("#/reminders");
  expect(await linkFor(db, { page: "logs", tab: "reminders" })).toBe("#/logs?source=reminders");
  expect((await linkMap()).find((r) => r.page === "reminders")!.sidebar).toBe("Schedule > Reminders");
  expect(await linkFor(db, { page: "memory" })).toBe("#/memory");
  expect(await linkFor(db, { page: "memory", id: "/w/app" })).toBe(`#/memory/${projectKeyOf("/w/app")}`);
  expect((await linkMap()).find((r) => r.page === "roles")!.sidebar).toBe("Team > Agents");
});

test("records: session by a start of its id, manager by name, agent, brain by folder, tab, view and project", async () => {
  seedUsage(db, [{ session: "abc-123", cwd: "/w/app" }]);
  const state = loadState();
  saveState({ ...state, managers: [{ id: MID, cwd: "/w/app", name: "Night shift", projectKey: "k", brainKey: "k", agent: "manager", mode: "chat", pinned: false, status: "suspended", transcriptPath: null, createdAt: "2026-11-28T10:00:00Z", lastEventAt: null, pid: null, exit: null, restarts: [] }] } as never);
  expect(await linkFor(db, { page: "session", id: "abc", tab: "agents" })).toBe("#/sessions/abc-123?tab=agents");
  expect(await linkFor(db, { page: "managers", id: "night shift" })).toBe(`#/managers/${MID}`);
  expect(await linkFor(db, { page: "manager", id: "4b0cf840" })).toBe(`#/managers/${MID}`);
  expect(await linkFor(db, { page: "agents", id: "coder", param: "edit=1" })).toBe("#/agents/coder?edit=1");
  expect(await linkFor(db, { page: "brain", id: "/w/app", tab: "global" })).toBe(`#/managers/brain/${projectKeyOf("/w/app")}?tab=global`);
  expect(await linkFor(db, { page: "claude", tab: "memory", project: "/w/app" })).toBe(`#/settings/claude-code?tab=memory&project=${encodeURIComponent(resolve("/w/app"))}`);
  expect(await linkFor(db, { page: "policy", param: "sleep=report" })).toBe("#/settings/protection?sleep=report");
  expect(await linkFor(db, { page: "protection" })).toBe("#/settings/protection");
  expect(await linkFor(db, { page: "protection", param: "view=advanced" })).toBe("#/settings/protection?view=advanced");
  const link = await linkFor(db, { page: "manager", id: "night shift", tab: "rules" });
  expect([link, tabOf(link), tabOf(`#/managers/${MID}`)]).toEqual([`#/managers/${MID}?tab=rules`, "rules", null]);
});

test("an unknown page, record, tab or view is refused with the command that lists them", async () => {
  for (const q of [{ page: "nope" }, { page: "claude", tab: "x" }, { page: "policy", param: "x=1" }, { page: "session" }, { page: "machine", id: "x" }]) expect(linkFor(db, q)).rejects.toThrow("claude-manager open --list");
  expect(linkFor(db, { page: "agent", id: "ghost" })).rejects.toThrow("claude-manager agents list");
  expect(linkFor(db, { page: "manager", id: "ghost" })).rejects.toThrow("claude-manager managers list");
});

test("plain open opens the running dashboard and prints the address; --print opens nothing", async () => {
  const opened: string[] = [];
  expect(await cli(["machine"], true, opened)).toEqual({ code: 0, text: "http://127.0.0.1:5799/#/machine" });
  expect(opened).toEqual(["http://127.0.0.1:5799/#/machine"]);
  expect((await cli(["machine", "--print"], true, opened)).code).toBe(0);
  expect(opened).toHaveLength(1);
});

test("--print never starts the dashboard: the address is printed with how to start it", async () => {
  const opened: string[] = [];
  let started = 0;
  const r = await cli(["policy", "--print"], false, opened, async () => void started++);
  expect([r.code, opened, started]).toEqual([0, [], 0]);
  expect(r.text).toContain("http://127.0.0.1:5757/#/settings/protection");
  expect(r.text).toContain("claude-manager dashboard");
  await cli(["policy", "--print", "--start"], false, opened, async () => void started++); // the native app runs it so
  expect(started).toBe(1);
});

test("a dashboard that is not running is started by plain open, with one line saying so; --start is the same", async () => {
  const opened: string[] = [];
  let started = 0;
  const r = await cli(["policy"], false, opened, async () => void started++);
  expect(r.text.split("\n")).toEqual(["The dashboard was not running; started it.", "http://127.0.0.1:5799/#/settings/protection"]);
  expect(await cli(["policy", "--start"], false, opened, async () => void started++)).toMatchObject({ code: 0 });
  expect([opened, started]).toEqual([["http://127.0.0.1:5799/#/settings/protection", "http://127.0.0.1:5799/#/settings/protection"], 2]);
  expect(await cli(["policy"], true, opened, async () => void started++)).toMatchObject({ text: "http://127.0.0.1:5799/#/settings/protection" });
  expect(started).toBe(2);
});

test("--list and --json have a stable shape; wrong usage exits 2", async () => {
  expect(Object.keys(JSON.parse((await cli(["--list", "--json"], false)).text))).toEqual(["ok", "pages"]);
  expect(JSON.parse((await cli(["live", "--json", "--print"], true)).text)).toEqual({ ok: true, url: "http://127.0.0.1:5799/#/live", running: true, opened: false });
  expect((await cli(["--nope"], true)).code).toBe(2);
  expect((await cli(["nope"], true)).code).toBe(2);
});
