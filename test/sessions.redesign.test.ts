import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { configPath } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { sessionsPage } from "../src/db/sessions.repository.ts";
import { handleApi } from "../src/server/dashboard.api.ts";
import type { SessionGroups, SessionsResponse, SessionsSummary } from "../src/server/dashboard.types.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import type { Caller } from "../src/control/control.caller.ts";
import { markMessage } from "../src/control/message.mark.ts";
import { deriveTitle, TITLE_CHARS } from "../src/server/session.title.ts";
import { useTempHome } from "./test.home.ts";

// test-only: synthetic sessions in a temp DB under a temp HOME; never real logs.
const ctx = useTempHome();
const PORT = 5799; // test-only: an in-process Request, no socket is opened
const BASE = `http://127.0.0.1:${PORT}`;
const MIN = 60_000;
const DAY_MS = 24 * 60 * MIN;
let db: Database;
let now: number;
let n = 0;

function session(id: string, o: { title?: string | null; cwd?: string; agent?: string | null; ago?: number; costs?: number[]; prompt?: string; tool?: string; workers?: string[] }) {
  const ts = new Date(now - (o.ago ?? 1) * MIN).toISOString();
  db.run("INSERT INTO sessions (id, project_cwd, title, main_agent, first_ts, last_ts) VALUES (?, ?, ?, ?, ?, ?)", [id, o.cwd ?? "/w/acme/web", o.title ?? null, o.agent ?? null, ts, ts]);
  for (const cost of o.costs ?? [1]) {
    db.run(`INSERT INTO requests (message_id, session_id, ts, model, input, cache_5m, cache_1h, cache_read, output, thinking, web_search, cost_usd, pricing_version, is_sidechain)
      VALUES (?, ?, ?, 'claude-opus-5-5', 10, 0, 0, 0, 1, 0, 0, ?, 'v', 0)`, [`m${++n}`, id, ts, cost]);
  }
  if (o.prompt) db.run("INSERT INTO prompts (uuid, session_id, ts, text) VALUES (?, ?, ?, ?)", [`p${++n}`, id, ts, o.prompt]);
  if (o.tool) db.run("INSERT INTO tool_calls (tool_use_id, message_id, session_id, ts, name) VALUES (?, ?, ?, ?, ?)", [`t${++n}`, `m${n}`, id, ts, o.tool]);
  for (const w of o.workers ?? []) db.run("INSERT INTO agents (id, session_id, agent_type, spawn_depth) VALUES (?, ?, ?, 1)", [`a${++n}`, id, w]);
}

const call = (path: string) => handleApi(new Request(`${BASE}${path}`), db, PORT)!;
async function get<T>(path: string): Promise<T> {
  const res = call(path);
  expect(res.status).toBe(200);
  return (await res.json()) as T;
}
const rows = async (qs = "") => (await get<SessionsResponse>(`/api/sessions?since=1970-01-01${qs}`)).items;
const byId = async (id: string) => (await rows()).find((r) => r.id === id)!;
const writeConfig = (c: object) => { mkdirSync(dirname(configPath()), { recursive: true }); writeFileSync(configPath(), JSON.stringify(c)); };

beforeEach(() => { now = Date.now(); db = openDb(join(ctx.app, "data.db")); });
afterEach(() => { db.close(); setPrivacy(false); });

describe("deriveTitle", () => {
  const raw = { title: null, first_prompt: null, first_tool: null, main_agent: null, project_cwd: null };
  test("Claude's own title wins, then the first prompt, then role in project · first tool", () => {
    expect(deriveTitle({ ...raw, title: " Fix login ", first_prompt: "hi" }, true)).toEqual({ title: "Fix login", title_source: "claude" });
    expect(deriveTitle({ ...raw, first_prompt: markMessage("Addendum: use the new endpoint", { by: "cli" } as Caller) }, true)).toEqual({ title: "Addendum: use the new endpoint", title_source: "prompt" });
    expect(deriveTitle({ ...raw, first_prompt: "[claude-manager] You were restarted after a crash at 10:00" }, true)).toEqual({ title: "Restarted", title_source: "prompt" });
    expect(deriveTitle({ ...raw, first_prompt: "[claude-manager] something new" }, true).title).toBe("claude-manager note");
    expect(deriveTitle({ ...raw, first_prompt: "<command-name>/review</command-name>\n  check   the auth flow" }, true)).toEqual({ title: "/review check the auth flow", title_source: "prompt" });
    expect(deriveTitle({ ...raw, main_agent: "coder", project_cwd: "/w/acme/web/", first_tool: "Edit" }, true)).toEqual({ title: "Coder in web · Edit", title_source: "derived" });
    expect(deriveTitle(raw, true)).toEqual({ title: "Main", title_source: "derived" });
  });
  test("storePromptText off never shows prompt text, even text stored before", () => {
    expect(deriveTitle({ ...raw, first_prompt: "secret plan", project_cwd: "/w/api" }, false)).toEqual({ title: "Main in api", title_source: "derived" });
  });
  test("long prompts are cut to TITLE_CHARS with an ellipsis; a prompt of only markup falls through", () => {
    const t = deriveTitle({ ...raw, first_prompt: "x".repeat(300) }, true).title;
    expect(t.length).toBe(TITLE_CHARS);
    expect(t.endsWith("…")).toBe(true);
    expect(deriveTitle({ ...raw, first_prompt: "<system-reminder></system-reminder>" }, true).title_source).toBe("derived");
  });
  test("the cut never splits an emoji into a lone surrogate", () => {
    const t = deriveTitle({ ...raw, first_prompt: "😀".repeat(200) }, true).title;
    expect(Array.from(t).length).toBe(TITLE_CHARS);
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(t)).toBe(false);
  });
});

describe("GET /api/sessions titles, team and mix", () => {
  test("every row gets a title in one query, with workers and model mix", async () => {
    session("a", { prompt: "Add dark mode to settings", workers: ["coder", "coder", "reviewer"] });
    session("b", { agent: "manager", tool: "Bash" });
    session("c", { title: "Claude named me" });
    const [a, b, c] = [await byId("a"), await byId("b"), await byId("c")];
    expect([a.title, a.title_source, a.workers, a.agents]).toEqual(["Add dark mode to settings", "prompt", ["coder", "reviewer"], 3]);
    expect([b.title, b.title_source]).toEqual(["Manager in web · Bash", "derived"]);
    expect(c.title_source).toBe("claude");
    expect(a.mix).toEqual([{ model: "claude-opus-5-5", requests: 1 }]);
    expect(a).not.toHaveProperty("first_prompt");
  });
  test("storePromptText false in config: the prompt is not used", async () => {
    writeConfig({ storePromptText: false });
    session("a", { prompt: "private words", agent: "coder" });
    expect((await byId("a")).title).toBe("Coder in web");
  });
  test("privacy mode masks paths in a prompt title and never names a folder outside HOME", async () => {
    session("a", { prompt: `open ${ctx.home}/work/notes.md please`, cwd: `${ctx.home}/work/app` });
    session("b", { cwd: "/srv/secret-client/app", agent: "coder" });
    setPrivacy(true);
    const a = await byId("a");
    expect(a.title).toBe("open ~/work/notes.md please");
    expect(a.project_cwd).toBe("~/work/app");
    const b = await byId("b");
    expect(b.title).not.toContain("secret-client");
    expect(b.title).toMatch(/^Coder in \[path [0-9a-f]{8}\]$/);
  });
});

describe("row lookups", () => {
  const ALL = "1970-01-01T00:00:00.000Z";
  test("the prompt is read capped, and only for untitled rows when titles are asked for", () => {
    session("t", { title: "Named", prompt: "ignored" });
    session("u", { prompt: "y".repeat(5000) });
    const items = sessionsPage(db, { since: ALL }, { page: 1, pageSize: 10 }, undefined, now, { titles: true }).items;
    const by = Object.fromEntries(items.map((r) => [r.id, r]));
    expect(by.t!.first_prompt).toBeNull();
    expect(by.u!.first_prompt!.length).toBe(400);
    expect(sessionsPage(db, { since: ALL }, { page: 1, pageSize: 10 }, undefined, now).items.every((r) => r.first_prompt === null)).toBe(true);
  });
  test("the CLI list skips every per-row lookup", () => {
    session("a", { prompt: "hi", tool: "Bash", workers: ["coder"] });
    const [r] = sessionsPage(db, { since: ALL }, { page: 1, pageSize: 10 }, undefined, now, { extras: false }).items;
    expect([r!.first_prompt, r!.first_tool, r!.workers, r!.mix]).toEqual([null, null, [], []]);
  });
  test("a deep-linked session gets the same derived title from the detail endpoint", async () => {
    session("a", { prompt: "Ship the onboarding flow" });
    session("b", { agent: "coder", tool: "Edit" });
    expect((await get<{ session: { title: string } }>("/api/sessions/a")).session.title).toBe("Ship the onboarding flow");
    expect((await get<{ session: { title: string } }>("/api/sessions/b")).session.title).toBe("Coder in web · Edit");
    writeConfig({ storePromptText: false });
    expect((await get<{ session: { title: string } }>("/api/sessions/a")).session.title).toBe("Main in web");
  });
});

describe("GET /api/sessions/summary", () => {
  test("no spend means no biggest session", async () => {
    session("free", { costs: [0] });
    expect((await get<SessionsSummary>("/api/sessions/summary?since=1970-01-01")).biggest).toBeNull();
  });
  test("totals, live, previous window, biggest session and true day totals", async () => {
    session("big", { costs: [60, 40], prompt: "Migrate the billing service" });
    session("small", { costs: [5], ago: 30 });
    session("old", { costs: [7], ago: 2 * DAY_MS / MIN });
    const since = new Date(now - DAY_MS).toISOString();
    const s = await get<SessionsSummary>(`/api/sessions/summary?since=${since}&tz=0`);
    expect(s.current).toMatchObject({ sessions: 2, requests: 3, cost_usd: 105, live: 1 });
    expect(s.prev).toMatchObject({ sessions: 1, cost_usd: 7 });
    expect([s.biggest?.id, s.biggest?.title]).toEqual(["big", "Migrate the billing service"]);
    expect(s.days.reduce((x, d) => x + d.count, 0)).toBe(2);
    expect(s.days.reduce((x, d) => x + d.cost_usd, 0)).toBe(105);
  });
  test("all time has no previous window; filters apply as on the list", async () => {
    session("a", { costs: [3], cwd: "/w/a" });
    session("b", { costs: [4], cwd: "/w/b" });
    const s = await get<SessionsSummary>("/api/sessions/summary?since=1970-01-01&project=%2Fw%2Fb");
    expect([s.prev, s.current.sessions, s.biggest?.id]).toEqual([null, 1, "b"]);
  });
  test("day totals follow the viewer's offset", async () => {
    session("a", { ago: 1 });
    const key = (tz: number) => get<SessionsSummary>(`/api/sessions/summary?since=1970-01-01&tz=${tz}`).then((s) => s.days[0]!.key);
    const shifted = (tz: number) => new Date(now - MIN + tz * MIN).toISOString().slice(0, 10);
    expect(await key(600)).toBe(shifted(600));
    expect(await key(-600)).toBe(shifted(-600));
  });
  test("a bad tz is a 400 that says what is allowed", async () => {
    const res = call("/api/sessions/summary?since=1970-01-01&tz=abc");
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain("invalid tz");
  });
});

test("GET /api/sessions/groups?by=role: a session counts in every role it used, matching the role filter", async () => {
  session("a", { agent: "manager", costs: [2] });
  session("b", { costs: [1] });
  const g = await get<SessionGroups>("/api/sessions/groups?since=1970-01-01&by=role");
  expect(g.groups.map((x) => [x.key, x.count, x.cost_usd])).toEqual([["manager", 1, 2], ["main", 1, 1]]);
  expect(g.total_groups).toBe(2);
  expect((await rows("&role=manager")).map((r) => r.id)).toEqual(["a"]);
});
